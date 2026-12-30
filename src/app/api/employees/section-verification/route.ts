import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import {
  SECTION_KEY_TO_NAME,
  applySectionAction,
  transitionLifecycle,
  allSectionsVerified,
  writeAuditLog,
  createActivationApprovalChain,
  type SectionAction,
} from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import {
  pendingActivationSections,
  requiredSectionKeysForTenant,
} from '../_lib/activation-gate';

// §5.2 — the 8 employee-filled sections HR verifies (overview / employment /
// policies / company mapping are HR-owned; health / nominees / statutory were
// removed from onboarding). Mirrors EMPLOYEE_SECTIONS in the tracker page.
const EMPLOYEE_SECTION_KEYS = [
  'personal', 'address', 'bank', 'emergency', 'family', 'overseas',
  'experience', 'documents',
];

/** Statuses HR's "Verify All Sections" may actually verify. */
const VERIFIABLE_STATUSES = ['submitted', 'under_review', 'resubmitted'];

// BUG_471 — per-document verification lives on the same endpoint: the action
// targets one EmployeeDocumentVersion instead of a profile section.
type DocumentStatus = 'verified' | 'needs_correction';
type DocumentActionBody = {
  action: 'document';
  employeeId: string;
  docId: string;
  versionId: string;
  status: DocumentStatus;
  remarks?: string;
  actorName?: string;
};

type SectionActionBody = {
  action: SectionAction;
  employeeId: string;
  sectionKey: string;
  remarks?: string;
  actorName?: string;
};

// §6.1 — HR verifies / needs-correction / send-back a section, verifies or
// returns every section at once, or (BUG_471) verifies / sends back a single
// uploaded document version.
export async function PATCH(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // Only HR/admin/manager roles can verify sections
    if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'manager', 'super_admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403 });
    }

    const body = await request.json();
    const { action } = body as DocumentActionBody | SectionActionBody;

    if (action === 'document') {
      return applyDocumentAction(request, auth, body as DocumentActionBody);
    }

    const { employeeId, sectionKey, remarks, actorName } = body as SectionActionBody;

    if (!employeeId || !sectionKey || !action) {
      return NextResponse.json({ error: 'Missing required fields: employeeId, sectionKey, action' }, { status: 400 });
    }
    if (!SECTION_KEY_TO_NAME[sectionKey]) {
      return NextResponse.json({ error: 'Invalid sectionKey' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    // §7.3 — mandatory remarks for correction actions
    if ((action === 'needs_correction' || action === 'send_back' || action === 'return_all') && !remarks?.trim()) {
      return NextResponse.json(
        { error: 'Correction remarks are mandatory for needs_correction / send_back / return_all actions (§7.3)' },
        { status: 400 }
      );
    }

    const actor = {
      actorUserId: auth.userId,
      actorName: actorName || auth.email || null,
      actorRole: auth.role,
    };

    // QA cycle A — HR's first verification decision starts the verification
    // stage: submitted_for_verification (or a resubmission) → verification_in_progress.
    // Without this step the lifecycle stayed 'Submitted for Verification' while
    // HR worked through the sections, and the LAST verify could never reach
    // pending_approval (that edge only exists from verification_in_progress, so
    // maybeMoveToApproval's transition was swallowed as non-fatal).
    if (action === 'verify' || action === 'verify_all') {
      await startVerificationStage(db, employeeId, actor);
    }

    // §6.2 — verify_all / return_all fan out across every employee-filled
    // section. BUG_415: only sections that are actually awaiting HR are
    // touched — verify_all skips needs_correction / not_started / verified
    // rows (it used to silently verify them and report a blanket success) and
    // never anchors on a section without a DB row.
    if (action === 'verify_all' || action === 'return_all') {
      const rows = await db.employeeProfileSection.findMany({
        where: { employeeId, sectionKey: { in: EMPLOYEE_SECTION_KEYS } },
        select: { sectionKey: true, sectionName: true, status: true },
        orderBy: { sectionKey: 'asc' },
      });
      const verified: { sectionKey: string; sectionName: string; fromStatus: string }[] = [];
      const returned: { sectionKey: string; sectionName: string; fromStatus: string }[] = [];
      const skipped: { sectionKey: string; sectionName: string; status: string; reason: string }[] = [];
      for (const s of rows) {
        const name = s.sectionName || SECTION_KEY_TO_NAME[s.sectionKey] || s.sectionKey;
        if (action === 'verify_all') {
          if (VERIFIABLE_STATUSES.includes(s.status)) {
            await applySectionAction(db, employeeId, s.sectionKey, 'verify', { ...actor, remarks: remarks || null });
            verified.push({ sectionKey: s.sectionKey, sectionName: name, fromStatus: s.status });
          } else {
            skipped.push({
              sectionKey: s.sectionKey,
              sectionName: name,
              status: s.status,
              reason: skipReason(s.status),
            });
          }
        } else if (s.status !== 'not_started') {
          await applySectionAction(db, employeeId, s.sectionKey, 'send_back', { ...actor, remarks: remarks || null });
          returned.push({ sectionKey: s.sectionKey, sectionName: name, fromStatus: s.status });
        } else {
          skipped.push({ sectionKey: s.sectionKey, sectionName: name, status: s.status, reason: 'not started' });
        }
      }
      // Sections with no row at all (never opened) are reported as skipped so
      // the UI count explains itself instead of claiming "all verified".
      for (const key of EMPLOYEE_SECTION_KEYS) {
        if (!rows.some((r) => r.sectionKey === key)) {
          skipped.push({
            sectionKey: key,
            sectionName: SECTION_KEY_TO_NAME[key] || key,
            status: 'not_started',
            reason: 'not started',
          });
        }
      }

      if (action === 'return_all' && returned.length > 0) {
        try {
          await transitionLifecycle(db, employeeId, 'needs_correction', {
            actorUserId: auth.userId,
            actorName: actor.actorName,
            reason: 'Entire profile returned to employee',
            remarks: remarks || null,
          });
        } catch {
          // Non-fatal — employee might already be in needs_correction
        }
      }

      if (action === 'verify_all' && verified.length > 0) {
        const activationError = await maybeMoveToApproval(db, employeeId, auth, actor.actorName);
        if (activationError) {
          return NextResponse.json({ error: activationError, code: 'ACTIVATION_WORKFLOW_NOT_CONFIGURED', verified, skipped }, { status: 409 });
        }
      }

      await writeAuditLog(db, {
        userId: auth.userId,
        action: `HR_SECTION_${action.toUpperCase()}`,
        module: 'employees',
        details:
          action === 'verify_all'
            ? `HR verified ${verified.length} section(s), skipped ${skipped.length} (${verified.map((v) => v.sectionName).join(', ') || 'none'})`
            : `HR returned ${returned.length} section(s) to employee`,
        targetEmployeeId: employeeId,
        section: action === 'verify_all' ? verified[0]?.sectionKey : returned[0]?.sectionKey,
        reason: remarks || null,
      });

      return NextResponse.json({
        ok: true,
        message:
          action === 'verify_all'
            ? `Verified ${verified.length} section(s), skipped ${skipped.length}`
            : `Returned ${returned.length} section(s) for correction`,
        verifiedCount: verified.length,
        skippedCount: skipped.length,
        returnedCount: returned.length,
        verified,
        returned,
        skipped,
      });
    }

    await applySectionAction(db, employeeId, sectionKey, action, { ...actor, remarks: remarks || null });

    // §7 — if a section was sent back for correction, move employee lifecycle to needs_correction
    if (action === 'needs_correction' || action === 'send_back') {
      try {
        await transitionLifecycle(db, employeeId, 'needs_correction', {
          actorUserId: auth.userId,
          actorName: actor.actorName,
          reason: `Section "${SECTION_KEY_TO_NAME[sectionKey]}" returned for correction`,
          remarks: remarks || null,
        });
      } catch {
        // Non-fatal — employee might already be in needs_correction
      }
    }

    // §6.1 — if a section was verified, check if ALL sections are now verified → move to pending_approval
    if (action === 'verify') {
      const activationError = await maybeMoveToApproval(db, employeeId, auth, actor.actorName);
      if (activationError) {
        return NextResponse.json({ error: activationError, code: 'ACTIVATION_WORKFLOW_NOT_CONFIGURED' }, { status: 409 });
      }
    }

    await writeAuditLog(db, {
      userId: auth.userId,
      action: `HR_SECTION_${action.toUpperCase()}`,
      module: 'employees',
      details: `HR ${action} on section "${SECTION_KEY_TO_NAME[sectionKey]}"`,
      targetEmployeeId: employeeId,
      section: sectionKey,
      reason: remarks || null,
    });

    return NextResponse.json({ ok: true, message: `Section ${action} applied` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[section-verification PATCH] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

function skipReason(status: string): string {
  switch (status) {
    case 'needs_correction':
      return 'needs correction — employee must resubmit first';
    case 'verified':
      return 'already verified';
    case 'not_started':
      return 'not started';
    case 'in_progress':
      return 'not submitted yet';
    default:
      return status.replace(/_/g, ' ');
  }
}

/** §6.1 — every employee section verified → create the approval chain + move to pending_approval.
  * BUG_513 — when the activation workflow is not configured the employee STAYS
  * in its current state and the caller surfaces the error; returns the error
  * message or null on success. */
async function maybeMoveToApproval(
  db: Awaited<ReturnType<typeof getDb>>,
  employeeId: string,
  auth: { userId: string; tenantId: string | null },
  actorName: string | null,
): Promise<string | null> {
  const allVerified = await allSectionsVerified(db, employeeId);
  if (!allVerified) return null;
  // QA cycle A — pending_approval is only reachable from verification_in_progress;
  // a row still at submitted_for_verification / resubmitted (e.g. sections
  // verified before the stage transition existed) steps there first so the
  // approval hand-off is never silently dropped.
  await startVerificationStage(db, employeeId, { actorUserId: auth.userId, actorName, actorRole: null });
  // Create the activation approval chain + transition to pending_approval.
  // BUG_513 — no chain is created when the workflow is unconfigured; the
  // employee must not move to pending_approval without an approver audience.
  if (auth.tenantId) {
    const created = await createActivationApprovalChain(db, employeeId, auth.tenantId);
    if (!created) {
      return 'Activation workflow is not configured - set it up in Approval Workflow Settings';
    }
  }
  try {
    await transitionLifecycle(db, employeeId, 'pending_approval', {
      actorUserId: auth.userId,
      actorName,
      reason: 'All profile sections verified — moving to activation approval',
    });
  } catch {
    // Non-fatal
  }
  return null;
}

/**
 * QA cycle A — move a profile that HR has started verifying into the
 * verification stage. Allowed edges: submitted_for_verification →
 * verification_in_progress and resubmitted → verification_in_progress. Any
 * other current status is left untouched (the check is a no-op, never an error).
 */
async function startVerificationStage(
  db: Awaited<ReturnType<typeof getDb>>,
  employeeId: string,
  actor: { actorUserId: string; actorName: string | null; actorRole: string | null },
): Promise<void> {
  try {
    const row = await db.employee.findUnique({ where: { id: employeeId }, select: { lifecycleStatus: true } });
    const current = String(row?.lifecycleStatus || '');
    if (current !== 'submitted_for_verification' && current !== 'resubmitted') return;
    await transitionLifecycle(db, employeeId, 'verification_in_progress', {
      ...actor,
      reason: 'HR started verifying the submitted profile sections',
    });
  } catch (err) {
    console.warn('[section-verification] verification_in_progress transition skipped:', err instanceof Error ? err.message : err);
  }
}

type AuthInfo = Awaited<ReturnType<typeof getAuthInfo>>;

/**
 * BUG_471 — verify / send back ONE uploaded document version.
 *   { action: 'document', employeeId, docId, versionId,
 *     status: 'verified' | 'needs_correction', remarks? }
 *
 * The status + HR remarks are written onto EmployeeDocumentVersion (the
 * §8 per-version column: active | superseded | needs_correction | verified)
 * and mirrored onto the parent Document when it is the current version. A
 * needs_correction also reopens the Documents profile section (when the joiner
 * submitted one) so the employee sees the remark in ESS, and is recorded in
 * EmployeeSectionVerification + the audit log like every other HR action.
 */
async function applyDocumentAction(
  request: Request,
  auth: NonNullable<AuthInfo>,
  body: DocumentActionBody,
): Promise<NextResponse> {
  const { employeeId, docId, versionId, status, remarks, actorName } = body;
  if (!employeeId || !docId || !versionId || !status) {
    return NextResponse.json(
      { error: 'Missing required fields: employeeId, docId, versionId, status' },
      { status: 400 },
    );
  }
  if (status !== 'verified' && status !== 'needs_correction') {
    return NextResponse.json({ error: 'status must be verified or needs_correction' }, { status: 400 });
  }
  if (status === 'needs_correction' && !remarks?.trim()) {
    return NextResponse.json(
      { error: 'Correction remarks are mandatory when sending a document back for correction (§7.3)' },
      { status: 400 },
    );
  }

  const db = await getDb(request);
  await ensureSchemaSynced();

  const version = await db.employeeDocumentVersion.findFirst({
    where: { id: versionId, documentId: docId, employeeId },
    include: {
      document: {
        select: {
          id: true,
          name: true,
          type: true,
          versions: { select: { id: true }, orderBy: { versionNumber: 'desc' }, take: 1 },
        },
      },
    },
  });
  if (!version) {
    return NextResponse.json({ error: 'Document version not found' }, { status: 404 });
  }
  if (version.status === 'superseded') {
    return NextResponse.json(
      { error: 'A superseded version cannot be verified — act on the current version' },
      { status: 400 },
    );
  }

  const actor = {
    actorUserId: auth.userId,
    actorName: actorName || auth.email || null,
    actorRole: auth.role,
  };
  const docLabel = `${version.document?.name || version.fileName || 'Document'} (v${version.versionNumber})`;
  const isCurrentVersion = version.document?.versions[0]?.id === version.id;

  await db.$transaction([
    db.employeeDocumentVersion.update({
      where: { id: version.id },
      data: { status, remarks: remarks || version.remarks },
    }),
    db.employeeSectionVerification.create({
      data: {
        employeeId,
        sectionKey: 'documents',
        sectionName: SECTION_KEY_TO_NAME['documents'] || 'Documents',
        action: status === 'verified' ? 'document_verify' : 'document_needs_correction',
        fromStatus: version.status,
        toStatus: status,
        remarks: remarks || null,
        actorUserId: actor.actorUserId,
        actorName: actor.actorName,
        actorRole: actor.actorRole || null,
        submissionVersion: null,
      },
    }),
  ]);
  // Keep the parent Document row in step when HR acted on the current version
  // (list views read `currentVersion.status || document.status`).
  if (isCurrentVersion) {
    await db.document.update({ where: { id: docId }, data: { status } });
  }

  if (status === 'needs_correction') {
    // Reopen the Documents section so the joiner sees the correction in ESS
    // (only when a section row exists — untouched sections stay untouched).
    const sectionRow = await db.employeeProfileSection.findUnique({
      where: { employeeId_sectionKey: { employeeId, sectionKey: 'documents' } },
      select: { status: true },
    });
    if (sectionRow) {
      try {
        await applySectionAction(db, employeeId, 'documents', 'needs_correction', { ...actor, remarks });
      } catch {
        // Non-fatal — the version itself is already marked
      }
    }
    try {
      await transitionLifecycle(db, employeeId, 'needs_correction', {
        actorUserId: auth.userId,
        actorName: actor.actorName,
        reason: `Document "${version.fileName || docLabel}" returned for correction`,
        remarks: remarks || null,
      });
    } catch {
      // Non-fatal — employee might already be in needs_correction
    }
  }

  await writeAuditLog(db, {
    userId: auth.userId,
    action: status === 'verified' ? 'HR_DOCUMENT_VERIFIED' : 'HR_DOCUMENT_NEEDS_CORRECTION',
    module: 'employees',
    details: `HR ${status === 'verified' ? 'verified' : 'sent back for correction'} document ${docLabel}${remarks ? ` · ${remarks}` : ''}`,
    targetEmployeeId: employeeId,
    section: 'documents',
    fieldName: version.document?.type || null,
    oldValue: version.status,
    newValue: status,
    reason: remarks || null,
  });

  return NextResponse.json({
    ok: true,
    message: `${docLabel} ${status === 'verified' ? 'verified' : 'sent back for correction'}`,
    document: { id: docId, versionId, status, remarks: remarks || null, isCurrentVersion },
  });
}

// §6 — HR fetches all section verification history for an employee
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId');
    if (!employeeId) {
      return NextResponse.json({ error: 'Missing employeeId' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const [sections, history, employee, requiredSectionKeys, activationPending, auditTrail] = await Promise.all([
      db.employeeProfileSection.findMany({
        where: { employeeId },
        orderBy: { sectionKey: 'asc' },
      }),
      db.employeeSectionVerification.findMany({
        where: { employeeId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      // BUG_473 — the Employee Summary card needs what HR entered at Add
      // Employee: Designation has NO `name` column (only `title`), so the
      // select must use `title` or Prisma rejects the whole query.
      db.employee.findUnique({
        where: { id: employeeId },
        select: {
          id: true,
          employeeId: true,
          firstName: true,
          lastName: true,
          email: true,
          personalEmail: true,
          phone: true,
          dateOfJoining: true,
          credentialsInvitedAt: true,
          activatedAt: true,
          onboardingCompletedAt: true,
          lifecycleStatus: true,
          hrApproved: true,
          department: { select: { name: true } },
          designation: { select: { title: true } },
          reportingManager: { select: { id: true, firstName: true, lastName: true, email: true } },
        },
      }),
      // BUG_422/454 — the same server-side gate PATCH /onboarding-tracker
      // enforces, so the tracker's "Approve & Activate" button state and the
      // API can never disagree.
      requiredSectionKeysForTenant(db, auth.tenantId),
      pendingActivationSections(db, employeeId, auth.tenantId),
      // BUG_421 — field-level audit trail (old → new value, who, when) for
      // remarks / edits made AFTER approval — profile changes, verification
      // decisions and document statuses all land in AuditLog.
      db.auditLog.findMany({
        where: { targetEmployeeId: employeeId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          action: true,
          module: true,
          details: true,
          section: true,
          fieldName: true,
          oldValue: true,
          newValue: true,
          reason: true,
          approvalStatus: true,
          createdAt: true,
          userId: true,
          user: { select: { name: true, email: true } },
        },
      }),
    ]);

    return NextResponse.json({
      employee,
      sections: sections.map((s) => ({
        ...s,
        data: s.data ? JSON.parse(s.data) : null,
        previousData: s.previousData ? JSON.parse(s.previousData) : null,
      })),
      history,
      requiredSectionKeys,
      activationPending,
      auditTrail,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[section-verification GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
