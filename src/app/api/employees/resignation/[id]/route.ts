/**
 * §11.3 / §11.4 — Resignation approval chain + tracking.
 *
 *   PATCH /api/employees/resignation/[id]
 *     { action: 'approve', comments }      — current-tier approver (or admin)
 *     { action: 'reject', comments }        — any tier approver (or admin) — reason required
 *     { action: 'cancel' }                  — employee self-withdrawal (window per config)
 *     { action: 'buyout', buyoutDays }      — BUG_486 HR/admin notice-period buyout
 *     { action: 'early_release', effectiveDate? } — BUG_486 HR/admin early release
 *     { action: 'checklist', item, done }   — BUG_485 clearance & handover toggle
 *                                              (BUG_542: the configured step owner may
 *                                              toggle too; clearance status is updated)
 *     { action: 'sync_checklist' }          — BUG_542 HR/admin: rebuild the checklist
 *                                              from Onboarding & Separation (owners +
 *                                              due dates), keeping done flags
 *
 * §11.3 — The approval chain is read from EmployeeWorkflowConfig (workflowType =
 * 'resignation').  Each tier must approve in sequence before the resignation is
 * finalized.
 *
 * §11.4 — Per the Functional Document: "The employee's employment status
 * should NOT automatically change to Exited merely because a resignation
 * request is submitted."  We no longer set Employee.status='resigned' on
 * approval — the final exit process follows the company's configured
 * separation workflow.  We only record the approval decision.
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { assertEssActivated } from '@/lib/ess-gate';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { getAuthInfo } from '@/lib/companyScope';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { createNotification } from '@/lib/notifications';
import { writeAuditLog, transitionLifecycle } from '@/lib/employee-lifecycle';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
import { mayDecideAtCurrentTier, employeeIdOfUser } from '@/lib/approvalScopes';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { getEmpModuleRules } from '@/lib/employee-module-rules';
import { loadEmployeeSetting } from '@/lib/employee-config';
import type { ProbationNoticeSection } from '@/lib/employee-module-defaults';
import {
  addUtcDays,
  buildExitChecklistFromConfig,
  checklistHasOwners,
  clearanceStatusOf,
  computeNoticeDays,
  matchStepOwnerUsers,
  normalizeExitAutoActions,
  parseExitChecklist,
  parseJsonbArray,
  shiftUtcDays,
  defaultExitChecklist,
  EXIT_AUTO_ACTIONS_KEY,
  EXIT_AUTO_ACTIONS_DEFAULT,
  RESIGNATION_SYNC_STATEMENTS,
  type ExitChecklistStep,
  type ExitAutoActions,
} from '@/lib/notice-period';

/** Structural DB shape expected by getEmpModuleRules (no `any` casts). */
type EmpRulesDb = Parameters<typeof getEmpModuleRules>[0];

interface ResignationRow {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  designation: string;
  resignationDate: string | Date;
  lastWorkingDate: string | Date | null;
  reasonCategory: string;
  detailedReason: string;
  noticePeriodDays: number;
  status: string;
  submittedById: string;
  approvedById: string | null;
  approvedAt: Date | string | null;
  rejectionReason: string | null;
  decisionDate: Date | null;
  approvalHistory: unknown;
  notificationHistory: unknown;
  surveyAnswers: unknown;
  exitChecklist: unknown;
  buyoutDays: number | null;
  earlyRelease: boolean | null;
  withdrawalReason: string | null;
  personalEmail: string | null;
  personalPhone: string | null;
  attachmentName: string | null;
  // BUG_513 — snapshot of the configured approval chain this request started with
  approvalTiers: unknown;
  // BUG_542 — persisted clearance state
  clearanceStatus: string | null;
  // BUG_541 — per-exit auto-actions override + run log
  autoActions: unknown;
  autoRun: unknown;
}

/** UTC-midnight "today" so buyout / early-release date math ignores time-of-day. */
function startOfTodayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function fmtIsoDate(d: string | Date | null | undefined): string {
  if (!d) return 'TBD';
  const date = new Date(d);
  if (isNaN(date.getTime())) return 'TBD';
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

type DecisionActor = { userId: string; role: string; email?: string; tenantId?: string | null };

/**
 * HRMS_BUG_280 / HRMS_BUG_282 — display name of the acting approver (User.name,
 * then email, then the id). Recorded on the approval history entry and in the
 * audit details so the Edit Log and the ESS timeline show WHO decided.
 */
async function actorNameOf(db: { user?: { findUnique: (args: { where: { id: string }; select: { name: true; email: true } }) => Promise<{ name: string | null; email: string | null } | null> } }, auth: DecisionActor | null, actorId: string): Promise<string> {
  try {
    if (actorId && db.user?.findUnique) {
      const u = await db.user.findUnique({ where: { id: actorId }, select: { name: true, email: true } });
      if (u?.name || u?.email) return u.name || u.email || actorId;
    }
  } catch { /* fall through to the token identity */ }
  return auth?.email || actorId || 'Approver';
}

/** HRMS_BUG_280 — readable role label for the audit details ("Tenant admin"). */
function roleLabelOf(role: string | undefined | null): string {
  const r = String(role || '').replace(/_/g, ' ').trim();
  return r ? r.charAt(0).toUpperCase() + r.slice(1) : '';
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    await ensureSchemaSynced();
    const auth = await getAuthInfo(request);
    let decodedFallbackUserId: string | null = auth?.userId || null;
    if (!auth) {
      // Fallback to the legacy token check for backward compat
      const token = getTokenFromHeaders(request);
      const decoded = token ? await verifyToken(token) : null;
      if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      decodedFallbackUserId = String((decoded as { userId?: string }).userId || '');
    }
    const { id } = await context.params;
    const body = await request.json();
    const action = String(body.action || '').toLowerCase();
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot act on their resignation (403 NOT_ACTIVATED). Best-effort:
    // when the actor has no employee record (HR/admin) the gate passes.
    const essGateActor = await getAuthInfo(request);
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], String(essGateActor?.userId || decodedFallbackUserId || ''), essGateActor?.role);
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status });

    const comments = sanitizeMultiLineText(body.comments || body.rejectionReason, 2000);

    if (!['approve', 'reject', 'cancel', 'buyout', 'early_release', 'checklist', 'sync_checklist', 'extend'].includes(action)) {
      return NextResponse.json({ error: 'Action must be approve, reject, cancel, buyout, early_release, checklist, sync_checklist, or extend.' }, { status: 400 });
    }
    if (action === 'reject' && !comments) {
      return NextResponse.json({ error: 'A rejection reason is required.' }, { status: 400 });
    }

    const rows = await db.$queryRawUnsafe(`SELECT * FROM "Resignation" WHERE "id"=$1 LIMIT 1`, id) as ResignationRow[];
    const resignation = rows[0];
    if (!resignation) return NextResponse.json({ error: 'Resignation request not found.' }, { status: 404 });

    // BUG_486 / BUG_513 / BUG_541 / BUG_542 — make sure the additive columns
    // exist before any UPDATE touches them (ensureSchemaSynced is a no-op at
    // runtime; follow the inline-DDL pattern used by the collection routes).
    for (const sql of RESIGNATION_SYNC_STATEMENTS) {
      try { await db.$executeRawUnsafe(sql); } catch { /* already exists */ }
    }

    const actorId = auth?.userId || '';
    // HRMS_BUG_565 — the readable RES-nnn reference for every decision notification
    const resNo = String((resignation as { requestNo?: string | null }).requestNo || '').trim();
    const isAdmin = auth ? ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'].includes(auth.role) : false;
    const decisionDate = new Date();

    // ─── 'cancel' — employee self-withdrawal (identity gate first, as before) ───
    // HRMS_BUG_563 — scope is the caller's OWN request: the linked Employee row
    // of the resignation must belong to the acting user (token userId, also
    // via the legacy-token fallback when getAuthInfo returned nothing).
    if (action === 'cancel') {
      const actorUserId = String(auth?.userId || decodedFallbackUserId || '');
      const empRows = await db.$queryRawUnsafe(`SELECT "userId" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null }>;
      if (!empRows[0] || !actorUserId || empRows[0].userId !== actorUserId) {
        return NextResponse.json({ error: 'You can only withdraw your own resignation request.' }, { status: 403 });
      }
    }

    // Status gates — approve/reject/cancel behave exactly as before;
    // buyout / early release also work once notice is being served.
    if (action === 'buyout' || action === 'early_release' || action === 'checklist' || action === 'extend' || action === 'sync_checklist') {
      if (!['pending', 'pending_approval', 'approved', 'notice_period'].includes(resignation.status)) {
        return NextResponse.json({ error: `Resignation request is already ${resignation.status}.` }, { status: 409 });
      }
    } else if (!['pending', 'pending_approval'].includes(resignation.status)) {
      return NextResponse.json({ error: `Resignation request is already ${resignation.status}.` }, { status: 409 });
    }

    // ─── Employee Module rules — Probation & Notice settings (BUG_486) ───
    // BUG_542 — Onboarding & Separation steps build the clearance checklist.
    let pnRules: ProbationNoticeSection | null = null;
    let separationSteps: Parameters<typeof buildExitChecklistFromConfig>[0] = null;
    try {
      const rules = await getEmpModuleRules(db as unknown as EmpRulesDb, auth?.tenantId || null);
      pnRules = rules.probationNotice;
      separationSteps = rules.onboardingSeparation?.separation ?? null;
    } catch { /* defaults below */ }

    // BUG_544 — notice-period start policy (per tenant, Auto-actions card)
    const exitAuto: ExitAutoActions = normalizeExitAutoActions(
      await loadEmployeeSetting<Partial<ExitAutoActions>>(db as unknown as Record<string, unknown>, request, EXIT_AUTO_ACTIONS_KEY, { ...EXIT_AUTO_ACTIONS_DEFAULT }).catch(() => ({ ...EXIT_AUTO_ACTIONS_DEFAULT })),
    );

    const history = Array.isArray(resignation.approvalHistory)
      ? resignation.approvalHistory as Array<Record<string, unknown>>
      : [];
    const approvalCount = history.filter((h) => h?.action === 'approve').length;
    // BUG_543 — once HR adjusted the notice (buyout / extension / early release)
    // the stored dates are authoritative over the config projection.
    const noticeAdjusted =
      Boolean(resignation.buyoutDays)
      || history.some((h) => h?.action === 'extend' || h?.action === 'early_release');

    /** Stored checklist, upgraded in place to the config steps when it still lacks owners. */
    const effectiveChecklist = (): ExitChecklistStep[] => {
      const stored = parseExitChecklist(resignation.exitChecklist);
      if (checklistHasOwners(stored)) return stored;
      const rebuilt = buildExitChecklistFromConfig(
        separationSteps,
        { resignationDate: resignation.resignationDate, lastWorkingDate: resignation.lastWorkingDate, approvalDate: resignation.approvedAt },
        stored,
      );
      return checklistHasOwners(rebuilt) ? rebuilt : (stored.length ? stored : defaultExitChecklist());
    };

    // ─── §11.3 — Load the configurable resignation approval workflow ───
    // (moved above the cancel branch — BUG_486 withdrawal-window gating needs
    // the tier list to detect an already-recorded HR-tier approval)
    // BUG_513 — the row's tier snapshot (the chain the request actually
    // started with) wins, then the live config. The silent single-tier
    // fallback is GONE: an unconfigured workflow 409s on approve/reject below.
    let tiers: { approverType: string; approverUserId?: string; employeeId?: string; employeeName?: string; approverName?: string }[] = [];
    const snapshotTiers = parseJsonbArray((resignation as unknown as { approvalTiers: unknown }).approvalTiers) as unknown as Array<{ approverType?: string; approverUserId?: string; employeeId?: string; employeeName?: string; approverName?: string }>;
    if (snapshotTiers.length) {
      tiers = snapshotTiers
        .filter((t) => t && t.approverType)
        .map((t) => ({
          approverType: String(t.approverType),
          approverUserId: t.approverUserId,
          employeeId: t.employeeId,
          employeeName: t.employeeName,
          approverName: t.approverName,
        }));
    }
    if (tiers.length === 0 && auth?.tenantId) {
      const config = await db.employeeWorkflowConfig.findFirst({
        where: { tenantId: auth.tenantId, workflowType: 'resignation', isActive: true },
      });
      if (config?.config) {
        try {
          const parsed = JSON.parse(config.config);
          tiers = (parsed.tiers || []).map((t: { approverType: string; approverUserId?: string; employeeId?: string; employeeName?: string; approverName?: string }) => ({
            approverType: t.approverType,
            approverUserId: t.approverUserId,
            employeeId: t.employeeId,
            employeeName: t.employeeName,
            approverName: t.approverName,
          }));
        } catch { /* fall through — unconfigured */ }
      }
    }

    // ─── Cancel — enforce the configured withdrawal window (BUG_486) ───
    // withdrawalUntil === 'HR approval' → withdrawable until an HR-tier
    // approval is recorded; 'submission' → only before ANY approval.
    if (action === 'cancel') {
      const withdrawalUntil = String(pnRules?.withdrawalUntil || 'HR approval').toLowerCase();
      const hrTierIdx = tiers.findIndex((t) => ['hr_admin', 'tenant_admin', 'company_hr_admin'].includes(String(t.approverType)));
      const hrApproved = hrTierIdx >= 0 ? approvalCount > hrTierIdx : approvalCount > 0;
      if (withdrawalUntil === 'submission' && approvalCount > 0) {
        return NextResponse.json({ error: 'The withdrawal window has closed — this resignation has already been approved once (configured withdrawal window: submission).' }, { status: 403 });
      }
      if (withdrawalUntil !== 'submission' && hrApproved) {
        return NextResponse.json({ error: 'The withdrawal window has closed — an HR-level approval has already been recorded for this resignation.' }, { status: 403 });
      }

      // HRMS_BUG_282 — the decision entry records WHO acted (name + role)
      const cancelActorName = await actorNameOf(db as unknown as Parameters<typeof actorNameOf>[0], auth as DecisionActor | null, actorId);
      history.push({ action, actorId, actorName: cancelActorName, actorRole: roleLabelOf(auth?.role), comments: comments || 'Withdrawn by employee', decisionDate: decisionDate.toISOString() });
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "status"='cancelled',"rejectionReason"=$1,"approvalHistory"=$2::jsonb,"updatedAt"=NOW() WHERE "id"=$3`,
        comments || 'Withdrawn by employee',
        JSON.stringify(history),
        id,
      );
      await writeAuditLog(db, {
        userId: actorId,
        action: 'CANCEL_RESIGNATION_REQUEST',
        module: 'employees',
        // HRMS_BUG_280 — structured status change (old → new) + actor for the Edit Log
        details: JSON.stringify({ resignationId: id, requestNo: resNo || null, employeeId: resignation.employeeId, comments, decisionDate, oldStatus: resignation.status, newStatus: 'cancelled', actorName: cancelActorName, actorRole: roleLabelOf(auth?.role) }),
        targetEmployeeId: resignation.employeeId,
        section: 'Resignation',
        fieldName: 'status',
        oldValue: resignation.status,
        newValue: 'cancelled',
        requestId: id,
        reason: comments || null,
        approvalStatus: 'cancelled',
      });
      return NextResponse.json({ success: true, status: 'cancelled', decisionDate });
    }

    // ─── BUG_486 — Notice-period buyout (HR/admin, config-gated) ───
    if (action === 'buyout') {
      if (!isAdmin) {
        return NextResponse.json({ error: 'Only HR/Admin can apply a notice-period buyout.' }, { status: 403 });
      }
      if (pnRules && pnRules.buyout === false) {
        return NextResponse.json({ error: 'Notice buyout is disabled in the Probation & Notice settings.' }, { status: 409 });
      }
      const requested = Math.round(Number(body.buyoutDays));
      if (!Number.isFinite(requested) || requested <= 0) {
        return NextResponse.json({ error: 'A positive number of buyoutDays is required.' }, { status: 400 });
      }
      const noticeDays = Math.max(0, Number(resignation.noticePeriodDays) || 0);
      const buyoutDays = noticeDays > 0 ? Math.min(requested, noticeDays) : requested;
      // BUG_543 — LWD = current LWD − bought-out days (never earlier than the
      // resignation date + the notice days still to be served). The old
      // formula (today + remaining) left the LWD untouched for anyone already
      // mid-notice, so a buyout had no effect.
      const currentLwd = resignation.lastWorkingDate ? new Date(resignation.lastWorkingDate) : null;
      const baseLwd = currentLwd && !isNaN(currentLwd.getTime())
        ? currentLwd
        : addUtcDays(resignation.resignationDate || startOfTodayUtc(), noticeDays);
      const shortened = shiftUtcDays(baseLwd, -buyoutDays);
      const todayUtc = startOfTodayUtc();
      const effectiveLwd = shortened.getTime() < todayUtc.getTime() ? todayUtc : shortened;
      history.push({
        action: 'buyout',
        actorId,
        comments: comments || null,
        decisionDate: decisionDate.toISOString(),
        buyoutDays,
        lastWorkingDate: effectiveLwd.toISOString(),
      });
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "lastWorkingDate"=$1,"buyoutDays"=$2,"withdrawalReason"=COALESCE($3,"withdrawalReason"),"approvalHistory"=$4::jsonb,"updatedAt"=NOW() WHERE "id"=$5`,
        effectiveLwd,
        buyoutDays,
        comments || null,
        JSON.stringify(history),
        id,
      );
      await writeAuditLog(db, {
        userId: actorId,
        action: 'RESIGNATION_NOTICE_BUYOUT',
        module: 'employees',
        details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, buyoutDays, noticeDays, lastWorkingDate: effectiveLwd.toISOString() }),
        targetEmployeeId: resignation.employeeId,
        oldValue: resignation.lastWorkingDate ? new Date(resignation.lastWorkingDate).toISOString() : null,
        newValue: effectiveLwd.toISOString(),
        reason: comments || null,
        approvalStatus: resignation.status,
      });
      // Notify the employee
      try {
        const empRows = await db.$queryRawUnsafe(`SELECT "userId" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null }>;
        if (empRows[0]?.userId) {
          await createNotification({
            tenantId: auth?.tenantId || '',
            userId: empRows[0].userId,
            title: 'Notice Period Buyout Applied',
            message: `Your notice period was shortened by ${buyoutDays} day(s). Your last working date is now ${fmtIsoDate(effectiveLwd)}.`,
            type: 'info',
            category: 'workflow',
            link: '/employees/resignation',
          }).catch(() => null);
        }
      } catch { /* best-effort */ }
      return NextResponse.json({
        success: true,
        action: 'buyout',
        buyoutDays,
        lastWorkingDate: effectiveLwd.toISOString(),
        decisionDate,
      });
    }

    // ─── Notice Period Tracker — extend the notice period (HR/admin) ───
    // Symmetric to the buyout: moves the last working date LATER by N days
    // and bumps the stored noticePeriodDays so the tracker progress math
    // stays consistent. Applies immediately and is recorded in the approval
    // history + audit log (there is no separate extend-approval workflow).
    if (action === 'extend') {
      if (!isAdmin) {
        return NextResponse.json({ error: 'Only HR/Admin can extend a notice period.' }, { status: 403 });
      }
      const requested = Math.round(Number(body.extendDays));
      if (!Number.isFinite(requested) || requested <= 0) {
        return NextResponse.json({ error: 'A positive number of extendDays is required.' }, { status: 400 });
      }
      const noticeDays = Math.max(0, Number(resignation.noticePeriodDays) || 0);
      const newNoticeDays = noticeDays + requested;
      // Extended LWD = today + newNoticeDays, but never EARLIER than the
      // already-stored LWD (an extension can only push the date out).
      const newLwd = addUtcDays(startOfTodayUtc(), newNoticeDays);
      let effectiveLwd = newLwd;
      if (resignation.lastWorkingDate) {
        const currentLwd = new Date(resignation.lastWorkingDate);
        if (!isNaN(currentLwd.getTime()) && currentLwd.getTime() > effectiveLwd.getTime()) {
          effectiveLwd = currentLwd;
        }
      }
      history.push({
        action: 'extend',
        actorId,
        comments: comments || null,
        decisionDate: decisionDate.toISOString(),
        extendDays: requested,
        noticeDays: newNoticeDays,
        lastWorkingDate: effectiveLwd.toISOString(),
      });
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "lastWorkingDate"=$1,"noticePeriodDays"=$2,"withdrawalReason"=COALESCE($3,"withdrawalReason"),"approvalHistory"=$4::jsonb,"updatedAt"=NOW() WHERE "id"=$5`,
        effectiveLwd,
        newNoticeDays,
        comments || null,
        JSON.stringify(history),
        id,
      );
      await writeAuditLog(db, {
        userId: actorId,
        action: 'RESIGNATION_NOTICE_EXTEND',
        module: 'employees',
        details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, extendDays: requested, noticeDays: newNoticeDays, lastWorkingDate: effectiveLwd.toISOString() }),
        targetEmployeeId: resignation.employeeId,
        oldValue: resignation.lastWorkingDate ? new Date(resignation.lastWorkingDate).toISOString() : null,
        newValue: effectiveLwd.toISOString(),
        reason: comments || null,
        approvalStatus: resignation.status,
      });
      // Notify the employee
      try {
        const empRows = await db.$queryRawUnsafe(`SELECT "userId" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null }>;
        if (empRows[0]?.userId) {
          await createNotification({
            tenantId: auth?.tenantId || '',
            userId: empRows[0].userId,
            title: 'Notice Period Extended',
            message: `Your notice period was extended by ${requested} day(s). Your last working date is now ${fmtIsoDate(effectiveLwd)}.`,
            type: 'info',
            category: 'workflow',
            link: '/employees/resignation',
          }).catch(() => null);
        }
      } catch { /* best-effort */ }
      return NextResponse.json({
        success: true,
        action: 'extend',
        extendDays: requested,
        noticePeriodDays: newNoticeDays,
        lastWorkingDate: effectiveLwd.toISOString(),
        decisionDate,
      });
    }

    // ─── BUG_486 — Early release (HR/admin, config-gated) ───
    if (action === 'early_release') {
      if (!isAdmin) {
        return NextResponse.json({ error: 'Only HR/Admin can grant an early release.' }, { status: 403 });
      }
      if (pnRules && pnRules.earlyRelease === false) {
        return NextResponse.json({ error: 'Early release is disabled in the Probation & Notice settings.' }, { status: 409 });
      }
      const effRaw = body.effectiveDate ? new Date(String(body.effectiveDate)) : null;
      const effectiveDate = effRaw && !isNaN(effRaw.getTime()) ? effRaw : startOfTodayUtc();
      history.push({
        action: 'early_release',
        actorId,
        comments: comments || null,
        decisionDate: decisionDate.toISOString(),
        effectiveDate: effectiveDate.toISOString(),
      });
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "earlyRelease"=true,"lastWorkingDate"=$1,"withdrawalReason"=COALESCE($2,"withdrawalReason"),"approvalHistory"=$3::jsonb,"updatedAt"=NOW() WHERE "id"=$4`,
        effectiveDate,
        comments || null,
        JSON.stringify(history),
        id,
      );
      await writeAuditLog(db, {
        userId: actorId,
        action: 'RESIGNATION_EARLY_RELEASE',
        module: 'employees',
        details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, effectiveDate: effectiveDate.toISOString() }),
        targetEmployeeId: resignation.employeeId,
        oldValue: resignation.lastWorkingDate ? new Date(resignation.lastWorkingDate).toISOString() : null,
        newValue: effectiveDate.toISOString(),
        reason: comments || null,
        approvalStatus: resignation.status,
      });
      // Notify the employee
      try {
        const empRows = await db.$queryRawUnsafe(`SELECT "userId" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null }>;
        if (empRows[0]?.userId) {
          await createNotification({
            tenantId: auth?.tenantId || '',
            userId: empRows[0].userId,
            title: 'Early Release Granted',
            message: `Your early release was approved. Your last working date is now ${fmtIsoDate(effectiveDate)}.`,
            type: 'info',
            category: 'workflow',
            link: '/employees/resignation',
          }).catch(() => null);
        }
      } catch { /* best-effort */ }
      return NextResponse.json({
        success: true,
        action: 'early_release',
        lastWorkingDate: effectiveDate.toISOString(),
        decisionDate,
      });
    }

    // ─── BUG_542 — rebuild the clearance checklist from Onboarding & Separation ───
    // HR/admin only. Steps get their configured owners and fresh due dates;
    // done flags (and completion metadata) survive by step name.
    if (action === 'sync_checklist') {
      if (!isAdmin) {
        return NextResponse.json({ error: 'Only HR/Admin can rebuild the clearance checklist.' }, { status: 403 });
      }
      const checklist = effectiveChecklist();
      const rebuilt = buildExitChecklistFromConfig(
        separationSteps,
        { resignationDate: resignation.resignationDate, lastWorkingDate: resignation.lastWorkingDate, approvalDate: resignation.approvedAt },
        checklist,
      );
      const clearance = clearanceStatusOf(rebuilt);
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "exitChecklist"=$1::jsonb,"clearanceStatus"=$2,"updatedAt"=NOW() WHERE "id"=$3`,
        JSON.stringify(rebuilt), clearance, id,
      );
      await writeAuditLog(db, {
        userId: actorId,
        action: 'RESIGNATION_CHECKLIST_SYNC',
        module: 'employees',
        details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, steps: rebuilt.length, clearanceStatus: clearance }),
        targetEmployeeId: resignation.employeeId,
        oldValue: String(resignation.clearanceStatus || ''),
        newValue: clearance,
        approvalStatus: resignation.status,
      });
      return NextResponse.json({ success: true, action: 'sync_checklist', exitChecklist: rebuilt, clearanceStatus: clearance });
    }

    // ─── BUG_485 / BUG_542 — Clearance & Handover checklist toggle ───
    // HR / admin / reporting manager — and BUG_542: the resolved owner of the
    // configured step (Employee Configuration > Onboarding & Separation).
    if (action === 'checklist') {
      const item = String(body.item || '');
      const done = Boolean(body.done);
      const checklist = effectiveChecklist();
      const entry = checklist.find((c) => c.item === item);
      if (!entry) {
        return NextResponse.json({ error: `Unknown checklist item "${item}". Valid items: ${checklist.map((c) => c.item).join(', ')}.` }, { status: 400 });
      }
      // Owner candidates: the linked users of the tenant with their designation
      // / department, the reporting manager flagged, the employee flagged.
      const ownerRows = (await db.$queryRawUnsafe(
        `SELECT e."id" AS "employeeId", e."userId", u."role", des."title" AS "designation", d."name" AS "department",
                (e."id" = (SELECT m."id" FROM "Employee" x LEFT JOIN "Employee" m ON m."id" = x."reportingManagerId" WHERE x."id" = $1 LIMIT 1)) AS "isManager",
                (e."id" = $1) AS "isSelf"
           FROM "Employee" e
           LEFT JOIN "User" u ON u."id" = e."userId"
           LEFT JOIN "Designation" des ON des."id" = e."designationId"
           LEFT JOIN "Department" d ON d."id" = e."departmentId"
          WHERE e."userId" IS NOT NULL AND e."userId" <> ''
            AND ($2::text IS NULL OR u."tenantId" = $2::text)
          LIMIT 600`,
        resignation.employeeId,
        auth?.tenantId || null,
      ).catch(() => []) as Array<{ employeeId: string; userId: string | null; role: string | null; designation: string | null; department: string | null; isManager: boolean | null; isSelf: boolean | null }>);
      const candidates = ownerRows.map((r) => ({
        userId: String(r.userId || ''),
        role: r.role,
        designation: r.designation,
        department: r.department,
        isReportingManager: Boolean(r.isManager),
        isSelf: Boolean(r.isSelf),
      }));
      const isReportingManager = Boolean(candidates.some((c) => c.isReportingManager && c.userId === actorId));
      const isStepOwner = entry.owner
        ? matchStepOwnerUsers(entry.owner, candidates).includes(actorId)
        : false;
      if (!isAdmin && !isReportingManager && !isStepOwner) {
        return NextResponse.json({ error: 'Only HR, admin, the reporting manager or the step owner can update this clearance step.' }, { status: 403 });
      }
      entry.done = done;
      entry.completedAt = done ? decisionDate.toISOString() : null;
      entry.completedBy = done ? actorId : null;
      const clearance = clearanceStatusOf(checklist);
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "exitChecklist"=$1::jsonb,"clearanceStatus"=$2,"updatedAt"=NOW() WHERE "id"=$3`,
        JSON.stringify(checklist), clearance, id,
      );
      await writeAuditLog(db, {
        userId: actorId,
        action: 'RESIGNATION_CHECKLIST_UPDATE',
        module: 'employees',
        details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, item, done, clearanceStatus: clearance, owner: entry.owner || null, isStepOwner }),
        targetEmployeeId: resignation.employeeId,
        fieldName: item,
        oldValue: resignation.clearanceStatus || '',
        newValue: clearance,
        approvalStatus: resignation.status,
      });
      // BUG_542 — tell HR when the exit is ready for F&F (every step done)
      if (clearance === 'completed' && resignation.clearanceStatus !== 'completed') {
        try {
          const hrUsers = await db.user.findMany({
            where: { tenantId: auth?.tenantId || '', role: { in: ['hr_admin', 'company_hr_admin', 'admin'] }, status: 'active' },
            select: { id: true },
            take: 10,
          }).catch(() => []);
          for (const u of hrUsers) {
            await createNotification({
              tenantId: auth?.tenantId || '',
              userId: u.id,
              title: 'Clearance complete — ready for F&F',
              message: `${resignation.employeeName || 'Employee'} (${resignation.employeeCode || resignation.employeeId}) completed every clearance step${resignation.lastWorkingDate ? ` · LWD ${fmtIsoDate(resignation.lastWorkingDate)}` : ''}.`,
              type: 'info',
              category: 'workflow',
              link: '/employees/notice-period',
            }).catch(() => null);
          }
        } catch { /* non-critical */ }
      }
      return NextResponse.json({ success: true, action: 'checklist', item, done, exitChecklist: checklist, clearanceStatus: clearance });
    }

    // ─── Approve / Reject (contract unchanged — My Approvals depends on it) ───
    // BUG_513 — honest gate: with no configured chain (row snapshot + config
    // both empty) the request cannot be decided; ask HR to set the workflow up.
    if (tiers.length === 0) {
      return NextResponse.json({ error: 'Resignation workflow is not configured - set it up in Approval Workflow Settings' }, { status: 409 });
    }
    // Determine the current tier from the approval history (count prior
    // approvals) — BEFORE this decision is recorded, otherwise the first
    // approval always looked like the final tier (BUG_523 sequential chain).
    const priorApprovals = history.filter((h) => {
      const entry = h as { action?: string };
      return entry?.action === 'approve';
    }).length;
    const currentTierIndex = priorApprovals; // 0-indexed
    const currentTier = tiers[currentTierIndex];
    // HRMS_BUG_282 — every decision entry records the acting tier (1-based),
    // the actor's display name + role and the resulting status, so the ESS
    // timeline can show "HR Admin — Rejected · by <name> (<role>) · date · remarks".
    const decisionActorName = await actorNameOf(db as unknown as Parameters<typeof actorNameOf>[0], auth as DecisionActor | null, actorId);
    const decisionStatus = action === 'reject'
      ? 'rejected'
      : (currentTierIndex >= tiers.length - 1 ? 'approved' : 'pending_approval');
    history.push({
      action, actorId, actorName: decisionActorName, actorRole: roleLabelOf(auth?.role),
      tier: currentTierIndex + 1, status: decisionStatus,
      comments: comments || null, decisionDate: decisionDate.toISOString(),
    });

    // ─── Dynamic approver gate — only the CURRENT tier's resolved approver
    // (or the super_admin/tenant_admin/ceo override audience) may decide.
    // Without this check any authenticated user could approve/reject.
    let tierApproverIds: string[] = [];
    let tierLabel = String(currentTier?.approverName || 'the configured approver');
    try {
      const resolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, currentTier as WorkflowTier, resignation.employeeId);
      tierApproverIds = resolved.userIds || [];
      tierLabel = resolved.label || tierLabel;
    } catch { /* role fallback below */ }
    // HRMS_BUG_595 — sequential chain: a later-level approver (even an override admin,
    // e.g. Tenant Admin at L2 while HR Admin is L1) waits for the earlier level;
    // only an explicit member of the current tier may decide now.
    const meAuth = { userId: actorId, role: String(auth?.role || ''), employeeId: await employeeIdOfUser(db as unknown as Parameters<typeof employeeIdOfUser>[0], actorId) };
    const decision = await mayDecideAtCurrentTier(db as unknown as Parameters<typeof mayDecideAtCurrentTier>[0], meAuth, currentTier as WorkflowTier, tierApproverIds, tiers as WorkflowTier[], resignation.employeeId, currentTierIndex);
    if (!decision.allowed) {
      return NextResponse.json({ error: `This resignation is awaiting approval from: ${tierLabel}. You are not an approver at this stage.`, laterLevel: decision.laterLevel || undefined }, { status: 403 });
    }

    // ─── Reject ───
    if (action === 'reject') {
      const status = 'rejected';
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "status"=$1,"approvedById"=$2,"approvedAt"=$3,"decisionDate"=$3,"rejectionReason"=$4,"approvalHistory"=$5::jsonb,"updatedAt"=NOW() WHERE "id"=$6`,
        status, actorId, decisionDate, comments, JSON.stringify(history), id,
      );
      // §11.4 — Do NOT change Employee.status.  The doc explicitly says employment
      // status should not auto-change on resignation submission or rejection.
      const empRows = await db.$queryRawUnsafe(`SELECT "userId","email" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null; email: string }>;
      const recipient = empRows[0];
      let notification = null;
      if (recipient && recipient.userId) {
        notification = await createNotification({
          tenantId: auth?.tenantId || '',
          userId: recipient.userId,
          title: 'Resignation Rejected',
          message: `Your resignation ${resNo || 'request'} was rejected. Reason: ${comments}`,
          type: 'info',
          category: 'employee_lifecycle',
          link: '/employees/resignation',
        }).catch(() => null);
      }
      await writeAuditLog(db, {
        userId: actorId,
        action: 'REJECT_RESIGNATION_REQUEST',
        module: 'employees',
        // HRMS_BUG_280 — old → new status, actor and readable request number for the Edit Log
        details: JSON.stringify({ resignationId: id, requestNo: resNo || null, employeeId: resignation.employeeId, comments, decisionDate, tier: currentTierIndex + 1, oldStatus: resignation.status, newStatus: status, actorName: decisionActorName, actorRole: roleLabelOf(auth?.role) }),
        targetEmployeeId: resignation.employeeId,
        section: 'Resignation',
        fieldName: 'status',
        oldValue: resignation.status,
        newValue: status,
        requestId: id,
        reason: comments,
        approvalStatus: 'rejected',
      });
      return NextResponse.json({ success: true, status, decisionDate, rejectionReason: comments, notification });
    }

    // ─── Approve ───
    // Check if there are more tiers to go
    const isFinalTier = currentTierIndex >= tiers.length - 1;

    // BUG_513 — the admin finalize bypass is removed: only the CURRENT tier's
    // resolved approver (checked above) or the super_admin/tenant_admin/ceo
    // override audience (also checked above, matching gateLifecycleDecision)
    // may finalize — and only on the final tier.
    if (isFinalTier) {
      // Final approval
      const status = 'approved';
      // BUG_533 / BUG_543 / BUG_544 — the last working day is CALCULATED at
      // approval: LWD = (approval date | resignation date per the tenant's
      // notice-start policy) + notice days from the Probation & Notice config
      // for the employee's type / probation status / management level. Once HR
      // adjusted the notice (buyout / extension / early release) the stored
      // dates stay authoritative.
      let finalLwd: Date | string | null = resignation.lastWorkingDate ? new Date(resignation.lastWorkingDate) : null;
      let finalNoticeDays = Math.max(0, Number(resignation.noticePeriodDays) || 0);
      if (!noticeAdjusted) {
        try {
          const emp = await db.employee.findUnique({
            where: { id: resignation.employeeId },
            select: { employeeType: true, employeeStatus: true, isManagement: true, noticePeriodDays: true, dateOfJoining: true },
          }).catch(() => null);
          finalNoticeDays = computeNoticeDays({
            employmentType: emp?.employeeType,
            employeeStatus: emp?.employeeStatus,
            isManagement: emp?.isManagement,
            noticePeriodDays: emp?.noticePeriodDays,
            dateOfJoining: emp?.dateOfJoining,
            config: pnRules,
          });
          const resigDate = resignation.resignationDate ? new Date(resignation.resignationDate) : null;
          const base = exitAuto.noticeStarts === 'approval'
            ? startOfTodayUtc()
            : (resigDate && !isNaN(resigDate.getTime()) ? resigDate : startOfTodayUtc());
          finalLwd = addUtcDays(base, finalNoticeDays);
        } catch { /* keep the stored dates */ }
      }
      const approvedAt = new Date();
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "status"=$1,"approvedById"=$2,"approvedAt"=$3,"decisionDate"=$3,"lastWorkingDate"=COALESCE($4,"lastWorkingDate"),"noticePeriodDays"=$5,"approvalHistory"=$6::jsonb,"updatedAt"=NOW() WHERE "id"=$7`,
        status, actorId, approvedAt, finalLwd, finalNoticeDays, JSON.stringify(history), id,
      );

      // BUG_542 — the config-driven checklist is rebuilt on approval so the
      // 'Resignation approval' step completes and the due dates follow the
      // final LWD. Legacy owner-less lists are upgraded here as well.
      try {
        const checklist = parseExitChecklist(resignation.exitChecklist);
        const rebuilt = buildExitChecklistFromConfig(
          separationSteps,
          { resignationDate: resignation.resignationDate, lastWorkingDate: finalLwd, approvalDate: approvedAt },
          checklist,
        );
        if (checklistHasOwners(rebuilt)) {
          await db.$executeRawUnsafe(
            `UPDATE "Resignation" SET "exitChecklist"=$1::jsonb,"clearanceStatus"=$2,"updatedAt"=NOW() WHERE "id"=$3`,
            JSON.stringify(rebuilt), clearanceStatusOf(rebuilt), id,
          );
        }
      } catch { /* non-critical */ }

      // §11.4 — Do NOT auto-change Employee.status to 'resigned'.
      // The final exit process follows the company's configured separation workflow.
      // We only record the approval decision + optionally transition lifecycle.
      try {
        await transitionLifecycle(db, resignation.employeeId, 'exited', {
          actorUserId: actorId,
          actorName: auth?.email || null,
          reason: 'Resignation approved — final exit pending separation workflow',
          remarks: comments || null,
        });
      } catch {
        // Non-fatal — employee might not be in a state that allows this transition
      }

      const empRows = await db.$queryRawUnsafe(`SELECT "userId","email" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null; email: string }>;
      const recipient = empRows[0];
      // BUG_543 — report the LWD that was just calculated at approval
      const approvedLwd = finalLwd || resignation.lastWorkingDate;
      let notification = null;
      if (recipient && recipient.userId) {
        notification = await createNotification({
          tenantId: auth?.tenantId || '',
          userId: recipient.userId,
          title: 'Resignation Approved',
          message: `Your resignation ${resNo || 'request'} was approved. Notice period: ${finalNoticeDays} day(s). Last working date: ${approvedLwd ? new Date(approvedLwd).toLocaleDateString('en-IN') : 'TBD'}.`,
          type: 'info',
          category: 'employee_lifecycle',
          link: '/employees/resignation',
        }).catch(() => null);
      }
      await writeAuditLog(db, {
        userId: actorId,
        action: 'APPROVE_RESIGNATION_REQUEST',
        module: 'employees',
        // HRMS_BUG_280 — old → new status (the LWD recalculation stays in the details)
        details: JSON.stringify({ resignationId: id, requestNo: resNo || null, employeeId: resignation.employeeId, comments, decisionDate, tier: currentTierIndex + 1, finalTier: true, noticeDays: finalNoticeDays, lastWorkingDate: approvedLwd ? new Date(approvedLwd).toISOString() : null, previousLastWorkingDate: resignation.lastWorkingDate ? new Date(resignation.lastWorkingDate).toISOString() : null, noticeStarts: exitAuto.noticeStarts, oldStatus: resignation.status, newStatus: status, actorName: decisionActorName, actorRole: roleLabelOf(auth?.role) }),
        targetEmployeeId: resignation.employeeId,
        section: 'Resignation',
        fieldName: 'status',
        oldValue: resignation.status,
        newValue: status,
        requestId: id,
        reason: comments || null,
        approvalStatus: 'approved',
      });
      return NextResponse.json({ success: true, status, decisionDate, notification, finalized: true, noticeDays: finalNoticeDays, lastWorkingDate: approvedLwd ? new Date(approvedLwd).toISOString() : null });
    }

    // Intermediate tier approval — advance to next tier, keep status as pending_approval
    await db.$executeRawUnsafe(
      `UPDATE "Resignation" SET "status"='pending_approval',"approvalHistory"=$1::jsonb,"updatedAt"=NOW() WHERE "id"=$2`,
      JSON.stringify(history), id,
    );

    // Notify the next-tier approver
    const nextTier = tiers[currentTierIndex + 1];
    try {
      const nextResolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, nextTier as WorkflowTier, resignation.employeeId);
      for (const uid of nextResolved.userIds) {
        await createNotification({
          tenantId: auth?.tenantId || '',
          userId: uid,
          title: 'Resignation approval required',
          message: `Resignation request ${resNo || ''} from ${resignation.employeeName} (${resignation.employeeCode}) requires your approval (Tier ${currentTierIndex + 2}).`,
          type: 'info',
          category: 'employee_lifecycle',
          link: '/employees/resignation',
        }).catch(() => null);
      }
    } catch { /* notification is best-effort */ }

    await writeAuditLog(db, {
      userId: actorId,
      action: 'APPROVE_RESIGNATION_TIER',
      module: 'employees',
      // HRMS_BUG_280 — old → new status, actor and readable request number for the Edit Log
      details: JSON.stringify({ resignationId: id, requestNo: resNo || null, employeeId: resignation.employeeId, comments, decisionDate, tier: currentTierIndex + 1, advancedTo: currentTierIndex + 2, oldStatus: resignation.status, newStatus: 'pending_approval', actorName: decisionActorName, actorRole: roleLabelOf(auth?.role) }),
      targetEmployeeId: resignation.employeeId,
      section: 'Resignation',
      fieldName: 'status',
      oldValue: resignation.status,
      newValue: 'pending_approval',
      requestId: id,
      reason: comments || null,
      approvalStatus: 'pending',
    });

    return NextResponse.json({
      success: true,
      status: 'pending_approval',
      decisionDate,
      finalized: false,
      message: `Approved — advanced to Tier ${currentTierIndex + 2}`,
    });
  } catch (error) {
    console.error('Resignation decision error:', error);
    return NextResponse.json({ error: 'Failed to process resignation decision' }, { status: 500 });
  }
}
