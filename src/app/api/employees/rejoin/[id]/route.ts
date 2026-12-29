/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle and raw-SQL rows are consumed as any (mirrors the sibling lifecycle routes) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { applyRejoin, ensureRejoinColumns } from '@/lib/rejoin';

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
export async function OPTIONS() { return NextResponse.json({}, { headers }); }

/**
 * Legacy approval path for Rejoin rows created BEFORE HRMS_BUG_570/586 (new
 * submissions are applied immediately by POST). Approval now runs the SAME
 * shared implementation (src/lib/rejoin.ts): grace period → reinstate on the
 * same ID, else rejoin with a new series ID; old ID archived and linked
 * (HRMS_BUG_584/587); onboarding restarted.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request); const token = getTokenFromHeaders(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  const decoded = await verifyToken(token); if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers });
  const config: any = await loadEmployeeSetting(db, request, 'employee_rejoin_config', { allowedRoles: ['super_admin', 'tenant_admin', 'admin'], finalStatus: 'active', reactivateAccount: true });
  if (!(config.allowedRoles || ['super_admin', 'tenant_admin', 'admin']).includes(decoded.role as string)) return NextResponse.json({ error: 'You are not authorized to decide rejoin requests' }, { status: 403, headers });
  const id = (await params).id, body = await request.json(), action = body.action;
  await ensureRejoinColumns(db);
  const rows = await db.$queryRawUnsafe(`SELECT r.*, e."userId" AS "employeeUserId", u."email" AS "employeeEmail" FROM "Rejoin" r JOIN "Employee" e ON e."id"=r."employeeId" LEFT JOIN "User" u ON u."id"=e."userId" WHERE r."id"=$1 LIMIT 1`, id) as any[];
  const row = rows[0]; if (!row) return NextResponse.json({ error: 'Rejoin request not found' }, { status: 404, headers });
  const userId = decoded.userId as string, now = new Date();
  if (action === 'reject') {
    const { sanitizeMultiLineText } = await import('@/lib/sanitize'); const reason = sanitizeMultiLineText(body.rejectionReason, 2000);
    if (!reason) return NextResponse.json({ error: 'Rejection reason is required.' }, { status: 400, headers });
    await db.$executeRawUnsafe(`UPDATE "Rejoin" SET "status"='rejected',"rejectionReason"=$1,"approvedById"=$2,"decisionDate"=NOW(),"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$3::jsonb WHERE "id"=$4 AND "status" IN ('pending','processing')`, reason, userId, JSON.stringify([{ action: 'rejected', userId, at: now.toISOString(), reason }]), id);
    try { await db.auditLog.create({ data: { userId, action: 'REJECT_REJOIN_REQUEST', module: 'employees', details: `Rejected rejoin ${id}: ${reason}` } }); } catch {}
    if ((decoded as any).tenantId && row.employeeUserId) {
      const rejNotif = await createNotification({ tenantId: (decoded as any).tenantId, userId: row.employeeUserId, title: 'Rejoin Request Rejected', message: `Your rejoin request was rejected. Reason: ${reason}`, type: 'info', category: 'employee_lifecycle' as never, link: '/employees/rejoin' }).catch(() => null);
      if (rejNotif?.id && row.employeeEmail) await sendNotificationEmail(db, (decoded as any).tenantId, rejNotif, row.employeeEmail, 'Rejoin Request Rejected', `<p>Your rejoin request was rejected.</p><p><strong>Reason:</strong> ${reason}</p>`).catch(() => {});
    }
    return NextResponse.json({ success: true, status: 'rejected' }, { headers });
  }
  if (action !== 'approve') return NextResponse.json({ error: 'Action must be approve or reject' }, { status: 400, headers });
  if (row.status !== 'pending' && row.status !== 'processing') return NextResponse.json({ error: `This request is already ${row.status}.` }, { status: 409, headers });
  const tenantId = String((decoded as any).tenantId || '') || null;
  let result;
  try {
    result = await applyRejoin({
      db, tenantId, actorId: userId, rejoinRowId: id, employeeId: row.employeeId,
      rejoinDate: row.rejoinDate, departmentId: String(row.newDepartmentId || ''), designationId: String(row.newDesignationId || ''),
      employmentType: row.employmentType || null, reportingManager: row.reportingManager || null,
      serviceContinuity: row.serviceContinuity === 'continuous', leaveBalanceCarryForward: Boolean(row.leaveBalanceCarryForward),
      rejoinReason: row.rejoinReason || null, newEmployeeCode: row.newEmployeeCode || null,
      finalStatus: config.finalStatus || 'active', reactivateAccount: config.reactivateAccount !== false, now,
    });
  } catch (applyErr) {
    const msg = applyErr instanceof Error ? applyErr.message : String(applyErr);
    console.error('[Rejoin PATCH] apply failed:', msg);
    return NextResponse.json({ error: msg || 'The rejoin could not be applied.' }, { status: 409, headers });
  }
  try { await db.auditLog.create({ data: { userId, action: 'APPROVE_REJOIN_REQUEST', module: 'employees', details: `Approved rejoin ${id} (${result.mode}) — ${result.oldCode} → ${result.newCode}` } }); } catch {}
  if (tenantId && row.employeeUserId) {
    const appNotif = await createNotification({ tenantId, userId: row.employeeUserId, title: 'Rejoin Request Approved', message: `Your rejoin request is approved effective ${new Date(row.rejoinDate).toLocaleDateString()}. Your Employee ID is ${result.newCode}.`, type: 'success', category: 'employee_lifecycle' as never, link: '/employees/rejoin' }).catch(() => null);
    if (appNotif?.id && row.employeeEmail) await sendNotificationEmail(db, tenantId, appNotif, row.employeeEmail, 'Rejoin Request Approved', `<p>Your rejoin request is approved effective ${new Date(row.rejoinDate).toLocaleDateString()}.</p>`).catch(() => {});
  }
  return NextResponse.json({ success: true, status: 'completed', effective: true, mode: result.mode, oldEmployeeCode: result.oldCode, newEmployeeCode: result.newCode }, { headers });
}
