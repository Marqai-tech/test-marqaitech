/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle and request payloads are consumed as any (kept surgical; no runtime change) */
/**
 * Employee Update Requests API
 *
 *   GET  /api/employees/update-requests              — list (mine | inbox | all)
 *   POST /api/employees/update-requests              — submit a new profile-change request
 *
 * Field sensitivity:
 *   'low'        — direct update (phone, address, emergency contact)
 *   'high'       — requires approval (bank details, legal name, PAN, Aadhaar)
 *   'restricted' — never editable by employee (salary, employeeId, userId)
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { assertEssActivated } from '@/lib/ess-gate';
import { getAuthInfo } from '@/lib/companyScope';
import { canEditEmployeeRecords } from '@/lib/roleAccess';
import { applyEmployeeFieldChange, FIELD_SENSITIVITY, attachUpdateRequestReviewer, isUpdateStepAssignedToMe, updateStepApproverTypesForRole } from '@/lib/employee-update-request';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

// Field sensitivity classification now lives in @/lib/employee-update-request
// (shared with PATCH /api/users/profile so the ESS Edit Profile flow routes
// through the same approval workflow).

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const url = new URL(req.url);
    const scope = url.searchParams.get('scope') || 'mine';
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot use this self-service module (403 NOT_ACTIVATED).
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], auth.userId, auth.role);
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status, headers: corsHeaders() });

    // BUG_414 — 'hrhead' can see the inbox too (canEditEmployeeRecords
    // includes it; the scope check forgot it). BUG_444 — one role rule for the
    // list and the PATCH actions (same helper).
    const isAdmin = canEditEmployeeRecords(auth.role);

    // BUG_447 — direct HR/admin edits are recorded in the Audit Log, NOT as
    // employee update requests. Older rows created by
    // `PUT /api/employees/[id]` carry the raw-API reason text and are hidden
    // from every list scope (they are not the employee's own requests).
    // BUG_407 — a plain `NOT LIKE` drops every row whose reason is NULL (SQL
    // three-valued logic), which emptied the employee's list ("No update
    // requests") although requests existed — NULL reasons must stay visible.
    const NOT_ADMIN_EDIT = { OR: [{ reason: null }, { reason: { not: { startsWith: 'Admin edit via' } } }] };
    // BUG_443/444 — the requester can never act on their own request (PATCH
    // answers 403), so review queues never list it as something to decide.
    const NOT_OWN = { OR: [{ requestedById: null }, { requestedById: { not: auth.userId } }] };

    let where: Record<string, unknown> = {};
    // Optional client-side filters (edit-log page dropdowns)
    const statusFilter = url.searchParams.get('status');
    const categoryFilter = url.searchParams.get('category');
    if (scope === 'inbox') {
      // Requests waiting for MY approval — the step assigned to me, or any
      // pending step of a role-based tier whose audience includes my role
      // (QA cycle B: the step stores one approverUserId, but e.g. a
      // `tenant_admin` tier is decided by every tenant admin / super admin).
      const myTierTypes = updateStepApproverTypesForRole(auth.role);
      const pendingSteps = await (db as any).employeeUpdateApprovalStep?.findMany({
        where: { status: 'pending', OR: [{ approverUserId: auth.userId }, ...(myTierTypes.length ? [{ approverType: { in: myTierTypes } }] : [])] },
        select: { updateRequestId: true, status: true, approverUserId: true, approverType: true, tier: true },
        take: 400,
      }) || [];
      // Only the CURRENT (lowest pending) tier counts — later tiers are
      // pre-created as pending, so the request's full step list decides.
      const candidateIds = [...new Set(pendingSteps.map((s: { updateRequestId: string }) => s.updateRequestId))];
      const allPending = candidateIds.length
        ? await (db as any).employeeUpdateApprovalStep.findMany({
          where: { updateRequestId: { in: candidateIds }, status: 'pending' },
          select: { updateRequestId: true, approverUserId: true, approverType: true, tier: true },
          take: 1000,
        }).catch(() => [] as typeof pendingSteps)
        : [];
      const lowestByRequest = new Map<string, (typeof allPending)[number]>();
      for (const s of allPending) {
        const cur = lowestByRequest.get(s.updateRequestId);
        if (!cur || s.tier < cur.tier) lowestByRequest.set(s.updateRequestId, s);
      }
      const ids = [...lowestByRequest.entries()]
        .filter(([, step]) => isUpdateStepAssignedToMe(step, { userId: auth.userId, role: auth.role }))
        .map(([rid]) => rid);
      where = { id: { in: ids }, status: 'pending', ...NOT_ADMIN_EDIT, ...NOT_OWN };
    } else if (scope === 'all') {
      // All requests — reviewers only. BUG_444 — a non-reviewer role asking for
      // 'all' used to fall through to the 'mine' branch, so a manager opening
      // the review queue silently saw their OWN requests labelled as the queue.
      if (!isAdmin) return NextResponse.json({ error: 'Only HR / admin roles can list every update request' }, { status: 403, headers: corsHeaders() });
      // (admin) — apply optional status/category filters
      where = { ...NOT_ADMIN_EDIT };
      if (statusFilter) where.status = statusFilter;
      if (categoryFilter) where.category = categoryFilter;
    } else {
      // scope === 'mine' — the employee's own requests
      // Find the employee record by userId
      const emp = await db.employee.findFirst({ where: { userId: auth.userId }, select: { id: true } });
      if (!emp) return NextResponse.json({ requests: [] }, { headers: corsHeaders() });
      where = { employeeId: emp.id, ...NOT_ADMIN_EDIT };
      if (statusFilter) where.status = statusFilter;
      if (categoryFilter) where.category = categoryFilter;
    }

    const requests = await db.employeeUpdateRequest.findMany({
      where,
      include: {
        // BUG_414 — department name for the request sub-text ('Name · ID · —')
        employee: { select: { id: true, firstName: true, lastName: true, employeeId: true, email: true, department: { select: { name: true } } } },
        approvalSteps: { orderBy: { tier: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    // BUG_404 — reviewer (approver user) + decision date on every row, for
    // both scopes, so the request detail can render "Reviewed by … on …".
    const hydrated = await attachUpdateRequestReviewer(
      db as unknown as Record<string, unknown>,
      requests as unknown as Array<Record<string, unknown>>,
    ).catch(() => requests as unknown as Array<Record<string, unknown>>);
    return NextResponse.json({ requests: hydrated }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Employee update requests GET error:', error);
    // BUG_407 — a failed load must not look like "no requests": answer 500 so
    // the pages keep the list they already have instead of clearing it.
    return NextResponse.json({ error: 'Could not load update requests' }, { status: 500, headers: corsHeaders() });
  }
}

export async function POST(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const body = await req.json();
    // Only employeeId is resolved/reassigned below; the rest are read-only.
    let { employeeId } = body;
    const { fieldName, newValue, reason, documentId, action } = body;

    // §10.3 — Draft mode: save the request without submitting for approval.
    // The employee can later submit it (PATCH /api/employees/update-requests/[id] { action: 'submit' })
    if (action === 'draft') {
      if (!fieldName) {
        return NextResponse.json({ error: 'fieldName is required' }, { status: 400, headers: corsHeaders() });
      }
      const ownEmployee = await db.employee.findFirst({ where: { userId: auth.userId }, select: { id: true } });
      if (!employeeId) {
        if (!canEditEmployeeRecords(auth.role)) {
          if (!ownEmployee?.id) {
            return NextResponse.json({ error: 'Could not resolve your employee record.' }, { status: 400, headers: corsHeaders() });
          }
          employeeId = ownEmployee.id;
        }
      }
      if (!canEditEmployeeRecords(auth.role) && ownEmployee?.id !== employeeId) {
        return NextResponse.json({ error: 'You can only draft changes for your own profile' }, { status: 403, headers: corsHeaders() });
      }

      const draft = await db.employeeUpdateRequest.create({
        data: {
          employeeId,
          fieldName,
          fieldLabel: String(body.fieldLabel || fieldName),
          category: String(body.category || 'personal'),
          oldValue: body.oldValue ? String(body.oldValue) : null,
          newValue: String(newValue ?? ''),
          reason: reason || null,
          documentId: documentId || null,
          status: 'draft',
          requestedById: auth.userId,
        },
      });
      return NextResponse.json({ request: draft, message: 'Draft saved' }, { status: 201, headers: corsHeaders() });
    }

    if (!fieldName || newValue === undefined) {
      return NextResponse.json({ error: 'fieldName and newValue are required' }, { status: 400, headers: corsHeaders() });
    }

    const ownEmployee = await db.employee.findFirst({ where: { userId: auth.userId }, select: { id: true } });
    // Self-service convenience: when an employee omits employeeId (they only
    // know their employee code, not the UUID), auto-resolve it from the JWT.
    // Admins/HR still pass an explicit employeeId to edit someone else's record.
    if (!employeeId) {
      if (!canEditEmployeeRecords(auth.role)) {
        if (!ownEmployee?.id) {
          return NextResponse.json({ error: 'Could not resolve your employee record. Please pass employeeId explicitly.' }, { status: 400, headers: corsHeaders() });
        }
        employeeId = ownEmployee.id;
      } else {
        return NextResponse.json({ error: 'employeeId is required when acting on behalf of another employee' }, { status: 400, headers: corsHeaders() });
      }
    }
    if (!canEditEmployeeRecords(auth.role) && ownEmployee?.id !== employeeId) {
      return NextResponse.json({ error: 'You can only submit changes for your own profile' }, { status: 403, headers: corsHeaders() });
    }

    // Task 86: delegate to the shared engine (sensitivity, direct-apply vs
    // approval chain, approver fallback, tier-1 notification). Keeps the
    // "Request Change" modal and the ESS Edit Profile flow on one code path.
    const result = await applyEmployeeFieldChange(db as Record<string, any>, {
      auth: { userId: auth.userId, role: auth.role, tenantId: auth.tenantId },
      employeeId,
      fieldName,
      newValue: String(newValue),
      reason,
      documentId: documentId || null,
      origin: req.headers.get('origin'),
      req,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status || 400, headers: corsHeaders() });
    }
    return NextResponse.json({ request: result.request, message: result.message, applied: result.applied }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('Employee update request POST error:', error);
    return NextResponse.json({ error: 'Failed to create update request' }, { status: 500, headers: corsHeaders() });
  }
}

export { FIELD_SENSITIVITY };
