/* eslint-disable @typescript-eslint/no-explicit-any -- tenant-DB raw SQL + Prisma-with-schema-drift payloads are consumed as any (same pattern as src/lib/approvalEngine.ts and the other employees lifecycle routes) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { getEmpModuleRules, empDenyReason, nextEmployeeCode } from '@/lib/employee-module-rules';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { resolveTierApprovers, APPROVER_TYPE_LABELS, type WorkflowTier } from '@/lib/approverResolve';
import { loadActiveWorkflowTiers } from '@/lib/approvalScopes';
import { buildBrandedEmailForTenant } from '@/lib/tenant-branding';
import { sendEmail } from '@/lib/email';
import {
  startApprovalRequest, decideApprovalStep, getRequestByRef, getActiveWorkflow, listRequestHistory,
  type ApprovalRequestInfo,
} from '@/lib/approvalEngine';
import { ensureLetterSchema } from '@/lib/hr-letters';
import { renderTemplate, wrapWithLetterhead, type LetterheadLike } from '@/lib/hr-letters-catalog';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

async function ensureTransferSchema(db: any) {
  const statements = [
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "decisionDate" TIMESTAMP(3)`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "approverId" TEXT`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "notificationHistory" JSONB`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "approvalHistory" JSONB`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "currentApprovalLevel" INTEGER NOT NULL DEFAULT 0`,
    // Promotion with transfer — full promotion payload (grade, CTC, reason,
    // letter/notification flags) stored on the request row.
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "promotionDetails" JSONB`,
    // BUG_513 — snapshot of the configured approval chain on the row
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "approvalTiers" JSONB`,
    // BUG_522 — the engine request (REQ-xxx) this transfer is routed through.
    // Null on legacy rows (created before the approval engine) and on the
    // no-workflow direct-apply path.
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`,
    // BUG_519 — transfer letter produced on final approval (Letter row id +
    // rendered HTML copy so the row is self-contained).
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "letterId" TEXT`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "letterHtml" TEXT`,
    // BUG_516 — the new cost centre picked on the form (applied on approval).
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "costCenter" TEXT`,
    `CREATE INDEX IF NOT EXISTS "Transfer_employee_pending_idx" ON "Transfer"("employeeId", "status")`,
  ];
  for (const sql of statements) { try { await db.$executeRawUnsafe(sql); } catch { /* older databases are upgraded lazily */ } }
}

/* BUG_513 — tolerate JSONB cells that arrive as strings (raw driver variance);
   returns the parsed array or null (mirrors the termination route's pj). */
const pjT = (v: unknown): unknown[] | null => {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string') return null;
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : null; } catch { return null; }
};

async function notifyTransfer(db: any, tenantId: string, userId: string | null, email: string | null, title: string, message: string, link = '/employees/transfer') {
  const withTimeout = <T>(promise: Promise<T>, fallback: T) => Promise.race([
    promise,
    new Promise<T>(resolve => setTimeout(() => resolve(fallback), 2500)),
  ]);
  const inApp = userId ? await withTimeout(createNotification({ tenantId, userId, title, message, type: 'info', category: 'workflow', link }).catch(() => null), null) : null;
  // Task 161: use sendNotificationEmail so isEmailSent is updated on success
  let emailSent = false;
  if (email && inApp?.id) {
    emailSent = await withTimeout((async () => {
      try {
        const html = await buildBrandedEmailForTenant(tenantId, { title, bodyText: message });
        return await sendNotificationEmail(db, tenantId, inApp, email, title, html);
      } catch { return false; }
    })().catch(() => false), false);
  }
  return { userId, email, inApp: !!inApp, emailSent };
}

/* ─── BUG_519 — audit + notification helpers ─────────────────────────── */

/** Every mutation writes an auditLog row whose details are READABLE TEXT
 *  (names only — no raw ids) per the bug sheet. */
async function addAudit(db: any, userId: string | null, action: string, details: string) {
  try {
    await db.auditLog.create({ data: { userId: userId || null, action, module: 'employees', details } });
  } catch { /* non-critical */ }
}

/** In-app notification rows for the transfer lifecycle (BUG_519).
 *  NOTE: Notification.tenantId is REQUIRED by the schema — the task sheet's
 *  snippet omitted it, but without it Prisma rejects the create. */
async function transferInAppNotify(db: any, tenantId: string, userId: string | null, title: string, message: string, link = '/employees/transfer') {
  if (!userId) return null;
  try {
    return await db.notification.create({
      data: { tenantId, userId, title, message, type: 'transfer', category: 'transfer', link, isRead: false, isEmailSent: false },
    });
  } catch { return null; }
}

/** Email via sendEmail — status recorded, failures never thrown (BUG_518/519). */
async function transferEmail(tenantId: string, to: string | null | undefined, subject: string, bodyText: string): Promise<{ sent: boolean; error?: string }> {
  if (!to) return { sent: false, error: 'No email address on record' };
  try {
    const html = await buildBrandedEmailForTenant(tenantId, { title: subject, bodyText });
    const res = await sendEmail({ to, subject, html });
    return res.success ? { sent: true } : { sent: false, error: res.error || 'Email provider reported failure' };
  } catch (e) {
    return { sent: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/* ─── Name resolution (readable audit text / letter merge data) ──────── */

interface NameMaps {
  dept: Map<string, string>;
  desig: Map<string, string>;
  branch: Map<string, string>;
  emp: Map<string, string>; // employee id → "First Last"
  empEmail: Map<string, string>;
  empUserId: Map<string, string>;
}

const empName = (r: { firstName?: string | null; lastName?: string | null }) =>
  `${String(r.firstName || '').trim()} ${String(r.lastName || '').trim()}`.trim();

async function idNameMaps(
  db: any,
  lists: { departments?: Array<string | null>; designations?: Array<string | null>; branches?: Array<string | null>; employees?: Array<string | null> },
): Promise<NameMaps> {
  const uniq = (a?: Array<string | null>) => Array.from(new Set((a || []).filter((x): x is string => typeof x === 'string' && x.length > 0)));
  const out: NameMaps = { dept: new Map(), desig: new Map(), branch: new Map(), emp: new Map(), empEmail: new Map(), empUserId: new Map() };
  try {
    const deptIds = uniq(lists.departments);
    if (deptIds.length) {
      const rows = await db.$queryRawUnsafe(`SELECT "id","name" FROM "Department" WHERE "id" = ANY($1::text[])`, deptIds) as Array<{ id: string; name: string }>;
      rows.forEach(r => out.dept.set(r.id, r.name));
    }
    const desigIds = uniq(lists.designations);
    if (desigIds.length) {
      const rows = await db.$queryRawUnsafe(`SELECT "id","title" AS "name" FROM "Designation" WHERE "id" = ANY($1::text[])`, desigIds) as Array<{ id: string; name: string }>;
      rows.forEach(r => out.desig.set(r.id, r.name));
    }
    const branchIds = uniq(lists.branches);
    if (branchIds.length) {
      const rows = await db.$queryRawUnsafe(`SELECT "id","name" FROM "Branch" WHERE "id" = ANY($1::text[])`, branchIds) as Array<{ id: string; name: string }>;
      rows.forEach(r => out.branch.set(r.id, r.name));
    }
    const empIds = uniq(lists.employees);
    if (empIds.length) {
      const rows = await db.$queryRawUnsafe(
        `SELECT "id","firstName","lastName","email","userId" FROM "Employee" WHERE "id" = ANY($1::text[])`, empIds,
      ) as Array<{ id: string; firstName: string; lastName: string; email: string | null; userId: string | null }>;
      rows.forEach(r => { out.emp.set(r.id, empName(r)); if (r.email) out.empEmail.set(r.id, r.email); if (r.userId) out.empUserId.set(r.id, r.userId); });
    }
  } catch { /* best-effort — audit text falls back to '—' */ }
  return out;
}

const nm = (m: Map<string, string>, id: string | null | undefined) => (id && m.get(id)) || '—';

/* ─── Policy lookups (BUG_519/BUG_520) ───────────────────────────────── */

/** The name of the policy an id points at. Employee.leavePolicyId /
 *  attendancePolicyId may reference a Policy row (the documented storage —
 *  see /api/employees/[id]/policies) or, for policy cards created in Leave
 *  Setup, a LeavePolicyRule row; both are tried. */
async function policyTitleFor(db: any, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  try {
    const p = await db.$queryRawUnsafe(`SELECT "title" FROM "Policy" WHERE "id" = $1 LIMIT 1`, id) as Array<{ title: string }>;
    if (p?.[0]?.title) return String(p[0].title);
  } catch { /* try the rule table */ }
  try {
    const r = await db.$queryRawUnsafe(`SELECT "name" FROM "LeavePolicyRule" WHERE "id" = $1 LIMIT 1`, id) as Array<{ name: string }>;
    if (r?.[0]?.name) return String(r[0].name);
  } catch { /* not a policy id */ }
  return null;
}

/* ─── Engine view helpers (BUG_522) ──────────────────────────────────── */

export interface ApprovalStepView {
  levelNo: number;
  approverLabel: string;
  status: string;
  comments: string | null;
  decidedAt: string | null;
  viaProxy: boolean;
}

export interface ApprovalView {
  requestNo: string;
  status: string;
  currentLevel: number;
  totalLevels: number;
  steps: ApprovalStepView[];
}

function approvalView(req: ApprovalRequestInfo | null): ApprovalView | null {
  if (!req) return null;
  return {
    requestNo: req.requestNo,
    status: req.status,
    currentLevel: req.currentLevel,
    totalLevels: req.totalLevels,
    steps: req.steps.map(s => ({
      levelNo: s.levelNo, approverLabel: s.approverLabel, status: s.status,
      comments: s.comments, decidedAt: s.decidedAt, viaProxy: s.viaProxy,
    })),
  };
}

/** The status text the UI shows for a transfer row. Engine truth wins for
 *  rows routed through the workflow; legacy rows keep their own status. */
function transferStatusLabel(row: Record<string, unknown>, req: ApprovalRequestInfo | null): string {
  if (req) {
    if (req.status === 'in_progress') return `Pending approval — level ${req.currentLevel}/${req.totalLevels} (${req.requestNo})`;
    return req.status.charAt(0).toUpperCase() + req.status.slice(1);
  }
  const s = String(row.status || 'pending');
  if (s === 'pending') {
    const lvl = Number(row.currentApprovalLevel || 0);
    return lvl > 0 ? `Pending approval — level ${lvl + 1}` : 'Pending approval';
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ─── BUG_516 — shared validation ────────────────────────────────────── */

/** yyyy-mm-dd of "today" in the server timezone. */
function todayStr(): string {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

function validateEffectiveDate(transferDate: unknown): string | null {
  const s = String(transferDate || '').slice(0, 10);
  if (!s) return 'Effective date is required.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(`${s}T00:00:00`).getTime())) return 'Effective date is invalid.';
  if (s < todayStr()) return 'Effective date must be today or a future date.';
  return null;
}

/* ─── BUG_519 side effects — shared by the direct-apply fallback and the
       engine's final-approval path ─────────────────────────────────────── */

interface FinalizeCtx {
  tenantId: string;
  actorId: string;
  actorRole: string;
  transferId: string;
  requestNo?: string | null;
  /** the Transfer row (t.* with the employee join columns) */
  transfer: Record<string, any>;
  options: { generateLetter: boolean; notifyOldNewManager: boolean; applyPolicies: boolean; moveReportees: boolean };
  reporteePlan: Array<{ reporteeId: string; reporteeName?: string; newManagerId: string | null; newManagerName?: string }>;
  reporteeOptions: { movePendingApprovals: boolean; notifyReportees: boolean };
  policies: { leavePolicyId?: string | null; attendancePolicyId?: string | null; balanceOnTransfer?: string; attendanceCutOff?: string; pendingLeaveHandling?: string };
}

/** Update the Employee record with the new assignment. Prisma first, raw SQL
 *  fallback (Task 160 pattern — tenant DBs have schema drift). */
async function applyTransferAssignment(db: any, ctx: FinalizeCtx): Promise<boolean> {
  const t = ctx.transfer;
  const data: Record<string, unknown> = {};
  if (t.toDepartmentId) data.departmentId = t.toDepartmentId;
  if (t.toDesignationId) data.designationId = t.toDesignationId;
  if (t.toBranchId) data.branchId = t.toBranchId;
  if (t.reportingManagerId) data.reportingManagerId = t.reportingManagerId;
  if (t.costCenter) data.costCenter = String(t.costCenter);
  try {
    if (Object.keys(data).length > 0) {
      await db.employee.update({ where: { id: t.employeeId }, data });
    }
    return true;
  } catch (prismaErr) {
    console.warn('[Transfer finalize] Prisma employee.update failed, RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
    try {
      const sets: string[] = [];
      const params: unknown[] = [];
      let p = 1;
      for (const [col, val] of [['departmentId', data.departmentId], ['designationId', data.designationId], ['branchId', data.branchId], ['reportingManagerId', data.reportingManagerId], ['costCenter', data.costCenter]] as Array<[string, unknown]>) {
        if (val === null || val === undefined) continue;
        sets.push(`"${col}" = $${p++}`);
        params.push(val);
      }
      if (sets.length) {
        params.push(t.employeeId);
        await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE "id" = $${p}`, ...params);
      }
      return true;
    } catch (rawErr) {
      console.error('[Transfer finalize] employee update failed (both paths):', rawErr);
      return false;
    }
  }
}

/** BUG_518 — move reportees to their chosen new managers + re-route their
 *  pending approvals. Returns readable "name → new manager" lines for audit. */
async function moveReporteesNow(db: any, ctx: FinalizeCtx): Promise<string[]> {
  const lines: string[] = [];
  const plan = (ctx.reporteePlan || []).filter(r => r && r.reporteeId && r.newManagerId);
  if (!plan.length) return lines;

  const maps = await idNameMaps(db, { employees: [...plan.map(r => r.reporteeId), ...plan.map(r => r.newManagerId)] });
  // The transferring employee's userId — their pending approvals are the ones
  // that must move when a reportee changes manager (BUG_518).
  const selfRows = await db.$queryRawUnsafe(`SELECT "userId" FROM "Employee" WHERE "id" = $1 LIMIT 1`, ctx.transfer.employeeId) as Array<{ userId: string | null }>;
  const oldApproverUserId = selfRows?.[0]?.userId || null;

  for (const r of plan) {
    try {
      await db.employee.update({ where: { id: r.reporteeId }, data: { reportingManagerId: r.newManagerId } });
      const line = `${nm(maps.emp, r.reporteeId)} now reports to ${nm(maps.emp, r.newManagerId)}`;
      lines.push(line);
      await addAudit(db, ctx.actorId, 'TRANSFER_REPORTEE_REASSIGNED', line + (ctx.requestNo ? ` (${ctx.requestNo})` : ''));
    } catch {
      try {
        await db.$executeRawUnsafe(`UPDATE "Employee" SET "reportingManagerId" = $1, "updatedAt" = NOW() WHERE "id" = $2`, r.newManagerId, r.reporteeId);
        lines.push(`${nm(maps.emp, r.reporteeId)} now reports to ${nm(maps.emp, r.newManagerId)}`);
      } catch (e2) {
        console.error('[Transfer finalize] reportee move failed:', e2);
      }
    }
    // Transfer pending approvals of reportees (BUG_518 option)
    if (ctx.reporteeOptions.movePendingApprovals) {
      const newMgrUserId = maps.empUserId.get(String(r.newManagerId)) || null;
      if (oldApproverUserId && newMgrUserId && oldApproverUserId !== newMgrUserId) {
        try {
          const res = await db.$executeRawUnsafe(
            `UPDATE "LeaveRequest" SET "currentApproverId" = $1, "updatedAt" = NOW()
             WHERE "employeeId" = $2 AND "status" = 'pending' AND "currentApproverId" = $3`,
            newMgrUserId, r.reporteeId, oldApproverUserId,
          );
          if (res && Number(res) > 0) lines.push(`${Number(res)} pending approval(s) of ${nm(maps.emp, r.reporteeId)} re-routed to ${nm(maps.emp, r.newManagerId)}`);
        } catch { /* pending approvals stay with the old approver */ }
      }
    }
  }
  return lines;
}

/** BUG_519 — assign the chosen leave/attendance policies to the employee the
 *  way the app already stores them (Employee.leavePolicyId/attendancePolicyId
 *  — see /api/employees/[id]/policies). */
async function assignPoliciesNow(db: any, ctx: FinalizeCtx): Promise<{ leave: string | null; attendance: string | null }> {
  const empId = ctx.transfer.employeeId;
  const leaveId = ctx.policies.leavePolicyId || null;
  const attId = ctx.policies.attendancePolicyId || null;
  if (!leaveId && !attId) return { leave: null, attendance: null };
  try {
    await db.employee.update({ where: { id: empId }, data: { ...(leaveId ? { leavePolicyId: leaveId } : {}), ...(attId ? { attendancePolicyId: attId } : {}) } });
  } catch {
    try {
      const sets: string[] = [];
      const params: unknown[] = [];
      let p = 1;
      if (leaveId) { sets.push(`"leavePolicyId" = $${p++}`); params.push(leaveId); }
      if (attId) { sets.push(`"attendancePolicyId" = $${p++}`); params.push(attId); }
      if (sets.length) {
        params.push(empId);
        await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE "id" = $${p}`, ...params);
      }
    } catch (e) {
      console.error('[Transfer finalize] policy assignment failed:', e);
      return { leave: null, attendance: null };
    }
  }
  const [leaveName, attName] = await Promise.all([policyTitleFor(db, leaveId), policyTitleFor(db, attId)]);
  return { leave: leaveName, attendance: attName };
}

/** BUG_519 — build the transfer letter HTML with the shared letter engine
 *  (renderTemplate + wrapWithLetterhead) and persist a Letter row
 *  (sourceModule 'employees', sourceId = transferId) — the same pipeline as
 *  POST /api/hr-letters/letters. Returns the letter id + html. */
async function generateTransferLetterDoc(db: any, ctx: FinalizeCtx, letterData: Record<string, string>): Promise<{ id: string | null; html: string | null; title: string | null }> {
  try {
    await ensureLetterSchema(db);
    // company + letterhead for the letterhead wrap
    const empRows = await db.$queryRawUnsafe(`SELECT "companyId" FROM "Employee" WHERE "id" = $1 LIMIT 1`, ctx.transfer.employeeId) as Array<{ companyId: string | null }>;
    const companyId = empRows?.[0]?.companyId || null;
    let lh: Record<string, any> | null = null;
    let companyName = '';
    if (companyId) {
      try {
        const lhRows = await db.$queryRawUnsafe(`SELECT * FROM "CompanyLetterhead" WHERE "companyId" = $1 AND "isActive" = true ORDER BY "updatedAt" DESC LIMIT 1`, companyId) as Array<Record<string, any>>;
        lh = lhRows?.[0] || null;
        const cRows = await db.$queryRawUnsafe(`SELECT "name" FROM "Company" WHERE "id" = $1 LIMIT 1`, companyId) as Array<{ name: string }>;
        companyName = cRows?.[0]?.name || '';
      } catch { /* letterhead is optional */ }
    }
    const data: Record<string, unknown> = { ...letterData, companyName: lh?.companyName || companyName || 'the Company', date: new Date().toISOString().slice(0, 10) };
    const body = [
      `<p>Dear {{employeeName}},</p>`,
      `<p>You are hereby transferred from {{currentBranch}} to <strong>{{newBranch}}</strong> in the capacity of <strong>{{newDesignation}}</strong> (from your current role of {{currentDesignation}}), effective {{effectiveDate}}.</p>`,
      `<p>Your department changes from {{currentDepartment}} to <strong>{{newDepartment}}</strong> and you will report to <strong>{{newReportingManager}}</strong> from the effective date.</p>`,
      `<p>All other terms and conditions of your employment remain unchanged. Please report to the new location on or before the effective date.</p>`,
      `<p>Sincerely,</p><p><strong>{{signatoryName}}</strong><br/>{{signatoryTitle}}</p>`,
    ].join('');
    const merged: Record<string, unknown> = { ...data, signatoryName: lh?.signatureName || '', signatoryTitle: lh?.signatureTitle || '' };
    const rendered = renderTemplate(body, merged);
    const content = wrapWithLetterhead(rendered, lh as LetterheadLike, String(merged.companyName || ''));
    const title = `Transfer Letter — ${letterData.employeeName || 'Employee'}`;
    const id = `ltr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "Letter" ("id","companyId","templateId","type","title","content","employeeId","recipientName","recipientEmail","sourceModule","sourceId","dataSnapshot","status","generatedById")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'generated',$13)`,
      id, companyId || null, null, 'transfer_letter', title, content, ctx.transfer.employeeId,
      letterData.employeeName || null, letterData.employeeEmail || null, 'employees', ctx.transferId,
      JSON.stringify(data), ctx.actorId,
    );
    await db.$executeRawUnsafe(`UPDATE "Transfer" SET "letterId" = $1, "letterHtml" = $2, "updatedAt" = NOW() WHERE "id" = $3`, id, content, ctx.transferId);
    return { id, html: content, title };
  } catch (e) {
    console.error('[Transfer finalize] letter generation failed (non-fatal):', e);
    return { id: null, html: null, title: null };
  }
}

/** BUG_519 — notify employee + old manager + new manager (+ reportees) about
 *  the approved transfer. In-app via Notification rows (type/category
 *  'transfer'), email via sendEmail with the status recorded. */
async function sendFinalNotifications(db: any, ctx: FinalizeCtx, who: {
  employeeUserId: string | null; employeeEmail: string | null; employeeName: string;
  oldManagerUserId: string | null; oldManagerEmail: string | null; oldManagerName: string;
  newManagerUserId: string | null; newManagerEmail: string | null; newManagerName: string;
  effectiveDate: string; summary: string;
}, letterTitle: string | null): Promise<Array<Record<string, unknown>>> {
  const recorded: Array<Record<string, unknown>> = [];
  const eff = who.effectiveDate;

  // 1. Employee
  if (who.employeeUserId || who.employeeEmail) {
    const title = 'Transfer Approved';
    const message = `Your transfer has been approved${ctx.requestNo ? ` (${ctx.requestNo})` : ''}. Effective ${eff}: ${who.summary}.${letterTitle ? ` Your transfer letter "${letterTitle}" is available in the transfer module.` : ''}`;
    const inApp = await transferInAppNotify(db, ctx.tenantId, who.employeeUserId, title, message);
    const mail = await transferEmail(ctx.tenantId, who.employeeEmail, title, message);
    recorded.push({ to: 'employee', userId: who.employeeUserId, email: who.employeeEmail, inApp: !!inApp, emailSent: mail.sent, emailError: mail.error || null });
  }

  // 2. Old manager
  if (ctx.options.notifyOldNewManager && (who.oldManagerUserId || who.oldManagerEmail)) {
    const title = 'Reportee Transferred';
    const message = `${who.employeeName} has been transferred effective ${eff} and will now report to ${who.newManagerName}. ${who.summary}.`;
    const inApp = await transferInAppNotify(db, ctx.tenantId, who.oldManagerUserId, title, message);
    const mail = await transferEmail(ctx.tenantId, who.oldManagerEmail, title, message);
    recorded.push({ to: 'old-manager', userId: who.oldManagerUserId, email: who.oldManagerEmail, inApp: !!inApp, emailSent: mail.sent, emailError: mail.error || null });
  }

  // 3. New manager
  if (ctx.options.notifyOldNewManager && (who.newManagerUserId || who.newManagerEmail)) {
    const title = 'New Reportee Assigned';
    const message = `${who.employeeName} now reports to you effective ${eff}. ${who.summary}.`;
    const inApp = await transferInAppNotify(db, ctx.tenantId, who.newManagerUserId, title, message);
    const mail = await transferEmail(ctx.tenantId, who.newManagerEmail, title, message);
    recorded.push({ to: 'new-manager', userId: who.newManagerUserId, email: who.newManagerEmail, inApp: !!inApp, emailSent: mail.sent, emailError: mail.error || null });
  }

  // 4. Reportees — BUG_518 "Notify reportees by email"
  if (ctx.reporteeOptions.notifyReportees) {
    const plan = ctx.reporteePlan || [];
    for (const r of plan) {
      const email = r.reporteeId ? (await db.employee.findUnique({ where: { id: r.reporteeId }, select: { email: true } }).catch(() => null))?.email || null : null;
      const userId = r.reporteeId ? (await db.employee.findUnique({ where: { id: r.reporteeId }, select: { userId: true } }).catch(() => null))?.userId || null : null;
      const title = 'Reporting Manager Updated';
      const message = r.newManagerId
        ? `Your reporting manager has been updated effective ${eff}. ${who.summary}.`
        : `You continue to report to ${who.employeeName}, who has been transferred effective ${eff}.`;
      const inApp = await transferInAppNotify(db, ctx.tenantId, userId, title, message);
      const mail = await transferEmail(ctx.tenantId, email, title, message);
      recorded.push({ to: 'reportee', reporteeId: r.reporteeId, email, inApp: !!inApp, emailSent: mail.sent, emailError: mail.error || null });
    }
  }
  return recorded;
}

/** Full finalize: apply assignment, move reportees, assign policies, generate
 *  the letter, notify everyone, sync the Transfer row and write an audit row
 *  for EVERY action. Used by the engine's final-approval path and the
 *  no-workflow direct-apply fallback. */
async function finalizeTransfer(db: any, ctx: FinalizeCtx): Promise<{ employeeUpdateOk: boolean; letterId: string | null; notifications: Array<Record<string, unknown>> }> {
  const t = ctx.transfer;
  // Pre-update names (old manager BEFORE the employee record changes)
  const emp = await db.employee.findUnique({
    where: { id: t.employeeId },
    select: { id: true, firstName: true, lastName: true, email: true, userId: true, companyId: true, reportingManagerId: true, costCenter: true, employeeId: true },
  }).catch(() => null);
  const employeeName = emp ? empName(emp) : `${String(t.firstName || '')} ${String(t.lastName || '')}`.trim() || 'the employee';
  const employeeCode = emp?.employeeId || t.employeeCode || '';
  const oldManagerId = emp?.reportingManagerId || null;
  const maps = await idNameMaps(db, {
    departments: [t.fromDepartmentId, t.toDepartmentId],
    designations: [t.fromDesignationId, t.toDesignationId],
    branches: [t.fromBranchId, t.toBranchId],
    employees: [t.employeeId, oldManagerId, t.reportingManagerId, ...(ctx.reporteePlan || []).map(r => r.reporteeId), ...(ctx.reporteePlan || []).map(r => r.newManagerId)],
  });

  const changes: string[] = [];
  if (t.toDepartmentId && String(t.toDepartmentId) !== String(t.fromDepartmentId || '')) changes.push(`Department ${nm(maps.dept, t.fromDepartmentId)} to ${nm(maps.dept, t.toDepartmentId)}`);
  if (t.toDesignationId && String(t.toDesignationId) !== String(t.fromDesignationId || '')) changes.push(`Designation ${nm(maps.desig, t.fromDesignationId)} to ${nm(maps.desig, t.toDesignationId)}`);
  if (t.toBranchId && String(t.toBranchId) !== String(t.fromBranchId || '')) changes.push(`Branch ${nm(maps.branch, t.fromBranchId)} to ${nm(maps.branch, t.toBranchId)}`);
  if (t.reportingManagerId && String(t.reportingManagerId) !== String(oldManagerId || '')) changes.push(`Reporting Manager ${nm(maps.emp, oldManagerId)} to ${nm(maps.emp, t.reportingManagerId)}`);
  if (t.costCenter && String(t.costCenter) !== String(emp?.costCenter || '')) changes.push(`Cost Centre to ${t.costCenter}`);
  const summary = changes.length ? changes.join('; ') : 'Assignment updated';
  const effDate = t.transferDate ? new Date(t.transferDate).toISOString().slice(0, 10) : todayStr();
  const reqTag = ctx.requestNo ? ` (request ${ctx.requestNo})` : '';

  // 1. Employee record update
  const employeeUpdateOk = await applyTransferAssignment(db, ctx);
  await addAudit(db, ctx.actorId, 'TRANSFER_APPLIED',
    `Transfer applied for ${employeeName}${employeeCode ? ` (${employeeCode})` : ''}: ${summary}. Effective ${effDate}.${employeeUpdateOk ? '' : ' WARNING: the employee record could not be updated.'}${reqTag}`);

  // 2. Employee code regeneration on department change (existing Employee Code setting)
  if (employeeUpdateOk && t.toDepartmentId && String(t.toDepartmentId) !== String(t.fromDepartmentId || '')) {
    try {
      const rules = await getEmpModuleRules(db, ctx.tenantId || 'shared');
      if (rules.employeeCode.regenerateOnTransfer) {
        const dep = await db.department.findUnique({ where: { id: t.toDepartmentId }, select: { code: true, name: true } }).catch(() => null);
        const deptCode = dep?.code || (dep?.name ? String(dep.name).slice(0, 3).toUpperCase() : null);
        const gen = await nextEmployeeCode(db, ctx.tenantId || 'shared', { employmentType: null, departmentCode: deptCode, manualId: null });
        if (gen?.code) {
          await db.employee.update({ where: { id: t.employeeId }, data: { employeeId: gen.code } }).catch(() => null);
          await db.$executeRawUnsafe(`UPDATE "EmployeeCompanyMapping" SET "employeeCode"=$1 WHERE "employeeId"=$2 AND "isPrimary"=true`, gen.code, t.employeeId).catch(() => null);
          await addAudit(db, ctx.actorId, 'TRANSFER_EMPLOYEE_CODE_REGENERATED', `Employee code of ${employeeName} re-issued as ${gen.code} (series ${gen.seriesName}) after department change.`);
        }
      }
    } catch (e) {
      console.warn('[Transfer finalize] code regeneration skipped:', e);
    }
  }

  // 3. Move reportees (BUG_518)
  if (ctx.options.moveReportees && ctx.reporteePlan?.length) {
    const moved = await moveReporteesNow(db, ctx);
    if (moved.length) await addAudit(db, ctx.actorId, 'TRANSFER_REPORTEES_MOVED', `Reportees of ${employeeName} re-assigned: ${moved.join('; ')}.${reqTag}`);
  }

  // 4. Leave & attendance policy assignment (BUG_519)
  if (ctx.options.applyPolicies) {
    const assigned = await assignPoliciesNow(db, ctx);
    if (assigned.leave || assigned.attendance) {
      await addAudit(db, ctx.actorId, 'TRANSFER_POLICIES_ASSIGNED',
        `Policies mapped for ${employeeName} after transfer — Leave: ${assigned.leave || 'unchanged'}, Attendance: ${assigned.attendance || 'unchanged'}. Balance handling: ${ctx.policies.balanceOnTransfer || 'carry forward (pro-rated)'}; attendance cut-off: ${ctx.policies.attendanceCutOff || 'effective date'}.${reqTag}`);
    }
    // Pending leave requests of the transferring employee: re-route or cancel
    const handling = String(ctx.policies.pendingLeaveHandling || '');
    const oldMgrUserId = maps.empUserId.get(String(oldManagerId)) || null;
    const newMgrUserId = maps.empUserId.get(String(t.reportingManagerId || '')) || null;
    if (handling === 'Re-route to new approver' && oldMgrUserId && newMgrUserId && oldMgrUserId !== newMgrUserId) {
      try {
        await db.$executeRawUnsafe(
          `UPDATE "LeaveRequest" SET "currentApproverId" = $1, "updatedAt" = NOW() WHERE "employeeId" = $2 AND "status" = 'pending' AND "currentApproverId" = $3`,
          newMgrUserId, t.employeeId, oldMgrUserId,
        );
        await addAudit(db, ctx.actorId, 'TRANSFER_PENDING_LEAVE_REROUTED', `Pending leave requests of ${employeeName} re-routed to the new reporting manager.`);
      } catch { /* best-effort */ }
    } else if (handling === 'Auto-cancel') {
      try {
        await db.$executeRawUnsafe(
          `UPDATE "LeaveRequest" SET "status" = 'cancelled', "cancellationReason" = $1, "updatedAt" = NOW() WHERE "employeeId" = $2 AND "status" = 'pending'`,
          'Cancelled automatically — employee transferred', t.employeeId,
        );
        await addAudit(db, ctx.actorId, 'TRANSFER_PENDING_LEAVE_CANCELLED', `Pending leave requests of ${employeeName} cancelled on transfer.`);
      } catch { /* best-effort */ }
    }
  }

  // 5. Transfer letter (BUG_519)
  let letterId: string | null = null;
  let letterTitle: string | null = null;
  if (ctx.options.generateLetter) {
    const letter = await generateTransferLetterDoc(db, ctx, {
      employeeName, employeeEmail: emp?.email || '', employeeCode,
      currentDesignation: nm(maps.desig, t.fromDesignationId),
      newDesignation: nm(maps.desig, t.toDesignationId),
      currentDepartment: nm(maps.dept, t.fromDepartmentId),
      newDepartment: nm(maps.dept, t.toDepartmentId),
      currentBranch: nm(maps.branch, t.fromBranchId),
      newBranch: nm(maps.branch, t.toBranchId),
      newReportingManager: nm(maps.emp, t.reportingManagerId),
      effectiveDate: effDate,
    });
    letterId = letter.id;
    letterTitle = letter.title;
    if (letter.id) await addAudit(db, ctx.actorId, 'TRANSFER_LETTER_GENERATED', `Transfer letter "${letter.title}" generated for ${employeeName}.`);
    else await addAudit(db, ctx.actorId, 'TRANSFER_LETTER_FAILED', `Transfer letter for ${employeeName} could not be generated (logged server-side).`);
  }

  // 6. Notifications — employee + old manager + new manager (+ reportees)
  const oldMgrEmail = maps.empEmail.get(String(oldManagerId)) || null;
  const newMgrEmail = maps.empEmail.get(String(t.reportingManagerId || '')) || null;
  const notifications = await sendFinalNotifications(db, ctx, {
    employeeUserId: emp?.userId || t.employeeUserId || null,
    employeeEmail: emp?.email || t.email || null,
    employeeName,
    oldManagerUserId: maps.empUserId.get(String(oldManagerId)) || null,
    oldManagerEmail: oldMgrEmail,
    oldManagerName: nm(maps.emp, oldManagerId),
    newManagerUserId: maps.empUserId.get(String(t.reportingManagerId || '')) || null,
    newManagerEmail: newMgrEmail,
    newManagerName: nm(maps.emp, t.reportingManagerId),
    effectiveDate: effDate,
    summary,
  }, letterTitle);
  await addAudit(db, ctx.actorId, 'TRANSFER_NOTIFICATIONS_SENT',
    `Notifications for ${employeeName}'s transfer: ${notifications.map(n => `${String(n.to)}${n.emailSent ? ' emailed' : n.emailError ? ` email failed (${String(n.emailError)})` : ' in-app only'}`).join('; ')}.${reqTag}`);
  try {
    await db.$executeRawUnsafe(`UPDATE "Transfer" SET "notificationHistory" = $1::jsonb, "updatedAt" = NOW() WHERE "id" = $2`, JSON.stringify(notifications), ctx.transferId);
  } catch { /* non-critical */ }

  // 7. Transfer row → approved
  const decisionDate = new Date();
  const history = (pjT(t.approvalHistory) || []) as Array<Record<string, unknown>>;
  history.push({ action: 'approve', actorId: ctx.actorId, role: ctx.actorRole, level: 'final', requestNo: ctx.requestNo || null, decisionDate: decisionDate.toISOString(), note: 'Transfer approved — side effects applied' });
  try {
    await db.$executeRawUnsafe(
      `UPDATE "Transfer" SET "status"='approved', "approvedById"=$1, "approverId"=$1, "approvedAt"=$2, "decisionDate"=$2, "currentApprovalLevel" = GREATEST("currentApprovalLevel", 1), "approvalHistory"=$3::jsonb, "updatedAt"=NOW() WHERE "id"=$4`,
      ctx.actorId, decisionDate, JSON.stringify(history), ctx.transferId,
    );
  } catch (e) {
    console.error('[Transfer finalize] Transfer row update failed:', e);
  }
  await addAudit(db, ctx.actorId, 'TRANSFER_APPROVED',
    `Transfer approved for ${employeeName}${employeeCode ? ` (${employeeCode})` : ''}: ${summary}. Effective ${effDate}.${letterId ? ' Transfer letter generated.' : ''}${reqTag}`);

  return { employeeUpdateOk, letterId, notifications };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/**
 * GET /api/employees/transfer
 *
 * Returns transfer request records stored in the `Transfer` table.
 *
 * Query params:
 *   ?employeeId=<id>   — filter transfers by employee; ALSO returns the
 *                        employee's real current assignment (names resolved
 *                        from ids), leave balance and direct reportees
 *                        (BUG_517/BUG_518)
 *   ?status=<status>   — filter by status (pending, approved, rejected, cancelled)
 *   ?page=<n>          — pagination (default 1)
 *   ?limit=<n>         — page size (default 20)
 *   ?workflow=1        — include the CONFIGURED transfer approval workflow
 *                        tiers for the Approval Flow panel (BUG_522)
 *   ?letterOf=<id>     — return the generated transfer letter for a row
 */
export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const employeeId = searchParams.get('employeeId');
    const status = searchParams.get('status');
    const wantWorkflow = searchParams.get('workflow') === '1';
    const letterOf = searchParams.get('letterOf');
    const tenantId = String((decoded as { tenantId?: string }).tenantId || '');

    /* ─── ?letterOf=<transferId> — the generated transfer letter ─── */
    if (letterOf) {
      let letter: { id: string | null; title: string; content: string } | null = null;
      try {
        const tRows = await db.$queryRawUnsafe(`SELECT "letterId", "letterHtml" FROM "Transfer" WHERE "id" = $1 LIMIT 1`, letterOf) as Array<{ letterId: string | null; letterHtml: string | null }>;
        const row = tRows?.[0];
        if (row?.letterId) {
          const lRows = await db.$queryRawUnsafe(`SELECT "id","title","content" FROM "Letter" WHERE "id" = $1 LIMIT 1`, row.letterId) as Array<{ id: string; title: string; content: string }>;
          if (lRows?.[0]) letter = { id: lRows[0].id, title: lRows[0].title, content: lRows[0].content };
        }
        if (!letter && row?.letterHtml) letter = { id: null, title: 'Transfer Letter', content: String(row.letterHtml) };
      } catch { /* no letter yet */ }
      return NextResponse.json({ letter }, { headers: corsHeaders() });
    }

    // ─── Inline schema-sync for Transfer table ───
    try {
      const syncStatements = [
        `CREATE TABLE IF NOT EXISTS "Transfer" ("id" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "fromDepartmentId" TEXT, "toDepartmentId" TEXT, "fromDesignationId" TEXT, "toDesignationId" TEXT, "fromBranchId" TEXT, "toBranchId" TEXT, "transferDate" TIMESTAMP(3), "transferType" TEXT, "reason" TEXT, "reportingManagerId" TEXT, "comments" TEXT, "status" TEXT NOT NULL DEFAULT 'pending', "submittedById" TEXT, "approvedById" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id"))`,
        `CREATE INDEX IF NOT EXISTS "Transfer_employeeId_idx" ON "Transfer"("employeeId")`,
        `CREATE INDEX IF NOT EXISTS "Transfer_status_idx" ON "Transfer"("status")`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "promotionDetails" JSONB`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "letterId" TEXT`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "letterHtml" TEXT`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "costCenter" TEXT`,
      ];
      for (const sql of syncStatements) {
        try { await db.$executeRawUnsafe(sql); } catch { /* already exists */ }
      }
    } catch { /* non-fatal */ }

    /* ─── ?employeeId=<id> — current assignment, reportees, policies ───
       (extras are merged into the list response below so callers that filter
       the list by employeeId still get their transfers back) */
    const responseExtras: Record<string, unknown> = {};

    if (employeeId) {
      try {
        const curRows = await db.$queryRawUnsafe(
          `SELECT e."id", e."employeeId", e."firstName", e."lastName", e."costCenter", e."departmentId", e."designationId", e."branchId", e."reportingManagerId", e."leavePolicyId", e."attendancePolicyId", e."companyId",
                  d."name" AS "departmentName", ds."title" AS "designationTitle", b."name" AS "branchName",
                  m."firstName" AS "mgrFirst", m."lastName" AS "mgrLast"
           FROM "Employee" e
           LEFT JOIN "Department" d ON d."id" = e."departmentId"
           LEFT JOIN "Designation" ds ON ds."id" = e."designationId"
           LEFT JOIN "Branch" b ON b."id" = e."branchId"
           LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId"
           WHERE e."id" = $1 LIMIT 1`, employeeId,
        ) as Array<Record<string, any>>;
        const cur = curRows?.[0] || null;

        // Leave balance — latest year present in LeaveBalance (BUG_517).
        let leaveBalanceLabel = 'Not recorded';
        try {
          const lb = await db.$queryRawUnsafe(
            `SELECT SUM("remaining")::float AS "rem" FROM "LeaveBalance" WHERE "employeeId" = $1 AND "year" = (SELECT MAX("year") FROM "LeaveBalance" WHERE "employeeId" = $1)`,
            employeeId,
          ) as Array<{ rem: number | null }>;
          if (lb?.[0]?.rem != null) leaveBalanceLabel = `${Number(lb[0].rem)} days`;
        } catch { /* stays 'Not recorded' */ }

        // Policy names — mapped on the employee record (BUG_520 current side).
        const [leavePolicyName, attendancePolicyName] = await Promise.all([
          policyTitleFor(db, cur?.leavePolicyId),
          policyTitleFor(db, cur?.attendancePolicyId),
        ]);

        // Policy masters for the after-transfer mapping (BUG_520) — the same
        // storage the employee-policies route uses (Policy category rows).
        let leaveMasters: Array<{ id: string; name: string; description: string | null }> = [];
        let attendanceMasters: Array<{ id: string; name: string; description: string | null }> = [];
        try {
          const lp = await db.policy.findMany({ where: { category: 'leave', status: 'active' }, select: { id: true, title: true, description: true, companyId: true }, orderBy: { title: 'asc' } });
          leaveMasters = (lp as Array<{ id: string; title: string; description: string | null; companyId: string | null }>).map(p => ({ id: p.id, name: p.title, description: p.description || null }));
          const ap = await db.policy.findMany({ where: { category: 'attendance', status: 'active' }, select: { id: true, title: true, description: true, companyId: true }, orderBy: { title: 'asc' } });
          attendanceMasters = (ap as Array<{ id: string; title: string; description: string | null; companyId: string | null }>).map(p => ({ id: p.id, name: p.title, description: p.description || null }));
        } catch { /* masters stay empty — the UI shows 'No policy configured' */ }
        const pick = (list: Array<{ id: string; name: string; description?: string | null; companyId?: string | null }>) =>
          list.find(p => p.companyId && cur?.companyId && String(p.companyId) === String(cur.companyId)) || list[0] || null;
        const sugLeave = pick(leaveMasters);
        const sugAtt = pick(attendanceMasters);

        responseExtras.current = {
          departmentId: cur?.departmentId || null,
          department: cur?.departmentName || '—',
          designationId: cur?.designationId || null,
          designation: cur?.designationTitle || '—',
          branchId: cur?.branchId || null,
          branch: cur?.branchName || '—',
          reportingManagerId: cur?.reportingManagerId || null,
          reportingManager: cur?.mgrFirst ? `${String(cur.mgrFirst).trim()} ${String(cur.mgrLast || '').trim()}`.trim() : '—',
          costCenter: cur?.costCenter || '',
          leaveBalanceLabel,
          leavePolicyName: leavePolicyName || 'Not recorded',
          attendancePolicyName: attendancePolicyName || 'Not recorded',
        };
        responseExtras.policies = {
          leave: leaveMasters.map(p => ({ id: p.id, name: p.name })),
          attendance: attendanceMasters.map(p => ({ id: p.id, name: p.name })),
          suggestedLeave: sugLeave ? { id: sugLeave.id, name: sugLeave.name } : null,
          suggestedAttendance: sugAtt ? { id: sugAtt.id, name: sugAtt.name } : null,
          leaveNotes: [sugLeave?.description || null, sugAtt?.description || null].filter(Boolean).map(s => String(s).slice(0, 240)),
        };
      } catch (e) {
        console.error('[Transfer GET] current-assignment load failed:', e);
      }

      // BUG_518 — actual direct reports of the selected employee
      try {
        const repRows = await db.$queryRawUnsafe(
          `SELECT r."id", r."firstName", r."lastName", r."employeeId" AS "code", ds."title" AS "designation"
           FROM "Employee" r
           LEFT JOIN "Designation" ds ON ds."id" = r."designationId"
           WHERE r."reportingManagerId" = $1 AND r."status" NOT IN ('terminated', 'resigned')
           ORDER BY r."firstName" ASC`, employeeId,
        ) as Array<Record<string, any>>;
        responseExtras.reportees = repRows.map(r => ({
          id: r.id,
          name: `${String(r.firstName || '').trim()} ${String(r.lastName || '').trim()}`.trim() || '—',
          code: r.code || '',
          designation: r.designation || '',
        }));
      } catch (e) {
        console.error('[Transfer GET] reportees query failed:', e);
        responseExtras.reportees = [];
      }
    }

    // BUG_522 — the CONFIGURED workflow for the Approval Flow panel
    if (wantWorkflow) {
      try {
          const wf = await getActiveWorkflow(db, tenantId, 'transfer');
          responseExtras.approvalFlow = wf
            ? {
                configured: true,
                tiers: wf.tiers.map((t: WorkflowTier) => ({
                  label: t.approverName || APPROVER_TYPE_LABELS[t.approverType] || t.approverType,
                  approverType: t.approverType,
                })),
                options: wf.options,
              }
            : { configured: false, tiers: [], options: null };
      } catch { responseExtras.approvalFlow = { configured: false, tiers: [], options: null }; }
    }

    /* ─── Recent transfers list (+ engine approval status, BUG_522) ─── */
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (employeeId) {
      params.push(employeeId);
      // Qualified with t. — the query joins Employee (which also has an
      // "employeeId" column) and Postgres raises 42702 "ambiguous" otherwise.
      conditions.push(`t."employeeId" = $${params.length}`);
    }
    if (status) {
      params.push(status);
      conditions.push(`t."status" = $${params.length}`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    let total = 0;
    try {
      const countRows = await db.$queryRawUnsafe(
        `SELECT COUNT(*)::int AS count FROM "Transfer" t ${whereClause}`,
        ...params,
      ) as any[];
      total = countRows?.[0]?.count || 0;
    } catch (err) {
      console.error('[Transfer GET] count failed:', err);
    }

    let rows: any[] = [];
    try {
      const offset = (page - 1) * limit;
      const queryParams = [...params, limit, offset];
      rows = await db.$queryRawUnsafe(
        `SELECT t.*,
           e."firstName" AS "employeeFirstName",
           e."lastName"  AS "employeeLastName",
           e."employeeId" AS "employeeCode",
           fd."name" AS "fromDepartmentName",
           td."name" AS "toDepartmentName",
           fdes."title" AS "fromDesignationTitle",
           tdes."title" AS "toDesignationTitle",
           fb."name" AS "fromBranchName",
           tb."name" AS "toBranchName"
         FROM "Transfer" t
         LEFT JOIN "Employee" e ON e."id" = t."employeeId"
         LEFT JOIN "Department" fd ON fd."id" = t."fromDepartmentId"
         LEFT JOIN "Department" td ON td."id" = t."toDepartmentId"
         LEFT JOIN "Designation" fdes ON fdes."id" = t."fromDesignationId"
         LEFT JOIN "Designation" tdes ON tdes."id" = t."toDesignationId"
         LEFT JOIN "Branch" fb ON fb."id" = t."fromBranchId"
         LEFT JOIN "Branch" tb ON tb."id" = t."toBranchId"
         ${whereClause}
         ORDER BY t."createdAt" DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        ...queryParams,
      ) as any[];
    } catch (err) {
      console.error('[Transfer GET] query failed:', err);
      // Keep the computed ?employeeId=/workflow extras AND surface a short
      // debug marker so a broken Transfer table never blanks the form data.
      return NextResponse.json({
        transfers: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
        ...responseExtras,
        debugError: String((err as Error)?.message || err).slice(0, 220),
      }, { headers: corsHeaders() });
    }

    // BUG_522 — live engine status per row (one engine query, then map by refId)
    let engineByRef = new Map<string, ApprovalRequestInfo>();
    try {
      const reqs = await listRequestHistory(db, tenantId, { requestType: 'transfer', limit: 300 });
      engineByRef = new Map(reqs.map(r => [r.refId, r]));
    } catch { /* engine tables may not exist yet — rows fall back to their own status */ }

    const transfers = rows.map((r: any) => {
      const req = engineByRef.get(r.id) || null;
      return {
        id: r.id,
        employeeId: r.employeeId,
        employeeName: `${r.employeeFirstName || ''} ${r.employeeLastName || ''}`.trim() || 'Unknown',
        employeeCode: r.employeeCode || '—',
        fromDepartment: r.fromDepartmentName || '—',
        toDepartment: r.toDepartmentName || '—',
        fromDesignation: r.fromDesignationTitle || '—',
        toDesignation: r.toDesignationTitle || '—',
        fromLocation: r.fromBranchName || '—',
        toLocation: r.toBranchName || '—',
        transferDate: r.transferDate,
        transferType: r.transferType || 'permanent',
        reason: r.reason || '',
        status: r.status,
        statusLabel: transferStatusLabel(r, req),
        approval: approvalView(req),
        comments: r.comments || '',
        reportingManagerId: r.reportingManagerId || null,
        approverId: r.approverId || r.approvedById || null,
        decisionDate: r.decisionDate || r.approvedAt || null,
        rejectionReason: r.rejectionReason || null,
        promotionDetails: r.promotionDetails || null,
        letterId: r.letterId || null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });

    return NextResponse.json(
      { transfers, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }, ...responseExtras },
      { headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Get transfers error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

/**
 * POST /api/employees/transfer
 *
 * BUG_516 — validates that at least ONE assignment changed and the effective
 * date is today or later (per-field 400). BUG_522 — the request is routed
 * through the shared approval engine (startApprovalRequest); when no transfer
 * workflow is configured the tenant falls back to the previous direct-apply
 * behavior (row approved + side effects + audit).
 */
export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    // ─── Employee Module rules — Access matrix: "Transfer" → Create ───
    const rulesTenantId = (decoded as any).tenantId || null;
    if (rulesTenantId) {
      const rules = await getEmpModuleRules(db as any, rulesTenantId);
      const deny = empDenyReason(rules, String(decoded.role ?? ''), 'Transfer', 'Create');
      if (deny) return NextResponse.json({ error: deny }, { status: 403, headers: corsHeaders() });
    }

    const body = await request.json();
    const configuredTransfer = await loadEmployeeSetting(db as Record<string, any>, request, 'employee_transfer_config', {
      enabled: true,
      defaultTransferType: 'permanent',
      approvalRoles: ['tenant_admin', 'ceo', 'admin'],
      notifyReportingManager: true,
    });
    // Merge defaults for older partial tenant settings. Missing `enabled`
    // must not turn a previously configured workflow off.
    Object.assign(configuredTransfer as Record<string, any>, {
      enabled: true,
      defaultTransferType: 'permanent',
      approvalRoles: ['tenant_admin', 'ceo', 'admin'],
      notifyReportingManager: true,
    }, configuredTransfer);
    if (!configuredTransfer.enabled) return NextResponse.json({ error: 'Employee transfers are disabled in Employee Settings' }, { status: 409, headers: corsHeaders() });
    const {
      employeeId,
      newDepartment,
      newDesignation,
      newLocation,
      transferDate,
      transferType,
      reason,
      reportingManager,
      comments,
      promotionDetails,
      costCenter,
    } = body;

    // ─── Promotion with transfer (kept from the previous flow: applied by HR
    // on submission, no approval chain) ───
    const isPromotion = String(transferType || body.type || '').trim() === 'Promotion with transfer';
    const promotion = promotionDetails && typeof promotionDetails === 'object' ? promotionDetails : null;

    if (!employeeId) {
      return NextResponse.json(
        { error: 'Employee ID is required', fieldErrors: { employee: 'Employee ID is required.' } },
        { status: 400, headers: corsHeaders() }
      );
    }

    // BUG_517 — the CURRENT assignment comes from the DB record, never from
    // what the client claims (that mismatch produced the wrong "Current" data).
    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, firstName: true, lastName: true, email: true, userId: true, employeeId: true, departmentId: true, designationId: true, branchId: true, reportingManagerId: true, costCenter: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders() });

    // ─── BUG_516 — validation with per-field messages ───
    const fieldErrors: Record<string, string> = {};
    const dateErr = validateEffectiveDate(transferDate);
    if (dateErr) fieldErrors.transferDate = dateErr;

    if (isPromotion) {
      const hasChange = !!(newDesignation || newDepartment || newLocation || reportingManager || promotion?.newGrade || promotion?.revisedCtc);
      if (!hasChange) {
        fieldErrors.assignments = 'Select at least one change for the promotion — designation, grade, department, branch, reporting manager or revised CTC.';
      }
    } else {
      // At least ONE changed assignment — compared against the DB record.
      const diff = (a: unknown, b: unknown) => typeof a === 'string' && String(a).trim() !== '' && String(a).trim() !== String(b ?? '').trim();
      const changed = {
        department: diff(newDepartment, employee.departmentId),
        designation: diff(newDesignation, employee.designationId),
        branch: diff(newLocation, employee.branchId),
        manager: diff(reportingManager, employee.reportingManagerId),
        costCenter: diff(costCenter, employee.costCenter),
      };
      if (!Object.values(changed).some(Boolean)) {
        fieldErrors.assignments = 'Select at least one new assignment — department, designation, branch, reporting manager or cost centre must change.';
      }
      // A picked manager must exist (only validated when it actually differs).
      if (changed.manager) {
        const mgr = await db.employee.findUnique({ where: { id: reportingManager }, select: { id: true } }).catch(() => null);
        if (!mgr) fieldErrors.reportingManager = 'Selected reporting manager is invalid.';
      }
    }
    if (Object.keys(fieldErrors).length > 0) {
      return NextResponse.json(
        { error: Object.values(fieldErrors)[0], fieldErrors },
        { status: 400, headers: corsHeaders() }
      );
    }

    // ─── Inline schema-sync for Transfer table ───
    await ensureTransferSchema(db);

    const pending = await db.$queryRawUnsafe(`SELECT "id" FROM "Transfer" WHERE "employeeId" = $1 AND "status" = 'pending' LIMIT 1`, employeeId) as any[];
    if (pending?.length) {
      return NextResponse.json({ error: 'An active transfer request is already pending for this employee.' }, { status: 409, headers: corsHeaders() });
    }

    const transferId = `trf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const submittedById = decoded.userId as string;
    const tenantId = String(rulesTenantId || '');
    const now = new Date();
    const actorRole = String((decoded as any).role || '');

    // Form options (BUG_518/519/520) — persisted in the engine request meta
    // so the approvers' decisions can apply them.
    const opts = body.transferOptions && typeof body.transferOptions === 'object' ? body.transferOptions : {};
    const transferOptions = {
      generateLetter: opts.generateLetter !== false,
      notifyOldNewManager: opts.notifyOldNewManager !== false,
      applyPolicies: opts.applyPolicies !== false,
      moveReportees: opts.moveReportees !== false,
    };
    const reporteePlanIn = Array.isArray(body.reporteePlan) ? body.reporteePlan : [];
    const reporteePlan = reporteePlanIn
      .filter((r: any) => r && typeof r.reporteeId === 'string' && r.reporteeId)
      .map((r: any) => ({
        reporteeId: String(r.reporteeId),
        reporteeName: r.reporteeName ? String(r.reporteeName) : undefined,
        newManagerId: r.newManagerId && typeof r.newManagerId === 'string' ? String(r.newManagerId) : null,
        newManagerName: r.newManagerName ? String(r.newManagerName) : undefined,
      }));
    const reporteeOptions = {
      movePendingApprovals: body.movePendingApprovals !== false,
      notifyReportees: body.notifyReportees !== false,
    };
    const policiesIn = body.policies && typeof body.policies === 'object' ? body.policies : {};
    const policies = {
      leavePolicyId: policiesIn.leavePolicyId ? String(policiesIn.leavePolicyId) : null,
      attendancePolicyId: policiesIn.attendancePolicyId ? String(policiesIn.attendancePolicyId) : null,
      balanceOnTransfer: policiesIn.balanceOnTransfer ? String(policiesIn.balanceOnTransfer) : 'Carry forward (pro-rated)',
      attendanceCutOff: policiesIn.attendanceCutOff ? String(policiesIn.attendanceCutOff) : 'Effective date',
      pendingLeaveHandling: policiesIn.pendingLeaveHandling ? String(policiesIn.pendingLeaveHandling) : 'Re-route to new approver',
    };
    const [leavePolicyName, attendancePolicyName] = await Promise.all([
      policyTitleFor(db, policies.leavePolicyId), policyTitleFor(db, policies.attendancePolicyId),
    ]);

    const engineMeta: Record<string, unknown> = {
      transferType: transferType || configuredTransfer.defaultTransferType,
      reason: sanitizeMultiLineText(reason, 2000) || null,
      comments: sanitizeMultiLineText(comments, 5000) || null,
      options: transferOptions,
      reporteePlan,
      reporteeOptions,
      policies: { ...policies, leavePolicyName, attendancePolicyName },
    };

    // Insert the transfer record — promotions are stored as 'approved'
    // (applied by HR on submit); everything else starts 'pending'.
    try {
      const cols: string[] = [
        '"id"', '"employeeId"', '"fromDepartmentId"', '"toDepartmentId"',
        '"fromDesignationId"', '"toDesignationId"', '"fromBranchId"', '"toBranchId"',
        '"transferDate"', '"transferType"', '"reason"', '"reportingManagerId"',
        '"comments"', '"status"', '"submittedById"', '"costCenter"',
      ];
      const vals: unknown[] = [
        transferId,
        employeeId,
        employee.departmentId, // BUG_517 — from the DB record
        newDepartment || null,
        employee.designationId,
        newDesignation || null,
        employee.branchId,
        newLocation || null,
        transferDate ? new Date(String(transferDate).slice(0, 10) + 'T00:00:00') : new Date(),
        transferType || configuredTransfer.defaultTransferType,
        sanitizeMultiLineText(reason, 2000) || null,
        reportingManager || null,
        sanitizeMultiLineText(comments, 5000) || null,
        isPromotion ? 'approved' : 'pending',
        submittedById,
        costCenter ? String(costCenter).trim() : null,
      ];
      // JSONB columns need an explicit Postgres cast when the parameter is a
      // plain JSON string (the PATCH endpoint uses the same $N::jsonb trick).
      const jsonbParams = new Set<number>();
      const pushParam = (v: unknown, jsonb = false) => {
        if (jsonb) jsonbParams.add(vals.length + 1);
        vals.push(v);
      };
      if (isPromotion) {
        cols.push('"approvedById"', '"approverId"', '"approvedAt"', '"decisionDate"', '"currentApprovalLevel"', '"approvalHistory"', '"promotionDetails"');
        pushParam(submittedById);
        pushParam(submittedById);
        pushParam(now);
        pushParam(now);
        pushParam(1);
        pushParam(JSON.stringify([{ action: 'approve', actorId: submittedById, role: actorRole, level: 0, decisionDate: now.toISOString(), note: 'Promotion with transfer — applied by HR on submission' }]), true);
        pushParam(JSON.stringify(promotion || {}), true);
      }
      const placeholders = vals.map((_, i) => `$${i + 1}${jsonbParams.has(i + 1) ? '::jsonb' : ''}`).join(', ');
      await db.$executeRawUnsafe(
        `INSERT INTO "Transfer" (${cols.join(', ')}, "createdAt", "updatedAt") VALUES (${placeholders}, NOW(), NOW())`,
        ...vals,
      );
    } catch (insertErr) {
      console.error('[Transfer POST] insert failed:', insertErr);
      return NextResponse.json(
        { error: 'Failed to create transfer record', details: String(insertErr) },
        { status: 500, headers: corsHeaders() }
      );
    }

    /* ─── Promotion path — applied immediately (unchanged behavior) ─── */
    let employeeUpdateOk = false;
    if (isPromotion) {
      try {
        const empData: Record<string, unknown> = {};
        if (newDepartment) empData.departmentId = newDepartment;
        if (newDesignation) empData.designationId = newDesignation;
        if (newLocation) empData.branchId = newLocation;
        if (reportingManager) empData.reportingManagerId = reportingManager;
        if (promotion?.costCenter) empData.costCenter = String(promotion.costCenter);
        const revisedCtc = parseFloat(promotion?.revisedCtc);
        if (promotion?.applyCtc !== false && promotion?.salaryRevision === 'Yes' && !isNaN(revisedCtc) && revisedCtc > 0) {
          empData.salary = revisedCtc;
        }
        try {
          if (Object.keys(empData).length > 0) {
            await db.employee.update({ where: { id: employeeId }, data: empData });
          }
          employeeUpdateOk = true;
        } catch (prismaErr) {
          console.warn('[Transfer POST] Prisma employee.update failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
          const sets: string[] = [];
          const params: unknown[] = [];
          let pIdx = 1;
          const colsMap: Array<[string, unknown]> = [
            ['departmentId', empData.departmentId],
            ['designationId', empData.designationId],
            ['branchId', empData.branchId],
            ['reportingManagerId', empData.reportingManagerId],
            ['costCenter', empData.costCenter],
            ['salary', empData.salary],
          ];
          for (const [col, val] of colsMap) {
            if (val !== null && val !== undefined) {
              sets.push(`"${col}" = $${pIdx++}`);
              params.push(val);
            }
          }
          if (sets.length > 0) {
            params.push(employeeId);
            await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE "id" = $${pIdx}`, ...params);
          }
          employeeUpdateOk = true;
        }
        // Grade lives in a lazily-added raw column (not in the Prisma schema) —
        // ensure it exists, then update it directly.
        if (promotion?.newGrade) {
          try {
            await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "grade" TEXT`);
            await db.$executeRawUnsafe(`UPDATE "Employee" SET "grade" = $1, "updatedAt" = NOW() WHERE "id" = $2`, String(promotion.newGrade), employeeId);
          } catch (gradeErr) {
            console.warn('[Transfer POST] grade update skipped:', gradeErr);
          }
        }
      } catch (empErr) {
        console.error('[Transfer POST] Promotion employee update failed:', empErr);
      }
      await addAudit(db, submittedById, 'APPLY_PROMOTION_TRANSFER',
        `Promotion with transfer applied for ${empName(employee)} → designation ${promotion?.designationTitle || 'N/A'}, grade ${promotion?.newGrade || 'N/A'} (employee record updated: ${employeeUpdateOk}).`);
    }

    /* ─── BUG_522 — route through the shared approval engine ─── */
    let engineRequest: ApprovalRequestInfo | null = null;
    if (!isPromotion) {
      try {
        engineRequest = await startApprovalRequest(db, {
          tenantId,
          requestType: 'transfer',
          refTable: 'transfer',
          refId: transferId,
          requesterUserId: submittedById,
          requesterEmployeeId: employeeId,
          employeeIdForManagerTiers: employeeId, // reporting-manager tiers resolve against the transferring employee
          meta: engineMeta,
          label: 'Employee Transfer',
        });
      } catch (e) {
        console.error('[Transfer POST] startApprovalRequest failed:', e);
        engineRequest = null;
      }
    }

    if (engineRequest) {
      // Persist the engine request number + tier snapshot on the row (the
      // snapshot keeps PATCH gates working if the config changes later).
      try {
        const wf = await getActiveWorkflow(db, tenantId, 'transfer');
        await db.$executeRawUnsafe(
          `UPDATE "Transfer" SET "requestNo" = $1, "currentApprovalLevel" = 0, "approvalTiers" = $2::jsonb, "updatedAt" = NOW() WHERE "id" = $3`,
          engineRequest.requestNo, JSON.stringify(wf?.tiers || []), transferId,
        );
      } catch { /* non-critical — the engine tables remain the source of truth */ }

      // Every level was skipped (empty audience / requester-only chain) — the
      // engine completed the chain instantly: apply the transfer now instead
      // of parking it in "pending approval" forever.
      if (engineRequest.status === 'approved') {
        try {
          const rows = await db.$queryRawUnsafe(
            `SELECT t.*, e."firstName", e."lastName", e."email", e."userId" AS "employeeUserId", e."employeeId" AS "employeeCode"
             FROM "Transfer" t LEFT JOIN "Employee" e ON e."id" = t."employeeId" WHERE t."id" = $1 LIMIT 1`, transferId,
          ) as Array<Record<string, any>>;
          const row = rows?.[0];
          if (row) {
            await db.$executeRawUnsafe(
              `UPDATE "Transfer" SET "status" = 'approved', "approvedById" = $2, "approvedAt" = NOW(), "decisionDate" = NOW(), "currentApprovalLevel" = $3 WHERE "id" = $1`,
              transferId, submittedById, engineRequest.totalLevels,
            );
            const ctx: FinalizeCtx = {
              tenantId, actorId: submittedById, actorRole, transferId,
              transfer: row,
              requestNo: engineRequest.requestNo,
              options: transferOptions,
              reporteePlan,
              reporteeOptions,
              policies,
            };
            const res = await finalizeTransfer(db, ctx);
            await addAudit(db, submittedById, 'TRANSFER_APPLIED_AUTO',
              `Transfer ${engineRequest.requestNo} auto-completed — every configured approval level was skipped (empty audience / requester-only chain). Applied for ${empName(employee)}.`);
            return NextResponse.json(
              {
                success: true,
                message: `Transfer applied — every configured approval level was skipped (${engineRequest.requestNo}).`,
                transfer: { id: transferId, employeeId, employeeName: empName(employee), status: 'approved', transferDate, transferType: transferType || configuredTransfer.defaultTransferType, letterId: res.letterId },
                approval: approvalView(engineRequest),
              },
              { status: 201, headers: corsHeaders() }
            );
          }
        } catch (autoErr) {
          console.error('[Transfer POST] auto-complete apply failed:', autoErr);
          // fall through to the pending response — PATCH recovery can apply later
        }
      }

      // Email the level-1 approvers (the engine sent the in-app notifications).
      try {
        const lvl1 = engineRequest.steps.find(s => s.levelNo === engineRequest!.currentLevel && s.status === 'pending');
        if (lvl1?.approverUserIds?.length) {
          const users = await db.user.findMany({ where: { id: { in: lvl1.approverUserIds }, status: 'active' }, select: { id: true, email: true } }).catch(() => [] as Array<{ id: string; email: string | null }>);
          for (const u of users) {
            const mail = await transferEmail(tenantId, u.email, 'Transfer Request — Your Approval Is Required',
              `Transfer request ${engineRequest.requestNo} is waiting for your approval at level ${lvl1.levelNo} (${lvl1.approverLabel}). Open Employees > Transfer to act on it.`);
            if (!mail.sent && mail.error) console.warn('[Transfer POST] approver email failed:', mail.error);
          }
        }
      } catch { /* non-critical */ }

      const empDisplayName = empName(employee);
      const empCode = employee.employeeId || '';
      await addAudit(db, submittedById, 'CREATE_TRANSFER_REQUEST',
        `Transfer request submitted for ${empDisplayName}${empCode ? ` (${empCode})` : ''} — effective ${String(transferDate).slice(0, 10)}. Approval request ${engineRequest.requestNo} started (level 1/${engineRequest.totalLevels}).`);

      // Employee acknowledgment notification
      if (employee.userId || employee.email) {
        await notifyTransfer(db, tenantId, employee.userId, employee.email,
          'Transfer Request Submitted',
          `Your transfer request for ${String(transferDate).slice(0, 10)} was submitted and is ${transferStatusLabel({ status: 'pending' }, engineRequest)}.`).catch(() => {});
      }

      return NextResponse.json(
        {
          success: true,
          message: `Transfer request submitted. Pending approval — level ${engineRequest.currentLevel}/${engineRequest.totalLevels} (${engineRequest.requestNo}).`,
          transfer: {
            id: transferId,
            employeeId,
            employeeName: empDisplayName,
            employeeCode: empCode,
            fromDepartment: employee.departmentId,
            toDepartment: newDepartment,
            transferDate,
            transferType: transferType || configuredTransfer.defaultTransferType,
            reason: reason || '',
            promotionDetails: promotion,
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
          approval: approvalView(engineRequest),
        },
        { status: 201, headers: corsHeaders() }
      );
    }

    /* ─── Fallback — no active transfer workflow configured ───
       Direct apply (previous behavior): mark approved + run the side effects. */
    if (!isPromotion) {
      const rows = await db.$queryRawUnsafe(
        `SELECT t.*, e."firstName", e."lastName", e."email", e."userId" AS "employeeUserId", e."employeeId" AS "employeeCode"
         FROM "Transfer" t LEFT JOIN "Employee" e ON e."id" = t."employeeId" WHERE t."id" = $1 LIMIT 1`, transferId,
      ) as Array<Record<string, any>>;
      const row = rows?.[0];
      if (row) {
        const ctx: FinalizeCtx = {
          tenantId, actorId: submittedById, actorRole, transferId,
          transfer: row,
          requestNo: null,
          options: transferOptions,
          reporteePlan,
          reporteeOptions,
          policies,
        };
        const res = await finalizeTransfer(db, ctx);
        await addAudit(db, submittedById, 'TRANSFER_APPLIED_DIRECT',
          `No approval workflow is configured for transfers — request applied directly for ${empName(employee)}.`);
        return NextResponse.json(
          {
            success: true,
            message: 'Transfer applied directly — no approval workflow is configured for this tenant.',
            transfer: { id: transferId, employeeId, employeeName: empName(employee), status: 'approved', transferDate, transferType: transferType || configuredTransfer.defaultTransferType, letterId: res.letterId },
            approval: null,
          },
          { status: 201, headers: corsHeaders() }
        );
      }
    }

    /* ─── Promotion response (legacy shape) ─── */
    let transferRow: any = null;
    try {
      const rows = await db.$queryRawUnsafe(
        `SELECT t.*, e."firstName", e."lastName", e."employeeId" AS "employeeCode"
         FROM "Transfer" t LEFT JOIN "Employee" e ON e."id" = t."employeeId" WHERE t."id" = $1`,
        transferId,
      ) as any[];
      if (rows?.[0]) transferRow = rows[0];
    } catch { /* non-critical */ }

    return NextResponse.json(
      {
        success: true,
        message: employeeUpdateOk
          ? 'Promotion applied — employee record updated with the new details'
          : 'Promotion recorded, but the employee record could not be updated. Please edit the employee manually or retry.',
        transfer: {
          id: transferId,
          employeeId,
          employeeName: transferRow ? `${transferRow.firstName || ''} ${transferRow.lastName || ''}`.trim() : '',
          employeeCode: transferRow?.employeeCode || '',
          fromDepartment: employee.departmentId || null,
          toDepartment: newDepartment,
          transferDate,
          transferType: transferType || configuredTransfer.defaultTransferType,
          reason: reason || '',
          promotionDetails: promotion,
          status: 'approved',
          createdAt: new Date().toISOString(),
        },
      },
      { status: 201, headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Create transfer error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

/** Approve or reject a pending transfer. Employee data is changed only when
 *  the approval ENGINE chain completes (BUG_522) — or on the legacy path for
 *  rows created before the engine existed. */
export async function PATCH(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    const decoded = token ? await verifyToken(token) : null;
    if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const body = await request.json();
    const transferId = String(body.transferId || body.id || '');
    const action = String(body.action || '').toLowerCase();
    const rejectionReason = sanitizeMultiLineText(body.rejectionReason || body.reason, 2000);
    if (!transferId || !['approve', 'reject'].includes(action)) return NextResponse.json({ error: 'transferId and action (approve/reject) are required' }, { status: 400, headers: corsHeaders() });
    if (action === 'reject' && !rejectionReason) return NextResponse.json({ error: 'A rejection reason is required.' }, { status: 400, headers: corsHeaders() });
    await ensureTransferSchema(db);

    const tenantId = String((decoded as { tenantId?: string }).tenantId || '');
    const actorId = String((decoded as any).userId);
    const role = String((decoded as any).role || '');
    const isOverride = ['super_admin', 'tenant_admin', 'ceo'].includes(role);
    const decisionDate = new Date();

    const rows = await db.$queryRawUnsafe(`SELECT t.*, e."firstName", e."lastName", e."email", e."userId" AS "employeeUserId", e."employeeId" AS "employeeCode" FROM "Transfer" t LEFT JOIN "Employee" e ON e."id"=t."employeeId" WHERE t."id"=$1 LIMIT 1`, transferId) as any[];
    const transfer = rows?.[0];
    if (!transfer) return NextResponse.json({ error: 'Transfer request not found.' }, { status: 404, headers: corsHeaders() });

    /* ═══ BUG_522 — ENGINE path: the request is routed through the shared
       approval engine. The transfer is approved ONLY when the engine chain
       completes; side effects run exactly then. ═══ */
    const engineReq = await getRequestByRef(db, 'transfer', transferId).catch(() => null);
    if (engineReq) {
      if (engineReq.status !== 'in_progress') {
        // Sync the row to engine truth (a row can be left pending if a crash
        // interrupted an earlier finalize) and answer honestly.
        if (engineReq.status === 'approved' && transfer.status !== 'approved') {
          const ctx: FinalizeCtx = {
            tenantId, actorId, actorRole: role, transferId,
            transfer, requestNo: engineReq.requestNo,
            options: metaOptions(engineReq.meta),
            reporteePlan: metaReporteePlan(engineReq.meta),
            reporteeOptions: metaReporteeOptions(engineReq.meta),
            policies: metaPolicies(engineReq.meta),
          };
          const res = await finalizeTransfer(db, ctx);
          return NextResponse.json({ success: true, status: 'approved', transferId, requestNo: engineReq.requestNo, employeeUpdateOk: res.employeeUpdateOk, decisionDate, message: 'Transfer approved — side effects applied.' }, { headers: corsHeaders() });
        }
        return NextResponse.json({ error: `Transfer request is already ${engineReq.status}.` }, { status: 409, headers: corsHeaders() });
      }

      const decide = await decideApprovalStep(db, tenantId, {
        requestNo: engineReq.requestNo,
        approverUserId: actorId,
        decision: action === 'approve' ? 'approved' : 'rejected',
        comments: action === 'reject' ? rejectionReason : (sanitizeMultiLineText(body.comments, 2000) || 'Approved'),
        viaProxy: false,
        override: isOverride,
        label: 'Employee Transfer',
      });
      if (!decide.ok || !decide.request) {
        return NextResponse.json({ error: decide.error || 'You are not the approver for the current level of this request' }, { status: decide.error && /not the approver/i.test(decide.error) ? 403 : 409, headers: corsHeaders() });
      }
      const req = decide.request;
      const actedLevel = engineReq.currentLevel;
      const history = (pjT(transfer.approvalHistory) || []) as Array<Record<string, unknown>>;
      history.push({ action, actorId, role, level: actedLevel, requestNo: req.requestNo, decisionDate: decisionDate.toISOString(), rejectionReason: action === 'reject' ? rejectionReason : null, viaProxy: engineReq.steps.find(s => s.levelNo === actedLevel)?.viaProxy === true });

      if (req.status === 'rejected') {
        await db.$executeRawUnsafe(
          `UPDATE "Transfer" SET "status"='rejected', "rejectionReason"=$1, "approvedById"=$2, "approverId"=$2, "approvedAt"=$3, "decisionDate"=$3, "currentApprovalLevel"=$4, "approvalHistory"=$5::jsonb, "updatedAt"=NOW() WHERE "id"=$6`,
          rejectionReason, actorId, decisionDate, actedLevel, JSON.stringify(history), transferId,
        );
        const employeeName = `${transfer.firstName || ''} ${transfer.lastName || ''}`.trim() || 'the employee';
        await addAudit(db, actorId, 'TRANSFER_REJECTED',
          `Transfer request for ${employeeName} rejected at level ${actedLevel}/${req.totalLevels}${transfer.requestNo ? ` (${transfer.requestNo})` : ''}. Reason: ${rejectionReason}`);
        if (transfer.employeeUserId || transfer.email) {
          await notifyTransfer(db, tenantId, transfer.employeeUserId, transfer.email,
            'Transfer Request Rejected',
            `Your transfer request has been rejected at approval level ${actedLevel}. Reason: ${rejectionReason}`);
        }
        return NextResponse.json({ success: true, status: 'rejected', transferId, requestNo: req.requestNo, employeeName, decisionDate, rejectionReason }, { headers: corsHeaders() });
      }

      if (req.status === 'approved') {
        // ─── Engine chain complete — run ALL side effects (BUG_519) ───
        const ctx: FinalizeCtx = {
          tenantId, actorId, actorRole: role, transferId,
          transfer, requestNo: req.requestNo,
          options: metaOptions(req.meta),
          reporteePlan: metaReporteePlan(req.meta),
          reporteeOptions: metaReporteeOptions(req.meta),
          policies: metaPolicies(req.meta),
        };
        const res = await finalizeTransfer(db, ctx);
        return NextResponse.json({
          success: true,
          status: 'approved',
          transferId,
          requestNo: req.requestNo,
          employeeName: `${transfer.firstName || ''} ${transfer.lastName || ''}`.trim(),
          employeeUpdateOk: res.employeeUpdateOk,
          letterId: res.letterId,
          decisionDate,
          message: 'Transfer approved — employee record, reportees, policies and notifications updated.',
        }, { headers: corsHeaders() });
      }

      // Intermediate approval — still pending at the next level.
      await db.$executeRawUnsafe(
        `UPDATE "Transfer" SET "currentApprovalLevel"=$1, "approvalHistory"=$2::jsonb, "updatedAt"=NOW() WHERE "id"=$3`,
        req.currentLevel, JSON.stringify(history), transferId,
      );
      const nextStep = req.steps.find(s => s.levelNo === req.currentLevel && s.status === 'pending');
      // Email the next-level approvers (the engine already notified in-app).
      try {
        if (nextStep?.approverUserIds?.length) {
          const users = await db.user.findMany({ where: { id: { in: nextStep.approverUserIds }, status: 'active' }, select: { id: true, email: true } }).catch(() => [] as Array<{ id: string; email: string | null }>);
          for (const u of users) {
            await transferEmail(tenantId, u.email, 'Transfer Request — Your Approval Is Required',
              `Transfer request ${req.requestNo} moved to level ${req.currentLevel} (${nextStep.approverLabel}). Open Employees > Transfer to act on it.`);
          }
        }
      } catch { /* non-critical */ }
      const employeeName = `${transfer.firstName || ''} ${transfer.lastName || ''}`.trim() || 'the employee';
      await addAudit(db, actorId, 'TRANSFER_APPROVAL_LEVEL',
        `Transfer request for ${employeeName} approved at level ${actedLevel}/${req.totalLevels} — awaiting ${nextStep?.approverLabel || 'the next approver'} (${req.requestNo}).`);
      return NextResponse.json({
        success: true,
        status: 'pending',
        transferId,
        requestNo: req.requestNo,
        approvalLevel: req.currentLevel,
        totalLevels: req.totalLevels,
        decisionDate,
        message: `Pending approval — level ${req.currentLevel}/${req.totalLevels} (${req.requestNo})`,
      }, { headers: corsHeaders() });
    }

    /* ═══ LEGACY path — rows created before the approval engine. Kept so old
       records stay decidable (backwards compatibility). ═══ */
    if (transfer.status !== 'pending') return NextResponse.json({ error: `Transfer request is already ${transfer.status}.` }, { status: 409, headers: corsHeaders() });
    const approvalLevel = Number(transfer.currentApprovalLevel || 0);
    const configured = await loadEmployeeSetting(db as Record<string, any>, request, 'employee_transfer_config', { approvalRoles: ['tenant_admin', 'ceo', 'admin'] });
    const approvalRoles = Array.isArray(configured.approvalRoles) && configured.approvalRoles.length ? configured.approvalRoles : ['tenant_admin', 'ceo', 'admin'];
    // ─── Dynamic approver gate (Employees > Approval Config) ───
    const snapshotTiers = pjT(transfer.approvalTiers) as WorkflowTier[] | null;
    const wfTiers = snapshotTiers && snapshotTiers.length
      ? snapshotTiers
      : await loadActiveWorkflowTiers(db as unknown as Parameters<typeof loadActiveWorkflowTiers>[0], tenantId, 'transfer');
    if (wfTiers && wfTiers.length) {
      const tierIdx = Math.min(approvalLevel, wfTiers.length - 1);
      let resolved: { userIds: string[]; label: string } = { userIds: [], label: 'the configured approver' };
      try { resolved = await resolveTierApprovers(db as unknown as Record<string, any>, wfTiers[tierIdx] as WorkflowTier, transfer.employeeId); } catch { /* empty */ }
      if (!isOverride && !resolved.userIds.includes(actorId)) {
        return NextResponse.json({ error: `This transfer is awaiting approval from: ${resolved.label}. You are not an approver at this stage.` }, { status: 403, headers: corsHeaders() });
      }
      const decisionDateWf = new Date();
      const historyWf = (pjT(transfer.approvalHistory) || []) as Array<Record<string, unknown>>;
      historyWf.push({ action, actorId, role, level: approvalLevel, tier: tierIdx + 1, decisionDate: decisionDateWf.toISOString(), rejectionReason: rejectionReason || null });
      if (action === 'approve' && approvalLevel < wfTiers.length - 1) {
        await db.$executeRawUnsafe(`UPDATE "Transfer" SET "currentApprovalLevel"=$1, "approvalHistory"=$2::jsonb, "updatedAt"=NOW() WHERE "id"=$3`, approvalLevel + 1, JSON.stringify(historyWf), transferId);
        try {
          const nextResolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, wfTiers[approvalLevel + 1] as WorkflowTier, transfer.employeeId);
          for (const uid of nextResolved.userIds) {
            const u = await db.user.findUnique({ where: { id: uid }, select: { email: true } }).catch(() => null);
            await notifyTransfer(db, tenantId, uid, u?.email || null, 'Transfer Request Awaiting Approval', `Transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} is awaiting your approval.`);
          }
        } catch { /* best-effort */ }
        await addAudit(db, actorId, 'APPROVE_TRANSFER_LEVEL',
          `Legacy transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} approved at level ${tierIdx + 1}/${wfTiers.length} — awaiting the next tier.`);
        const nextLabel = String(wfTiers[approvalLevel + 1]?.approverName || resolved.label);
        return NextResponse.json({ success: true, status: 'pending', transferId, approvalLevel: approvalLevel + 1, message: `Approved — awaiting ${nextLabel} (level ${approvalLevel + 2})`, decisionDate: decisionDateWf }, { headers: corsHeaders() });
      }
    } else {
      const expectedRole = approvalRoles[approvalLevel] || approvalRoles[approvalRoles.length - 1];
      if (role !== 'super_admin' && role !== expectedRole) return NextResponse.json({ error: `This request is awaiting approval from role: ${expectedRole}.` }, { status: 403, headers: corsHeaders() });
    }

    const approvalHistory = (pjT(transfer.approvalHistory) || []) as Array<Record<string, unknown>>;
    approvalHistory.push({ action, actorId, role, level: approvalLevel, decisionDate: decisionDate.toISOString(), rejectionReason: rejectionReason || null });
    if (!wfTiers && action === 'approve' && approvalLevel < approvalRoles.length - 1) {
      const nextRole = approvalRoles[approvalLevel + 1];
      await db.$executeRawUnsafe(`UPDATE "Transfer" SET "currentApprovalLevel"=$1, "approvalHistory"=$2::jsonb, "updatedAt"=NOW() WHERE "id"=$3`, approvalLevel + 1, JSON.stringify(approvalHistory), transferId);
      const nextApprovers = await db.user.findMany({ where: { tenantId, role: nextRole, status: 'active' }, select: { id: true, email: true } }).catch(() => []);
      for (const next of nextApprovers) await notifyTransfer(db, tenantId, next.id, next.email, 'Transfer Request Awaiting Approval', `Transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} is awaiting your approval.`);
      await addAudit(db, actorId, 'APPROVE_TRANSFER_LEVEL',
        `Legacy transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} approved at role level ${nextRole}.`);
      return NextResponse.json({ success: true, status: 'pending', transferId, approvalLevel: approvalLevel + 1, nextApproverRole: nextRole, decisionDate }, { headers: corsHeaders() });
    }
    if (action === 'approve') {
      // Legacy rows: the pre-engine behavior — apply the assignment on final
      // approval (no reportee/policy/letter side effects were part of that
      // flow; those exist only for engine-routed requests).
      let employeeUpdateOk = false;
      try {
        try {
          await db.employee.update({
            where: { id: transfer.employeeId },
            data: {
              departmentId: transfer.toDepartmentId,
              designationId: transfer.toDesignationId,
              branchId: transfer.toBranchId,
              reportingManagerId: transfer.reportingManagerId,
            },
          });
          employeeUpdateOk = true;
        } catch (prismaErr) {
          console.warn('[Transfer PATCH] Prisma employee.update failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
          const sets: string[] = [];
          const params: unknown[] = [];
          let pIdx = 1;
          const cols: Array<[string, unknown]> = [
            ['departmentId', transfer.toDepartmentId],
            ['designationId', transfer.toDesignationId],
            ['branchId', transfer.toBranchId],
            ['reportingManagerId', transfer.reportingManagerId],
          ];
          for (const [col, val] of cols) {
            if (val !== null && val !== undefined) {
              sets.push(`"${col}" = $${pIdx++}`);
              params.push(val);
            } else {
              sets.push(`"${col}" = NULL`);
            }
          }
          params.push(transfer.employeeId);
          await db.$executeRawUnsafe(
            `UPDATE "Employee" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE "id" = $${pIdx}`,
            ...params,
          );
          employeeUpdateOk = true;
        }
      } catch (empErr) {
        console.error('[Transfer PATCH] Employee update failed (both Prisma + RAW SQL):', empErr);
      }

      // ─── Employee Code settings — regenerate the code on transfer ───
      if (employeeUpdateOk && transfer.toDepartmentId && String(transfer.toDepartmentId) !== String(transfer.fromDepartmentId || '')) {
        try {
          const rules = await getEmpModuleRules(db as any, tenantId || 'shared');
          if (rules.employeeCode.regenerateOnTransfer) {
            const dep = await db.department.findUnique({ where: { id: transfer.toDepartmentId }, select: { code: true, name: true } }).catch(() => null);
            const deptCode = dep?.code || (dep?.name ? String(dep.name).slice(0, 3).toUpperCase() : null);
            const gen = await nextEmployeeCode(db as any, tenantId || 'shared', {
              employmentType: null,
              departmentCode: deptCode,
              manualId: null,
            });
            if (gen?.code) {
              await db.employee.update({ where: { id: transfer.employeeId }, data: { employeeId: gen.code } }).catch(() => null);
              await db.$executeRawUnsafe(`UPDATE "EmployeeCompanyMapping" SET "employeeCode"=$1 WHERE "employeeId"=$2 AND "isPrimary"=true`, gen.code, transfer.employeeId).catch(() => null);
              console.log(`[Transfer PATCH] employee code regenerated: ${gen.code} (series: ${gen.seriesName})`);
            }
          }
        } catch (regenErr) {
          console.warn('[Transfer PATCH] code regeneration skipped:', regenErr);
        }
      }

      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(`UPDATE "Transfer" SET "status"='approved', "approvedById"=$1, "approverId"=$1, "approvedAt"=$2, "decisionDate"=$2, "updatedAt"=NOW() WHERE "id"=$3`, actorId, decisionDate, transferId);
        await tx.auditLog.create({ data: { userId: actorId, action: 'APPROVE_TRANSFER_REQUEST', module: 'employees', details: `Legacy transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} approved effective ${new Date(transfer.transferDate).toISOString().slice(0, 10)}.` } }).catch(() => null);
      });
    } else {
      await db.$executeRawUnsafe(`UPDATE "Transfer" SET "status"='rejected', "rejectionReason"=$1, "approvedById"=$2, "approverId"=$2, "approvedAt"=$3, "decisionDate"=$3, "updatedAt"=NOW() WHERE "id"=$4`, rejectionReason, actorId, decisionDate, transferId);
      await addAudit(db, actorId, 'REJECT_TRANSFER_REQUEST',
        `Legacy transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} rejected. Reason: ${rejectionReason}`);
    }
    const employeeName = `${transfer.firstName || ''} ${transfer.lastName || ''}`.trim();
    const message = action === 'approve'
      ? `Your transfer request has been approved. Effective ${new Date(transfer.transferDate).toLocaleDateString('en-IN')}, your new department, designation, location, and Reporting Manager will be updated.`
      : `Your transfer request has been rejected. Reason: ${rejectionReason}`;
    const notification = await notifyTransfer(db, tenantId, transfer.employeeUserId, transfer.email, action === 'approve' ? 'Transfer Request Approved' : 'Transfer Request Rejected', message);
    await db.$executeRawUnsafe(`UPDATE "Transfer" SET "notificationHistory"=$1::jsonb, "approvalHistory"=$2::jsonb WHERE "id"=$3`, JSON.stringify([{ action, actorId, decisionDate: decisionDate.toISOString(), rejectionReason: rejectionReason || null, notification }]), JSON.stringify(approvalHistory), transferId).catch(() => null);
    return NextResponse.json({ success: true, status: action === 'approve' ? 'approved' : 'rejected', transferId, employeeName, decisionDate, rejectionReason: rejectionReason || null, notification }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Transfer decision error:', error);
    return NextResponse.json({ error: 'Failed to process transfer decision', details: error instanceof Error ? error.message : 'Unknown' }, { status: 500, headers: corsHeaders() });
  }
}

/* ─── Engine meta accessors — the options picked on the form at submission
       time (stored by startApprovalRequest in the request's meta JSONB). ─── */

function metaOptions(meta: Record<string, unknown> | null): FinalizeCtx['options'] {
  const o = (meta?.options || {}) as Record<string, unknown>;
  return {
    generateLetter: o.generateLetter !== false,
    notifyOldNewManager: o.notifyOldNewManager !== false,
    applyPolicies: o.applyPolicies !== false,
    moveReportees: o.moveReportees !== false,
  };
}

function metaReporteePlan(meta: Record<string, unknown> | null): FinalizeCtx['reporteePlan'] {
  const plan = Array.isArray(meta?.reporteePlan) ? (meta!.reporteePlan as Array<Record<string, unknown>>) : [];
  return plan
    .filter(r => r && typeof r.reporteeId === 'string' && r.reporteeId)
    .map(r => ({
      reporteeId: String(r.reporteeId),
      reporteeName: r.reporteeName ? String(r.reporteeName) : undefined,
      newManagerId: r.newManagerId ? String(r.newManagerId) : null,
      newManagerName: r.newManagerName ? String(r.newManagerName) : undefined,
    }));
}

function metaReporteeOptions(meta: Record<string, unknown> | null): FinalizeCtx['reporteeOptions'] {
  const o = (meta?.reporteeOptions || {}) as Record<string, unknown>;
  return { movePendingApprovals: o.movePendingApprovals !== false, notifyReportees: o.notifyReportees !== false };
}

function metaPolicies(meta: Record<string, unknown> | null): FinalizeCtx['policies'] {
  const p = (meta?.policies || {}) as Record<string, unknown>;
  return {
    leavePolicyId: p.leavePolicyId ? String(p.leavePolicyId) : null,
    attendancePolicyId: p.attendancePolicyId ? String(p.attendancePolicyId) : null,
    balanceOnTransfer: p.balanceOnTransfer ? String(p.balanceOnTransfer) : undefined,
    attendanceCutOff: p.attendanceCutOff ? String(p.attendanceCutOff) : undefined,
    pendingLeaveHandling: p.pendingLeaveHandling ? String(p.pendingLeaveHandling) : undefined,
  };
}
