/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle and review JSON payloads are consumed as any (kept surgical; no runtime change) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureWorkflowConfig, resolveTierApprovers, WORKFLOW_SEEDS, type WorkflowTier } from '@/lib/approverResolve';
import { mayDecideAtCurrentTier, employeeIdOfUser } from '@/lib/approvalScopes';
import { applyFinalProbationDecision, appendProbationHistory, cleanProbationComment, parseProbationData, sanitizeProbationRatings, averageProbationRating, validateEffectiveDate, resolveProbationTiers, countProbationExtensions, loadProbationNoticeSettings, PROBATION_RATING_CRITERIA } from '@/lib/probation-workflow';
import { getEmpModuleRules, probationForType } from '@/lib/employee-module-rules';
import { writeAuditLog } from '@/lib/employee-lifecycle';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}
export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/**
 * GET /api/employees/probation/[id]
 * Returns a single probation review by ID.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    const { id } = await params;
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const review = await db.performanceReview.findUnique({
      where: { id },
      include: {
        employee: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            employeeId: true,
            dateOfJoining: true,
            email: true,
            avatar: true,
            department: { select: { name: true } },
            designation: { select: { title: true } },
          },
        },
      },
    });

    if (!review) {
      return NextResponse.json({ error: 'Probation review not found' }, { status: 404, headers: corsHeaders() });
    }

    // Parse the comments JSON
    let probationData: any = {};
    try {
      if (review.comments && review.comments.startsWith('{')) {
        probationData = JSON.parse(review.comments);
      }
    } catch { /* not JSON */ }

    const emp = (review as any).employee || {};
    let endDate: string | null = null;
    const startDateStr = probationData.probationStartDate || null;
    if (startDateStr && probationData.probationPeriod) {
      try {
        const start = new Date(startDateStr);
        const end = new Date(start);
        end.setMonth(end.getMonth() + Number(probationData.probationPeriod) + Number(probationData.extensionPeriod || 0));
        endDate = end.toISOString();
      } catch { /* invalid date */ }
    }

    return NextResponse.json({
      probation: {
        id: review.id,
        employeeId: review.employeeId,
        employee: review.employee,
        employeeName: `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'Unknown',
        employeeCode: emp.employeeId || '—',
        startDate: startDateStr,
        endDate,
        probationPeriod: Number(probationData.probationPeriod) || 0,
        probationStartDate: probationData.probationStartDate || null,
        extensionPeriod: probationData.extensionPeriod || 0,
        // BUG_490 — the evaluation modal preloads the full review, including
        // the stored evaluation form data.
        ratings: Array.isArray(probationData.ratings) ? probationData.ratings : [],
        strengths: review.strengths || probationData.strengths || '',
        improvements: review.improvements || probationData.improvements || '',
        performanceRating: probationData.performanceRating || (review as any).overallRating || 0,
        reviewComments: probationData.reviewComments || review.comments || '',
        kpiStatus: probationData.kpiStatus || 'pending',
        decision: probationData.decision || 'pending',
        effectiveDate: probationData.effectiveDate || null,
        confirmationLetter: probationData.confirmationLetter || null,
        payrollEligible: probationData.payrollEligible === true,
        payrollEligibilityDate: probationData.payrollEligibilityDate || null,
        revisedEndDate: probationData.revisedEndDate || null,
        statusHistory: Array.isArray(probationData.statusHistory) ? probationData.statusHistory : [],
        notificationHistory: Array.isArray(probationData.notificationHistory) ? probationData.notificationHistory : [],
        // Workflow fields
        status: review.status,
        reviewerId: review.reviewerId,
        reviewDate: review.reviewDate,
        createdAt: review.createdAt,
        updatedAt: review.updatedAt,
      },
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Get probation review error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * PUT /api/employees/probation/[id]
 * Edit an existing probation review (before HR approval).
 * Only reviews with status='pending' can be edited.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    const { id } = await params;
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const body = await request.json();
    const {
      probationStartDate,
      probationPeriod,
      extensionPeriod,
      performanceRating,
      reviewComments,
      kpiStatus,
      decision,
      effectiveDate,
      confirmationLetter,
    } = body;

    // Check if the review exists
    const existing = await db.performanceReview.findUnique({ where: { id }, include: { employee: { select: { dateOfJoining: true } } } });
    if (!existing) {
      return NextResponse.json({ error: 'Probation review not found' }, { status: 404, headers: corsHeaders() });
    }

    // Only allow editing if the review is still pending
    if (existing.status !== 'pending') {
      return NextResponse.json({
        error: `Cannot edit a probation review that has already been ${existing.status}. Only pending reviews can be edited.`,
      }, { status: 400, headers: corsHeaders() });
    }

    // Build the updated probation data JSON
    // Merge with existing data to preserve fields not being updated
    let existingData: any = {};
    try {
      if (existing.comments && existing.comments.startsWith('{')) {
        existingData = JSON.parse(existing.comments);
      }
    } catch { /* not JSON */ }

    const nextEffectiveDate = effectiveDate !== undefined ? effectiveDate : existingData.effectiveDate;
    const dateError = validateEffectiveDate(nextEffectiveDate, (existing as any).employee.dateOfJoining);
    if (dateError) return NextResponse.json({ error: dateError }, { status: 400, headers: corsHeaders() });
    const updatedData: Record<string, any> = {
      ...existingData,
      probationStartDate: probationStartDate !== undefined ? probationStartDate : existingData.probationStartDate,
      probationPeriod: probationPeriod !== undefined ? probationPeriod : existingData.probationPeriod,
      extensionPeriod: extensionPeriod !== undefined ? extensionPeriod : (existingData.extensionPeriod || 0),
      performanceRating: performanceRating !== undefined ? performanceRating : (existingData.performanceRating || 0),
      reviewComments: reviewComments !== undefined ? cleanProbationComment(reviewComments) : (existingData.reviewComments || ''),
      kpiStatus: kpiStatus !== undefined ? kpiStatus : (existingData.kpiStatus || 'pending'),
      decision: decision !== undefined ? decision : (existingData.decision || 'pending'),
      effectiveDate: effectiveDate !== undefined ? effectiveDate : existingData.effectiveDate,
      confirmationLetter: confirmationLetter !== undefined ? confirmationLetter : existingData.confirmationLetter,
    };
    appendProbationHistory(updatedData, { action: 'edited', actorId: String(decoded.userId), actorRole: String(decoded.role || 'employee'), comments: reviewComments, fromStatus: existing.status, toStatus: existing.status });
    const updatedProbationData = JSON.stringify(updatedData);

    const review = await db.performanceReview.update({
      where: { id },
      data: {
        comments: updatedProbationData,
        rating: performanceRating !== undefined ? performanceRating : existing.rating,
        overallRating: performanceRating !== undefined ? performanceRating : existing.overallRating,
        reviewPeriod: probationPeriod ? `Probation (${probationPeriod} months)` : existing.reviewPeriod,
        reviewDate: effectiveDate ? new Date(effectiveDate) : existing.reviewDate,
      },
      include: {
        employee: { select: { firstName: true, lastName: true, employeeId: true } },
      },
    });

    // Audit log
    try {
      await db.auditLog.create({
        data: {
          userId: decoded.userId as string,
          action: 'UPDATE_PROBATION_REVIEW',
          module: 'employees',
          details: `Updated probation review for ${(review as any).employee?.firstName} ${(review as any).employee?.lastName}`,
        },
      });
    } catch { /* non-critical */ }

    return NextResponse.json({
      success: true,
      message: 'Probation review updated successfully',
      probation: { id: review.id, status: review.status },
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Update probation review error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * PATCH /api/employees/probation/[id]
 * 2-Level Workflow: HR review → MD/Admin final confirmation
 *
 * Body:
 *   { action: 'approve' | 'extend' | 'reject', comments?: string, extensionPeriod?: number }
 *
 * WORKFLOW:
 *   Stage 1 — HR Review (hr_review):
 *     - HR/Admin submits their decision (approve/extend/reject)
 *     - Status stays 'pending', workflowStage → 'md_review'
 *     - Notification sent to MD/Admin (super_admin, tenant_admin) for final confirmation
 *
 *   Stage 2 — MD/Admin Final Confirmation (md_review):
 *     - MD/Admin (super_admin, tenant_admin) reviews HR's decision
 *     - Can confirm or override HR's decision
 *     - Status → 'completed' (confirm), 'in_progress' (extend), or 'rejected' (terminate)
 *     - workflowStage → 'completed'
 *     - Employee's employeeStatus updated to 'confirmed' if approved
 *
 * Only HR/Admin can do Stage 1. Only MD/Admin (super_admin, tenant_admin) can do Stage 2.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    const { id } = await params;
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const userRole = ((decoded.role as string) || 'employee').toLowerCase();
    const body = await request.json();
    const { action, extensionPeriod } = body;
    const comments = cleanProbationComment(body.comments);

    if (!action || typeof action !== 'string') {
      return NextResponse.json({ error: 'A workflow action is required' }, { status: 400, headers: corsHeaders() });
    }

    const existing = await db.performanceReview.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Probation review not found' }, { status: 404, headers: corsHeaders() });
    }

    // Parse existing probation data
    const probationData: any = parseProbationData(existing.comments);

    // ─── BUG_491 — merge the evaluation form data submitted with the decision ───
    // Ratings, strengths and improvements ride in the review JSON on every
    // workflow path (tier advance + final) and are persisted on the review
    // columns at the end of the PATCH.
    const bodyRatings = sanitizeProbationRatings(body.ratings);
    if (bodyRatings.length) {
      probationData.ratings = bodyRatings;
      probationData.performanceRating = averageProbationRating(bodyRatings);
    }
    if (typeof body.strengths === 'string' && body.strengths.trim()) {
      probationData.strengths = cleanProbationComment(body.strengths);
    }
    if (typeof body.improvements === 'string' && body.improvements.trim()) {
      probationData.improvements = cleanProbationComment(body.improvements);
    }
    const strengthsColumn = typeof body.strengths === 'string' && body.strengths.trim() ? cleanProbationComment(body.strengths) : null;
    const improvementsColumn = typeof body.improvements === 'string' && body.improvements.trim() ? cleanProbationComment(body.improvements) : null;
    const ratingColumnValue = bodyRatings.length ? averageProbationRating(bodyRatings) : null;

    // ─── BUG_491/BUG_494 — the evaluation form is mandatory when the Probation &
    // Notice settings mark it so: every one of the seven criteria must be rated
    // on the review (stored earlier or submitted now) before a decision can be
    // taken. The tracker validates the same rule client-side; this is the
    // server-side guarantee (ratings are editable until submission).
    try {
      const formSettings = await loadProbationNoticeSettings(db, String((decoded as any).tenantId ?? '') || null);
      if (formSettings?.reviewFormRequired !== false) {
        const rated = new Set<string>();
        for (const r of sanitizeProbationRatings(probationData.ratings)) rated.add(r.criterion);
        for (const r of bodyRatings) rated.add(r.criterion);
        const missing = PROBATION_RATING_CRITERIA.filter(c => !rated.has(c));
        if (missing.length) {
          return NextResponse.json({
            error: `Probation review form is mandatory (Probation & Notice settings). Rate all criteria before submitting — missing: ${missing.join(', ')}.`,
            missingCriteria: missing,
          }, { status: 400, headers: corsHeaders() });
        }
      }
    } catch { /* settings optional — never block a decision on a config read */ }

    // ─── BUG_478/#7d — probation start/period edits sync Employee.dateOfJoining ───
    // When the PATCH moves the probation start date, the employee's joining
    // date is synced so tenure/probation records stay consistent.
    const empRow = await db.employee.findUnique({
      where: { id: existing.employeeId },
      select: { id: true, dateOfJoining: true, employeeStatus: true },
    }).catch(() => null);
    let joinRef: Date | null = empRow?.dateOfJoining ? new Date(empRow.dateOfJoining) : null;
    if ((body.probationStartDate || body.probationPeriod) && empRow && existing.status === 'pending') {
      if (body.probationStartDate) probationData.probationStartDate = String(body.probationStartDate);
      if (body.probationPeriod) probationData.probationPeriod = Number(body.probationPeriod);
      const newStart = probationData.probationStartDate ? new Date(String(probationData.probationStartDate)) : null;
      if (newStart && !isNaN(newStart.getTime())) {
        const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        if (!joinRef || isNaN(joinRef.getTime()) || dayOf(joinRef) !== dayOf(newStart)) {
          const oldJoinIso = joinRef && !isNaN(joinRef.getTime()) ? joinRef.toISOString() : null;
          try {
            await db.employee.update({ where: { id: empRow.id }, data: { dateOfJoining: newStart } });
          } catch (prismaErr) {
            console.warn('[Probation PATCH] Prisma dateOfJoining sync failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
            await db.$executeRawUnsafe(
              `UPDATE "Employee" SET "dateOfJoining" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
              newStart.toISOString(), empRow.id,
            );
          }
          try {
            await writeAuditLog(db, {
              userId: String(decoded.userId),
              action: 'PROBATION_REVIEW_UPDATE',
              module: 'employees',
              targetEmployeeId: empRow.id,
              section: 'job',
              fieldName: 'dateOfJoining',
              oldValue: oldJoinIso,
              newValue: newStart.toISOString(),
              details: `Employee.dateOfJoining synced to the probation start date from probation review ${id}.`,
            });
          } catch { /* audit non-critical */ }
          joinRef = new Date(newStart);
        }
      }
    }

    // ─── BUG_491/#7d — effective date submitted with the decision ───
    // The PATCH contract historically took the effective date from the stored
    // review JSON; when the modal sends one it is validated and merged.
    if (body.effectiveDate) {
      const effRef = probationData.probationStartDate ? new Date(String(probationData.probationStartDate)) : joinRef;
      if (effRef && !isNaN(effRef.getTime())) {
        const effError = validateEffectiveDate(body.effectiveDate, effRef);
        if (effError) return NextResponse.json({ error: effError }, { status: 400, headers: corsHeaders() });
      }
      probationData.effectiveDate = body.effectiveDate;
    }

    // Determine current workflow stage
    let currentStage = probationData.workflowStage || 'hr_review';
    const isMDAdmin = ['super_admin', 'tenant_admin', 'ceo'].includes(userRole);
    const isHRAdmin = ['admin', 'company_hr_admin', 'hr_admin', 'manager'].includes(userRole) || isMDAdmin;

    // ─── Configurable approval chain (EmployeeWorkflowConfig, workflowType='probation_confirmation') ───
    // When HR has configured approvers in /employees/approval-config, this
    // multi-tier chain replaces the fixed HR → MD/Admin flow. Tiers are acted
    // on in order; only the LAST tier's decision finalizes the review. Legacy
    // 'hr_review'/'md_review' stages map onto tiers 1/2 for in-flight reviews.
    const wfConfig = await ensureWorkflowConfig(db as Record<string, any>, request, 'probation_confirmation');
    if (!wfConfig && currentStage !== 'completed') {
      return NextResponse.json({ error: 'Employee probation workflow is not configured for this tenant' }, { status: 409, headers: corsHeaders() });
    }

    // ─── BUG_494a — derive the approval chain from the Probation & Notice
    // settings (Configuration & Settings → "Confirmation approval by") when
    // the tenant picked one of the fixed presets. The persisted
    // EmployeeWorkflowConfig stays authoritative for every other shape, so
    // the /employees/approval-config page keeps working for other types.
    const pnRules = await getEmpModuleRules(db as any, String((decoded as any).tenantId ?? '') || null).catch(() => null);
    const confirmBy = String(pnRules?.probationNotice?.confirmBy || '').trim();
    // HRMS_BUG_592 — the approval steps come from the CONFIGURED Probation
    // Confirmation workflow (ensureWorkflowConfig seeds its first-run chain when
    // the tenant never configured the type); the retired "Confirmation Done By"
    // preset never overrides a configured chain (HRMS_BUG_590).
    const effTiers: WorkflowTier[] = resolveProbationTiers(confirmBy, wfConfig?.tiers || null, { seed: wfConfig ? null : WORKFLOW_SEEDS.probation_confirmation });

    // ─── BUG_490 — a review finalized as an EXTENSION (status in_progress,
    // stage completed, employee still on probation) is RE-OPENABLE: once the
    // extended period runs out the employee must be evaluated again (confirm /
    // a further extension within the limit / terminate). The earlier cycle is
    // archived on the row and the new evaluation starts at tier 1 of the chain —
    // still ONE review row per employee, never a duplicate. ───
    if (wfConfig && currentStage === 'completed' && existing.status === 'in_progress'
      && String(probationData.decision || '').toLowerCase() === 'extend') {
      probationData.previousCycles = Array.isArray(probationData.previousCycles) ? probationData.previousCycles : [];
      probationData.previousCycles.push({
        tierDecisions: Array.isArray(probationData.tierDecisions) ? probationData.tierDecisions : [],
        ratings: Array.isArray(probationData.ratings) ? probationData.ratings : [],
        extensionPeriod: Number(probationData.extensionPeriod) || 0,
        finalActionDate: probationData.finalActionDate || null,
        finalComments: probationData.finalComments || '',
        revisedEndDate: probationData.revisedEndDate || null,
      });
      probationData.baseExtensionPeriod = Number(probationData.extensionPeriod) || 0;
      probationData.tierDecisions = [];
      probationData.tierIndex = 1;
      probationData.workflowStage = 'hr_review';
      probationData.hrDecision = null; probationData.hrActionDate = null; probationData.hrComments = '';
      probationData.mdAction = null; probationData.mdActionDate = null;
      probationData.decision = 'pending';
      probationData.finalActionDate = null; probationData.finalComments = '';
      probationData.escalatedAt = null; probationData.escalatedTo = null;
      probationData.alertSentReviewReminder = false; probationData.alertSentOverdue = false;
      currentStage = 'hr_review';
      appendProbationHistory(probationData, {
        action: 'reopened_after_extension', actorId: String(decoded.userId), actorRole: userRole,
        comments: 'Extended probation period reviewed again — evaluation re-opened at tier 1',
        fromStatus: 'in_progress', toStatus: 'pending',
      });
      await db.performanceReview.update({
        where: { id }, data: { status: 'pending', comments: JSON.stringify(probationData) },
      });
    }

    const actionRule = wfConfig?.actionRules?.[action];
    if (wfConfig && currentStage !== 'completed' && !actionRule) {
      return NextResponse.json({ error: `Action "${action}" is not enabled in the Employee probation configuration` }, { status: 400, headers: corsHeaders() });
    }
    if (wfConfig && currentStage !== 'completed') {
      let tierIdx = Number(probationData.tierIndex) || 0;
      if (!tierIdx) {
        if (currentStage === 'hr_review') tierIdx = 1;
        else if (currentStage === 'md_review') tierIdx = Math.min(2, effTiers.length);
        else tierIdx = 1;
      }
      tierIdx = Math.min(tierIdx, Math.max(1, effTiers.length));
      const currentTierDef = effTiers[tierIdx - 1];
      const resolved = await resolveTierApprovers(db as Record<string, any>, currentTierDef, existing.employeeId);

      // Permission gate for the current tier
      // HRMS_BUG_595 — a later-level approver (even an MD / override admin) waits for
      // the earlier levels; only an explicit member of the current tier acts now.
      const meAuth = { userId: String(decoded.userId), role: userRole, employeeId: await employeeIdOfUser(db as unknown as Parameters<typeof employeeIdOfUser>[0], String(decoded.userId)) };
      const decision = await mayDecideAtCurrentTier(db as unknown as Parameters<typeof mayDecideAtCurrentTier>[0], meAuth, currentTierDef, resolved.userIds, effTiers, existing.employeeId, tierIdx - 1);
      let allowed = decision.allowed;
      if (!allowed && decision.laterLevel && isMDAdmin && !resolved.userIds.length) allowed = true;
      // Role fallbacks below apply only to people NOT assigned to a later level.
      if (!allowed && !decision.laterLevel && currentTierDef.approverType === 'hr_admin' && ['admin', 'company_hr_admin', 'hr_admin', 'manager'].includes(userRole)) allowed = true;
      // BUG_490 — a reporting-manager tier that resolves to NOBODY (the employee
      // has no reporting manager, or the manager has no user account) must not
      // park the review forever: HR admins act as the fallback audience there.
      if (!allowed && currentTierDef.approverType === 'reporting_manager' && !resolved.userIds.length && isHRAdmin) allowed = true;
      if (!allowed) {
        return NextResponse.json({
          error: `This probation review is waiting for approval from: ${resolved.label}. You are not an approver at this stage.`,
        }, { status: 403, headers: corsHeaders() });
      }

      // Record this tier's decision
      probationData.tierDecisions = Array.isArray(probationData.tierDecisions) ? probationData.tierDecisions : [];
      probationData.tierDecisions.push({
        tier: tierIdx,
        approverType: currentTierDef.approverType,
        approverName: resolved.label,
        action,
        comments: comments || '',
        by: decoded.userId,
        at: new Date().toISOString(),
      });
      appendProbationHistory(probationData, {
        action: `tier_${tierIdx}_${action}`, actorId: String(decoded.userId), actorRole: userRole,
        comments, fromStatus: existing.status, toStatus: tierIdx >= effTiers.length ? (actionRule?.reviewStatus || existing.status) : 'pending',
      });
      if (action === 'extend') {
        if (!wfConfig.extension?.enabled) return NextResponse.json({ error: 'Probation extension is disabled in Employee settings' }, { status: 400, headers: corsHeaders() });
        // ─── BUG_494a — enforce the Probation & Notice extension limits ───
        const pnExt = pnRules?.probationNotice || null;
        // '0' must stay 0 (no extensions allowed) — the previous `|| 1` turned it into 1.
        const maxParsed = parseInt(String(pnExt?.maxExtensions ?? '1'), 10);
        const maxExtensions = Number.isFinite(maxParsed) ? Math.max(0, maxParsed) : 1;
        const priorExtends = countProbationExtensions(probationData);
        if (priorExtends >= maxExtensions) {
          return NextResponse.json({
            error: `Probation extension limit reached: the Probation & Notice settings allow a maximum of ${maxExtensions} extension(s) and this review already has ${priorExtends}. Confirm or terminate the review instead.`,
          }, { status: 409, headers: corsHeaders() });
        }
        // Clamp the requested extension to extDuration ("N months") from the
        // settings, on top of the workflow config's own maxMonths guard.
        const durationMonths = parseInt(String(pnExt?.extDuration ?? ''), 10) || 0;
        const capMonths = durationMonths > 0 ? Math.min(durationMonths, wfConfig.extension.maxMonths) : wfConfig.extension.maxMonths;
        const months = Math.min(
          Number(extensionPeriod || wfConfig.extension.defaultMonths),
          capMonths,
        );
        if (!Number.isFinite(months) || months <= 0) {
          return NextResponse.json({ error: `Extension must be between 1 and ${capMonths} months` }, { status: 400, headers: corsHeaders() });
        }
        // Cumulative: a second extension adds to the earlier one (baseExtensionPeriod
        // is set when a review is re-opened after an extension).
        probationData.extensionPeriod = Number(probationData.baseExtensionPeriod || 0) + months;
      }

      // Do not persist a tier decision before the complete action succeeds.
      // A previous implementation wrote this history first, so a later PDF or
      // notification failure left a false approval entry and retries duplicated
      // it. Keep it in memory until either advancing a tier or finalizing.
      const reviewForName = await db.performanceReview.findUnique({
        where: { id },
        include: { employee: { select: { firstName: true, lastName: true, employeeId: true } } },
      });
      const empName = `${(reviewForName as any).employee?.firstName || ''} ${(reviewForName as any).employee?.lastName || ''}`.trim();

      // Workflow spec: only the LAST tier's decision finalizes the review.
      // BUG_494 — an approve at a NON-final tier (e.g. the Reporting Manager
      // in the "Manager + HR" chain) must ADVANCE to the next tier instead of
      // finalizing on its own, so the configured confirmation chain is
      // honoured end to end. A rejection finalizes according to the tenant's
      // configured reject outcome, and a single-tier chain finalizes at once.
      const isLastTier = tierIdx >= effTiers.length;
      const shouldFinalizeNow = isLastTier || effTiers.length <= 1 || action === 'reject';
      if (!shouldFinalizeNow) {
        // Advance to the next tier
        probationData.tierIndex = tierIdx + 1;
        probationData.workflowStage = `tier_${tierIdx + 1}`;
        await db.performanceReview.update({
          where: { id },
          data: {
            status: 'pending',
            comments: JSON.stringify(probationData),
            ...(strengthsColumn ? { strengths: strengthsColumn } : {}),
            ...(improvementsColumn ? { improvements: improvementsColumn } : {}),
            ...(ratingColumnValue !== null ? { rating: ratingColumnValue, overallRating: ratingColumnValue } : {}),
          },
        });

        const nextTierDef = effTiers[tierIdx];
        const nextResolved = await resolveTierApprovers(db as Record<string, any>, nextTierDef, existing.employeeId);
        /* Local email delivery is retained alongside the shared notification center. */
        const actor = await db.user.findUnique({ where: { id: String(decoded.userId) }, select: { name: true } }).catch(() => null);
        const currentEnd = new Date(probationData.probationStartDate);
        currentEnd.setMonth(currentEnd.getMonth() + Number(probationData.probationPeriod || 0));
        const proposedEnd = new Date(currentEnd);
        proposedEnd.setMonth(proposedEnd.getMonth() + Number(probationData.extensionPeriod || extensionPeriod || 0));
        for (const uid of nextResolved.userIds) {
          const title = 'Approval Required – Probation Extension';
          const message = `${actor?.name || 'HR'} recommended extending ${empName}'s probation until ${proposedEnd.toLocaleDateString('en-IN')}. Your decision is required.`;
          const extNotif = await createNotification({ tenantId: String((decoded as any).tenantId), userId: uid, title, message, type: 'workflow', category: 'performance', link: '/employees/probation' }).catch(() => null);
          const approver = await db.user.findUnique({ where: { id: uid }, select: { email: true } }).catch(() => null);
          if (approver?.email && extNotif?.id) await sendNotificationEmail(db, String((decoded as any).tenantId), extNotif, approver.email, title, `<p>Hi,</p><p>${actor?.name || 'HR'} has recommended extending this employee's probation.</p><p><strong>Employee:</strong> ${empName}<br/><strong>Employee ID:</strong> ${(reviewForName as any).employee?.employeeId || '—'}<br/><strong>Current Probation End Date:</strong> ${currentEnd.toLocaleDateString('en-IN')}<br/><strong>Proposed Revised End Date:</strong> ${proposedEnd.toLocaleDateString('en-IN')}<br/><strong>Extension Reason:</strong> ${comments || '—'}<br/><strong>Status:</strong> Awaiting MD Approval</p><p>Please open HRMS to approve or reject the extension.</p>`).catch(() => null);
        }
        // QA cycle E — the loop above used to swallow the rest of this branch:
        // its closing brace sat AFTER the return, so (a) only the first resolved
        // next-tier approver was notified, (b) the final-tier finalizer below
        // was nested inside this non-final branch and never ran — a decision on
        // the LAST tier of the configured chain fell through to the legacy
        // HR → MD stage code instead of finalizing the review.

        // ─── Task 93: route the next-step notification through the
        // Notification Center (in-app + email, duplicate-guarded). An HR
        // "extend" at this step IS the spec's "HR clicks Extend → notify
        // the MD that an extension decision is required" (template 2). ───
        try {
          const { dispatchProbationEvent, computeProbationEndDate, fmtDate } = await import('@/lib/probation-notify');
          const tenantId = (decoded as any).tenantId as string;
          const empRow = await db.employee.findUnique({
            where: { id: existing.employeeId },
            select: { id: true, userId: true, firstName: true, lastName: true, employeeId: true, department: { select: { name: true } } },
          }).catch(() => null);
          const actionLabel = action === 'approve' ? 'Approved / recommended confirmation' : action === 'extend' ? 'Extension recommended' : action === 'reject' ? 'Rejected' : action;
          await dispatchProbationEvent({
            db: db as Record<string, any>,
            tenantId,
            eventKey: action === 'extend' ? 'probation.extension_requested' : 'probation.tier_review',
            reviewId: id,
            employee: empRow ? {
              id: empRow.id,
              userId: empRow.userId,
              firstName: empRow.firstName,
              lastName: empRow.lastName,
              employeeId: empRow.employeeId,
              departmentName: empRow.department?.name,
            } : { id: existing.employeeId },
            recipients: nextResolved.userIds.map((uid) => ({ userId: uid })),
            vars: action === 'extend' ? {
              HR_Name: probationData.hrActionedBy ? (probationData.hrActionedByName || 'HR') : ((decoded as any).name || 'HR'),
              Current_End_Date: computeProbationEndDate({ ...probationData, extensionPeriod: 0 }),
              Proposed_End_Date: computeProbationEndDate(probationData),
              Extension_Reason: comments || probationData.hrComments || '—',
              Review_Status: 'Awaiting MD Approval',
            } : {
              Employee_ID: empRow?.employeeId || '—',
              Tier_Position: String(tierIdx + 1),
              Total_Tiers: String(wfConfig.tiers.length),
              Previous_Action: `${actionLabel} (tier ${tierIdx})`,
              Approver_Comments: comments || 'No comments',
            },
            origin: request.headers.get('origin') || undefined,
          });
          void fmtDate;
        } catch (notifyErr) {
          console.warn('[Probation PATCH] next-tier notification failed (non-critical):', notifyErr);
        }
        try {
          await db.auditLog.create({
            data: { userId: decoded.userId as string, action: 'PROBATION_TIER_REVIEW', module: 'employees', details: `Tier ${tierIdx} (${resolved.label}) decision "${action}" recorded for ${empName}. Advanced to tier ${tierIdx + 1}.` },
          });
        } catch { /* non-critical */ }

        return NextResponse.json({
          success: true,
          message: `Decision recorded. Sent to ${nextResolved.label} (tier ${tierIdx + 1} of ${effTiers.length}) for approval.`,
          probation: { id, status: 'pending', workflowStage: probationData.workflowStage, tierIndex: tierIdx + 1 },
        }, { headers: corsHeaders() });
      }

      // ─── Final tier: one shared finalizer performs status, payroll date,
      // letter generation, employee notification/email and immutable audit. ───
      probationData.tierIndex = tierIdx;
      const priorDecision = probationData.tierDecisions?.[probationData.tierDecisions.length - 2]?.action;
      // At the final tier, "approve" approves the preceding HR recommendation.
      // This is essential for HR Extend → MD Approve to remain an extension.
      const finalAction = action === 'approve' && ['extend', 'reject'].includes(priorDecision) ? priorDecision : action;
      const finalResult = await applyFinalProbationDecision({
        db, tenantId: String((decoded as any).tenantId), reviewId: id, employeeId: existing.employeeId,
        action: finalAction, effectiveDate: probationData.effectiveDate,
        extensionPeriod: Number(probationData.extensionPeriod) || extensionPeriod,
        actorId: String(decoded.userId), actorRole: userRole, comments, probationData,
        terminateOnReject: actionRule?.employeeStatus === 'terminated',
      }).catch((finalErr: unknown) => {
        // HRMS_BUG_591 — rule violations raised by the shared finalizer (e.g. the
        // confirmation date is required in Manual mode) are validation errors,
        // not 500s: the HR sees the exact reason and corrects the form.
        const msg = finalErr instanceof Error ? finalErr.message : String(finalErr);
        const e = new Error(msg) as Error & { status?: number };
        e.status = 400;
        throw e;
      });
      /* Local finalizer status is retained alongside the shared status guard. */
      const newStatus = finalResult.reviewStatus;
      const newDecision = finalResult.decision;
      // HRMS_BUG_582 — a Terminate recommendation raised a Termination request
      // (TERM-nnn): the employee status changes only on that request's final approval.
      const terminationPending = newDecision === 'terminate' && Boolean(finalResult.terminationRequest?.pending);
      const terminationRequestNo = String(finalResult.terminationRequest?.requestNo || '');

      // ─── BUG_491 — persist the evaluation form on the review columns when
      // the decision body carried it (the JSON copy was already written by
      // the finalizer from the merged probationData). ───
      try {
        if (strengthsColumn || improvementsColumn || ratingColumnValue !== null) {
          await db.performanceReview.update({
            where: { id },
            data: {
              ...(strengthsColumn ? { strengths: strengthsColumn } : {}),
              ...(improvementsColumn ? { improvements: improvementsColumn } : {}),
              ...(ratingColumnValue !== null ? { rating: ratingColumnValue, overallRating: ratingColumnValue } : {}),
            },
          });
        }
      } catch (formErr) {
        console.warn('[Probation PATCH] evaluation form column persistence failed (non-critical):', formErr);
      }

      // ─── Task 93: apply the configured employee-status outcome and gate
      // the employee-facing outcome notification on its SUCCESS. ───
      // Task 160: added RAW SQL fallback (same pattern as Task 159) so
      // schema-drift tenant DBs don't silently fail the status update.
      let employeeStatusApplied = false;
      if (actionRule?.employeeStatus && !terminationPending) {
        try {
          try {
            await db.employee.update({
              where: { id: existing.employeeId },
              data: { employeeStatus: actionRule.employeeStatus, status: actionRule.employeeStatus },
            });
            employeeStatusApplied = true;
          } catch (prismaErr) {
            console.warn('[Probation PATCH] Prisma employee.update failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
            await db.$executeRawUnsafe(
              `UPDATE "Employee" SET "employeeStatus" = $1, "status" = $2, "updatedAt" = NOW() WHERE "id" = $3`,
              actionRule.employeeStatus, actionRule.employeeStatus, existing.employeeId,
            );
            employeeStatusApplied = true;
          }
        } catch (statusErr) {
          console.warn('[Probation PATCH] employee status update failed (both Prisma + RAW SQL):', statusErr);
        }
      }

      // ─── Task 93: status-based outcome notifications ───
      try {
        const { dispatchProbationEvent, computeProbationEndDate, fmtDate } = await import('@/lib/probation-notify');
        const tenantId = (decoded as any).tenantId as string;
        const empRow = await db.employee.findUnique({
          where: { id: existing.employeeId },
          select: { id: true, userId: true, firstName: true, lastName: true, employeeId: true, department: { select: { name: true } } },
        }).catch(() => null);
        const approver = await db.user.findUnique({ where: { id: String(decoded.userId) }, select: { name: true, email: true } }).catch(() => null);
        const approverName = (approver as any)?.name || (approver as any)?.email || resolved.label || 'Authorized approver';
        const today = fmtDate(new Date());
        const effectiveDate = probationData.effectiveDate ? fmtDate(probationData.effectiveDate) : today;
        const notifyBase = {
          db: db as Record<string, any>,
          tenantId,
          reviewId: id,
          employee: empRow ? {
            id: empRow.id,
            userId: empRow.userId,
            firstName: empRow.firstName,
            lastName: empRow.lastName,
            employeeId: empRow.employeeId,
            departmentName: empRow.department?.name,
          } : { id: existing.employeeId },
          origin: request.headers.get('origin') || undefined,
        };

        if (newDecision === 'confirm' && employeeStatusApplied) {
          // Workflow 3 — employee confirmed (in-app + email)
          await dispatchProbationEvent({
            ...notifyBase,
            eventKey: 'probation.confirmed',
            vars: {
              Effective_Date: effectiveDate,
              Confirmed_By: approverName,
              Review_Status: 'Confirmed',
            },
          });
          // Confirmation letter: the shared finalizer already stored the
          // generated PDF as an employee Document (type 'confirmation_letter')
          // plus an HR Letters row (BUG_493) when the tenant's "Generate
          // confirmation letter automatically" setting is on. Only when NO
          // letter was produced (setting off / generation failure) does a
          // plain certificate record get created here — never a duplicate.
          try {
            if (finalResult?.letterDocument?.id) {
              // already stored by applyFinalProbationDecision — nothing more to do
            } else if (probationData.confirmationLetter !== false && pnRules?.probationNotice?.autoLetter !== false) {
              const letter = await (db as any).document.create({
                data: {
                  employeeId: existing.employeeId,
                  name: `Probation Confirmation Letter — ${empName}`,
                  type: 'certificate',
                  status: 'active',
                  category: 'lifecycle',
                  description: `Employment confirmed with effect from ${effectiveDate}. Confirmed by ${approverName} via probation review ${id}. Ratings: ${probationData.performanceRating || '—'}.`,
                },
              }).catch(() => null);
              if (letter?.id) {
                probationData.confirmationLetter = letter.id;
                probationData.confirmationLetterIssuedOn = new Date().toISOString();
                await db.performanceReview.update({ where: { id }, data: { comments: JSON.stringify(probationData) } });
              }
            }
          } catch (letterErr) {
            console.warn('[Probation PATCH] confirmation letter record failed (non-critical):', letterErr);
          }
        } else if (newDecision === 'extend') {
          // Workflow 4 — extension approved: employee notified with the
          // approved revised probation end date.
          await dispatchProbationEvent({
            ...notifyBase,
            eventKey: 'probation.extension_approved',
            vars: {
              Previous_End_Date: computeProbationEndDate({ ...probationData, extensionPeriod: 0 }),
              Revised_End_Date: computeProbationEndDate(probationData),
              Extension_Reason: probationData.finalComments || probationData.hrComments || '—',
              Approved_By: approverName,
              Review_Status: 'Probation Extended',
            },
          });
        } else if (newDecision === 'terminate') {
          if (terminationPending) {
            // HRMS_BUG_582 — no employee-facing notice while the Termination
            // request is pending; HR was alerted by the finalizer.
          } else if (actionRule?.employeeStatus === 'terminated' && employeeStatusApplied) {
            // Workflow 5 — termination email ONLY after the authorized
            // termination action succeeded.
            await dispatchProbationEvent({
              ...notifyBase,
              eventKey: 'probation.terminated',
              vars: {
                Decision_Date: today,
                Effective_Date: effectiveDate,
                Authorized_By: approverName,
              },
            });
          } else {
            // Rejection WITHOUT a termination outcome — review-rejection
            // notification with next steps (spec "Important distinction").
            await dispatchProbationEvent({
              ...notifyBase,
              eventKey: 'probation.review_rejected',
              vars: {
                Decision_Date: today,
                Approver_Comments: comments || probationData.hrComments || 'No comments',
                Next_Steps: 'Your employment remains active. HR will share the next steps and any improvement plan with you separately.',
              },
            });
          }
        }
      } catch (notifyErr) {
        console.warn('[Probation PATCH] outcome notification failed (non-critical):', notifyErr);
      }

      // Notify HR admins (tenant DB users) that the decision is final
      try {
        const hrAdmins = await db.user.findMany({
          where: { role: { in: ['admin', 'company_hr_admin', 'hr_admin', 'tenant_admin', 'ceo'] }, status: 'active' },
          select: { id: true },
        }).catch(() => []);
        const decisionLabel = newDecision === 'confirm' ? 'Confirmed' : newDecision === 'extend' ? 'Extended' : 'Terminated';
        for (const hr of hrAdmins) {
          try {
            await db.notification.create({
              data: {
                tenantId: String((decoded as any).tenantId),
                userId: hr.id,
                title: `Probation Decision Finalized — ${empName}`,
                // HRMS_BUG_582 — a Terminate recommendation becomes a pending Termination request
                message: terminationPending
                  ? `The probation approval chain has completed for ${empName}.\n\nFinal Decision: Terminate recommendation\nTermination request ${terminationRequestNo} is pending approval — the employee status changes on its final approval.\nComments: ${comments || 'No comments'}`
                  : `The probation approval chain has completed for ${empName}.\n\nFinal Decision: ${decisionLabel}\nComments: ${comments || 'No comments'}`,
                type: 'probation',
                category: 'probation_completed',
                isRead: false,
                isEmailSent: false,
                link: '/employees/probation',
              },
            }).catch(() => null);
          } catch { /* non-critical */ }
        }
      } catch { /* non-critical */ }

      try {
        await db.auditLog.create({
          data: { userId: decoded.userId as string, action: `PROBATION_FINAL_${action.toUpperCase()}`, module: 'employees', details: `Final tier decision "${action}" (${newDecision}) for ${empName}. Chain: ${effTiers.length} tier(s). Comments: ${comments || 'none'}. Employee status target: ${actionRule?.employeeStatus || 'unchanged'}. Decision date: ${new Date().toISOString()}.` },
        });
      } catch { /* non-critical */ }

      if (terminationPending) {
        // HRMS_BUG_582 — the finalizer already stored the decision on the review JSON; the outcome notification above is skipped.
        return NextResponse.json({
          success: true,
          message: `Probation review closed with a Terminate recommendation — termination request ${terminationRequestNo} raised and routed through the Termination workflow. The employee status changes on its final approval.`,
          probation: { id, status: newStatus, decision: newDecision, workflowStage: finalResult.data.workflowStage, terminationRequestNo, terminationPending: true },
        }, { headers: corsHeaders() });
      }
      return NextResponse.json({
        success: true,
        message: `Probation review ${action}d at the final approval tier. Employee status updated.`,
        probation: { id, status: newStatus, decision: newDecision, workflowStage: finalResult.data.workflowStage, confirmationLetter: finalResult.letterDocument?.id || null },
      }, { headers: corsHeaders() });
    }

    // ─── Stage 1: HR Review ───
    if (currentStage === 'hr_review') {
      if (!isHRAdmin) {
        return NextResponse.json({
          error: 'Only HR/Admin can submit the initial probation review decision. MD/Admin will review after HR submits.',
        }, { status: 403, headers: corsHeaders() });
      }

      // HR submits their decision — moves to MD/Admin for final confirmation
      // Map action → HR decision
      let hrDecision = 'pending';
      if (action === 'approve') hrDecision = 'confirm';
      else if (action === 'extend') hrDecision = 'extend';
      else if (action === 'reject') hrDecision = 'rejected';

      probationData.hrDecision = hrDecision;
      probationData.hrAction = action;
      probationData.hrComments = comments || '';
      probationData.hrActionedBy = decoded.userId;
      probationData.hrActionDate = new Date().toISOString();
      probationData.workflowStage = 'md_review'; // Move to MD/Admin for final confirmation
      if (action === 'extend' && extensionPeriod) {
        probationData.extensionPeriod = extensionPeriod;
      }

      // Status stays 'pending' — MD/Admin needs to confirm
      const review = await db.performanceReview.update({
        where: { id },
        data: {
          status: 'pending', // Still pending MD confirmation
          comments: JSON.stringify(probationData),
          improvements: comments || null,
        },
        include: {
          employee: { select: { firstName: true, lastName: true, employeeId: true, userId: true } },
        },
      });

      // ─── Notify MD/Admin (super_admin, tenant_admin) for final confirmation ───
      try {
        const { getPlatformDb } = await import('@/lib/tenant-db');
        const platformDb = getPlatformDb();
        const mdAdmins = await platformDb.user.findMany({
          where: {
            role: { in: ['super_admin', 'tenant_admin', 'ceo'] },
            status: 'active',
          },
          select: { id: true, email: true, name: true },
        }).catch(() => []);

        const emp = (review as any).employee || {};
        const empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim();
        const decisionLabel = hrDecision === 'confirm' ? 'Confirm (End Probation)' : hrDecision === 'extend' ? 'Extend Probation' : 'Reject Review';

        for (const md of mdAdmins) {
          try {
            await db.notification.create({
              data: {
                tenantId: String((decoded as any).tenantId),
                userId: md.id,
                title: `Probation Review Needs Your Final Approval — ${empName}`,
                message: `HR has submitted their decision for ${empName}'s probation review.\n\nHR Decision: ${decisionLabel}\nHR Comments: ${comments || 'No comments'}\n\nPlease review and provide your final confirmation.`,
                type: 'probation',
                category: 'probation_md_review',
                isRead: false,
                isEmailSent: false,
                link: '/employees/probation',
              },
            }).catch(() => null);
          } catch { /* non-critical */ }
        }
      } catch { /* non-critical */ }

      // Audit log
      try {
        await db.auditLog.create({
          data: {
            userId: decoded.userId as string,
            action: 'PROBATION_HR_REVIEW',
            module: 'employees',
            details: `HR submitted probation decision (${hrDecision}) for ${(review as any).employee?.firstName} ${(review as any).employee?.lastName}. Sent to MD/Admin for final confirmation.`,
          },
        });
      } catch { /* non-critical */ }

      return NextResponse.json({
        success: true,
        message: 'HR decision submitted. Sent to MD/Admin for final confirmation.',
        probation: { id: review.id, status: 'pending', workflowStage: 'md_review', hrDecision },
      }, { headers: corsHeaders() });
    }

    // ─── Stage 2: MD/Admin Final Confirmation ───
    if (currentStage === 'md_review') {
      if (!isMDAdmin) {
        return NextResponse.json({
          error: 'Only MD/Admin (super_admin, tenant_admin) can provide final confirmation. HR has already submitted their review.',
        }, { status: 403, headers: corsHeaders() });
      }

      // MD/Admin confirms or overrides HR's decision
      let newStatus = 'pending';
      let newDecision = 'pending';
      if (action === 'approve') {
        newStatus = 'completed';
        newDecision = 'confirm';
      } else if (action === 'extend') {
        newStatus = 'in_progress';
        newDecision = 'extend';
      } else if (action === 'reject') {
        newStatus = 'rejected';
        newDecision = 'rejected';
      }

      probationData.decision = newDecision;
      probationData.mdAction = action;
      probationData.mdComments = comments || '';
      probationData.mdActionedBy = decoded.userId;
      probationData.mdActionDate = new Date().toISOString();
      probationData.workflowStage = 'completed';

      if (action === 'extend' && extensionPeriod) {
        probationData.extensionPeriod = extensionPeriod;
      }

      const review = await db.performanceReview.update({
        where: { id },
        data: {
          status: newStatus,
          comments: JSON.stringify(probationData),
          reviewDate: new Date(),
        },
        include: {
          employee: { select: { firstName: true, lastName: true, employeeId: true, id: true } },
        },
      });

      // ─── If approved (confirmed), update employee's employeeStatus to 'confirmed' ───
      // Task 160: added RAW SQL fallback (same pattern as Task 159).
      if (action === 'approve') {
        try {
          // BUG_493 — capture the pre-change values for the field-level audit.
          const legacyEmp = await db.employee.findUnique({
            where: { id: (review as any).employeeId },
            select: { employeeStatus: true, noticePeriodDays: true, employeeType: true, isManagement: true },
          }).catch(() => null);
          try {
            await db.employee.update({
              where: { id: (review as any).employeeId },
              data: { employeeStatus: 'confirmed' },
            });
          } catch (prismaErr) {
            console.warn('[Probation PATCH Stage-2] Prisma failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
            await db.$executeRawUnsafe(
              `UPDATE "Employee" SET "employeeStatus" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
              'confirmed', (review as any).employeeId,
            );
          }
          // BUG_493 — field-level audit for the status flip (same as the shared
          // finalizer, so both the tier and the legacy finalize paths log it).
          try {
            await writeAuditLog(db, {
              userId: String(decoded.userId),
              action: 'PROBATION_CONFIRMED',
              module: 'employees',
              targetEmployeeId: (review as any).employeeId,
              section: 'job',
              fieldName: 'employeeStatus',
              oldValue: legacyEmp?.employeeStatus || null,
              newValue: 'confirmed',
              details: `Employee confirmed via probation review ${id} (legacy finalize path).`,
            });
          } catch { /* audit non-critical */ }
          // BUG_493 — post-confirmation notice period from Probation & Notice settings.
          try {
            const pnRulesLg = await getEmpModuleRules(db as any, String((decoded as any).tenantId ?? '') || null).catch(() => null);
            const noticeRowLg = pnRulesLg ? probationForType(pnRulesLg.probationNotice, legacyEmp?.employeeType || 'Full-time') : null;
            const noticeDaysLg = noticeRowLg
              ? ((legacyEmp?.isManagement) ? (noticeRowLg.managersNotice ?? noticeRowLg.noticeAfter) : noticeRowLg.noticeAfter)
              : null;
            if (noticeDaysLg && Number(noticeDaysLg) > 0 && Number(noticeDaysLg) !== Number(legacyEmp?.noticePeriodDays ?? -1)) {
              try {
                await db.employee.update({ where: { id: (review as any).employeeId }, data: { noticePeriodDays: Number(noticeDaysLg) } });
              } catch (npErr) {
                console.warn('[Probation PATCH Stage-2] noticePeriodDays Prisma failed, RAW fallback:', npErr instanceof Error ? npErr.message : npErr);
                await db.$executeRawUnsafe(
                  `UPDATE "Employee" SET "noticePeriodDays" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
                  Number(noticeDaysLg), (review as any).employeeId,
                );
              }
              try {
                await writeAuditLog(db, {
                  userId: String(decoded.userId),
                  action: 'PROBATION_CONFIRMED',
                  module: 'employees',
                  targetEmployeeId: (review as any).employeeId,
                  section: 'job',
                  fieldName: 'noticePeriodDays',
                  oldValue: legacyEmp?.noticePeriodDays != null ? String(legacyEmp.noticePeriodDays) : null,
                  newValue: String(noticeDaysLg),
                  details: `Notice period set from Probation & Notice settings after confirmation (legacy finalize path).`,
                });
              } catch { /* audit non-critical */ }
            }
          } catch (lgNoticeErr) {
            console.warn('[Probation PATCH Stage-2] notice period update skipped:', lgNoticeErr instanceof Error ? lgNoticeErr.message : lgNoticeErr);
          }
        } catch { /* non-critical */ }
      }

      // ─── Notify HR that MD has made the final decision ───
      try {
        const { getPlatformDb } = await import('@/lib/tenant-db');
        const platformDb = getPlatformDb();
        const hrAdmins = await platformDb.user.findMany({
          where: {
            role: { in: ['admin', 'company_hr_admin', 'hr_admin'] },
            status: 'active',
          },
          select: { id: true, email: true, name: true },
        }).catch(() => []);

        const emp = (review as any).employee || {};
        const empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim();
        const decisionLabel = newDecision === 'confirm' ? 'Confirmed' : newDecision === 'extend' ? 'Extended' : 'Terminated';

        for (const hr of hrAdmins) {
          try {
            await db.notification.create({
              data: {
                tenantId: String((decoded as any).tenantId),
                userId: hr.id,
                title: `Probation Decision Finalized — ${empName}`,
                message: `MD/Admin has finalized the probation decision for ${empName}.\n\nFinal Decision: ${decisionLabel}\nMD Comments: ${comments || 'No comments'}\n\nThe employee's status has been updated accordingly.`,
                type: 'probation',
                category: 'probation_completed',
                isRead: false,
                isEmailSent: false,
                link: '/employees/probation',
              },
            }).catch(() => null);
          } catch { /* non-critical */ }
        }
      } catch { /* non-critical */ }

      // Audit log
      try {
        await db.auditLog.create({
          data: {
            userId: decoded.userId as string,
            action: `PROBATION_MD_${action.toUpperCase()}`,
            module: 'employees',
            details: `MD/Admin finalized probation decision (${newDecision}) for ${(review as any).employee?.firstName} ${(review as any).employee?.lastName}`,
          },
        });
      } catch { /* non-critical */ }

      return NextResponse.json({
        success: true,
        message: `Probation review ${action}d by MD/Admin. Employee status updated.`,
        probation: { id: review.id, status: newStatus, decision: newDecision, workflowStage: 'completed' },
      }, { headers: corsHeaders() });
    }

    // ─── BUG_494 defensive fallback — a review parked at a tier stage must
    // ALWAYS be actionable. If the tier block above was skipped for any
    // reason (stage string drift, config race, older JSON shapes), finalize
    // through the shared finalizer here instead of dead-ending the reviewer. ───
    if (/^tier_\d+$/.test(currentStage) && wfConfig) {
      const priorFinalDecision = Array.isArray(probationData.tierDecisions) && probationData.tierDecisions.length
        ? String(probationData.tierDecisions[probationData.tierDecisions.length - 1]?.action || '')
        : '';
      const fallbackAction = action === 'approve' && ['extend', 'reject'].includes(priorFinalDecision)
        ? priorFinalDecision
        : action;
      const fallbackResult = await applyFinalProbationDecision({
        db, tenantId: String((decoded as any).tenantId), reviewId: id, employeeId: existing.employeeId,
        action: fallbackAction, effectiveDate: probationData.effectiveDate, extensionPeriod,
        actorId: String(decoded.userId), actorRole: userRole, comments, probationData,
        terminateOnReject: actionRule?.employeeStatus === 'terminated',
      });
      try {
        await db.auditLog.create({
          data: { userId: decoded.userId as string, action: `PROBATION_FINAL_${String(action).toUpperCase()}`, module: 'employees', details: `Final decision "${action}" (${fallbackResult.decision}) completed from parked stage ${currentStage}.` },
        });
      } catch { /* non-critical */ }
      return NextResponse.json({
        success: true,
        message: `Probation review ${action}d at the final approval tier. Employee status updated.`,
        probation: { id, status: fallbackResult.reviewStatus, decision: fallbackResult.decision, workflowStage: 'completed' },
      }, { headers: corsHeaders() });
    }

    // If workflowStage is 'completed', no further actions allowed
    return NextResponse.json({
      error: `This probation review has already been completed. Workflow stage: ${currentStage}`,
    }, { status: 400, headers: corsHeaders() });
  } catch (error) {
    console.error('Approve/Reject probation review error:', error);
    // Persistent, inspectable error trace: the runtime logs are not reachable
    // with the current Vercel token, so land the failure reason in the audit
    // log (best-effort) where HR can also see it.
    try {
      const dbErr = await getDb(request);
      await dbErr.auditLog.create({
        data: {
          action: 'PROBATION_PATCH_ERROR',
          module: 'employees',
          details: `PATCH /api/employees/probation failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 900),
        },
      }).catch(() => null);
    } catch { /* non-critical */ }
    // HRMS_BUG_591 — a rule violation flagged by the shared finalizer (status 400
    // attached) is returned to HR as-is; everything else stays a 500.
    const flagged = (error as { status?: number } | null);
    if (flagged && flagged.status === 400) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid decision data' }, { status: 400, headers: corsHeaders() });
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * DELETE /api/employees/probation/[id]
 * Delete a probation review (HR/Admin only, pending reviews only).
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    const { id } = await params;
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    // Only HR/Admin can delete
    const userRole = (decoded.role as string) || 'employee';
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin', 'company_hr_admin', 'hr_admin'].includes(userRole.toLowerCase())) {
      return NextResponse.json({ error: 'Only HR/Admin can delete probation reviews' }, { status: 403, headers: corsHeaders() });
    }

    const existing = await db.performanceReview.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Probation review not found' }, { status: 404, headers: corsHeaders() });
    }

    // Only allow deleting reviews still inside the approval chain (pending, or
    // in_progress without a completed workflow) — BUG_490 "Archive" for stuck
    // reviews. Finalized records (completed/rejected, extension in progress)
    // are history and stay.
    const stage = String(parseProbationData(existing.comments)?.workflowStage || '').toLowerCase();
    if (!['pending', 'in_progress'].includes(existing.status) || stage === 'completed') {
      return NextResponse.json({
        error: `Cannot archive a probation review that has been ${existing.status}. Only reviews still pending in the approval chain can be archived.`,
      }, { status: 400, headers: corsHeaders() });
    }

    await db.performanceReview.delete({ where: { id } });

    // Audit log
    try {
      await db.auditLog.create({
        data: {
          userId: decoded.userId as string,
          action: 'DELETE_PROBATION_REVIEW',
          module: 'employees',
          details: `Archived the ${existing.status} probation review ${id} for employee ${existing.employeeId} (stuck review; status ${existing.status}, stage ${stage || 'n/a'})`,
        },
      });
    } catch { /* non-critical */ }

    return NextResponse.json({ success: true, message: 'Pending probation review archived — the employee can be evaluated again from the tracker' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Delete probation review error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

