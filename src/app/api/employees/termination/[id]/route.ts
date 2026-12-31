/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle, raw SQL rows and lifecycle JSON payloads are consumed as any (kept surgical; no runtime change) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { gateLifecycleDecision } from '@/lib/approvalScopes';
import { resolveTierApprovers } from '@/lib/approverResolve';
import { writeAuditLog } from '@/lib/employee-lifecycle';
import { getEmpModuleRules } from '@/lib/employee-module-rules';
import { buildExitChecklistFromConfig, clearanceStatusOf, matchStepOwnerUsers, parseExitChecklist } from '@/lib/notice-period';
import type { ExitChecklistStep } from '@/lib/notice-period';
import { buildBrandedEmailForTenant } from '@/lib/tenant-branding';
/* BUG_310 — readable running request numbers (TERM-001 …) for legacy rows */
import { nextRequestNumber } from '@/lib/request-numbering';
/* termination: remove Last Working Day field + revoke flow — shared revocable rule + HR/admin audience */
import { canRevokeTermination, canRequestTerminationRevocation, canReinstateTermination, roleCanRevokeTermination } from '@/lib/termination-revoke';
import { canEditEmployeeRecords } from '@/lib/roleAccess';

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
export async function OPTIONS() { return NextResponse.json({}, { headers }); }

/** Readable "dd mmm yyyy" for the detail payload (same format as the notice). */
function fmtDay(d: unknown): string {
  const dt = d ? new Date(d as string | Date) : null;
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—';
}

/**
 * HRMS_BUG_568 — GET /api/employees/termination/[id]: the termination notice
 * detail the employee's "Termination notice" notification opens (and that HR
 * / approvers can read). Scope: HR / admin roles and the configured approvers
 * read any record; every other caller only their OWN record (403 otherwise).
 * Exposes the same facts as the notice: type, effective / last working date,
 * reason as allowed, exit clearance steps, final settlement, HR contact.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  const token = getTokenFromHeaders(request); if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  const decoded = await verifyToken(token); if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers });
  const id = (await params).id;
  try { await db.$executeRawUnsafe(`ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`); } catch {}
  // HRMS_BUG_298 — the employee's revocation request lives in its own JSONB column; make sure it exists before the row is read (fresh tenants)
  try { await db.$executeRawUnsafe(`ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "revokeRequest" JSONB`); } catch {}
  const row = (await db.$queryRawUnsafe(`SELECT t.*, e."userId" AS "employeeUserId", e."email" AS "employeeEmail", e."personalEmail", e."phone", e."firstName" AS "empFirstName", e."lastName" AS "empLastName", e."employeeId" AS "empCode", d."name" AS "deptName", des."title" AS "desgTitle", su."name" AS "submittedByName" FROM "Termination" t JOIN "Employee" e ON e."id"=t."employeeId" LEFT JOIN "Department" d ON d."id"=e."departmentId" LEFT JOIN "Designation" des ON des."id"=e."designationId" LEFT JOIN "User" su ON su."id"=t."submittedById" WHERE t."id"=$1 LIMIT 1`, id) as any[])[0];
  if (!row) return NextResponse.json({ error: 'Termination request not found' }, { status: 404, headers });
  const role = String(decoded.role || '');
  const tenantId = String((decoded as any).tenantId || '');
  const privileged = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'].includes(role);
  let allowed = privileged;
  if (!allowed) {
    // configured-approver audience (any tier) may read the record they act on
    try {
      const tiers = jsonbArray(row.approvalTiers) as Array<{ approverType: string; approverUserId?: string; employeeId?: string }>;
      for (const t of tiers) {
        const r = await resolveTierApprovers(db as unknown as Record<string, unknown>, t as any, row.employeeId);
        if (r.userIds.includes(String(decoded.userId))) { allowed = true; break; }
      }
    } catch { /* fall through to the own-record check */ }
  }
  const own = row.employeeUserId && String(row.employeeUserId) === String(decoded.userId);
  if (!allowed && !own) return NextResponse.json({ error: 'You can only view your own termination record.' }, { status: 403, headers });
  // HRMS_BUG_565 — a readable TERM-nnn even for legacy rows
  let requestNo = String(row.requestNo || '');
  if (!requestNo) {
    try {
      const { ensureRowRequestNo } = await import('@/lib/request-numbering');
      requestNo = String(await ensureRowRequestNo(db as any, tenantId || null, 'termination', 'Termination', id, null) || '') || id;
    } catch { requestNo = id; }
  }
  const checklist = Array.isArray(row.exitChecklist) ? row.exitChecklist : (() => { try { return row.exitChecklist ? JSON.parse(String(row.exitChecklist)) : []; } catch { return []; } })();
  const hrContact = (await db.user.findFirst({ where: { tenantId, role: { in: ['hr_admin', 'company_hr_admin', 'admin', 'tenant_admin'] }, status: 'active' }, select: { name: true, email: true } }).catch(() => null));
  const isOwn = own && !privileged;
  return NextResponse.json({
    termination: {
      id: row.id, requestNo, status: row.status, terminationType: row.terminationType || 'Termination',
      terminationDate: row.terminationDate, terminationDateText: fmtDay(row.terminationDate),
      lastWorkingDate: row.lastWorkingDate || row.terminationDate, lastWorkingDateText: fmtDay(row.lastWorkingDate || row.terminationDate),
      // HRMS_BUG_568 — reason "as allowed": same disclosure as the BUG_313 notice (category + recorded justification)
      reasonCategory: row.reasonCategory || null,
      detailedReason: row.detailedReason || null,
      noticePeriodServed: Boolean(row.noticePeriodServed),
      finalSettlementRequired: row.finalSettlementRequired === true,
      finalSettlementText: row.finalSettlementRequired === false ? 'Not applicable' : 'Processed by Finance after the exit clearance is complete',
      settlementStatus: row.settlementStatus || null,
      clearanceStatus: row.clearanceStatus || null,
      exitChecklist: checklist,
      attachmentName: row.attachmentName || null,
      submittedBy: row.submittedByName || null,
      submittedAt: row.createdAt,
      approvalHistory: Array.isArray(row.approvalHistory) ? row.approvalHistory : [],
      approvalTiers: Array.isArray(row.approvalTiers) ? row.approvalTiers : [],
      // HRMS_BUG_298 — the employee's revocation request (if any) and whether the
      // viewer may raise one (own record, approved but not yet effective OR already
      // completed — BUG_614 reinstate — nothing pending).
      revokeRequest: pj(row.revokeRequest) as { status?: string; reason?: string; requestedAt?: string; decidedAt?: string; decisionReason?: string } | null,
      canRequestRevoke: isOwn && String((pj(row.revokeRequest) as { status?: string } | null)?.status || '') !== 'pending' && (canRequestTerminationRevocation(row, new Date()) || canReinstateTermination(row, new Date())),
      employee: { name: `${row.empFirstName || ''} ${row.empLastName || ''}`.trim(), employeeId: row.empCode || null, department: row.deptName || null, designation: row.desgTitle || null },
    },
    hrContact: hrContact ? { name: hrContact.name || 'HR', email: hrContact.email || null } : null,
    viewer: isOwn ? 'employee' : 'staff',
  }, { headers });
}

/* BUG_487 — tolerate JSONB cells that arrive as strings (raw driver variance) */
const pj = (v: unknown) => { if (typeof v !== 'string') return v ?? null; try { return JSON.parse(v); } catch { return null; } };
const jsonbArray = (v: unknown) => { const p = pj(v); return Array.isArray(p) ? p : []; };

/* BUG_313 — dd mmm yyyy date rendering for the employee-facing notice */
function fmtDayNotice(d: unknown): string {
  const dt = d ? new Date(d as string | Date) : null;
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'TBD';
}
function truncForNotice(s: string | null | undefined, n: number): string {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/* BUG_312 — schedule slow, best-effort work (notification fan-out / emails)
   AFTER the response. The row update + status are committed before this runs;
   on runtimes without after() the work runs inline but bounded (same as before). */
async function runAfterResponse(fn: () => Promise<void>): Promise<void> {
  try {
    const mod = (await import('next/server')) as unknown as { after?: (cb: () => Promise<void>) => void };
    if (typeof mod.after === 'function') { mod.after(async () => { try { await fn(); } catch { /* best-effort */ } }); return; }
  } catch { /* fall through */ }
  try { await fn(); } catch { /* best-effort */ }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request); const token = getTokenFromHeaders(request); if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers }); const decoded = await verifyToken(token); if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers });
  const lifecycle = await loadEmployeeSetting(db, request, 'employee_termination_config', { allowedRoles: ['super_admin', 'tenant_admin', 'ceo', 'admin'], notificationRoles: ['super_admin', 'tenant_admin', 'ceo', 'admin'], finalStatus: 'terminated', deactivateAccount: true }); const role = decoded.role as string;
  /* BUG_487 — make sure the new columns exist before any UPDATE touches them (ensureSchema lives in the collection route, not here) */
  try { const ss = [`ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "approvalTiers" JSONB`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "exitChecklist" JSONB`, /* BUG_310 — display number */ `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`, /* HRMS_BUG_582 — link to the probation review that raised the request */ `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "probationReviewId" TEXT`, /* HRMS_BUG_298 — employee-requested revocation (request + HR decision) */ `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "revokeRequest" JSONB`]; for (const s of ss) { try { await db.$executeRawUnsafe(s); } catch {} } } catch {}
  const id = (await params).id; const body = await request.json();
  /* HRMS_BUG_298 — employee-requested revocation: request_revocation (employee, own record),
     approve_revocation / reject_revocation (HR / admin). The longer *_revoke_request spellings
     are accepted as aliases so every client keeps working. */
  const REVOKE_REQUEST_ALIASES: Record<string, string> = { request_revocation: 'request_revoke', approve_revocation: 'approve_revoke_request', reject_revocation: 'reject_revoke_request' };
  const action = REVOKE_REQUEST_ALIASES[String(body.action || '')] || body.action;
  if (!['approve','reject','settlement','checklist','revoke','request_revoke','approve_revoke_request','reject_revoke_request'].includes(action)) return NextResponse.json({ error: 'Action must be approve, reject, revoke, request_revocation, approve_revocation, reject_revocation, settlement, or checklist' }, { status: 400, headers });
  const row = (await db.$queryRawUnsafe(`SELECT t.*,e."userId" AS "employeeUserId",u."email" AS "employeeEmail",e."firstName" AS "empFirstName",e."lastName" AS "empLastName",e."lifecycleStatus" AS "empLifecycleStatus" FROM "Termination" t JOIN "Employee" e ON e."id"=t."employeeId" LEFT JOIN "User" u ON u."id"=e."userId" WHERE t."id"=$1 LIMIT 1`, id) as any[])[0]; if (!row) return NextResponse.json({ error: 'Termination request not found' }, { status: 404, headers });
  /* BUG_310 — legacy rows may still have a NULL requestNo; draw one now (the
     UPDATE below guards against a concurrent draw) so every notification and
     record shows TERM-nnn, never the raw id. */
  let requestNo = String(row.requestNo || '');
  if (!requestNo) {
    try {
      requestNo = await nextRequestNumber(db, (decoded as any).tenantId || null, 'termination');
      await db.$executeRawUnsafe(`UPDATE "Termination" SET "requestNo"=$1 WHERE "id"=$2 AND "requestNo" IS NULL`, requestNo, id);
    } catch { requestNo = String(row.requestNo || ''); }
  }
  if (!requestNo) requestNo = id; // last resort — the gate itself never leaks it into prose
  const userId = decoded.userId as string; const now = new Date(); const { sanitizeMultiLineText } = await import('@/lib/sanitize');
  /* BUG_487 — approver comments travel with every decision (approval history + audit), same as resignation */
  const comments = String(body.comments || '').trim() ? sanitizeMultiLineText(body.comments, 2000) : null;
  /* BUG_487 / BUG_542 — exit clearance checklist toggle: HR/admin, the reporting manager or the configured step owner (same rules as resignation). The checklist is generated on final approval; the clearance status follows the steps. */
  if (action === 'checklist') {
    const item = String(body.item || ''); const done = Boolean(body.done);
    if (!['pending','approved','processing','completed'].includes(String(row.status || ''))) return NextResponse.json({ error: `This request is already ${row.status}.` }, { status: 409, headers });
    const checklist: ExitChecklistStep[] = parseExitChecklist(row.exitChecklist);
    if (!checklist.length) return NextResponse.json({ error: 'The exit checklist is generated on final approval.' }, { status: 409, headers });
    const entry = checklist.find((c) => c.item === item); if (!entry) return NextResponse.json({ error: `Unknown checklist item "${item}".` }, { status: 400, headers });
    const ownerRows = (await db.$queryRawUnsafe(`SELECT e."id" AS "employeeId", e."userId", u."role", des."title" AS "designation", d."name" AS "department", (e."id" = (SELECT m."id" FROM "Employee" x LEFT JOIN "Employee" m ON m."id" = x."reportingManagerId" WHERE x."id" = $1 LIMIT 1)) AS "isManager" FROM "Employee" e LEFT JOIN "User" u ON u."id" = e."userId" LEFT JOIN "Designation" des ON des."id" = e."designationId" LEFT JOIN "Department" d ON d."id" = e."departmentId" WHERE e."userId" IS NOT NULL AND e."userId" <> '' AND ($2::text IS NULL OR u."tenantId" = $2::text) LIMIT 600`, row.employeeId, (decoded as any).tenantId || null).catch(() => [])) as any[];
    const candidates = ownerRows.map((r) => ({ userId: String(r.userId || ''), role: r.role, designation: r.designation, department: r.department, isReportingManager: Boolean(r.isManager), isSelf: r.employeeId === row.employeeId }));
    const isAdminRole = ['super_admin','tenant_admin','ceo','admin','hr_admin','company_hr_admin'].includes(role);
    const isReportingManager = candidates.some((c) => c.isReportingManager && c.userId === userId);
    const isStepOwner = entry.owner ? matchStepOwnerUsers(entry.owner, candidates).includes(userId) : false;
    if (!isAdminRole && !isReportingManager && !isStepOwner) return NextResponse.json({ error: 'Only HR, admin, the reporting manager or the step owner can update this clearance step.' }, { status: 403, headers });
    entry.done = done; entry.completedAt = done ? now.toISOString() : null; entry.completedBy = done ? userId : null;
    const clearance = clearanceStatusOf(checklist);
    await db.$executeRawUnsafe(`UPDATE "Termination" SET "exitChecklist"=$1::jsonb,"clearanceStatus"=$2,"updatedAt"=NOW() WHERE "id"=$3`, JSON.stringify(checklist), clearance, id);
    try { await writeAuditLog(db, { userId, action: 'TERMINATION_CHECKLIST_UPDATE', module: 'employees', details: JSON.stringify({ terminationId: id, requestNo, employeeId: row.employeeId, item, done, clearanceStatus: clearance, owner: entry.owner || null, isStepOwner }), targetEmployeeId: row.employeeId, fieldName: item, oldValue: String(row.clearanceStatus || ''), newValue: clearance, approvalStatus: row.status }); } catch {}
    return NextResponse.json({ success: true, action: 'checklist', item, done, exitChecklist: checklist, clearanceStatus: clearance }, { headers });
  }
  // ─── Dynamic approver gate (Employees > Approval Config) ───
  // When HR configured a Termination workflow, ONLY the resolved approver of
  // the current tier (or the super_admin/tenant_admin/ceo override audience)
  // may act on this record — the assignment is per request type.
  const priorApprovals = Array.isArray(row.approvalHistory) ? (row.approvalHistory as { action?: string }[]).filter((h) => ['approved', 'approve'].includes(String(h?.action || ''))).length : 0;
  const gate = await gateLifecycleDecision(db as unknown as Parameters<typeof gateLifecycleDecision>[0], { userId: decoded.userId as string, role: String(role), tenantId: (decoded as unknown as { tenantId?: string }).tenantId }, 'termination', row.employeeId, priorApprovals);
  /* termination: remove Last Working Day field + revoke flow — 'revoke' is the requester's own
     action, not an approver decision, so the approver gate does not apply to it (the revoke
     branch below enforces its own identity rule: requester / HR-admin / reporting manager). */
  const gateDenied = action === 'revoke'
    || action === 'request_revoke' || action === 'approve_revoke_request' || action === 'reject_revoke_request'
    ? false
    : gate.configured
      ? !gate.allowed
      : !(lifecycle.allowedRoles || ['super_admin', 'tenant_admin', 'ceo', 'admin']).includes(role);
  if (gateDenied) {
    if (gate.configured) return NextResponse.json({ error: `This termination is awaiting approval from: ${gate.label}. You are not an approver at this stage.` }, { status: 403, headers });
    return NextResponse.json({ error: 'You are not authorized to decide termination requests' }, { status: 403, headers });
  }
  const tenantId = (decoded as any).tenantId;
  /* BUG_312 — the fan-out is unchanged, but callers now run it through
     runAfterResponse() so the decide call returns as soon as the row is
     committed. skipUserId lets the final approval send the EMPLOYEE their own
     dedicated notice (BUG_313) instead of the generic admin message. */
  const notifyDecision = async (title: string, message: string, type: 'info' | 'warning', skipUserId?: string | null) => {
    if (!tenantId) return;
    const roleUsers = await db.user.findMany({ where: { tenantId, role: { in: lifecycle.notificationRoles || ['super_admin', 'tenant_admin', 'admin'] }, status: 'active' }, select: { id: true, email: true } }).catch(() => [] as { id: string; email: string | null }[]);
    const recipientIds = new Set<string>([row.employeeUserId, row.submittedById, ...roleUsers.map((u: { id: string }) => u.id)].filter(Boolean) as string[]);
    // Task 161: create in-app + send email via sendNotificationEmail so
    // isEmailSent is tracked. Build a map of userId → email for pairing.
    const emailMap = new Map<string, string>();
    for (const u of roleUsers) { if (u.id && u.email) emailMap.set(u.id, u.email); }
    if (row.employeeUserId && row.employeeEmail) emailMap.set(row.employeeUserId, row.employeeEmail);
    await Promise.all(
      [...recipientIds].map(async (recipientId) => {
        if (skipUserId && recipientId === skipUserId) return; // dedicated notice below
        const notif = await createNotification({ tenantId, userId: recipientId, title, message, type, category: 'employee_lifecycle', link: '/employees/termination' }).catch(() => null);
        const email = emailMap.get(recipientId);
        if (notif?.id && email) {
          try {
            const html = await buildBrandedEmailForTenant(tenantId, { title, bodyText: message });
            await sendNotificationEmail(db, tenantId, notif, email, title, html);
          } catch { /* non-fatal */ }
        }
      }),
    );
  };

  /* BUG_313 / HRMS_BUG_568 / HRMS_BUG_583 — the EMPLOYEE-facing termination
   * notice: readable request number, type, effective / last-working date
   * (dd mmm yyyy), reason as allowed, exit clearance summary, final-settlement
   * note and HR contact. Sent through the Notification Center template
   * `exit.termination_notice` (in-app + email per the tenant's channel
   * preferences); the in-app row links to the employee-accessible detail page
   * and the direct create/email path is the fallback so the employee always
   * receives the notice. */
  const employeeNotice = (seededSteps: ExitChecklistStep[] | null) => async () => {
    if (!tenantId || !row.employeeUserId) return;
    const lwd = row.lastWorkingDate || row.terminationDate;
    // HRMS_BUG_568 — the notification opens the employee-accessible detail page
    const noticeLink = `/my-profile/termination-notice?id=${encodeURIComponent(id)}`;
    // HRMS_BUG_583 — absolute link for the email (relative in-app link above);
    // the request origin is the browser / gateway origin of the approving call.
    const requestOrigin = String(request.headers.get('origin') || '').trim();
    const noticeUrl = requestOrigin ? `${requestOrigin.replace(/\/+$/, '')}${noticeLink}` : 'HRMS portal → Notifications → Termination notice';
    const employeeName = `${row.empFirstName || ''} ${row.empLastName || ''}`.trim() || 'Employee';
    const reasonText = row.detailedReason ? `${row.reasonCategory ? `${truncForNotice(row.reasonCategory, 60)} — ` : ''}${truncForNotice(row.detailedReason, 180)}` : truncForNotice(row.reasonCategory, 120);
    const clearanceText = seededSteps && seededSteps.length
      ? `${seededSteps.length} step(s) — ${seededSteps.slice(0, 5).map((s) => s.item).join(', ')}${seededSteps.length > 5 ? ' …' : ''}`
      : 'assigned by HR from Onboarding & Separation';
    const settlementText = row.finalSettlementRequired === false ? 'not applicable' : 'will be processed by Finance after exit clearance';
    let hrContact = 'your HR team';
    try {
      const hr = await db.user.findFirst({ where: { tenantId, role: { in: ['hr_admin', 'company_hr_admin', 'tenant_admin', 'super_admin', 'admin'] }, status: 'active' }, select: { name: true, email: true } });
      if (hr) hrContact = [hr.name || 'HR', hr.email ? `(${hr.email})` : null].filter(Boolean).join(' ');
    } catch { /* generic contact stays */ }
    const lines: string[] = [
      `Request ${requestNo}`,
      `Type: ${row.terminationType || 'Termination'}`,
    ];
    /* termination: remove Last Working Day field + revoke flow — the form collects ONE date, so the
       notice states it once; legacy rows with a distinct last working day still show both dates. */
    const effectiveText = fmtDayNotice(row.terminationDate);
    const lwdText = fmtDayNotice(lwd);
    if (effectiveText === lwdText) lines.push(`Termination date: ${effectiveText}`);
    else lines.push(`Effective date: ${effectiveText}`, `Last working day: ${lwdText}`);
    if (reasonText) lines.push(`Reason: ${reasonText}`);
    lines.push(`Exit clearance: ${clearanceText}`);
    lines.push(`Final settlement: ${settlementText}`);
    lines.push(`HR contact: ${hrContact}`);
    const message = lines.join('\n');
    // HRMS_BUG_583 — the email fallback carries the link to the detail page
    const emailMessage = `${message}\nOpen the notice: ${noticeUrl}`;
    // HRMS_BUG_583 — template-driven multi-channel dispatch
    let inAppSent = false;
    let emailSent = false;
    try {
      const { dispatchNotification } = await import('@/lib/notification-center');
      const res = await dispatchNotification({
        tenantId,
        module: 'exit',
        eventKey: 'exit.termination_notice',
        recipients: [{ userId: row.employeeUserId, name: employeeName, email: row.employeeEmail || undefined }],
        vars: {
          Request_No: requestNo,
          Employee_Name: employeeName,
          Termination_Type: row.terminationType || 'Termination',
          Effective_Date: fmtDayNotice(row.terminationDate),
          Last_Working_Date: fmtDayNotice(lwd),
          Reason: reasonText || 'As recorded by HR',
          Clearance_Steps: clearanceText,
          Final_Settlement: settlementText,
          HR_Contact: hrContact,
          Notice_Url: noticeUrl,
        },
        entity: { type: 'termination', id, link: noticeLink },
        origin: request.headers.get('origin') || undefined,
      });
      for (const d of res.deliveries || []) {
        if (d.channel === 'in_app' && d.status === 'sent') inAppSent = true;
        if (d.channel === 'email' && ['sent', 'mirrored'].includes(String(d.status))) emailSent = true;
      }
      // The admin disabled this event in the Notification Center — respect it.
      if (res.skipped === 'event disabled by admin') return;
    } catch { /* template dispatch failed — direct path below */ }
    if (!inAppSent) {
      await createNotification({ tenantId, userId: row.employeeUserId, title: 'Termination notice', message, type: 'warning', category: 'employee_lifecycle', link: noticeLink }).catch(() => null);
    }
    if (row.employeeEmail && !emailSent) {
      try {
        const { sendTenantEmail } = await import('@/lib/notification-channels');
        const html = await buildBrandedEmailForTenant(tenantId, { title: 'Termination notice', bodyText: emailMessage });
        await sendTenantEmail(db, tenantId, { to: row.employeeEmail, subject: `Termination notice — ${requestNo}`, html });
      } catch { /* non-fatal */ }
    }
  };

  /* termination: remove Last Working Day field + revoke flow — the requester cancels a
   * termination that has not taken effect yet. Revocable while 'pending' at ANY level, or
   * 'approved' / 'processing' with a future effective date (shared rule in
   * @/lib/termination-revoke). Who may revoke: the requester (submittedById), the HR /
   * admin audience (canEditEmployeeRecords) or the employee's reporting manager — never a
   * plain employee (403). The row is kept for history with status 'revoked' (so it leaves
   * every approver queue and the exit auto-actions sweep never touches it), the decision is
   * appended to approvalHistory, audited twice (auditLog.create + writeAuditLog) like
   * 'reject', any open engine request is closed defensively, and the approvers / employee
   * are notified through the same notifyDecision helper the decisions use. */
  /* HRMS_BUG_298 — EMPLOYEE-requested revocation with HR approval.
   * The employee (own record only) asks HR to revoke a termination that is approved
   * but has not taken effect yet (canRequestTerminationRevocation): the request is
   * stored on the row (revokeRequest JSONB: status 'pending' / reason / requestedAt /
   * requestedById) and HR is notified. HR / admin decide it with approve_revocation
   * (performs the regular 'revoke' below — status 'revoked', history, audit,
   * notifications; the employee stays active) or reject_revocation (reason required;
   * the termination stays in force); the employee is told either way. A pending
   * request blocks a second one; a plain employee can never decide or revoke directly. */
  let revokeViaRequest: { reason?: string | null; requestedAt?: string | null; requestedById?: string | null } | null = null;
  if (action === 'request_revoke') {
    const own = Boolean(row.employeeUserId) && String(row.employeeUserId) === String(userId);
    if (!own) return NextResponse.json({ error: 'You can only request revocation of your own termination.' }, { status: 403, headers });
    if (!canRequestTerminationRevocation(row, now) && !canReinstateTermination(row, now)) {
      const st = String(row.status || '').toLowerCase();
      const terminal = ['rejected', 'revoked'].includes(st);
      const msg = terminal ? `This request is already ${row.status}.`
        : st === 'pending' ? 'The termination is not approved yet — HR or the approvers can still reject it.'
        : 'Termination already effective — it can no longer be revoked.';
      return NextResponse.json({ error: msg }, { status: 400, headers });
    }
    const prior = pj(row.revokeRequest) as { status?: string } | null;
    if (prior && prior.status === 'pending') return NextResponse.json({ error: 'Your revocation request is already waiting for HR approval.' }, { status: 409, headers });
    const reason = sanitizeMultiLineText(body.reason, 2000);
    if (!reason) return NextResponse.json({ error: 'Please state why the termination should be revoked.' }, { status: 400, headers });
    const revokeRequest = { status: 'pending', reason, requestedById: userId, requestedAt: now.toISOString() };
    /* BUG_614 — completed terminations are reinstate-eligible: the employee may
       ask management to revoke an already-effective termination as well. */
    const updated = await db.$executeRawUnsafe(`UPDATE "Termination" SET "revokeRequest"=$1::jsonb,"updatedAt"=NOW() WHERE "id"=$2 AND "status" IN ('approved','processing','completed')`, JSON.stringify(revokeRequest), id);
    if (!updated) return NextResponse.json({ error: 'Termination already effective or not approved yet' }, { status: 400, headers });
    try { await db.auditLog.create({ data: { userId, action: 'REQUEST_REVOKE_TERMINATION', module: 'employees', details: `Employee requested revocation of termination ${requestNo}: ${reason}` } }); } catch {}
    try { await writeAuditLog(db, { userId, action: 'termination_revoke_requested', module: 'employees', details: JSON.stringify({ terminationId: id, requestNo, employeeId: row.employeeId, reason }), targetEmployeeId: row.employeeId, oldValue: String(row.status || 'pending'), newValue: String(row.status || 'pending'), reason, approvalStatus: String(row.status || 'pending') }); } catch {}
    const empName = `${row.empFirstName || ''} ${row.empLastName || ''}`.trim() || 'The employee';
    await runAfterResponse(() => notifyDecision('Termination Revocation Requested', `${empName} requested revocation of termination ${requestNo}. Reason: ${reason}. Open Employees > Termination to approve or reject the request.`, 'warning', userId));
    return NextResponse.json({ success: true, action: 'revoke_requested', revokeRequest }, { headers });
  }
  if (action === 'approve_revoke_request' || action === 'reject_revoke_request') {
    // HR / Tenant Admin only — a plain employee (even the requester) can never decide
    if (!(canEditEmployeeRecords(role) || roleCanRevokeTermination(role))) {
      return NextResponse.json({ error: 'Only HR / admin can decide a revocation request.' }, { status: 403, headers });
    }
    const req = pj(row.revokeRequest) as { status?: string; reason?: string; requestedAt?: string; requestedById?: string } | null;
    if (!req || req.status !== 'pending') return NextResponse.json({ error: 'There is no pending revocation request on this termination.' }, { status: 409, headers });
    if (action === 'reject_revoke_request') {
      const decisionReason = sanitizeMultiLineText(body.reason || body.decisionReason, 2000);
      if (!decisionReason) return NextResponse.json({ error: 'Please state why the revocation request is rejected.' }, { status: 400, headers });
      let byName = '';
      try { const me = await db.user.findUnique({ where: { id: userId }, select: { name: true } }).catch(() => null); byName = String((me as { name?: string | null } | null)?.name || ''); } catch { /* display name is optional */ }
      const decided = { ...req, status: 'rejected', decidedById: userId, decidedByName: byName || null, decidedAt: now.toISOString(), decisionReason };
      await db.$executeRawUnsafe(`UPDATE "Termination" SET "revokeRequest"=$1::jsonb,"updatedAt"=NOW() WHERE "id"=$2`, JSON.stringify(decided), id);
      try { await db.auditLog.create({ data: { userId, action: 'REJECT_REVOKE_REQUEST', module: 'employees', details: `Rejected the employee's revocation request for termination ${requestNo}: ${decisionReason}` } }); } catch {}
      try { await writeAuditLog(db, { userId, action: 'termination_revoke_request_rejected', module: 'employees', details: JSON.stringify({ terminationId: id, requestNo, employeeId: row.employeeId, reason: decisionReason }), targetEmployeeId: row.employeeId, oldValue: String(row.status || 'pending'), newValue: String(row.status || 'pending'), reason: decisionReason, approvalStatus: String(row.status || 'pending') }); } catch {}
      await runAfterResponse(() => notifyDecision('Termination Revocation Request Rejected', `The request to revoke termination ${requestNo} was rejected by ${byName || 'HR'}. Reason: ${decisionReason}.`, 'info', userId));
      return NextResponse.json({ success: true, action: 'revoke_request_rejected', status: row.status, revokeRequest: decided }, { headers });
    }
    // approve → the regular 'revoke' below performs it (status 'revoked', history, audit, notifications)
    /* BUG_614 — an already-effective (completed) termination is reinstated when
       management approves the employee's revocation request. */
    if (!canRequestTerminationRevocation(row, now) && !canReinstateTermination(row, now)) return NextResponse.json({ error: 'Termination already effective — the request can no longer be approved.' }, { status: 400, headers });
    revokeViaRequest = { reason: req.reason || null, requestedAt: req.requestedAt || null, requestedById: req.requestedById || null };
  }
  /* HRMS_BUG_298 — 'revoke' also runs when HR approves the employee's revocation request
     (revokeViaRequest): same status / history / audit / notification path, the decision is
     stamped on the stored request and the employee's reason travels as the revoke reason. */
  if (action === 'revoke' || revokeViaRequest) {
    const reason = revokeViaRequest ? revokeViaRequest.reason : (body.reason ? sanitizeMultiLineText(body.reason, 2000) : null);
    const status = String(row.status || '').toLowerCase();
    /* BUG_614 — Revoke / Reinstate: a COMPLETED termination (already effective —
       the exit finalization ran, employee terminated, portal access removed) is
       still revocable when management approves: HR / admin directly, or via the
       employee's APPROVED revocation request. The employee record is restored
       below (status Active, same employee ID, login reactivated), all logged. */
    const reinstate = status === 'completed';
    const actorHrOrAdmin = canEditEmployeeRecords(role) || roleCanRevokeTermination(role);
    if (!canRevokeTermination(row, now) && !(reinstate && (revokeViaRequest || actorHrOrAdmin))) {
      const terminal = ['rejected', 'revoked', 'completed'].includes(status);
      return NextResponse.json({ error: terminal ? `This request is already ${row.status}.` : 'Termination already effective' }, { status: 400, headers });
    }
    const isRequester = Boolean(row.submittedById) && String(row.submittedById) === String(userId);
    const isHrOrAdmin = canEditEmployeeRecords(role) || roleCanRevokeTermination(role);
    let isReportingManager = false;
    if (!isRequester && !isHrOrAdmin) {
      try {
        const mgr = (await db.$queryRawUnsafe(`SELECT 1 FROM "Employee" e LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId" WHERE e."id"=$1 AND m."userId"=$2 LIMIT 1`, row.employeeId, userId) as any[])[0];
        isReportingManager = Boolean(mgr);
      } catch { /* manager lookup unavailable → treated as not the manager */ }
    }
    if (!isRequester && !isHrOrAdmin && !isReportingManager) {
      return NextResponse.json({ error: 'Only the requester, HR / admin or the reporting manager can revoke this termination.' }, { status: 403, headers });
    }
    let byName = '';
    try { const me = await db.user.findUnique({ where: { id: userId }, select: { name: true } }).catch(() => null); byName = String((me as { name?: string | null } | null)?.name || ''); } catch { /* display name is optional */ }
    const historyEntry: Record<string, unknown> = { action: 'revoked', userId, by: userId, byName: byName || null, at: now.toISOString(), reason };
    let revokeSql = `UPDATE "Termination" SET "status"='revoked',"decisionDate"=NOW(),"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$1::jsonb`;
    const revokeParams: unknown[] = [JSON.stringify([historyEntry]), id];
    if (revokeViaRequest) {
      // the approved request is stamped in the same UPDATE (atomic with the status change)
      revokeSql += `,"revokeRequest"=$3::jsonb`;
      revokeParams.push(JSON.stringify({ ...revokeViaRequest, status: 'approved', decidedById: userId, decidedByName: byName || null, decidedAt: now.toISOString() }));
    }
    revokeSql += reinstate
      ? ` WHERE "id"=$2 AND "status" = 'completed'`
      : ` WHERE "id"=$2 AND "status" IN ('pending','approved','processing')`;
    const updated = await db.$executeRawUnsafe(revokeSql, ...revokeParams);
    if (!updated) return NextResponse.json({ error: 'Termination already effective' }, { status: 400, headers });
    /* BUG_614 — the termination had ALREADY taken effect: restore the employee
       to Active with portal access (same employee ID, full history kept):
         • Employee.status / employeeStatus → 'active', lifecycleStatus → 'active'
         • the deactivated login (User.status) is re-activated + the exit-access
           registry entry cleared so the session checks pass again
         • a lifecycle-history row (active ← exited) and a structured audit
           entry record the reinstatement */
    if (reinstate) {
      try { await db.$executeRawUnsafe(`UPDATE "Employee" SET "status"='active',"employeeStatus"='active',"lifecycleStatus"='active',"updatedAt"=NOW() WHERE "id"=$1`, row.employeeId); } catch (e) { console.warn('[Termination reinstate] employee restore failed (non-fatal):', e instanceof Error ? e.message : e); }
      if (row.employeeUserId) {
        try { await db.$executeRawUnsafe(`UPDATE "User" SET "status"='active',"updatedAt"=NOW() WHERE "id"=$1`, row.employeeUserId); } catch {}
        try { const { invalidateMeCacheForUser } = await import('@/lib/me-response-cache'); invalidateMeCacheForUser(String(row.employeeUserId)); } catch { /* cache is best-effort */ }
        try { const { clearAccountDeactivation } = await import('@/lib/exit-access'); clearAccountDeactivation(String(row.employeeUserId)); } catch { /* registry is best-effort */ }
      }
      try { await db.employeeLifecycleHistory.create({ data: { employeeId: row.employeeId, status: 'active', fromStatus: String(row.empLifecycleStatus || 'exited'), reason: 'Termination revoked / reinstated', remarks: `Termination ${requestNo} revoked — employee reinstated (same employee ID, portal access restored)`, actorUserId: userId } }); } catch {}
      try { await writeAuditLog(db, { userId, action: 'termination_reinstated', module: 'employees', details: JSON.stringify({ terminationId: id, requestNo, employeeId: row.employeeId, reason, reinstated: true, ...(revokeViaRequest ? { via: 'employee_revoke_request' } : {}) }), targetEmployeeId: row.employeeId, oldValue: 'completed', newValue: 'revoked', reason, approvalStatus: 'revoked' }); } catch {}
    }
    try { await db.auditLog.create({ data: { userId, action: 'REVOKE_TERMINATION_REQUEST', module: 'employees', details: revokeViaRequest ? `Approved the employee's revocation request and revoked termination ${requestNo}${reason ? `: ${reason}` : ''}` : `Revoked termination ${requestNo}${reason ? `: ${reason}` : ''}` } }); } catch {}
    try { await writeAuditLog(db, { userId, action: 'termination_revoked', module: 'employees', details: JSON.stringify({ terminationId: id, requestNo, employeeId: row.employeeId, reason, revokedBy: isRequester ? 'requester' : isReportingManager ? 'reporting_manager' : 'hr_admin', ...(revokeViaRequest ? { via: 'employee_revoke_request' } : {}) }), targetEmployeeId: row.employeeId, oldValue: String(row.status || 'pending'), newValue: 'revoked', reason, approvalStatus: 'revoked' }); } catch {}
    /* Terminations carry their own tier snapshot and normally have no engine ApprovalRequest
       row; if one exists (engine-tracked tenant) it is closed here, mirroring 'reject' which
       leaves the lifecycle row as the single source of truth. */
    try {
      const { getRequestByRef } = await import('@/lib/approvalEngine');
      const engine = await getRequestByRef(db as unknown as Record<string, unknown>, 'termination', id);
      if (engine && engine.status === 'in_progress') {
        await db.$executeRawUnsafe(`UPDATE "ApprovalRequest" SET "status"='cancelled',"updatedAt"=NOW() WHERE "id"=$1`, engine.id);
        await db.$executeRawUnsafe(`UPDATE "ApprovalStep" SET "status"='skipped' WHERE "requestId"=$1 AND "status" IN ('pending','waiting')`, engine.id);
      }
    } catch { /* no engine request — nothing to close */ }
    /* fan-out after the response; the actor is not notified about their own action */
    const reinstatedMsg = `Termination ${requestNo} was revoked — the employee has been REINSTATED (status Active, same employee ID, portal access restored).${reason ? ` Reason: ${reason}.` : ''}`;
    const revokedMsg = reinstate
      ? reinstatedMsg
      : revokeViaRequest
        ? `Termination request ${requestNo} was revoked on the employee's request (approved by ${byName || 'HR'}${reason ? `. Reason: ${reason}` : ''}). No further action is required.`
        : `Termination request ${requestNo} was revoked by ${byName || 'the requester'}${reason ? `. Reason: ${reason}` : ''}. No further action is required.`;
    await runAfterResponse(() => notifyDecision(reinstate ? 'Termination Revoked — Employee Reinstated' : 'Termination Request Revoked', revokedMsg, 'info', userId));
    return NextResponse.json({ success: true, action: 'revoked', status: 'revoked', reinstated: reinstate, ...(revokeViaRequest ? { via: 'employee_revoke_request' } : {}) }, { headers });
  }
  if (action === 'reject') {
    const reason = sanitizeMultiLineText(body.rejectionReason, 2000); if (!reason) return NextResponse.json({ error: 'Rejection reason is required.' }, { status: 400, headers });
    await db.$executeRawUnsafe(`UPDATE "Termination" SET "status"='rejected',"rejectionReason"=$1,"approvedById"=$2,"decisionDate"=NOW(),"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$3::jsonb WHERE "id"=$4 AND "status" IN ('pending','approved')`, reason, userId, JSON.stringify([{ action:'rejected', userId, at: now.toISOString(), reason }]), id);
    try { await db.auditLog.create({ data: { userId, action:'REJECT_TERMINATION_REQUEST', module:'employees', details:`Rejected termination ${requestNo}: ${reason}` } }); } catch {}
    /* BUG_487 — structured audit with old/new status */
    try { await writeAuditLog(db, { userId, action: 'termination_rejected', module: 'employees', details: JSON.stringify({ terminationId: id, requestNo, employeeId: row.employeeId, reason }), targetEmployeeId: row.employeeId, oldValue: String(row.status || 'pending'), newValue: 'rejected', reason, approvalStatus: 'rejected' }); } catch {}
    /* BUG_310/BUG_312 — readable number in the message; fan-out after the response */
    await runAfterResponse(() => notifyDecision('Termination Request Rejected', `Termination request ${requestNo} was rejected. Reason: ${reason}`, 'info'));
    return NextResponse.json({ success:true, status:'rejected' }, { headers });
  }
  if (action === 'settlement') {
    /* termination revoke flow — a revoked request has no final settlement to process */
    if (String(row.status || '').toLowerCase() === 'revoked') return NextResponse.json({ error: 'This request is already revoked.' }, { status: 409, headers });
    const settlementStatus = String(body.settlementStatus || ''); const allowed = ['pending_payroll_review','pending_approval','approved','processing','processed','returned_for_correction']; if (!allowed.includes(settlementStatus)) return NextResponse.json({ error: 'Invalid settlement status' }, { status: 400, headers });
    await db.$executeRawUnsafe(`UPDATE "Termination" SET "settlementStatus"=$1,"settlementAmount"=$2,"settlementDeductions"=$3,"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$4::jsonb WHERE "id"=$5`, settlementStatus, body.settlementAmount ?? null, body.settlementDeductions ?? null, JSON.stringify([{ action:'settlement_'+settlementStatus, userId, at:now.toISOString() }]), id);
    try { await db.auditLog.create({ data:{ userId, action:'UPDATE_TERMINATION_SETTLEMENT', module:'employees', details:`Termination ${requestNo} settlement moved to ${settlementStatus}` } }); } catch {}
    /* BUG_487 — structured audit with old/new settlement status */
    try { await writeAuditLog(db, { userId, action: 'termination_settlement_updated', module: 'employees', details: JSON.stringify({ terminationId: id, requestNo, employeeId: row.employeeId, settlementStatus }), targetEmployeeId: row.employeeId, oldValue: String(row.settlementStatus || ''), newValue: settlementStatus, approvalStatus: settlementStatus }); } catch {}
    return NextResponse.json({ success:true, settlementStatus }, { headers });
  }
  if (action === 'approve' && gate.configured && gate.tierIndex < gate.totalTiers && row.status === 'pending') {
    const effectiveNow = row.terminationDate && new Date(row.terminationDate) <= now;
    await db.$executeRawUnsafe(`UPDATE "Termination" SET "approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$1::jsonb,"updatedAt"=NOW() WHERE "id"=$2`, JSON.stringify([{ action:'approved', tier: gate.tierIndex, userId, at: now.toISOString(), effective: effectiveNow, comments }]), id);
    try { await db.auditLog.create({ data:{ userId, action:'APPROVE_TERMINATION_TIER', module:'employees', details:`Termination ${requestNo} approved at level ${gate.tierIndex}/${gate.totalTiers}${comments ? ` — ${comments}` : ''}` } }); } catch {}
    const nextLabel = String(gate.tiers?.[gate.tierIndex]?.approverName || 'the next approver');
    /* BUG_310/BUG_312 — readable number, fan-out after the response */
    await runAfterResponse(() => notifyDecision('Termination approval required', `Termination request ${requestNo} was approved at level ${gate.tierIndex} and is awaiting ${nextLabel}.`, 'warning'));
    return NextResponse.json({ success:true, status:'pending', finalized:false, requestNo, message:`Approved — awaiting ${nextLabel} (level ${gate.tierIndex + 1})` }, { headers });
  }
  if (row.status !== 'pending') return NextResponse.json({ error: `This request is already ${row.status}.` }, { status: 409, headers });
  // ─── Final approval ───
  const effective = row.terminationDate && new Date(row.terminationDate) <= now;
  const nextStatus = effective ? 'completed' : 'approved';
  /* BUG_316 — finalize: Employee.status → terminated + lifecycle exited, and
     the login account deactivated on the LWD when Employee Configuration >
     Login Credentials says so. There is no scheduler here: when the effective
     date is today or past the deactivation runs NOW; for a future date the
     exit auto-actions cron already handles the LWD actions (a note is recorded
     on the approval history entry). */
  let disableOnLwd = true;
  try { disableOnLwd = Boolean((await getEmpModuleRules(db as unknown as Parameters<typeof getEmpModuleRules>[0], tenantId || null)).loginCredentials?.disableOnLWD); } catch { /* default stands */ }
  // HRMS_BUG_571 — the login is disabled at the END of the last working day
  // (LWD, else the effective date): when that day is still running the account
  // stays active now and the exit auto-actions sweep deactivates it the day after.
  const lastDay = row.lastWorkingDate ? new Date(row.lastWorkingDate) : row.terminationDate ? new Date(row.terminationDate) : null;
  const lwdOver = !lastDay || isNaN(lastDay.getTime())
    ? true
    : Date.UTC(lastDay.getUTCFullYear(), lastDay.getUTCMonth(), lastDay.getUTCDate()) < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const loginDeactivated = Boolean(effective && row.employeeUserId && (lifecycle.deactivateAccount ?? true) && disableOnLwd && lwdOver);
  await db.$executeRawUnsafe(`UPDATE "Termination" SET "status"=$1,"approvedById"=$2,"approvedAt"=NOW(),"decisionDate"=NOW(),"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$3::jsonb WHERE "id"=$4`, nextStatus, userId, JSON.stringify([{ action:'approved', userId, at:now.toISOString(), effective, comments, loginDeactivated: loginDeactivated || (!lwdOver && disableOnLwd && (lifecycle.deactivateAccount ?? true) ? 'on LWD by exit auto-actions' : false) }]), id);
  if (effective) {
    // HRMS_BUG_571 / HRMS_BUG_581 — status + employeeStatus → terminated, lifecycle exited: the employee leaves every active-employee list (transfer, promotion, probation, termination, approvals, dropdowns)
    await db.$executeRawUnsafe(`UPDATE "Employee" SET "status"=$1,"employeeStatus"=$1,"lifecycleStatus"='exited',"updatedAt"=NOW() WHERE "id"=$2`, lifecycle.finalStatus || 'terminated', row.employeeId);
    if (loginDeactivated) {
      await db.$executeRawUnsafe(`UPDATE "User" SET "status"='inactive',"updatedAt"=NOW() WHERE "id"=$1`, row.employeeUserId);
      // HRMS_BUG_579 — drop the cached /api/auth/me identity so the shell re-checks the account on its next refresh
      try { const { invalidateMeCacheForUser } = await import('@/lib/me-response-cache'); invalidateMeCacheForUser(String(row.employeeUserId)); } catch { /* cache is best-effort */ }
      // HRMS_BUG_579 — the still-stored session is rejected on every API (verifyToken registry)
      try { const { markAccountDeactivated } = await import('@/lib/exit-access'); markAccountDeactivated(String(row.employeeUserId)); } catch { /* registry is best-effort */ }
    }
    /* BUG_316 — lifecycle history row so the profile timeline records the exit */
    try { await db.employeeLifecycleHistory.create({ data: { employeeId: row.employeeId, status: 'exited', fromStatus: String(row.empLifecycleStatus || '') || null, reason: String(row.terminationType || 'Termination'), remarks: comments || `Termination ${requestNo} approved`, actorUserId: userId } }); } catch {}
    /* HRMS_BUG_582 — a termination raised from a probation review (Terminate recommendation)
       closes that review now that the status change is applied; additive, best-effort. */
    if (row.probationReviewId) {
      try {
        const { closeLinkedProbationReview } = await import('@/lib/probation-workflow');
        await closeLinkedProbationReview(db as unknown as Parameters<typeof closeLinkedProbationReview>[0], { tenantId: (decoded as any).tenantId || null, reviewId: String(row.probationReviewId), employeeId: row.employeeId, requestNo, actorId: userId, effectiveDate: row.terminationDate });
      } catch (probErr) { console.warn('[Termination PATCH] linked probation review close failed (non-critical):', probErr instanceof Error ? probErr.message : probErr); }
    }
  }
  /* BUG_487 / BUG_542 — seed the exit clearance checklist on final approval from Employee Configuration > Onboarding & Separation (owners + due dates); the five legacy defaults stay the fallback */
  let seededSteps: ExitChecklistStep[] | null = null;
  try {
    let steps: Parameters<typeof buildExitChecklistFromConfig>[0] = null;
    try { steps = (await getEmpModuleRules(db as unknown as Parameters<typeof getEmpModuleRules>[0], tenantId || null)).onboardingSeparation?.separation ?? null; } catch {}
    seededSteps = buildExitChecklistFromConfig(steps, { resignationDate: row.terminationDate, lastWorkingDate: row.lastWorkingDate || row.terminationDate, approvalDate: now }, null);
    await db.$executeRawUnsafe(`UPDATE "Termination" SET "exitChecklist"=$1::jsonb,"clearanceStatus"='pending',"updatedAt"=NOW() WHERE "id"=$2 AND "exitChecklist" IS NULL`, JSON.stringify(seededSteps), id);
  } catch {}
  try { await db.auditLog.create({ data:{ userId, action:'APPROVE_TERMINATION_REQUEST', module:'employees', details:`Approved termination ${requestNo}; status ${nextStatus}${effective ? '; employee set to terminated + lifecycle exited' : ''}${loginDeactivated ? '; login deactivated' : ''}${comments ? ` — ${comments}` : ''}` } }); } catch {}
  /* BUG_487 — structured audit with old/new status */
  try { await writeAuditLog(db, { userId, action: 'termination_approved', module: 'employees', details: JSON.stringify({ terminationId: id, requestNo, employeeId: row.employeeId, effective, employeeStatusUpdated: Boolean(effective), lifecycleStatus: effective ? 'exited' : row.empLifecycleStatus || null, loginDeactivated, loginDeactivationNote: !effective && disableOnLwd ? 'account will be deactivated on the last working day by the exit auto-actions cron' : null, exitChecklistSeeded: true, comments }), targetEmployeeId: row.employeeId, oldValue: String(row.status || 'pending'), newValue: nextStatus, reason: comments, approvalStatus: nextStatus }); } catch {}
  /* BUG_312/BUG_313 — notifications (incl. the dedicated employee notice) run
     after the response; the row update + employee status above are committed. */
  await runAfterResponse(async () => {
    await notifyDecision('Termination Request Approved', `Termination request ${requestNo} was approved effective ${fmtDayNotice(row.terminationDate)}.`, 'warning', row.employeeUserId || null);
    await employeeNotice(seededSteps)();
  });
  return NextResponse.json({ success:true, status:nextStatus, requestNo, effective }, { headers });
}
