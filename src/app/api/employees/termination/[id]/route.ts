/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle, raw SQL rows and lifecycle JSON payloads are consumed as any (kept surgical; no runtime change) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { gateLifecycleDecision } from '@/lib/approvalScopes';
import { writeAuditLog } from '@/lib/employee-lifecycle';
import { getEmpModuleRules } from '@/lib/employee-module-rules';
import { buildExitChecklistFromConfig, clearanceStatusOf, matchStepOwnerUsers, parseExitChecklist } from '@/lib/notice-period';
import type { ExitChecklistStep } from '@/lib/notice-period';
import { buildBrandedEmailForTenant } from '@/lib/tenant-branding';

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
export async function OPTIONS() { return NextResponse.json({}, { headers }); }
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request); const token = getTokenFromHeaders(request); if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers }); const decoded = await verifyToken(token); if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers });
  const lifecycle = await loadEmployeeSetting(db, request, 'employee_termination_config', { allowedRoles: ['super_admin', 'tenant_admin', 'ceo', 'admin'], notificationRoles: ['super_admin', 'tenant_admin', 'ceo', 'admin'], finalStatus: 'terminated', deactivateAccount: true }); const role = decoded.role as string;
  /* BUG_487 — make sure the new columns exist before any UPDATE touches them (ensureSchema lives in the collection route, not here) */
  try { const ss = [`ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "approvalTiers" JSONB`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "exitChecklist" JSONB`]; for (const s of ss) { try { await db.$executeRawUnsafe(s); } catch {} } } catch {}
  const id = (await params).id; const body = await request.json(); const action = body.action; if (!['approve','reject','settlement','checklist'].includes(action)) return NextResponse.json({ error: 'Action must be approve, reject, settlement, or checklist' }, { status: 400, headers });
  const row = (await db.$queryRawUnsafe(`SELECT t.*,e."userId" AS "employeeUserId",u."email" AS "employeeEmail" FROM "Termination" t JOIN "Employee" e ON e."id"=t."employeeId" LEFT JOIN "User" u ON u."id"=e."userId" WHERE t."id"=$1 LIMIT 1`, id) as any[])[0]; if (!row) return NextResponse.json({ error: 'Termination request not found' }, { status: 404, headers });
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
    try { await writeAuditLog(db, { userId, action: 'TERMINATION_CHECKLIST_UPDATE', module: 'employees', details: JSON.stringify({ terminationId: id, employeeId: row.employeeId, item, done, clearanceStatus: clearance, owner: entry.owner || null, isStepOwner }), targetEmployeeId: row.employeeId, fieldName: item, oldValue: String(row.clearanceStatus || ''), newValue: clearance, approvalStatus: row.status }); } catch {}
    return NextResponse.json({ success: true, action: 'checklist', item, done, exitChecklist: checklist, clearanceStatus: clearance }, { headers });
  }
  // ─── Dynamic approver gate (Employees > Approval Config) ───
  // When HR configured a Termination workflow, ONLY the resolved approver of
  // the current tier (or the super_admin/tenant_admin/ceo override audience)
  // may act on this record — the assignment is per request type.
  const priorApprovals = Array.isArray(row.approvalHistory) ? (row.approvalHistory as { action?: string }[]).filter((h) => ['approved', 'approve'].includes(String(h?.action || ''))).length : 0;
  const gate = await gateLifecycleDecision(db as unknown as Parameters<typeof gateLifecycleDecision>[0], { userId: decoded.userId as string, role: String(role), tenantId: (decoded as unknown as { tenantId?: string }).tenantId }, 'termination', row.employeeId, priorApprovals);
  if (gate.configured) {
    if (!gate.allowed) return NextResponse.json({ error: `This termination is awaiting approval from: ${gate.label}. You are not an approver at this stage.` }, { status: 403, headers });
  } else if (!(lifecycle.allowedRoles || ['super_admin', 'tenant_admin', 'ceo', 'admin']).includes(role)) {
    return NextResponse.json({ error: 'You are not authorized to decide termination requests' }, { status: 403, headers });
  }
  const notifyDecision = async (title: string, message: string, type: 'info' | 'warning') => {
    const tenantId = (decoded as any).tenantId;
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
  if (action === 'reject') { const reason = sanitizeMultiLineText(body.rejectionReason, 2000); if (!reason) return NextResponse.json({ error: 'Rejection reason is required.' }, { status: 400, headers }); await db.$executeRawUnsafe(`UPDATE "Termination" SET "status"='rejected',"rejectionReason"=$1,"approvedById"=$2,"decisionDate"=NOW(),"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$3::jsonb WHERE "id"=$4 AND "status" IN ('pending','approved')`, reason, userId, JSON.stringify([{ action:'rejected', userId, at: now.toISOString(), reason }]), id); try { await db.auditLog.create({ data: { userId, action:'REJECT_TERMINATION_REQUEST', module:'employees', details:`Rejected termination ${id}: ${reason}` } }); } catch {} /* BUG_487 — structured audit with old/new status */ try { await writeAuditLog(db, { userId, action: 'termination_rejected', module: 'employees', details: JSON.stringify({ terminationId: id, employeeId: row.employeeId, reason }), targetEmployeeId: row.employeeId, oldValue: String(row.status || 'pending'), newValue: 'rejected', reason, approvalStatus: 'rejected' }); } catch {} await notifyDecision('Termination Request Rejected', `Termination request ${id} was rejected. Reason: ${reason}`, 'info'); return NextResponse.json({ success:true, status:'rejected' }, { headers }); }
  if (action === 'settlement') { const settlementStatus = String(body.settlementStatus || ''); const allowed = ['pending_payroll_review','pending_approval','approved','processing','processed','returned_for_correction']; if (!allowed.includes(settlementStatus)) return NextResponse.json({ error: 'Invalid settlement status' }, { status: 400, headers }); await db.$executeRawUnsafe(`UPDATE "Termination" SET "settlementStatus"=$1,"settlementAmount"=$2,"settlementDeductions"=$3,"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$4::jsonb WHERE "id"=$5`, settlementStatus, body.settlementAmount ?? null, body.settlementDeductions ?? null, JSON.stringify([{ action:'settlement_'+settlementStatus, userId, at:now.toISOString() }]), id); try { await db.auditLog.create({ data:{ userId, action:'UPDATE_TERMINATION_SETTLEMENT', module:'employees', details:`Termination ${id} settlement moved to ${settlementStatus}` } }); } catch {} /* BUG_487 — structured audit with old/new settlement status */ try { await writeAuditLog(db, { userId, action: 'termination_settlement_updated', module: 'employees', details: JSON.stringify({ terminationId: id, employeeId: row.employeeId, settlementStatus }), targetEmployeeId: row.employeeId, oldValue: String(row.settlementStatus || ''), newValue: settlementStatus, approvalStatus: settlementStatus }); } catch {} return NextResponse.json({ success:true, settlementStatus }, { headers }); }
  if (action === 'approve' && gate.configured && gate.tierIndex < gate.totalTiers && row.status === 'pending') { const effectiveNow = row.terminationDate && new Date(row.terminationDate) <= now; await db.$executeRawUnsafe(`UPDATE "Termination" SET "approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$1::jsonb,"updatedAt"=NOW() WHERE "id"=$2`, JSON.stringify([{ action:'approved', tier: gate.tierIndex, userId, at: now.toISOString(), effective: effectiveNow, comments }]), id); try { await db.auditLog.create({ data:{ userId, action:'APPROVE_TERMINATION_TIER', module:'employees', details:`Termination ${id} approved at level ${gate.tierIndex}/${gate.totalTiers}${comments ? ` — ${comments}` : ''}` } }); } catch {} const nextLabel = String(gate.tiers?.[gate.tierIndex]?.approverName || 'the next approver'); await notifyDecision('Termination approval required', `Termination request ${id} was approved at level ${gate.tierIndex} and is awaiting ${nextLabel}.`, 'warning'); return NextResponse.json({ success:true, status:'pending', finalized:false, message:`Approved — awaiting ${nextLabel} (level ${gate.tierIndex + 1})` }, { headers }); }
  if (row.status !== 'pending') return NextResponse.json({ error: `This request is already ${row.status}.` }, { status: 409, headers }); const effective = row.terminationDate && new Date(row.terminationDate) <= now; const nextStatus = effective ? 'completed' : 'approved'; await db.$executeRawUnsafe(`UPDATE "Termination" SET "status"=$1,"approvedById"=$2,"approvedAt"=NOW(),"decisionDate"=NOW(),"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$3::jsonb WHERE "id"=$4`, nextStatus, userId, JSON.stringify([{ action:'approved', userId, at:now.toISOString(), effective, comments }]), id); if (effective) { await db.$executeRawUnsafe(`UPDATE "Employee" SET "status"=$1,"updatedAt"=NOW() WHERE "id"=$2`, lifecycle.finalStatus || 'terminated', row.employeeId); if (row.employeeUserId && lifecycle.deactivateAccount) await db.$executeRawUnsafe(`UPDATE "User" SET "status"='inactive',"updatedAt"=NOW() WHERE "id"=$1`, row.employeeUserId); } /* BUG_487 / BUG_542 — seed the exit clearance checklist on final approval from Employee Configuration > Onboarding & Separation (owners + due dates); the five legacy defaults stay the fallback */ try { let steps: Parameters<typeof buildExitChecklistFromConfig>[0] = null; try { steps = (await getEmpModuleRules(db as unknown as Parameters<typeof getEmpModuleRules>[0], (decoded as any).tenantId || null)).onboardingSeparation?.separation ?? null; } catch {} const seeded = buildExitChecklistFromConfig(steps, { resignationDate: row.terminationDate, lastWorkingDate: row.lastWorkingDate || row.terminationDate, approvalDate: now }, null); await db.$executeRawUnsafe(`UPDATE "Termination" SET "exitChecklist"=$1::jsonb,"clearanceStatus"='pending',"updatedAt"=NOW() WHERE "id"=$2 AND "exitChecklist" IS NULL`, JSON.stringify(seeded), id); } catch {} try { await db.auditLog.create({ data:{ userId, action:'APPROVE_TERMINATION_REQUEST', module:'employees', details:`Approved termination ${id}; status ${nextStatus}${comments ? ` — ${comments}` : ''}` } }); } catch {} /* BUG_487 — structured audit with old/new status */ try { await writeAuditLog(db, { userId, action: 'termination_approved', module: 'employees', details: JSON.stringify({ terminationId: id, employeeId: row.employeeId, effective, exitChecklistSeeded: true, comments }), targetEmployeeId: row.employeeId, oldValue: String(row.status || 'pending'), newValue: nextStatus, reason: comments, approvalStatus: nextStatus }); } catch {} await notifyDecision('Termination Request Approved', `Termination request ${id} was approved effective ${new Date(row.terminationDate).toLocaleDateString()}.`, 'warning'); return NextResponse.json({ success:true, status:nextStatus, effective }, { headers });
}
