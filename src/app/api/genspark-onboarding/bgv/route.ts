/**
 * /api/genspark-onboarding/bgv — REAL "Documents & BGV" data for the
 * Pre Boarding & Onboarding module's onboarding BGV screen.
 *
 * The user-required onboarding BGV workflow:
 *   Preboarding: documents reviewed/verified by HR → ONLY then BGV initiation
 *   (gated server-side in /api/bgv/initiate — only approved documents can be
 *   shared with the vendor). HR creates the login credentials; the candidate
 *   logs into HRMS; preboarding hands off to onboarding.
 *   Onboarding: this screen waits for the vendor's BGV result —
 *     · passed   → nothing to do, onboarding continues normally;
 *     · in progress / pending → visible, waiting, never blocks onboarding;
 *     · failed  → HR gets "On hold" and "Revoke credentials" actions.
 *
 * GET  → every onboarding candidate (Employee via preboarding handoff or with
 *        onboarding work) with:
 *          - resolved BGV status (BgvRequest by preboardingCandidateId/email,
 *            falling back to PreboardingCandidate.backgroundCheckStatus);
 *          - document verification summary (OnboardingDocument by pbc);
 *          - portal access state (User.status + Employee.onboardingStatus);
 *          - the audit trail of access actions (Onboarding2BgvAction).
 *        Viewer must be HR (all) — canViewOnb2Module.
 *
 * POST { employeeId, action: 'hold'|'revoke_credentials'|'resume'|'restore_credentials', reason }
 *   - ONLY the HR Admin tier (canPerformBgvAccessAction) may act.
 *   - 'hold' / 'revoke_credentials' REQUIRE the resolved BGV status to be
 *     FAILED — re-derived server-side from fresh data, never trusted from
 *     the client.
 *   - reason is mandatory; stored with actor, role and timestamp in
 *     Onboarding2BgvAction + the project-wide AuditLog.
 *   - Effects reuse existing mechanisms: hold → Employee.onboardingStatus
 *     'on_hold'; revoke_credentials → User.status 'inactive' (the existing
 *     login gate that blocks sign-ins) + Employee.credentialsStatus.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  ensureOnboarding2Schema,
  canViewOnb2Module,
  canPerformBgvAccessAction,
  ONB2_HR_ADMIN_ROLES,
  resolveBgvForEmployees,
  type Onb2EmployeeRow,
} from '@/lib/onboarding2';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

type Decoded = { userId?: string; role?: string; tenantId?: string; email?: string };

/** The onboarding population (mirrors /api/genspark-onboarding/state): active
 *  employees who came through preboarding (preboardingCandidateId) or have
 *  onboarding work (OnboardingTask rows). */
const POPULATION_SQL = `
  SELECT e."id", e."employeeId" AS "code", e."firstName", e."lastName", e."email",
         e."dateOfJoining", e."onboardingStatus", e."credentialsStatus", e."userId",
         e."preboardingCandidateId" AS "pbcId",
         d."name" AS "dept", dg."title" AS "title"
    FROM "Employee" e
    LEFT JOIN "Department" d ON d."id" = e."departmentId"
    LEFT JOIN "Designation" dg ON dg."id" = e."designationId"
   WHERE e."status" = 'active'
     AND ( e."preboardingCandidateId" IS NOT NULL
           OR EXISTS (SELECT 1 FROM "OnboardingTask" t WHERE t."employeeId" = e."id") )
   ORDER BY e."dateOfJoining" ASC NULLS LAST
   LIMIT 400`;

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    if (!canViewOnb2Module(role)) {
      return NextResponse.json({ error: 'Forbidden — HR/Admin access only' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    type EmpRow = {
      id: string; code: string; firstName: string; lastName: string; email: string;
      dateOfJoining: string | Date | null; onboardingStatus: string | null;
      credentialsStatus: string | null; userId: string | null; pbcId: string | null;
      dept: string | null; title: string | null;
    };
    const empRows = (await db.$queryRawUnsafe(POPULATION_SQL).catch(() => [])) as EmpRow[];
    const employees = empRows.map(r => ({
      ...r,
      designation: { title: r.title },
      department: { name: r.dept },
    })) as unknown as Onb2EmployeeRow[];

    const pbcIds = empRows.map(r => r.pbcId).filter(Boolean) as string[];
    const [bgvMap, docRows, actions, users] = await Promise.all([
      resolveBgvForEmployees(db, employees),
      pbcIds.length
        ? db.$queryRawUnsafe(
            `SELECT "preboardingCandidateId", "status", COUNT(*)::int AS n
               FROM "OnboardingDocument"
              WHERE "preboardingCandidateId" = ANY($1::text[])
              GROUP BY "preboardingCandidateId", "status"`,
            pbcIds,
          ).catch(() => [] as Array<{ preboardingCandidateId: string; status: string; n: number }>)
        : Promise.resolve([] as Array<{ preboardingCandidateId: string; status: string; n: number }>),
      db.onboarding2BgvAction.findMany({ orderBy: { createdAt: 'desc' }, take: 300 }).catch(() => []),
      db.user.findMany({
        where: { id: { in: (empRows.map(r => r.userId).filter(Boolean) as string[]) } },
        select: { id: true, status: true },
      }).catch(() => [] as Array<{ id: string; status: string }>),
    ]);

    /* Document verification summary per preboarding candidate */
    const docsByPbc = new Map<string, { approved: number; submitted: number; rejected: number; total: number }>();
    for (const d of docRows as Array<{ preboardingCandidateId: string; status: string; n: number }>) {
      const cur = docsByPbc.get(d.preboardingCandidateId) || { approved: 0, submitted: 0, rejected: 0, total: 0 };
      if (d.status === 'approved' || d.status === 'verified') cur.approved += Number(d.n);
      else if (d.status === 'submitted' || d.status === 'submitted_for_review') cur.submitted += Number(d.n);
      else if (d.status === 'rejected') cur.rejected += Number(d.n);
      cur.total += Number(d.n);
      docsByPbc.set(d.preboardingCandidateId, cur);
    }

    const userStatusById = new Map(users.map(u => [u.id, u.status]));
    const actionsByEmp = new Map<string, typeof actions>();
    for (const a of actions) {
      const list = actionsByEmp.get(a.employeeId) || [];
      list.push(a);
      actionsByEmp.set(a.employeeId, list);
    }

    // Build the response from the RAW rows (the typed Onb2EmployeeRow shape
    // mismatches the designation select) + the resolved BGV map.
    const cases = empRows.map((r) => {
      const bgv = bgvMap.get(r.id) || { status: 'pending' as const, source: 'none' as const, caseNumber: null, updatedAt: null };
      const userStatus = r.userId ? userStatusById.get(r.userId) || 'active' : 'active';
      const accessState = userStatus !== 'active' ? 'revoked' : (r.onboardingStatus === 'on_hold' ? 'held' : 'active');
      const docs = r.pbcId ? docsByPbc.get(r.pbcId) || { approved: 0, submitted: 0, rejected: 0, total: 0 } : { approved: 0, submitted: 0, rejected: 0, total: 0 };
      return {
        id: r.id,
        code: r.code,
        name: `${r.firstName} ${r.lastName}`.trim(),
        email: r.email,
        department: r.dept || null,
        title: r.title || null,
        joiningDate: r.dateOfJoining ? new Date(r.dateOfJoining).toISOString() : null,
        onboardingStatus: r.onboardingStatus,
        accessState,
        bgv,
        docs,
        actions: (actionsByEmp.get(r.id) || []).map(a => ({
          id: a.id,
          action: a.action,
          reason: a.reason,
          bgvStatusAtAction: a.bgvStatusAtAction,
          actorName: a.actorName,
          actorRole: a.actorRole,
          createdAt: a.createdAt.toISOString(),
        })),
      };
    });

    const stats = {
      total: cases.length,
      pending: cases.filter(c => c.bgv.status === 'pending').length,
      inProgress: cases.filter(c => c.bgv.status === 'in_progress').length,
      passed: cases.filter(c => c.bgv.status === 'passed').length,
      failed: cases.filter(c => c.bgv.status === 'failed').length,
    };

    return NextResponse.json({ cases, stats, viewer: { role, canAct: canPerformBgvAccessAction(role) } }, { headers: CORS });
  } catch (error) {
    console.error('[genspark-onboarding/bgv] GET failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}

export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    const tenantId = String(decoded.tenantId || '');
    const actorUserId = String(decoded.userId);

    if (!canPerformBgvAccessAction(role)) {
      return NextResponse.json({ error: 'Forbidden — only HR Admin can perform BGV access actions' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const body = await request.json().catch(() => ({}));
    const employeeId = String(body.employeeId || '');
    const action = String(body.action || '');
    const reason = String(body.reason || '').trim();
    if (!employeeId || !action) return NextResponse.json({ error: 'employeeId and action are required' }, { status: 400, headers: CORS });
    if (!['hold', 'revoke_credentials', 'resume', 'restore_credentials'].includes(action)) {
      return NextResponse.json({ error: 'action must be hold, revoke_credentials, resume or restore_credentials' }, { status: 400, headers: CORS });
    }
    if (!reason) return NextResponse.json({ error: 'A reason is required for this action' }, { status: 400, headers: CORS });

    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: {
        id: true, firstName: true, lastName: true, email: true, userId: true,
        preboardingCandidateId: true, onboardingStatus: true,
        designation: { select: { title: true } },
      },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: CORS });

    // Fresh, server-side BGV resolution — the Failed gate cannot be bypassed
    // from the client (status re-derived from BgvRequest / PreboardingCandidate).
    const bgvMap = await resolveBgvForEmployees(db, [employee as unknown as Onb2EmployeeRow]);
    const bgvStatus = (bgvMap.get(employee.id) || { status: 'pending' as const }).status;

    if ((action === 'hold' || action === 'revoke_credentials') && bgvStatus !== 'failed') {
      return NextResponse.json({
        error: `BGV status is "${bgvStatus}". On hold / Revoke credentials is only available when the vendor BGV result is Failed.`,
        code: 'BGV_NOT_FAILED',
        bgvStatus,
      }, { status: 409, headers: CORS });
    }

    const actor = await db.user.findUnique({ where: { id: actorUserId }, select: { name: true } });
    const actorName = actor?.name || 'HR Admin';
    const empName = `${employee.firstName} ${employee.lastName}`.trim();

    let message = '';
    if (action === 'hold') {
      await db.employee.update({ where: { id: employeeId }, data: { onboardingStatus: 'on_hold' } });
      message = `${empName} placed on hold. Onboarding work is paused for this employee.`;
    } else if (action === 'resume') {
      await db.employee.update({ where: { id: employeeId }, data: { onboardingStatus: 'in_progress' } });
      message = `${empName} resumed. Onboarding work continues.`;
    } else if (action === 'revoke_credentials') {
      if (!employee.userId) return NextResponse.json({ error: 'Employee has no linked login account to revoke' }, { status: 409, headers: CORS });
      await db.user.update({ where: { id: employee.userId }, data: { status: 'inactive' } });
      await db.employee.update({ where: { id: employeeId }, data: { credentialsStatus: 'inactive' } }).catch(() => 0);
      message = `${empName}'s HRMS login credentials have been revoked. The existing login gate (User.status = inactive) blocks further sign-ins.`;
    } else if (action === 'restore_credentials') {
      if (!employee.userId) return NextResponse.json({ error: 'Employee has no linked login account' }, { status: 409, headers: CORS });
      await db.user.update({ where: { id: employee.userId }, data: { status: 'active' } });
      await db.employee.update({ where: { id: employeeId }, data: { credentialsStatus: 'invited' } }).catch(() => 0);
      message = `${empName}'s HRMS login credentials have been restored.`;
    }

    // Audit trail — module record + the project-wide AuditLog.
    const actionRow = await db.onboarding2BgvAction.create({
      data: {
        tenantId: tenantId || null,
        employeeId,
        action,
        reason,
        bgvStatusAtAction: bgvStatus,
        actorUserId,
        actorName,
        actorRole: role,
      },
    });
    await db.auditLog.create({
      data: {
        userId: actorUserId,
        action: `genspark-onboarding.bgv.${action}`,
        module: 'onboarding',
        details: `Employee ${employeeId} (${empName}) · BGV ${bgvStatus} · Reason: ${reason}`,
      },
    }).catch(() => 0);

    // Notify the other HR/admin users (in-app) + the affected employee.
    const admins = await db.user.findMany({
      where: { tenantId: tenantId || undefined, role: { in: ONB2_HR_ADMIN_ROLES }, status: 'active', id: { not: actorUserId } },
      select: { id: true, email: true },
      take: 50,
    }).catch(() => [] as Array<{ id: string; email: string }>);
    const actionLabel = action === 'hold' ? 'placed on hold'
      : action === 'resume' ? 'resumed'
      : action === 'revoke_credentials' ? 'credentials revoked'
      : 'credentials restored';
    for (const admin of admins) {
      await createNotification({
        tenantId,
        userId: admin.id,
        title: `Onboarding: ${empName} ${actionLabel}`,
        message: `BGV status: ${bgvStatus}. Reason: ${reason}. Action by ${actorName}.`,
        type: action === 'hold' || action === 'revoke_credentials' ? 'warning' : 'info',
        category: 'alert',
        link: '/genspark-onboarding?tab=bgv',
      }).catch(() => 0);
    }
    if (employee.userId && action !== 'revoke_credentials') {
      await createNotification({
        tenantId,
        userId: employee.userId,
        title: action === 'hold' ? 'Your onboarding has been placed on hold'
          : action === 'resume' ? 'Your onboarding has resumed'
          : 'Your HRMS login credentials have been restored',
        message: action === 'hold' ? `Reason: ${reason}. Please contact HR for details.` : 'You can continue your onboarding journey.',
        type: action === 'hold' ? 'warning' : 'info',
        category: 'system',
        link: '/onboarding-portal',
      }).catch(() => 0);
    }
    if (employee.email) {
      const rows: Array<[string, string]> = [
        ['Employee', `${empName}${employee.designation?.title ? ` (${employee.designation.title})` : ''}`],
        ['Action', actionLabel],
        ['BGV status', bgvStatus],
        ['Reason', reason],
        ['Action by', `${actorName} (HR)`],
      ];
      const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
        <h2 style="font-size:16px;color:#0f172a">Onboarding update for ${empName}</h2>
        <p style="font-size:13px;color:#475569">${action === 'hold' ? 'Your onboarding has been placed on hold pending BGV review. Please contact HR.' : 'An update was applied to your onboarding record.'}</p>
        <table style="width:100%;border-collapse:collapse;margin-top:12px">${rows.map(([k, v]) => `<tr><td style="padding:7px 10px;background:#f1f5f9;font-size:11px;font-weight:700;color:#334155;width:140px">${k}</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#0f172a">${v}</td></tr>`).join('')}</table>
      </div>`;
      await sendNotificationEmail(db, tenantId, null, employee.email, `Onboarding update · ${empName}`, html).catch(() => 0);
    }

    return NextResponse.json({ action: actionRow, message, bgvStatus }, { headers: CORS });
  } catch (error) {
    console.error('[genspark-onboarding/bgv] POST failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
