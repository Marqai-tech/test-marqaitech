/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle and request payloads are consumed as any (kept surgical; no runtime change) */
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
import { assertEssActivated } from '@/lib/ess-gate';
import { getAuthInfo } from '@/lib/companyScope';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { canEditEmployeeRecords } from '@/lib/roleAccess';
import {
  PROFILE_SECTION_REQUESTS, applyProfileSectionChange, RELATION_FIELD_LABELS, resolveRelationValueToId,
  isSectionJsonField, writeEmployeeColumnValue, applyApprovedProfilePhoto, clearPendingProfilePhoto,
  isProfilePhotoField, attachUpdateRequestReviewer, isUpdateStepAssignedToMe,
} from '@/lib/employee-update-request';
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

/**
 * BUG_389 — "Effective From" arrives from the reviewer form as dd/mm/yyyy
 * (the HRMS date format). Accept dd/mm/yyyy or an ISO yyyy-mm-dd date and
 * return it formatted dd/mm/yyyy; '' when blank; null when invalid.
 */
function normalizeEffectiveFrom(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  let y = 0, m = 0, d = 0;
  const dmy = /^(\d{1,2})[\/](\d{1,2})[\/](\d{4})$/.exec(s);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (dmy) { d = Number(dmy[1]); m = Number(dmy[2]); y = Number(dmy[3]); }
  else if (iso) { y = Number(iso[1]); m = Number(iso[2]); d = Number(iso[3]); }
  else return null;
  const dt = new Date(y, m - 1, d);
  if (isNaN(dt.getTime()) || dt.getDate() !== d || dt.getMonth() !== m - 1 || dt.getFullYear() !== y) return null;
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

/** Reviewer comments with the optional effective-from note appended (shown to the employee). */
function withEffectiveNote(comments: string, effNote: string): string | null {
  const joined = [comments, effNote].filter(Boolean).join(' · ');
  return joined || null;
}

// BUG_404 — `reviewedBy` (approver user) + `reviewedAt` (decision date) are
// attached by attachUpdateRequestReviewer() from @/lib/employee-update-request
// (EmployeeUpdateRequest has no relation to User).

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const { id } = await params;
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot use this self-service module (403 NOT_ACTIVATED).
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], auth.userId, auth.role);
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status, headers: corsHeaders() });

    const request = await db.employeeUpdateRequest.findUnique({
      where: { id },
      include: {
        employee: { select: { id: true, firstName: true, lastName: true, employeeId: true, email: true } },
        approvalSteps: { orderBy: { tier: 'asc' } },
      },
    });
    if (!request) return NextResponse.json({ error: 'Request not found' }, { status: 404, headers: corsHeaders() });
    const [hydrated] = await attachUpdateRequestReviewer(db as unknown as Record<string, unknown>, [request as unknown as Record<string, unknown>]);
    return NextResponse.json({ request: hydrated }, { headers: corsHeaders() });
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
    // BUG_444 — one reviewer-role rule for every action: the same role set the
    // list API (scope=all / inbox) and POST use (canEditEmployeeRecords —
    // includes 'hrhead', which a former hard-coded list here forgot, so an HR
    // Head saw the reviewer panel and then got 403 on Approve / Reject).
    const isAdmin = canEditEmployeeRecords(auth.role);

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
      // Delegate to the shared engine to set up the approval chain. The engine
      // reuses the draft row (existingRequestId) and reports failures, which
      // must reach the client instead of a blanket "submitted" message.
      try {
        const { applyEmployeeFieldChange } = await import('@/lib/employee-update-request');
        const result = await applyEmployeeFieldChange(db as Record<string, any>, {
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
        if (!result.ok) {
          return NextResponse.json({ error: result.error || 'Could not submit draft' }, { status: result.status || 400, headers: corsHeaders() });
        }
        // Section / photo drafts go through their own submission path (a new
        // row), so the superseded draft must not linger as 'draft'.
        if (result.request && (result.request as { id?: string }).id !== id) {
          await db.employeeUpdateRequest.update({ where: { id }, data: { status: 'cancelled', approverComments: 'Submitted for approval' } }).catch(() => null);
        }
        return NextResponse.json(
          { message: result.message || 'Draft submitted for approval', finalized: !!result.applied, applied: !!result.applied },
          { headers: corsHeaders() },
        );
      } catch (submitErr) {
        console.error('Draft submit error:', submitErr);
        return NextResponse.json({ error: 'Failed to submit draft' }, { status: 500, headers: corsHeaders() });
      }
    }

    // ─── Withdraw (BUG_405/446: request OWNER only, only while pending / draft) ───
    if (action === 'cancel') {
      // BUG_405/446 — Withdraw is the requester's own action. Reviewers never
      // withdraw someone else's request (their decisions are Approve / Reject /
      // Send back), so the former "or admin" bypass is gone.
      if (updateRequest.requestedById !== auth.userId) {
        return NextResponse.json({ error: 'Only the requester can withdraw this request' }, { status: 403, headers: corsHeaders() });
      }
      if (!['pending', 'draft'].includes(updateRequest.status)) {
        return NextResponse.json({ error: `This request is already ${updateRequest.status} — only a pending request can be withdrawn` }, { status: 400, headers: corsHeaders() });
      }
      await db.employeeUpdateRequest.update({
        where: { id },
        data: { status: 'cancelled', approverComments: comments },
      });
      // Pending approval steps are closed, so the request leaves the approver's
      // My Approvals / Update Requests pending list immediately.
      await (db as any).employeeUpdateApprovalStep.updateMany({
        where: { updateRequestId: id, status: 'pending' },
        data: { status: 'skipped', comments: 'Request withdrawn by the employee', actedAt: new Date() },
      });
      // BUG_409 — withdrawing a photo request also drops the parked photo.
      if (isProfilePhotoField(updateRequest.fieldName)) {
        await clearPendingProfilePhoto(db as unknown as Record<string, unknown>, updateRequest.employeeId);
      }
      // BUG_405/446 — the withdrawal is logged (who withdrew what, when) so it
      // shows in the employee Edit Log next to the other request events.
      try {
        await writeAuditLog(db as any, {
          userId: auth.userId,
          action: 'update_request_withdrawn',
          module: 'employees',
          details: `Withdrawn by requester: ${updateRequest.fieldLabel || updateRequest.fieldName}`,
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
      return NextResponse.json({ message: 'Request withdrawn', finalized: true }, { headers: corsHeaders() });
    }

    // ─── §10.3 Send Back for Correction (approver returns to employee) ───
    if (action === 'send_back' || action === 'needs_correction') {
      // Task 88: include the decision-maker's name in employee notifications.
      const actor = await db.user.findUnique({ where: { id: auth.userId }, select: { name: true, email: true } }).catch(() => null);
      const approverName = (actor as { name?: string | null; email?: string | null } | null)?.name
        || (actor as { email?: string | null } | null)?.email
        || 'Admin';
      // BUG_403/444 — same actor rule as Approve / Reject: the current-tier
      // approver (approverUserId on the request is only set AFTER a decision, so
      // it can never identify the reviewer of a pending request) or an admin;
      // never the requester.
      if (updateRequest.requestedById === auth.userId) {
        return NextResponse.json({ error: 'You cannot send back your own request' }, { status: 403, headers: corsHeaders() });
      }
      if (updateRequest.status !== 'pending') {
        return NextResponse.json({ error: `This request is already ${updateRequest.status}` }, { status: 400, headers: corsHeaders() });
      }
      const pendingStep = isProfilePhotoField(updateRequest.fieldName)
        ? null
        : await (db as any).employeeUpdateApprovalStep.findFirst({ where: { updateRequestId: id, tier: updateRequest.currentTier || 1, status: 'pending' } }).catch(() => null);
      // QA cycle B — a member of the tier's role audience is "the assigned approver" too
      if (!isAdmin && !isUpdateStepAssignedToMe(pendingStep, { userId: auth.userId, role: auth.role })) {
        return NextResponse.json({ error: 'Only the assigned approver can send back for correction' }, { status: 403, headers: corsHeaders() });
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
    // BUG_389/404 — the reviewer's "Effective From" date (dd/mm/yyyy) travels
    // with the decision: it is recorded on the request comments, in the audit
    // row and in the employee notification instead of being dropped.
    const effectiveFrom = normalizeEffectiveFrom(body.effectiveFrom);
    if (body.effectiveFrom && !effectiveFrom) {
      return NextResponse.json({ error: 'Effective From must be a valid date in dd/mm/yyyy format' }, { status: 400, headers: corsHeaders() });
    }
    const effNote = effectiveFrom ? `Effective from ${effectiveFrom}` : '';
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
    // BUG_409 — profile-photo requests carry NO approval steps (the photo is
    // reviewed by HR/Admin from the queue or the Photos tab); looking one up
    // returned null and the step update below threw a 500 on every approval.
    const photoRequest = isProfilePhotoField(updateRequest.fieldName);
    const step = photoRequest
      ? null
      : await (db as any).employeeUpdateApprovalStep.findFirst({
        where: { updateRequestId: id, tier: currentTier, status: 'pending' },
      });
    // QA cycle B — the stored approver OR any member of the tier's role audience
    const isActor = isUpdateStepAssignedToMe(step, { userId: auth.userId, role: auth.role });
    if (!isActor && !isAdmin) {
      return NextResponse.json({ error: 'You are not the assigned approver at the current tier' }, { status: 403, headers: corsHeaders() });
    }

    // Update the current step (photo requests have no step rows)
    if (step) {
      await (db as any).employeeUpdateApprovalStep.update({
        where: { id: step.id },
        data: {
          status: action === 'approve' ? 'approved' : 'rejected',
          comments: withEffectiveNote(comments, effNote),
          actedAt: new Date(),
          approverUserId: auth.userId,
        },
      });
    }
    const decisionComments = withEffectiveNote(comments, effNote);
    const decisionCommentVar = decisionComments ? `Comments: ${decisionComments}` : '';

    if (action === 'reject') {
      // Reject the whole request
      await db.employeeUpdateRequest.update({
        where: { id },
        data: { status: 'rejected', approverUserId: auth.userId, approverComments: decisionComments, approvedAt: new Date() },
      });
      // BUG_409 — a rejected photo request drops the parked photo; the live photo stays.
      if (isProfilePhotoField(updateRequest.fieldName)) {
        await clearPendingProfilePhoto(db as unknown as Record<string, unknown>, updateRequest.employeeId);
      }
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
          reason: decisionComments,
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
              Comment: decisionCommentVar,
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
      // No more tiers — finalize. BUG_445: a reviewer-approved request ends as
      // status 'approved' (appliedAt records when the value reached the
      // Employee row). Only low-risk self-service changes are ever 'applied',
      // which is what the UIs label "Auto-applied".
      await db.employeeUpdateRequest.update({
        where: { id },
        data: { status: 'approved', approverUserId: auth.userId, approverComments: decisionComments, approvedAt: new Date() },
      });

      // Shared post-apply steps — BUG_450: every approved request writes an
      // audit row (section edits and photos included), and the requester gets
      // the decision.
      const markApplied = () => db.employeeUpdateRequest.update({ where: { id }, data: { appliedAt: new Date() } });
      const recordApprovalAudit = async (details: string) => {
        try {
          await writeAuditLog(db as any, {
            userId: auth.userId,
            action: 'update_request_applied',
            module: 'employees',
            details: effNote ? `${details} (${effNote})` : details,
            targetEmployeeId: updateRequest.employeeId,
            section: updateRequest.category,
            fieldName: updateRequest.fieldName,
            oldValue: updateRequest.oldValue || null,
            newValue: updateRequest.newValue || null,
            requestId: id,
            approvalStatus: 'approved',
            reason: decisionComments,
          });
        } catch { /* non-fatal */ }
      };
      const notifyResult = async (statusLabel: string) => {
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
                Status: statusLabel,
                Approver_Name: approverName,
                Comment: decisionCommentVar,
              },
              entity: { type: 'employee_update_request', id, link: '/employees/update-requests' },
              origin: req.headers.get('origin') || undefined,
            });
          }
        } catch { /* non-fatal */ }
      };

      // Apply the change
      try {
        const newValue = updateRequest.newValue;
        const looseDb = db as unknown as Record<string, unknown>;

        // BUG_409 — profile photo: promote the request's image (or the parked
        // avatarPending) to the live avatar, keep User.avatar + chat in sync.
        if (isProfilePhotoField(updateRequest.fieldName)) {
          const live = await applyApprovedProfilePhoto(looseDb, updateRequest.employeeId, newValue);
          await markApplied();
          await recordApprovalAudit(`Approved photo for ${updateRequest.employeeId} by ${approverName}`);
          await notifyResult(live ? 'APPROVED & APPLIED' : 'APPROVED');
          return NextResponse.json(
            { message: live ? 'Profile photo approved and applied' : 'Request approved but no pending photo could be applied — ask the employee to resubmit', finalized: true },
            { headers: corsHeaders() },
          );
        }

        // Task 158 — SECTION requests (Experience / Achievements / Documents /
        // Verification / Health) carry a JSON payload and need their own
        // appliers (relation rows / JSON blocks) instead of a column write.
        if (updateRequest.fieldName in PROFILE_SECTION_REQUESTS) {
          const sectionResult = await applyProfileSectionChange(
            db as unknown as Record<string, any>,
            updateRequest.employeeId,
            updateRequest.fieldName as keyof typeof PROFILE_SECTION_REQUESTS,
            newValue,
          );
          await markApplied();
          await recordApprovalAudit(`Approved & applied by ${approverName}: ${updateRequest.fieldLabel || updateRequest.fieldName} (${sectionResult.applied} item(s))`);
          await notifyResult('APPROVED & APPLIED');
          return NextResponse.json({ message: `Request approved and applied to employee record (${sectionResult.applied} item(s))`, finalized: true }, { headers: corsHeaders() });
        }

        // BUG_382/413 — suffix / alias / place of birth / Aadhaar-PAN names /
        // Voter ID / visa / bank branch have no Employee column; they live in an
        // onboarding profile-section JSON block. The shared accessor
        // (writeEmployeeColumnValue → writeSectionJsonValue) merges the approved
        // value into that section, so the generic apply path below covers them.
        if (isSectionJsonField(updateRequest.fieldName)) {
          await writeEmployeeColumnValue(looseDb, updateRequest.employeeId, updateRequest.fieldName, newValue);
          await markApplied();
          await recordApprovalAudit(`Approved & applied by ${approverName}: ${updateRequest.fieldLabel || updateRequest.fieldName}`);
          await notifyResult('APPROVED & APPLIED');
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

        // BUG_406 — runtime columns (current address, PF/ESI, health…) are
        // written through SQL; model columns through Prisma.
        await writeEmployeeColumnValue(looseDb, updateRequest.employeeId, updateRequest.fieldName, parsedValue);
        await markApplied();
        await recordApprovalAudit(`Approved & applied by ${approverName}: ${updateRequest.fieldLabel || updateRequest.fieldName}`);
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
        await notifyResult('APPROVED & APPLIED');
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
