/**
 * Shared meta for the Onboarding Tracker pages (list + [employeeId] detail).
 * Plain constants + types only — safe to import from client components.
 */
// ─── Lifecycle status meta (mirrors src/lib/employee-lifecycle.ts) ─────────
// Only the onboarding-relevant subset (draft + exited are excluded — they don't
// appear in the tracker).
export type LifecycleStatus =
  | 'pending_joining'
  | 'invitation_sent'
  | 'profile_in_progress'
  | 'submitted_for_verification'
  | 'verification_in_progress'
  | 'needs_correction'
  | 'resubmitted'
  | 'pending_approval'
  | 'active';

export const LIFECYCLE_LABELS: Record<LifecycleStatus, string> = {
  pending_joining: 'Pending Joining',
  invitation_sent: 'Invitation Sent',
  profile_in_progress: 'Profile In Progress',
  submitted_for_verification: 'Submitted for Verification',
  verification_in_progress: 'Verification In Progress',
  needs_correction: 'Needs Correction',
  resubmitted: 'Resubmitted',
  pending_approval: 'Pending Approval',
  active: 'Active',
};

export const LIFECYCLE_TONES: Record<LifecycleStatus, string> = {
  pending_joining: 'gray',
  invitation_sent: 'blue',
  profile_in_progress: 'blue',
  submitted_for_verification: 'amber',
  verification_in_progress: 'amber',
  needs_correction: 'red',
  resubmitted: 'purple',
  pending_approval: 'purple',
  active: 'green',
};

// ─── Section status meta (mirrors SECTION_STATUS_LABELS) ──────────────────
export type SectionStatus =
  | 'not_started'
  | 'in_progress'
  | 'submitted'
  | 'under_review'
  | 'verified'
  | 'needs_correction'
  | 'resubmitted';

export const SECTION_LABELS: Record<SectionStatus, string> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  submitted: 'Submitted',
  under_review: 'Under Review',
  verified: 'Verified',
  needs_correction: 'Needs Correction',
  resubmitted: 'Resubmitted',
};

export const SECTION_TONES: Record<SectionStatus, string> = {
  not_started: 'gray',
  in_progress: 'blue',
  submitted: 'amber',
  under_review: 'amber',
  verified: 'green',
  needs_correction: 'red',
  resubmitted: 'purple',
};

// ─── Section groups (BUG_418/BUG_419) ────────────────────────────────────────
// Employee-filled sections — the only ones HR verifies. Overview is HR-owned
// (BUG_418: it appears only after approval) and Health / Nominees / Statutory
// were removed from onboarding (BUG_361/362/363), so they no longer belong in
// the verification list.
export const EMPLOYEE_SECTIONS: { key: string; name: string }[] = [
  { key: 'personal', name: 'Personal Details' },
  { key: 'address', name: 'Address' },
  { key: 'bank', name: 'Bank Details' },
  { key: 'emergency', name: 'Emergency Contact' },
  { key: 'family', name: 'Family & Dependents' },
  { key: 'overseas', name: 'Overseas' },
  { key: 'experience', name: 'Experience & Education' },
  { key: 'documents', name: 'Documents' },
];
// BUG_419 — HR-owned sections, listed separately (read-only, never verified
// from here). Overview is deliberately absent from the default list (BUG_418
// — the employee never fills it); an existing legacy row is still shown.
export const HR_SECTIONS: { key: string; name: string }[] = [
  { key: 'employment', name: 'Employment' },
  { key: 'policies', name: 'Policies' },
  { key: 'company_mapping', name: 'Company Mapping' },
];
// Sections the employee may legitimately leave untouched — they must not
// block activation (BUG_422).
export const OPTIONAL_SECTIONS = new Set(['overseas']);

// ─── API response types ───────────────────────────────────────────────────

/** BUG_428 — another record sharing this joiner's mobile / email / name. */
export interface DuplicateMatch {
  id: string;
  employeeId: string;
  name: string;
  field: 'mobile' | 'email' | 'name';
  lifecycleStatus: string;
}

export interface Joiner {
  id: string;
  employeeId: string;
  name: string;
  desig?: string;
  dept?: string;
  branch?: string;
  mgr?: string;
  doj?: string;
  invited?: string;
  stage: string;
  lifecycleStatus?: string;
  /** HR approval flag (ESS access) — only true after activation. */
  hrApproved?: boolean;
  /** Signed profile-photo URL (absent when the joiner has no stored photo). */
  photoUrl?: string | null;
  email?: string | null;
  personalEmail?: string | null;
  duplicateOf?: DuplicateMatch | null;
  [key: string]: unknown;
}

export interface SectionRow {
  id?: string;
  sectionKey: string;
  sectionName: string;
  status: SectionStatus;
  data: Record<string, unknown> | null;
  previousData: unknown;
  remarks: string | null;
  submittedAt: string | null;
  verifiedAt: string | null;
  verifiedByName: string | null;
  resubmittedAt: string | null;
  submissionVersion: number;
}

export interface ApprovalRow {
  id: string;
  tier: number;
  approverType: string;
  approverUserId: string | null;
  approverName: string | null;
  status: string;
  comments: string | null;
  actedAt: string | null;
  slaAt: string | null;
  actorUserId: string | null;
}

export interface LifecycleHistoryRow {
  id: string;
  status: string;
  fromStatus: string | null;
  reason: string | null;
  actorName: string | null;
  remarks: string | null;
  createdAt: string;
}

/** EmployeeSectionVerification — one HR action on a section / document. */
export interface VerificationRow {
  id: string;
  sectionKey: string;
  sectionName: string;
  action: string;
  fromStatus: string | null;
  toStatus: string;
  remarks: string | null;
  actorName: string | null;
  createdAt: string;
}

/** BUG_421 — AuditLog rows for the employee (field-level old → new values). */
export interface AuditRow {
  id: string;
  action: string;
  module: string;
  details: string | null;
  section: string | null;
  fieldName: string | null;
  oldValue: string | null;
  newValue: string | null;
  reason: string | null;
  approvalStatus: string | null;
  createdAt: string;
  userId: string | null;
  user?: { name: string | null; email: string | null } | null;
}

export interface EmployeeSummary {
  id: string;
  employeeId: string;
  firstName?: string;
  lastName?: string;
  email?: string | null;
  personalEmail?: string | null;
  phone?: string | null;
  dateOfJoining?: string | null;
  credentialsInvitedAt?: string | null;
  lifecycleStatus?: string;
  activatedAt?: string | null;
  onboardingCompletedAt?: string | null;
  department?: { name: string } | null;
  designation?: { name?: string; title?: string } | null;
  reportingManager?: { id: string; firstName: string; lastName: string; email: string } | null;
}

/** One required section still blocking activation (BUG_422/454 — server gate). */
export interface PendingActivationRow {
  sectionKey: string;
  sectionName: string;
  status: string | null;
}

export interface SectionVerificationResponse {
  employee: EmployeeSummary | null;
  sections: SectionRow[];
  history: VerificationRow[];
  /** Employee sections the tenant requires before activation. */
  requiredSectionKeys?: string[];
  /** Required sections not yet verified — same computation as the activate API. */
  activationPending?: PendingActivationRow[];
  /** BUG_421 — audit trail (old → new values, HR remarks, approvals). */
  auditTrail?: AuditRow[];
}

export interface ActivationResponse {
  employee: EmployeeSummary | null;
  approvals: ApprovalRow[];
  lifecycleHistory: LifecycleHistoryRow[];
  currentTierPending: number | null;
  allApproved: boolean;
  anyRejected: boolean;
}

export interface DocumentVersionRow {
  id: string;
  versionNumber: number;
  fileName: string;
  fileUrl: string | null;
  hasFile?: boolean;
  uploadedById?: string | null;
  uploadedByName: string | null;
  status: string;
  remarks: string | null;
  createdAt: string;
}

export interface DocumentRow {
  id: string;
  name: string;
  type: string;
  category: string;
  fileUrl: string | null;
  hasFile?: boolean;
  status: string;
  /** ISO date — when present it is newer than the current version row. */
  uploadedAt?: string;
  uploadedById?: string | null;
  uploadedByName?: string | null;
  versions: DocumentVersionRow[];
}

export interface DocumentVersionsResponse {
  documents: DocumentRow[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────

/**
 * Map the legacy `stage` field from /api/employees/onboarding-tracker to a
 * LifecycleStatus.  Used to filter the joiner list before the actual
 * lifecycleStatus is fetched from the section-verification endpoint.
 */
export function stageToLifecycle(stage: string, invited: string | undefined): LifecycleStatus {
  if (stage === 'invite') return invited && invited !== '—' ? 'invitation_sent' : 'pending_joining';
  if (stage === 'filling') return 'profile_in_progress';
  if (stage === 'verify') return 'submitted_for_verification';
  if (stage === 'correction') return 'needs_correction';
  if (stage === 'manager' || stage === 'hrhead') return 'pending_approval';
  if (stage === 'active') return 'active';
  return 'pending_joining';
}

export function fmtDate(d: unknown): string {
  if (!d) return '—';
  const dt = new Date(d as string);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtDateTime(d: unknown): string {
  if (!d) return '—';
  const dt = new Date(d as string);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Best-effort fetch of the current user's display name from localStorage. */
export function getActorName(): string {
  if (typeof window === 'undefined') return '';
  try {
    const raw = localStorage.getItem('tb_company_ctx_v3');
    if (!raw) return '';
    const st = JSON.parse(raw)?.state;
    if (!st) return '';
    return st.userName || st.email || '';
  } catch {
    return '';
  }
}
