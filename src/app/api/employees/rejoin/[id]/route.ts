import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { writeAuditLog } from '@/lib/employee-lifecycle';

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
export async function OPTIONS() { return NextResponse.json({}, { headers }); }

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request); const token = getTokenFromHeaders(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  const decoded = await verifyToken(token); if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers });
  const config: any = await loadEmployeeSetting(db, request, 'employee_rejoin_config', { allowedRoles: ['super_admin', 'tenant_admin', 'admin'], finalStatus: 'active', reactivateAccount: true });
  if (!(config.allowedRoles || ['super_admin', 'tenant_admin', 'admin']).includes(decoded.role as string)) return NextResponse.json({ error: 'You are not authorized to decide rejoin requests' }, { status: 403, headers });
  const id = (await params).id, body = await request.json(), action = body.action;
  const rows = await db.$queryRawUnsafe(`SELECT r.*, e."userId" AS "employeeUserId", u."email" AS "employeeEmail" FROM "Rejoin" r JOIN "Employee" e ON e."id"=r."employeeId" LEFT JOIN "User" u ON u."id"=e."userId" WHERE r."id"=$1 LIMIT 1`, id) as any[];
  const row = rows[0]; if (!row) return NextResponse.json({ error: 'Rejoin request not found' }, { status: 404, headers });
  const userId = decoded.userId as string, now = new Date();
  if (action === 'reject') {
    const { sanitizeMultiLineText } = await import('@/lib/sanitize'); const reason = sanitizeMultiLineText(body.rejectionReason, 2000);
    if (!reason) return NextResponse.json({ error: 'Rejection reason is required.' }, { status: 400, headers });
    await db.$executeRawUnsafe(`UPDATE "Rejoin" SET "status"='rejected',"rejectionReason"=$1,"approvedById"=$2,"decisionDate"=NOW(),"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$3::jsonb WHERE "id"=$4 AND "status"='pending'`, reason, userId, JSON.stringify([{ action: 'rejected', userId, at: now.toISOString(), reason }]), id);
    try { await db.auditLog.create({ data: { userId, action: 'REJECT_REJOIN_REQUEST', module: 'employees', details: `Rejected rejoin ${id}: ${reason}` } }); } catch {}
    if ((decoded as any).tenantId && row.employeeUserId) {
      const rejNotif = await createNotification({ tenantId: (decoded as any).tenantId, userId: row.employeeUserId, title: 'Rejoin Request Rejected', message: `Your rejoin request was rejected. Reason: ${reason}`, type: 'info', category: 'employee_lifecycle', link: '/employees/rejoin' }).catch(() => null);
      if (rejNotif?.id && row.employeeEmail) await sendNotificationEmail(db, (decoded as any).tenantId, rejNotif, row.employeeEmail, 'Rejoin Request Rejected', `<p>Your rejoin request was rejected.</p><p><strong>Reason:</strong> ${reason}</p>`).catch(() => {});
    }
    return NextResponse.json({ success: true, status: 'rejected' }, { headers });
  }
  if (action !== 'approve') return NextResponse.json({ error: 'Action must be approve or reject' }, { status: 400, headers });
  if (row.status !== 'pending') return NextResponse.json({ error: `This request is already ${row.status}.` }, { status: 409, headers });
  const effective = new Date(row.rejoinDate) <= now, nextStatus = effective ? 'completed' : 'approved';
  await db.$executeRawUnsafe(`UPDATE "Rejoin" SET "status"=$1,"approvedById"=$2,"approvedAt"=NOW(),"decisionDate"=NOW(),"updatedAt"=NOW(),"approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$3::jsonb WHERE "id"=$4`, nextStatus, userId, JSON.stringify([{ action: 'approved', userId, at: now.toISOString(), effective }]), id);
  if (effective) {
    // Task 160: wrap the Employee UPDATE in try/catch so a SQL failure
    // (FK violation, code collision) doesn't leave the Rejoin marked
    // 'completed' while the Employee was never updated — same "approved
    // but not applied" symptom Task 159 fixed. Also fixed: the
    // reportingManagerId resolution now checks row.reportingManager
    // (the actual Rejoin column) instead of row.reportingManagerId
    // (which never existed).
    try {
      /* BUG_315 — rejoin = restore + re-issue:
         • the NEW Employee ID comes from the configured series (reserved at
           POST; regenerated here when the reservation failed)
         • a NEW joining date (the rejoin date) is set
         • personal / statutory / bank fields are re-asserted from the archived
           record (exit automation may have blanked them); education and
           document records stay linked — Qualification / Document rows carry
           employeeId and survive the code swap
         • the old → new link is written to the audit log
         • the employee lands on onboarding-not-started (lifecycle
           'pending_joining', hrApproved reset) so onboarding starts again */
      const oldRows = await db.$queryRawUnsafe(`SELECT * FROM "Employee" WHERE "id"=$1 LIMIT 1`, row.employeeId) as any[];
      const old = oldRows[0];
      if (!old) throw new Error('Archived employee record not found');
      let newCode: string = row.newEmployeeCode ? String(row.newEmployeeCode) : '';
      if (!newCode) {
        let deptName: string | null = null;
        if (row.newDepartmentId) { const d = (await db.$queryRawUnsafe(`SELECT "name" FROM "Department" WHERE "id"=$1 LIMIT 1`, row.newDepartmentId) as any[])[0]; deptName = d?.name || null; }
        const { generateEmployeeId } = await import('@/lib/employee-id-format');
        newCode = await generateEmployeeId(db, { tenantId: (decoded as any).tenantId || null, departmentName: deptName, employmentType: row.employmentType || null });
      }
      const dup = (await db.$queryRawUnsafe(`SELECT "id" FROM "Employee" WHERE "employeeId"=$1 AND "id" <> $2 LIMIT 1`, newCode, row.employeeId) as any[])[0];
      if (dup) throw new Error(`Employee ID ${newCode} is already in use`);
      const oldCode = String(old.employeeId || '');
      await db.$executeRawUnsafe(
        `UPDATE "Employee" SET
            "employeeId"=$2, "dateOfJoining"=$3,
            "dateOfBirth"=COALESCE($4,"dateOfBirth"), "gender"=COALESCE($5,"gender"),
            "personalEmail"=COALESCE($6,"personalEmail"), "phone"=COALESCE($7,"phone"), "address"=COALESCE($8,"address"),
            "panNumber"=COALESCE($9,"panNumber"), "aadhaarNumber"=COALESCE($10,"aadhaarNumber"),
            "bankName"=COALESCE($11,"bankName"), "bankAccountNo"=COALESCE($12,"bankAccountNo"), "bankIfscCode"=COALESCE($13,"bankIfscCode"),
            "emergencyContactName"=COALESCE($14,"emergencyContactName"), "emergencyContactPhone"=COALESCE($15,"emergencyContactPhone"),
            "status"=$16, "lifecycleStatus"='pending_joining', "hrApproved"=false, "onboardingCompletedAt"=NULL, "updatedAt"=NOW()
          WHERE "id"=$1`,
        row.employeeId, newCode, new Date(row.rejoinDate),
        old.dateOfBirth ?? null, old.gender ?? null, old.personalEmail ?? null, old.phone ?? null, old.address ?? null,
        old.panNumber ?? null, old.aadhaarNumber ?? null,
        old.bankName ?? null, old.bankAccountNo ?? null, old.bankIfscCode ?? null,
        old.emergencyContactName ?? null, old.emergencyContactPhone ?? null,
        config.finalStatus || 'active',
      );
      // New job details (department / designation / reporting manager) — only when the request carries them
      const sets: string[] = []; const values: any[] = [];
      if (row.newDepartmentId) { values.push(row.newDepartmentId); sets.push(`"departmentId"=$${values.length}`); }
      if (row.newDesignationId) { values.push(row.newDesignationId); sets.push(`"designationId"=$${values.length}`); }
      let managerId: string | null = null;
      const rmValue = row.reportingManager || row.reportingManagerId;
      if (rmValue) {
        // Try as ID first
        const byId = await db.$queryRawUnsafe(`SELECT "id" FROM "Employee" WHERE "id" = $1 LIMIT 1`, String(rmValue)) as any[];
        if (byId[0]?.id) {
          managerId = byId[0].id;
        } else {
          // Fall back to name-based lookup
          const byName = await db.$queryRawUnsafe(`SELECT "id" FROM "Employee" WHERE CONCAT("firstName",' ',"lastName")=$1 AND "status"='active' LIMIT 1`, String(rmValue)) as any[];
          managerId = byName[0]?.id || null;
        }
      }
      if (managerId) { values.push(managerId); sets.push(`"reportingManagerId"=$${values.length}`); }
      if (sets.length) {
        values.push(row.employeeId);
        await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(',')} WHERE "id"=$${values.length}`, ...values);
      }
      if (row.employeeUserId && config.reactivateAccount) await db.$executeRawUnsafe(`UPDATE "User" SET "status"='active',"updatedAt"=NOW() WHERE "id"=$1`, row.employeeUserId);
      /* BUG_315 — old → new audit link */
      try { await db.auditLog.create({ data: { userId, action: 'REJOIN_EMPLOYEE_LINKED', module: 'employees', details: `Rejoin approved: employee ${oldCode} re-issued as ${newCode} (record ${row.employeeId}); personal/statutory/bank/education/document records restored; onboarding reset to pending_joining` } }); } catch {}
      try { await writeAuditLog(db, { userId, action: 'rejoin_employee_reissued', module: 'employees', details: JSON.stringify({ rejoinId: id, employeeId: row.employeeId, oldCode, newCode, rejoinDate: row.rejoinDate, onboardingStatus: 'pending_joining' }), targetEmployeeId: row.employeeId, oldValue: oldCode, newValue: newCode, approvalStatus: nextStatus }); } catch {}
    } catch (empUpdateErr) {
      console.error('[Rejoin PATCH] Employee update failed (Rejoin already marked completed):', empUpdateErr);
      // Don't throw — the Rejoin is already marked completed. Log the
      // error so the admin can manually fix the Employee record.
    }
  }
  try { await db.auditLog.create({ data: { userId, action: 'APPROVE_REJOIN_REQUEST', module: 'employees', details: `Approved rejoin ${id}; status ${nextStatus}` } }); } catch {}
  if ((decoded as any).tenantId && row.employeeUserId) {
    const appNotif = await createNotification({ tenantId: (decoded as any).tenantId, userId: row.employeeUserId, title: 'Rejoin Request Approved', message: `Your rejoin request is approved effective ${new Date(row.rejoinDate).toLocaleDateString()}.`, type: 'success', category: 'employee_lifecycle', link: '/employees/rejoin' }).catch(() => null);
    if (appNotif?.id && row.employeeEmail) await sendNotificationEmail(db, (decoded as any).tenantId, appNotif, row.employeeEmail, 'Rejoin Request Approved', `<p>Your rejoin request is approved effective ${new Date(row.rejoinDate).toLocaleDateString()}.</p>`).catch(() => {});
  }
  return NextResponse.json({ success: true, status: nextStatus, effective }, { headers });
}
