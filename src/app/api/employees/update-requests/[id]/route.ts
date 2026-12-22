/**
 * Employee Update Request detail + actions API
 *
 *   GET   /api/employees/update-requests/[id] — full detail with approval timeline
 *   PATCH /api/employees/update-requests/[id] — approve / reject / cancel
 *     { action: 'approve', comments }  — current-tier approver (or admin)
 *     { action: 'reject', comments }   — any tier approver (or admin)
 *     { action: 'cancel' }             — request owner, while pending
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { PROFILE_SECTION_REQUESTS, applyProfileSectionChange, RELATION_FIELD_LABELS, resolveRelationValueToId, PERSONAL_SECTION_JSON_FIELDS } from '@/lib/employee-update-request';
import { writeAuditLog } from '@/lib/employee-lifecycle';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const { id } = await params;

    const request = await db.employeeUpdateRequest.findUnique({
      where: { id },
      include: {
        employee: { select: { id: true, firstName: true, lastName: true, employeeId: true, email: true } },
        approvalSteps: { orderBy: { tier: 'asc' } },
      },
    });
    if (!request) return NextResponse.json({ error: 'Request not found' }, { status: 404, headers: corsHeaders() });
    return NextResponse.json({ request }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Update request GET error:', error);
    return NextResponse.json({ error: 'Failed' }, { status: 500, headers: corsHeaders() });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const { id } = await params;
    const body = await req.json();
    const action = String(body.action || '');
    const comments = sanitizeMultiLineText(body.comments, 500);
    const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'].includes(auth.role);

    const updateRequest = await db.employeeUpdateRequest.findUnique({
      where: { id },
      include: { approvalSteps: { orderBy: { tier: 'asc' } } },
    });
    if (!updateRequest) return NextResponse.json({ error: 'Request not found' }, { status: 404, headers: corsHeaders() });

    // ─── §10.3 Submit a draft (employee converts draft → pending) ───
    if (action === 'submit') {
      if (updateRequest.requestedById !== auth.userId && !isAdmin) {
        return NextResponse.json({ error: 'Only the requester can submit a draft' }, { status: 403, headers: corsHeaders() });
      }
      if (updateRequest.status !== 'draft') {
        return NextResponse.json({ error: `Cannot submit a request that is ${updateRequest.status}` }, { status: 400, headers: corsHeaders() });
      }
      // Delegate to the shared engine to set up the approval chain
      try {
        const { applyEmployeeFieldChange } = await import('@/lib/employee-update-request');
        await applyEmployeeFieldChange(db as Record<string, any>, {
          auth: { userId: auth.userId, role: auth.role, tenantId: auth.tenantId },
          employeeId: updateRequest.employeeId,
          fieldName: updateRequest.fieldName,
          newValue: updateRequest.newValue,
          reason: updateRequest.reason || undefined,
          documentId: updateRequest.documentId || null,
          origin: req.headers.get('origin'),
          req,
          existingRequestId: id,
        });
        return NextResponse.json({ message: 'Draft submitted for approval', finalized: false }, { headers: corsHeaders() });
      } catch (submitErr) {
        console.error('Draft submit error:', submitErr);
        return NextResponse.json({ error: 'Failed to submit draft' }, { status: 500, headers: corsHeaders() });
      }
    }

    // ─── Cancel (owner only, while pending or draft) ───
    if (action === 'cancel') {
      if (updateRequest.requestedById !== auth.userId && !isAdmin) {
        return NextResponse.json({ error: 'Only the requester or admin can cancel' }, { status: 403, headers: corsHeaders() });
      }
      if (!['pending', 'draft'].includes(updateRequest.status)) {
        return NextResponse.json({ error: `Cannot cancel a request that is ${updateRequest.status}` }, { status: 400, headers: corsHeaders() });
      }
      await db.employeeUpdateRequest.update({
        where: { id },
        data: { status: 'cancelled', approverComments: comments },
      });
      await (db as any).employeeUpdateApprovalStep.updateMany({
        where: { updateRequestId: id, status: 'pending' },
        data: { status: 'skipped', comments: 'Request cancelled', actedAt: new Date() },
      });
      // BUG_450 — withdrawn requests land in the audit log so the employee
      // and HR can see who withdrew what and when.
      try {
        await writeAuditLog(db as any, {
          userId: auth.userId,
          action: 'update_request_withdrawn',
          module: 'employees',
          details: `Withdrawn: ${updateRequest.fieldLabel || updateRequest.fieldName}`,
          targetEmployeeId: updateRequest.employeeId,
          section: updateRequest.category,
          fieldName: updateRequest.fieldName,
          oldValue: updateRequest.oldValue || null,
          newValue: updateRequest.newValue || null,
          reason: comments || 'Withdrawn by employee',
          requestId: id,
          approvalStatus: 'withdrawn',
        });
      } catch { /* non-fatal */ }
      return NextResponse.json({ message: 'Request cancelled' }, { headers: corsHeaders() });
    }

    // ─── §10.3 Send Back for Correction (approver returns to employee) ───
    if (action === 'send_back' || action === 'needs_correction') {
      // Task 88: include the decision-maker's name in employee notifications.
      const actor = await db.user.findUnique({ where: { id: auth.userId }, select: { name: true, email: true } }).catch(() => null);
      const approverName = (actor as { name?: string | null; email?: string | null } | null)?.name
        || (actor as { email?: string | null } | null)?.email
        || 'Admin';
      if (!isAdmin && !(updateRequest.approverUserId === auth.userId)) {
        return NextResponse.json({ error: 'Only an approver or admin can send back for correction' }, { status: 403, headers: corsHeaders() });
      }
      if (!comments) {
        return NextResponse.json({ error: 'Correction remarks are required when sending back (§10.3)' }, { status: 400, headers: corsHeaders() });
      }
      await db.employeeUpdateRequest.update({
        where: { id },
        data: { status: 'needs_correction', approverComments: comments, approverUserId: auth.userId },
      });
      await (db as any).employeeUpdateApprovalStep.updateMany({
        where: { updateRequestId: id, status: 'pending' },
        data: { status: 'skipped', comments: `Sent back for correction: ${comments}`, actedAt: new Date() },
      });
      // Notify the requester
      try {
        if (auth.tenantId) {
          const { dispatchNotification } = await import('@/lib/notification-center');
          await dispatchNotification({
            tenantId: auth.tenantId,
            module: 'core_hr',
            eventKey: 'core_hr.profile.update_result',
            recipients: updateRequest.requestedById ? [{ userId: updateRequest.requestedById }] : [],
            vars: {
              Field_Name: updateRequest.fieldLabel || updateRequest.fieldName,
              Status: 'NEEDS CORRECTION',
              Approver_Name: approverName,
              Comment: `Remarks: ${comments}`,
            },
            entity: { type: 'employee_update_request', id, link: '/my-profile/update-requests' },
            origin: req.headers.get('origin') || undefined,
          });
        }
      } catch { /* non-fatal */ }
      return NextResponse.json({ message: 'Request sent back for correction', finalized: false }, { headers: corsHeaders() });
    }

    // ─── §10.3 Resubmit (employee resubmits a needs_correction request) ───
    if (action === 'resubmit') {
      if (updateRequest.requestedById !== auth.userId && !isAdmin) {
        return NextResponse.json({ error: 'Only the requester can resubmit' }, { status: 403, headers: corsHeaders() });
      }
      if (updateRequest.status !== 'needs_correction') {
        return NextResponse.json({ error: `Cannot resubmit a request that is ${updateRequest.status}` }, { status: 400, headers: corsHeaders() });
      }
      const { newValue: resubmitValue, reason: resubmitReason } = body;
      if (resubmitValue === undefined) {
        return NextResponse.json({ error: 'newValue is required to resubmit' }, { status: 400, headers: corsHeaders() });
      }
      // Reset to pending + recreate the approval chain
      await db.employeeUpdateRequest.update({
        where: { id },
        data: {
          status: 'pending',
          newValue: String(resubmitValue),
          reason: resubmitReason || updateRequest.reason,
          approverComments: null,
          currentTier: 1,
        },
      });
      // Reactivate the first tier approval step
      await (db as any).employeeUpdateApprovalStep.updateMany({
        where: { updateRequestId: id, tier: 1 },
        data: { status: 'pending', comments: null, actedAt: null },
      });
      return NextResponse.json({ message: 'Request resubmitted for approval', finalized: false }, { headers: corsHeaders() });
    }

    // ─── Approve / Reject ───
    if (!['approve', 'reject'].includes(action)) {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400, headers: corsHeaders() });
    }
    // Task 88 (spec rule 4): the admin must provide a reason when rejecting.
    if (action === 'reject' && !comments) {
      return NextResponse.json({ error: 'A rejection reason is required' }, { status: 400, headers: corsHeaders() });
    }
    if (updateRequest.status !== 'pending') {
      return NextResponse.json({ error: `This request is already ${updateRequest.status}` }, { status: 400, headers: corsHeaders() });
    }

    // BUG_403: self-approval guard — the requester can NEVER approve or reject
    // their own request, even when the workflow assigned them as the current
    // tier approver (e.g. reporting manager = themselves) or they are an admin.
    // Own requests stay read-only for the requester.
    if (updateRequest.requestedById === auth.userId) {
      return NextResponse.json({ error: 'You cannot approve or reject your own request' }, { status: 403, headers: corsHeaders() });
    }

    // Task 88: include the decision-maker's name in employee notifications.
    const actor = await db.user.findUnique({ where: { id: auth.userId }, select: { name: true, email: true } }).catch(() => null);
    const approverName = (actor as { name?: string | null; email?: string | null } | null)?.name
      || (actor as { email?: string | null } | null)?.email
      || 'Admin';

    const currentTier = updateRequest.currentTier || 1;
    const step = await (db as any).employeeUpdateApprovalStep.findFirst({
      where: { updateRequestId: id, tier: currentTier, status: 'pending' },
    });
    const isActor = step && step.approverUserId === auth.userId;
    if (!isActor && !isAdmin) {
      return NextResponse.json({ error: 'You are not the assigned approver at the current tier' }, { status: 403, headers: corsHeaders() });
    }

    // Update the current step
    await (db as any).employeeUpdateApprovalStep.update({
      where: { id: step.id },
      data: {
        status: action === 'approve' ? 'approved' : 'rejected',
        comments: comments || null,
        actedAt: new Date(),
        approverUserId: auth.userId,
      },
    });

    if (action === 'reject') {
      // Reject the whole request
      await db.employeeUpdateRequest.update({
        where: { id },
        data: { status: 'rejected', approverUserId: auth.userId, approverComments: comments, approvedAt: new Date() },
      });
      // BUG_450 — rejections land in the audit log (who, what, why).
      try {
        await writeAuditLog(db as any, {
          userId: auth.userId,
          action: 'update_request_rejected',
          module: 'employees',
          details: `Rejected by ${approverName}: ${updateRequest.fieldLabel || updateRequest.fieldName}`,
          targetEmployeeId: updateRequest.employeeId,
          section: updateRequest.category,
          fieldName: updateRequest.fieldName,
          oldValue: updateRequest.oldValue || null,
          newValue: updateRequest.newValue || null,
          reason: comments || null,
          requestId: id,
          approvalStatus: 'rejected',
        });
      } catch { /* non-fatal */ }
      // Notify the requester — multi-channel (Task 36)
      try {
        if (auth.tenantId) {
          const { dispatchNotification } = await import('@/lib/notification-center');
          await dispatchNotification({
            tenantId: auth.tenantId,
            module: 'core_hr',
            eventKey: 'core_hr.profile.update_result',
            recipients: updateRequest.requestedById ? [{ userId: updateRequest.requestedById }] : [],
            vars: {
              Field_Name: updateRequest.fieldLabel || updateRequest.fieldName,
              Status: 'REJECTED',
              Approver_Name: approverName,
              Comment: comments ? `Comments: ${comments}` : '',
            },
            entity: { type: 'employee_update_request', id, link: '/employees/update-requests' },
            origin: req.headers.get('origin') || undefined,
          });
        }
      } catch { /* non-fatal */ }
      return NextResponse.json({ message: 'Request rejected', finalized: true }, { headers: corsHeaders() });
    }

    // Approve — find next pending tier
    const nextSteps = await (db as any).employeeUpdateApprovalStep.findMany({
      where: { updateRequestId: id, tier: { gt: currentTier }, status: 'pending' },
      orderBy: { tier: 'asc' },
      take: 1,
    });
    const nextStep = nextSteps[0];

    if (!nextStep) {
      // No more tiers — finalize: apply the change to the Employee record
      await db.employeeUpdateRequest.update({
        where: { id },
        data: { status: 'approved', approverUserId: auth.userId, approverComments: comments, approvedAt: new Date() },
      });

      // Apply the change
      try {
        const newValue = updateRequest.newValue;
        // Task 158 — SECTION requests (Experience / Achievements / Documents /
        // Verification / Health) carry a JSON payload and need their own
        // appliers (relation rows / JSON blocks) instead of a column write.
        if (updateRequest.fieldName in PROFILE_SECTION_REQUESTS) {
          const sectionResult = await applyProfileSectionChange(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            db as unknown as Record<string, any>,
            updateRequest.employeeId,
            updateRequest.fieldName as keyof typeof PROFILE_SECTION_REQUESTS,
            newValue,
          );
          await db.employeeUpdateRequest.update({
            where: { id },
            data: { status: 'applied', appliedAt: new Date() },
          });
          // Notify the requester — multi-channel (Task 36)
          try {
            if (auth.tenantId) {
              const { dispatchNotification } = await import('@/lib/notification-center');
              await dispatchNotification({
                tenantId: auth.tenantId,
                module: 'core_hr',
                eventKey: 'core_hr.profile.update_result',
                recipients: updateRequest.requestedById ? [{ userId: updateRequest.requestedById }] : [],
                vars: {
                  Field_Name: updateRequest.fieldLabel || updateRequest.fieldName,
                  Status: 'APPROVED & APPLIED',
                  Approver_Name: approverName,
                  Comment: comments ? `Comments: ${comments}` : '',
                },
                entity: { type: 'employee_update_request', id, link: '/employees/update-requests' },
                origin: req.headers.get('origin') || undefined,
              });
            }
          } catch { /* non-fatal */ }
          return NextResponse.json({ message: `Request approved and applied to employee record (${sectionResult.applied} item(s))`, finalized: true }, { headers: corsHeaders() });
        }

        // Handle JSON-encoded values
        // BUG_382 — suffix / alias / place of birth have no Employee column;
        // they live in the onboarding Personal section JSON. Approved values
        // are merged into that section instead of a column write.
        if (PERSONAL_SECTION_JSON_FIELDS.includes(updateRequest.fieldName as (typeof PERSONAL_SECTION_JSON_FIELDS)[number])) {
          const secRow = await (db as any).employeeProfileSection.findFirst({
            where: { employeeId: updateRequest.employeeId, sectionKey: 'personal' },
          });
          let secData: Record<string, unknown> = {};
          try { secData = secRow?.data ? (typeof secRow.data === 'string' ? JSON.parse(secRow.data) : secRow.data) : {}; } catch { secData = {}; }
          secData = { ...secData, [updateRequest.fieldName]: newValue };
          if (secRow) {
            await (db as any).employeeProfileSection.update({ where: { id: secRow.id }, data: { data: JSON.stringify(secData) } });
          } else {
            await (db as any).employeeProfileSection.create({
              data: {
                employeeId: updateRequest.employeeId,
                sectionKey: 'personal',
                sectionName: 'Personal',
                status: 'in_progress',
                data: JSON.stringify(secData),
              },
            });
          }
          await db.employeeUpdateRequest.update({ where: { id }, data: { status: 'applied', appliedAt: new Date() } });
          try {
            await writeAuditLog(db as any, {
              userId: auth.userId,
              action: 'update_request_applied',
              module: 'employees',
              details: `Approved & applied: ${updateRequest.fieldLabel || updateRequest.fieldName}`,
              targetEmployeeId: updateRequest.employeeId,
              section: updateRequest.category,
              fieldName: updateRequest.fieldName,
              oldValue: updateRequest.oldValue || null,
              newValue: updateRequest.newValue || null,
              requestId: id,
              approvalStatus: 'applied',
            });
          } catch { /* non-fatal */ }
          try {
            if (auth.tenantId) {
              const { dispatchNotification } = await import('@/lib/notification-center');
              await dispatchNotification({
                tenantId: auth.tenantId,
                module: 'core_hr',
                eventKey: 'core_hr.profile.update_result',
                recipients: updateRequest.requestedById ? [{ userId: updateRequest.requestedById }] : [],
                vars: {
                  Field_Name: updateRequest.fieldLabel || updateRequest.fieldName,
                  Status: 'APPROVED & APPLIED',
                  Approver_Name: approverName,
                  Comment: comments ? `Comments: ${comments}` : '',
                },
                entity: { type: 'employee_update_request', id, link: '/employees/update-requests' },
                origin: req.headers.get('origin') || undefined,
              });
            }
          } catch { /* non-fatal */ }
          return NextResponse.json({ message: 'Request approved and applied to employee record', finalized: true }, { headers: corsHeaders() });
        }
        let parsedValue: unknown = newValue;
        try { parsedValue = JSON.parse(newValue); } catch { /* keep as string */ }
        // Task 139 — date fields must land as Date objects (Prisma timestamp columns)
        if (typeof parsedValue === 'string' && ['originalBirthday', 'dateOfBirth', 'passportExpiry'].includes(updateRequest.fieldName)) {
          const d = new Date(parsedValue);
          if (!isNaN(d.getTime())) parsedValue = d;
        }
        // Bug-sheet BUG_385 — master-data (relation) fields: the request stores
        // the readable master NAME; resolve it back to the foreign-key ID.
        if (RELATION_FIELD_LABELS[updateRequest.fieldName] || updateRequest.fieldName === 'reportingManagerId') {
          if (typeof parsedValue === 'string') {
            const resolvedId = await resolveRelationValueToId(db as any, updateRequest.fieldName, parsedValue);
            if (!resolvedId) {
              return NextResponse.json(
                { error: `Could not resolve "${parsedValue}" to a valid ${updateRequest.fieldLabel || updateRequest.fieldName}. Pick the value from the dropdown again.` },
                { status: 400, headers: corsHeaders() },
              );
            }
            parsedValue = resolvedId;
          }
        }
        // Integer columns must receive numbers, not strings
        if (updateRequest.fieldName === 'childrenCount' && typeof parsedValue === 'string') {
          const n = Number(parsedValue.replace(/\D/g, ''));
          parsedValue = isNaN(n) ? parsedValue : n;
        }

        await db.employee.update({
          where: { id: updateRequest.employeeId },
          data: { [updateRequest.fieldName]: parsedValue } as Record<string, unknown>,
        });
        await db.employeeUpdateRequest.update({
          where: { id },
          data: { status: 'applied', appliedAt: new Date() },
        });
        // BUG_450 — approved+applied changes land in the audit log so the
        // employee's Edit Log shows every applied request (who/what/old→new).
        try {
          await writeAuditLog(db as any, {
            userId: auth.userId,
            action: 'update_request_applied',
            module: 'employees',
            details: `Approved & applied by ${approverName}: ${updateRequest.fieldLabel || updateRequest.fieldName}`,
            targetEmployeeId: updateRequest.employeeId,
            section: updateRequest.category,
            fieldName: updateRequest.fieldName,
            oldValue: updateRequest.oldValue || null,
            newValue: updateRequest.newValue || null,
            requestId: id,
            approvalStatus: 'applied',
          });
        } catch { /* non-fatal */ }
        // Task 86: keep the login account's display name in sync when an
        // approved change alters the employee's first/last name.
        if (['firstName', 'lastName'].includes(updateRequest.fieldName)) {
          try {
            const empFull = await db.employee.findUnique({
              where: { id: updateRequest.employeeId },
              select: { firstName: true, lastName: true, userId: true },
            });
            const newName = empFull ? `${empFull.firstName || ''} ${empFull.lastName || ''}`.trim() : '';
            if (empFull?.userId && newName) {
              await db.user.update({ where: { id: empFull.userId }, data: { name: newName } });
            }
          } catch { /* non-fatal */ }
        }
        // Notify the requester — multi-channel (Task 36)
        try {
          if (auth.tenantId) {
            const { dispatchNotification } = await import('@/lib/notification-center');
            await dispatchNotification({
              tenantId: auth.tenantId,
              module: 'core_hr',
              eventKey: 'core_hr.profile.update_result',
              recipients: updateRequest.requestedById ? [{ userId: updateRequest.requestedById }] : [],
              vars: {
                Field_Name: updateRequest.fieldLabel || updateRequest.fieldName,
                Status: 'APPROVED & APPLIED',
                Approver_Name: approverName,
                Comment: comments ? `Comments: ${comments}` : '',
              },
              entity: { type: 'employee_update_request', id, link: '/employees/update-requests' },
              origin: req.headers.get('origin') || undefined,
            });
          }
        } catch { /* non-fatal */ }
        return NextResponse.json({ message: 'Request approved and applied to employee record', finalized: true }, { headers: corsHeaders() });
      } catch (applyErr) {
        console.error('Failed to apply update:', applyErr);
        return NextResponse.json({ message: 'Request approved but failed to apply — HR should apply manually', finalized: true, error: 'apply_failed' }, { headers: corsHeaders() });
      }
    }

    // Advance to next tier
    await db.employeeUpdateRequest.update({
      where: { id },
      data: { currentTier: nextStep.tier },
    });

    // Task 88: notify the next-tier approver (email + in-app) so tiered
    // chains never stall silently at tier 2+.
    try {
      if (auth.tenantId && nextStep.approverUserId) {
        const { dispatchNotification } = await import('@/lib/notification-center');
        const empRow = await db.employee.findUnique({ where: { id: updateRequest.employeeId }, select: { firstName: true, lastName: true } });
        const critical = ['bank', 'account', 'salary', 'pan', 'aadhaar', 'ssn', 'tax', 'pf', 'esi'].some((k) => updateRequest.fieldName.toLowerCase().includes(k));
        await dispatchNotification({
          tenantId: auth.tenantId,
          module: 'core_hr',
          eventKey: 'core_hr.profile.update_requested',
          recipients: [{ userId: nextStep.approverUserId }],
          vars: {
            Employee_Name: empRow ? `${empRow.firstName || ''} ${empRow.lastName || ''}`.trim() : 'An employee',
            Field_Name: updateRequest.fieldLabel || updateRequest.fieldName,
            New_Value: updateRequest.newValue,
            Critical: critical ? ' This is a PAYROLL-CRITICAL change.' : '',
          },
          entity: { type: 'employee_update_request', id, link: '/employees/update-requests' },
          origin: req.headers.get('origin') || undefined,
        });
      }
    } catch { /* non-fatal */ }

    return NextResponse.json({ message: `Approved — moved to Tier ${nextStep.tier}`, finalized: false }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Update request PATCH error:', error);
    return NextResponse.json({ error: 'Failed' }, { status: 500, headers: corsHeaders() });
  }
}
