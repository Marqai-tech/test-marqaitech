/**
 * Employee Lifecycle library — implements the workflow described in the
 * Employee Module Functional Workflow Document (§4–§15).
 *
 * Responsibilities:
 *   §12.1  — lifecycle status transitions + history
 *   §5/§6  — profile section submission / verification
 *   §7     — needs-correction workflow (section-level + complete-profile)
 *   §9     — activation approval chain enforcement
 *   §4.4   — secure invitation token generation + expiry
 *   §15    — structured audit-log helper
 *
 * All functions are tenant-safe (the Employee row already scopes by tenant via
 * the request context) and idempotent where it matters.
 */

import { PrismaClient } from '@prisma/client';
import { randomBytes, createHash } from 'crypto';

// ─── §12.1 Employee Lifecycle Status enum ───────────────────────────────
export type LifecycleStatus =
  | 'draft'
  | 'pending_joining'
  | 'invitation_sent'
  | 'profile_in_progress'
  | 'submitted_for_verification'
  | 'verification_in_progress'
  | 'needs_correction'
  | 'resubmitted'
  | 'pending_approval'
  | 'active'
  | 'exited';

export const LIFECYCLE_STATUS_LABELS: Record<LifecycleStatus, string> = {
  draft: 'Draft',
  pending_joining: 'Pending Joining',
  invitation_sent: 'Invitation Sent',
  profile_in_progress: 'Profile In Progress',
  submitted_for_verification: 'Submitted for Verification',
  verification_in_progress: 'Verification In Progress',
  needs_correction: 'Needs Correction',
  resubmitted: 'Resubmitted',
  pending_approval: 'Pending Approval',
  active: 'Active',
  exited: 'Exited',
};

export const LIFECYCLE_STATUS_VALUES = Object.keys(LIFECYCLE_STATUS_LABELS) as LifecycleStatus[];

// ─── HRMS_BUG_303 — ESS unlock status ───────────────────────────────────
// ONLY 'active' unlocks the Employee Self-Service modules. Until HR verifies
// the profile and the activation approval chain completes, every module page,
// menu entry and module API stays locked except the onboarding portal,
// notifications and logout (see src/lib/ess-gate.ts for the gate itself).
export const ESS_UNLOCK_STATUS: LifecycleStatus = 'active';

/** True only when the lifecycle status unlocks ESS (HRMS_BUG_303). */
export function isEssUnlockedLifecycle(status?: string | LifecycleStatus | null): boolean {
  return String(status || '').toLowerCase() === ESS_UNLOCK_STATUS;
}

// ─── §12.2 Section Verification Status enum ─────────────────────────────
export type SectionStatus =
  | 'not_started'
  | 'in_progress'
  | 'submitted'
  | 'under_review'
  | 'verified'
  | 'needs_correction'
  | 'resubmitted';

export const SECTION_STATUS_LABELS: Record<SectionStatus, string> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  submitted: 'Submitted',
  under_review: 'Under Review',
  verified: 'Verified',
  needs_correction: 'Needs Correction',
  resubmitted: 'Resubmitted',
};

// ─── §5.2 The onboarding profile sections ──────────────────────────────
// BUG_365/474: Health, Nominees and Statutory were removed from the wizard
// (BUG_361/362/363) — they must not be listed here either, otherwise every
// denominator built from this list (HR tracker, section verification) counts
// sections a joiner can never fill. Ghost EmployeeProfileSection rows for the
// removed keys are simply ignored by every reader (they are not in this list).
export const PROFILE_SECTIONS: { key: string; name: string }[] = [
  { key: 'overview', name: 'Overview' },
  { key: 'personal', name: 'Personal Details' },
  { key: 'address', name: 'Address' },
  { key: 'employment', name: 'Employment' },
  { key: 'bank', name: 'Bank Details' },
  { key: 'emergency', name: 'Emergency Contact' },
  // BUG_353: Family and Nominees are separate sections (each with its own
  // form in the onboarding wizard) — previously folded into Health.
  { key: 'family', name: 'Family' },
  { key: 'overseas', name: 'Overseas' },
  { key: 'experience', name: 'Experience' },
  { key: 'documents', name: 'Documents' },
  { key: 'policies', name: 'Policies' },
  { key: 'company_mapping', name: 'Company Mapping' },
];

export const SECTION_KEYS = PROFILE_SECTIONS.map((s) => s.key);
export const SECTION_KEY_TO_NAME = Object.fromEntries(PROFILE_SECTIONS.map((s) => [s.key, s.name]));

// ─── §9 Activation approval tier types ──────────────────────────────────
export const APPROVER_TYPES = [
  'reporting_manager',
  'hr_admin',
  'hr_head',
  'tenant_admin',
  'ceo',
  'specific_user',
] as const;

// ─── §4.4 Invitation defaults ───────────────────────────────────────────
export const INVITATION_DEFAULT_EXPIRY_DAYS = 7;

/**
 * Generate a cryptographically-secure random invitation token (32 bytes → 64
 * hex chars).  Used by §4.4 send-invitation flow.
 */
export function generateInvitationToken(): string {
  return randomBytes(32).toString('hex');
}

/**
 * Compute the expiry timestamp for a new invitation.
 */
export function computeInvitationExpiry(days: number = INVITATION_DEFAULT_EXPIRY_DAYS): Date {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d;
}

/**
 * Compute the SHA-256 hash of a file buffer — used by §8 document version
 * management for duplicate detection.
 */
export function hashFileBuffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

// ─── §12.1 Lifecycle transition helper ──────────────────────────────────

/**
 * Transition an employee to a new lifecycle status, recording the change in
 * EmployeeLifecycleHistory.  Validates the transition is allowed.
 *
 * Allowed transitions (forward path):
 *   draft → pending_joining → invitation_sent → profile_in_progress →
 *   submitted_for_verification → verification_in_progress →
 *   (needs_correction → resubmitted → verification_in_progress)* →
 *   pending_approval → active
 *
 * needs_correction can also branch from submitted_for_verification or
 * verification_in_progress.
 *
 * BUG_431/462: after HR returns a section the joiner fixes it and clicks
 * Submit again — needs_correction and resubmitted can go DIRECTLY to
 * submitted_for_verification (previously only → resubmitted /
 * verification_in_progress, so the final submit failed with "Invalid lifecycle
 * transition" and the joiner was locked out of the wizard forever).
 *
 * BUG_462 (QA v10): the joiner's own "Submit profile for verification" may
 * be the FIRST lifecycle action after the invite (every section saved with
 * Save & Continue never reached profile_in_progress on older builds), so
 * invitation_sent → submitted_for_verification must be a legal edge — it was
 * not, and the final submit answered exactly the error QA saw. pending_joining
 * gets the same forward edges (a seeded employee whose invite was never
 * recorded fills the portal like any other joiner).
 */
const ALLOWED_TRANSITIONS: Record<LifecycleStatus, LifecycleStatus[]> = {
  // HRMS_BUG_608 — draft → active: a joiner HR added directly (Directory
  // status Active) who sets their own password on first login is reconciled to
  // the active lifecycle so "Account not activated" can never contradict the
  // Directory ("Account activation and lifecycle status must be the same value").
  draft: ['pending_joining', 'active'],
  pending_joining: ['invitation_sent', 'profile_in_progress', 'submitted_for_verification', 'active'], // forward fill / direct-activate shortcut for seeded employees
  invitation_sent: ['profile_in_progress', 'submitted_for_verification', 'pending_joining', 'active'],
  // Bug-sheet approval flow: HR can approve the profile directly from ANY
  // pre-active stage via the Onboarding Tracker ('Approve & Activate',
  // hrApproved flag 0 → 1) — e.g. when HR already entered all details at
  // Add Employee and self-service filing is not required.
  profile_in_progress: ['submitted_for_verification', 'needs_correction', 'active'],
  submitted_for_verification: ['verification_in_progress', 'needs_correction', 'active'],
  verification_in_progress: ['needs_correction', 'pending_approval', 'resubmitted', 'active'],
  needs_correction: ['resubmitted', 'submitted_for_verification', 'profile_in_progress', 'active'],
  resubmitted: ['submitted_for_verification', 'verification_in_progress', 'needs_correction', 'active'],
  pending_approval: ['active', 'needs_correction'],
  active: ['exited'],
  exited: [],
};

export function isTransitionAllowed(from: LifecycleStatus | null | undefined, to: LifecycleStatus): boolean {
  if (!from) return to === 'draft' || to === 'pending_joining';
  const allowed = ALLOWED_TRANSITIONS[from] || [];
  return allowed.includes(to);
}

export async function transitionLifecycle(
  prisma: PrismaClient,
  employeeId: string,
  toStatus: LifecycleStatus,
  opts: {
    actorUserId?: string | null;
    actorName?: string | null;
    reason?: string | null;
    remarks?: string | null;
  } = {}
): Promise<void> {
  const emp = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: { lifecycleStatus: true },
  });
  const fromStatus = (emp?.lifecycleStatus as LifecycleStatus | null) || null;

  if (fromStatus === toStatus) return; // no-op

  if (!isTransitionAllowed(fromStatus, toStatus)) {
    throw new Error(`Invalid lifecycle transition: ${fromStatus || 'null'} → ${toStatus}`);
  }

  // Update Employee + write history row in a transaction
  await prisma.$transaction([
    prisma.employee.update({
      where: { id: employeeId },
      data: {
        lifecycleStatus: toStatus,
        activatedAt: toStatus === 'active' ? new Date() : undefined,
        onboardingCompletedAt: toStatus === 'active' ? new Date() : undefined,
        // HR approval flag (bug sheet flag 0 → 1): the moment HR approves the
        // profile the employee is activated, so flip hrApproved to true.
        hrApproved: toStatus === 'active' ? true : undefined,
        // Keep legacy employeeStatus field in sync for back-compat
        employeeStatus: toStatus === 'active' ? 'confirmed' : toStatus === 'exited' ? 'resigned' : (fromStatus || 'pending_joining'),
        status: toStatus === 'active' ? 'active' : toStatus === 'exited' ? 'resigned' : 'active',
      },
    }),
    prisma.employeeLifecycleHistory.create({
      data: {
        employeeId,
        status: toStatus,
        fromStatus: fromStatus || null,
        reason: opts.reason || null,
        remarks: opts.remarks || null,
        actorUserId: opts.actorUserId || null,
        actorName: opts.actorName || null,
      },
    }),
  ]);
}

// ─── §6/§7 Section verification action helper ───────────────────────────

export type SectionAction = 'verify' | 'needs_correction' | 'send_back' | 'resubmit' | 'return_all' | 'verify_all';

/**
 * Apply a section verification action.  Updates EmployeeProfileSection.status
 * and writes an EmployeeSectionVerification history row.
 *
 * §7.3 — `remarks` is MANDATORY when action is needs_correction / send_back /
 * return_all.  Throws if missing.
 */
export async function applySectionAction(
  prisma: PrismaClient,
  employeeId: string,
  sectionKey: string,
  action: SectionAction,
  opts: {
    remarks?: string | null;
    actorUserId?: string | null;
    actorName?: string | null;
    actorRole?: string | null;
  } = {}
): Promise<void> {
  const sectionName = SECTION_KEY_TO_NAME[sectionKey] || sectionKey;

  // §7.3 — mandatory remarks for correction actions
  if (
    (action === 'needs_correction' || action === 'send_back' || action === 'return_all') &&
    !opts.remarks?.trim()
  ) {
    throw new Error('Correction remarks are mandatory for needs_correction / send_back / return_all actions (§7.3)');
  }

  const section = await prisma.employeeProfileSection.findUnique({
    where: { employeeId_sectionKey: { employeeId, sectionKey } },
  });

  if (!section) {
    throw new Error(`Profile section ${sectionKey} not found for employee ${employeeId}`);
  }

  const fromStatus = section.status as SectionStatus;
  let toStatus: SectionStatus;
  let newSubmissionVersion = section.submissionVersion;

  switch (action) {
    case 'verify':
    case 'verify_all':
      toStatus = 'verified';
      break;
    case 'needs_correction':
      toStatus = 'needs_correction';
      break;
    case 'send_back':
      toStatus = 'needs_correction';
      break;
    case 'resubmit':
      toStatus = 'resubmitted';
      newSubmissionVersion = section.submissionVersion + 1;
      break;
    case 'return_all':
      toStatus = 'needs_correction';
      break;
    default:
      throw new Error(`Unknown section action: ${action}`);
  }

  // Update section + write history in a transaction
  const updateData: Record<string, unknown> = {
    status: toStatus,
    remarks: opts.remarks || section.remarks,
  };
  if (action === 'verify' || action === 'verify_all') {
    updateData.verifiedAt = new Date();
    updateData.verifiedById = opts.actorUserId || null;
    updateData.verifiedByName = opts.actorName || null;
  }
  if (action === 'resubmit') {
    updateData.resubmittedAt = new Date();
    updateData.submissionVersion = newSubmissionVersion;
  }

  await prisma.$transaction([
    prisma.employeeProfileSection.update({
      where: { id: section.id },
      data: updateData,
    }),
    prisma.employeeSectionVerification.create({
      data: {
        employeeId,
        sectionKey,
        sectionName,
        action,
        fromStatus,
        toStatus,
        remarks: opts.remarks || null,
        actorUserId: opts.actorUserId || null,
        actorName: opts.actorName || null,
        actorRole: opts.actorRole || null,
        submissionVersion: action === 'resubmit' ? newSubmissionVersion : section.submissionVersion,
      },
    }),
  ]);

  // §7.5 — when a section is resubmitted, move the employee lifecycle back to
  // "resubmitted" so HR knows there's new content to reverify.
  if (action === 'resubmit') {
    try {
      await transitionLifecycle(prisma, employeeId, 'resubmitted', {
        actorUserId: opts.actorUserId,
        actorName: opts.actorName,
        reason: `Section "${sectionName}" resubmitted by employee`,
      });
    } catch {
      // Non-fatal — the employee might be in a state that doesn't allow this transition
    }
  }
}

/**
 * Check whether all profile sections for an employee are verified.
 * Used by §9 to decide if the employee can move to pending_approval.
 * BUG_418/419 — only the employee-filled sections count here: overview /
 * employment / policies / company_mapping are HR-owned, and health /
 * nominees / statutory were removed from onboarding. Ghost rows from the
 * removed sections must never block activation.
 */
const ACTIVATION_SECTION_KEYS = [
  'personal', 'address', 'bank', 'emergency', 'family', 'overseas',
  'experience', 'documents',
];
export async function allSectionsVerified(prisma: PrismaClient, employeeId: string): Promise<boolean> {
  const sections = await prisma.employeeProfileSection.findMany({
    where: { employeeId, sectionKey: { in: ACTIVATION_SECTION_KEYS } },
    select: { sectionKey: true, status: true },
  });
  if (sections.length === 0) return false;
  // Documents section can be "verified" or skipped if no docs required
  return sections.every((s) => s.status === 'verified');
}

// ─── §9 Activation approval chain helper ────────────────────────────────

/**
 * Create the activation approval chain for an employee based on the tenant's
 * EmployeeWorkflowConfig (workflowType = 'employee_activation').
 *
 * BUG_513 — no hardcoded fallback: when the tenant has no Active activation
 * workflow the function returns false and the caller must keep the employee
 * in its current state and surface the configuration error.
 *
 * Returns true when a chain exists (or was created), false when the workflow
 * is not configured.
 */
export async function createActivationApprovalChain(
  prisma: PrismaClient,
  employeeId: string,
  tenantId: string
): Promise<boolean> {
  // Check for existing chain
  const existing = await prisma.employeeActivationApproval.findMany({
    where: { employeeId },
    take: 1,
  });
  if (existing.length > 0) return true; // already created

  // Load workflow config
  const config = await prisma.employeeWorkflowConfig.findFirst({
    where: { tenantId, workflowType: 'employee_activation', isActive: true },
  });

  let tiers: { approverType: string; approverUserId?: string; approverName?: string; slaDays?: number }[] = [];

  if (config?.config) {
    try {
      const parsed = JSON.parse(config.config);
      tiers = (parsed.tiers || []).map((t: { approverType: string; approverUserId?: string; approverName?: string; slaDays?: number }) => ({
        approverType: t.approverType,
        approverUserId: t.approverUserId,
        approverName: t.approverName,
        slaDays: t.slaDays,
      }));
    } catch {
      // unparseable config — treat as unconfigured
    }
  }

  // BUG_513 — an unconfigured (or empty) workflow creates NO chain.
  if (tiers.length === 0) return false;

  await prisma.employeeActivationApproval.createMany({
    data: tiers.map((t, idx) => ({
      employeeId,
      tier: idx + 1,
      approverType: t.approverType,
      approverUserId: t.approverUserId || null,
      approverName: t.approverName || null,
      slaAt: t.slaDays ? new Date(Date.now() + t.slaDays * 24 * 60 * 60 * 1000) : null,
    })),
  });
  return true;
}

/**
 * Process an activation approval action (approve / reject / send_back).
 *
 * If approve and this was the last tier → transition employee to 'active'.
 * If reject → lifecycle stays at pending_approval, approval marked rejected.
 * If send_back → transition employee to 'needs_correction'.
 */
export async function processActivationApproval(
  prisma: PrismaClient,
  employeeId: string,
  tier: number,
  action: 'approve' | 'reject' | 'send_back',
  opts: {
    actorUserId?: string | null;
    actorName?: string | null;
    comments?: string | null;
  } = {}
): Promise<{ activated: boolean }> {
  const approval = await prisma.employeeActivationApproval.findUnique({
    where: { employeeId_tier: { employeeId, tier } },
  });
  if (!approval) {
    throw new Error(`Activation approval tier ${tier} not found for employee ${employeeId}`);
  }
  if (approval.status !== 'pending') {
    throw new Error(`Approval tier ${tier} already acted on (status: ${approval.status})`);
  }

  const statusMap = { approve: 'approved', reject: 'rejected', send_back: 'send_back' } as const;
  const newStatus = statusMap[action];

  await prisma.employeeActivationApproval.update({
    where: { id: approval.id },
    data: {
      status: newStatus,
      comments: opts.comments || null,
      actedAt: new Date(),
      actorUserId: opts.actorUserId || null,
    },
  });

  if (action === 'reject') {
    // Don't activate; leave at pending_approval for HR to decide next step
    return { activated: false };
  }

  if (action === 'send_back') {
    await transitionLifecycle(prisma, employeeId, 'needs_correction', {
      actorUserId: opts.actorUserId,
      actorName: opts.actorName,
      reason: `Sent back by approver (tier ${tier})`,
      remarks: opts.comments,
    });
    return { activated: false };
  }

  // approve — check if there are more pending tiers
  const remainingPending = await prisma.employeeActivationApproval.count({
    where: { employeeId, status: 'pending' },
  });

  if (remainingPending === 0) {
    // All tiers approved → activate
    await transitionLifecycle(prisma, employeeId, 'active', {
      actorUserId: opts.actorUserId,
      actorName: opts.actorName,
      reason: 'All activation approval tiers completed',
      remarks: opts.comments,
    });
    return { activated: true };
  }

  return { activated: false };
}

// ─── §15 Structured audit-log helper ────────────────────────────────────

export async function writeAuditLog(
  prisma: PrismaClient,
  opts: {
    userId?: string | null;
    action: string;
    module: string;
    details?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    // §15 structured fields
    targetEmployeeId?: string | null;
    section?: string | null;
    fieldName?: string | null;
    oldValue?: string | null;
    newValue?: string | null;
    reason?: string | null;
    requestId?: string | null;
    approvalStatus?: string | null;
  }
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      userId: opts.userId || null,
      action: opts.action,
      module: opts.module,
      details: opts.details || null,
      ip: opts.ip || null,
      userAgent: opts.userAgent || null,
      targetEmployeeId: opts.targetEmployeeId || null,
      section: opts.section || null,
      fieldName: opts.fieldName || null,
      oldValue: opts.oldValue || null,
      newValue: opts.newValue || null,
      reason: opts.reason || null,
      requestId: opts.requestId || null,
      approvalStatus: opts.approvalStatus || null,
    },
  });
}

// ─── §4.4 Invitation helpers ────────────────────────────────────────────

/**
 * Create a new invitation for an employee.  Invalidates any prior pending
 * invitations for the same employee first.
 */
export async function createInvitation(
  prisma: PrismaClient,
  employeeId: string,
  opts: { sentById?: string | null; sentByName?: string | null; expiryDays?: number; emailTarget?: string }
): Promise<{ token: string; expiresAt: Date }> {
  // Mark prior pending invitations as revoked
  await prisma.employeeInvitation.updateMany({
    where: { employeeId, status: { in: ['pending', 'sent'] } },
    data: { status: 'revoked' },
  });

  const token = generateInvitationToken();
  const expiresAt = computeInvitationExpiry(opts.expiryDays);

  // Resolve email target — prefer personalEmail (§4.4), fall back to official email
  const emp = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: { personalEmail: true, email: true },
  });
  const emailTarget = opts.emailTarget || emp?.personalEmail || emp?.email || '';

  // Count prior invitations to increment inviteCount (resends)
  const priorCount = await prisma.employeeInvitation.count({ where: { employeeId } });

  const invitation = await prisma.employeeInvitation.create({
    data: {
      employeeId,
      token,
      emailTarget,
      status: 'pending',
      expiresAt,
      sentById: opts.sentById || null,
      sentByName: opts.sentByName || null,
      inviteCount: priorCount + 1,
    },
  });

  return { token: invitation.token, expiresAt: invitation.expiresAt };
}

/**
 * Validate an invitation token.  Returns the employeeId if valid + not expired.
 * Throws on invalid / expired / already-accepted tokens.
 */
export async function validateInvitationToken(prisma: PrismaClient, token: string): Promise<{ employeeId: string; invitationId: string }> {
  const invitation = await prisma.employeeInvitation.findUnique({
    where: { token },
    select: { id: true, employeeId: true, status: true, expiresAt: true },
  });
  if (!invitation) {
    throw new Error('Invalid invitation token');
  }
  if (invitation.status === 'accepted') {
    throw new Error('Invitation has already been used');
  }
  if (invitation.status === 'revoked') {
    throw new Error('Invitation has been revoked');
  }
  if (invitation.expiresAt < new Date()) {
    // Mark as expired in DB
    await prisma.employeeInvitation.update({
      where: { id: invitation.id },
      data: { status: 'expired' },
    });
    throw new Error('Invitation has expired. Please request a new invitation from HR.');
  }
  return { employeeId: invitation.employeeId, invitationId: invitation.id };
}

/**
 * Mark an invitation as accepted (called when the employee completes account
 * setup via the invitation link).
 */
export async function acceptInvitation(prisma: PrismaClient, invitationId: string): Promise<void> {
  await prisma.employeeInvitation.update({
    where: { id: invitationId },
    data: { status: 'accepted', acceptedAt: new Date() },
  });
}
