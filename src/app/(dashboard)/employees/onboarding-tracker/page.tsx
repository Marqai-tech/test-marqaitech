'use client';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { ReactNode, ChangeEvent } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Tabs, Timeline, Modal, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';

// ─── Lifecycle status meta (mirrors src/lib/employee-lifecycle.ts) ─────────
// Only the onboarding-relevant subset (draft + exited are excluded — they don't
// appear in the tracker).
type LifecycleStatus =
  | 'pending_joining'
  | 'invitation_sent'
  | 'profile_in_progress'
  | 'submitted_for_verification'
  | 'verification_in_progress'
  | 'needs_correction'
  | 'resubmitted'
  | 'pending_approval'
  | 'active';

const LIFECYCLE_LABELS: Record<LifecycleStatus, string> = {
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

const LIFECYCLE_TONES: Record<LifecycleStatus, string> = {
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
type SectionStatus =
  | 'not_started'
  | 'in_progress'
  | 'submitted'
  | 'under_review'
  | 'verified'
  | 'needs_correction'
  | 'resubmitted';

const SECTION_LABELS: Record<SectionStatus, string> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  submitted: 'Submitted',
  under_review: 'Under Review',
  verified: 'Verified',
  needs_correction: 'Needs Correction',
  resubmitted: 'Resubmitted',
};

const SECTION_TONES: Record<SectionStatus, string> = {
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
const EMPLOYEE_SECTIONS: { key: string; name: string }[] = [
  { key: 'personal', name: 'Personal Details' },
  { key: 'address', name: 'Address' },
  { key: 'bank', name: 'Bank Details' },
  { key: 'emergency', name: 'Emergency Contact' },
  { key: 'family', name: 'Family & Dependents' },
  { key: 'overseas', name: 'Overseas' },
  { key: 'experience', name: 'Experience & Education' },
  { key: 'documents', name: 'Documents' },
];
const HR_SECTIONS: { key: string; name: string }[] = [
  { key: 'overview', name: 'Overview' },
  { key: 'employment', name: 'Employment' },
  { key: 'policies', name: 'Policies' },
  { key: 'company_mapping', name: 'Company Mapping' },
];
// Sections the employee may legitimately leave untouched — they must not
// block activation (BUG_422).
const OPTIONAL_SECTIONS = new Set(['overseas']);

// ─── Activation approval status meta ──────────────────────────────────────
const APPROVAL_TONES: Record<string, string> = {
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
  send_back: 'red',
  skipped: 'gray',
  auto_approved: 'green',
};

const APPROVAL_LABELS: Record<string, string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  send_back: 'Sent Back',
  skipped: 'Skipped',
  auto_approved: 'Auto-approved',
};

const APPROVER_TYPE_LABELS: Record<string, string> = {
  reporting_manager: 'Reporting Manager',
  hr_admin: 'HR Admin',
  hr_head: 'HR Head',
  tenant_admin: 'Tenant Admin',
  ceo: 'CEO',
  specific_user: 'Specific User',
};

// ─── API response types ───────────────────────────────────────────────────

interface Joiner {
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
  [key: string]: unknown;
}

interface SectionRow {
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

interface ApprovalRow {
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

interface LifecycleHistoryRow {
  id: string;
  status: string;
  fromStatus: string | null;
  reason: string | null;
  actorName: string | null;
  remarks: string | null;
  createdAt: string;
}

interface EmployeeSummary {
  id: string;
  employeeId: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  personalEmail?: string;
  lifecycleStatus?: string;
  activatedAt?: string | null;
  onboardingCompletedAt?: string | null;
  department?: { name: string };
  designation?: { name: string };
  reportingManager?: { id: string; firstName: string; lastName: string; email: string } | null;
}

/** One required section still blocking activation (BUG_422/454 — server gate). */
interface PendingActivationRow {
  sectionKey: string;
  sectionName: string;
  status: string | null;
}

interface SectionVerificationResponse {
  employee: EmployeeSummary | null;
  sections: SectionRow[];
  history: LifecycleHistoryRow[];
  /** Employee sections the tenant requires before activation. */
  requiredSectionKeys?: string[];
  /** Required sections not yet verified — same computation as the activate API. */
  activationPending?: PendingActivationRow[];
}

interface ActivationResponse {
  employee: EmployeeSummary | null;
  approvals: ApprovalRow[];
  lifecycleHistory: LifecycleHistoryRow[];
  currentTierPending: number | null;
  allApproved: boolean;
  anyRejected: boolean;
}

interface DocumentVersionRow {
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

interface DocumentRow {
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

interface DocumentVersionsResponse {
  documents: DocumentRow[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────

/**
 * Map the legacy `stage` field from /api/employees/onboarding-tracker to a
 * LifecycleStatus.  Used to filter the joiner list before the actual
 * lifecycleStatus is fetched from the section-verification endpoint.
 */
function stageToLifecycle(stage: string, invited: string | undefined): LifecycleStatus {
  if (stage === 'invite') return invited && invited !== '—' ? 'invitation_sent' : 'pending_joining';
  if (stage === 'filling') return 'profile_in_progress';
  if (stage === 'verify') return 'submitted_for_verification';
  if (stage === 'correction') return 'needs_correction';
  if (stage === 'manager' || stage === 'hrhead') return 'pending_approval';
  if (stage === 'active') return 'active';
  return 'pending_joining';
}

function fmtDate(d: unknown): string {
  if (!d) return '—';
  const dt = new Date(d as string);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtDateTime(d: unknown): string {
  if (!d) return '—';
  const dt = new Date(d as string);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Best-effort fetch of the current user's display name from localStorage. */
function getActorName(): string {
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

/** Prettify a camelCase / snake_case key into a human-readable label. */
// BUG_427 — wizard payloads store raw field keys (permAddress1, ifsc,
// sameAsPermanent…). Map the common ones to readable labels.
const PRETTY_LABELS: Record<string, string> = {
  dob: 'Date of Birth', pan: 'PAN Number', panName: 'Name as on PAN',
  aadhaar: 'Aadhaar Number', aadhaarName: 'Name as on Aadhaar',
  ifsc: 'IFSC Code', voterId: 'Voter ID', uan: 'UAN (PF)', esi: 'ESI Number',
  permAddress1: 'Permanent Address Line 1', permAddress2: 'Permanent Address Line 2',
  permAddress3: 'Permanent Address Line 3', permCity: 'Permanent City',
  permState: 'Permanent State', permPincode: 'Permanent PIN Code',
  permCountry: 'Permanent Country', permTaluka: 'Taluka', permDistrict: 'District',
  currAddress1: 'Current Address Line 1', currAddress2: 'Current Address Line 2',
  currAddress3: 'Current Address Line 3', currCity: 'Current City',
  currState: 'Current State', currPincode: 'Current PIN Code',
  currCountry: 'Current Country', sameAsPermanent: 'Current same as permanent',
  mobile: 'Mobile Number', altPhone: 'Alternate Phone', personalEmail: 'Personal Email',
  companyEmail: 'Work Email', holdsPassport: 'Holds Passport',
  passportNumber: 'Passport Number', passportValidUntil: 'Passport Valid Until',
  visaType: 'Visa Type', workPermitDetails: 'Work Permit Details',
  isFresher: 'Fresher (no prior employment)', lastCTC: 'Last CTC',
  joinDate: 'Joining Date', resignDate: 'Resignation Date', relieving: 'Relieving Date',
  passMonth: 'Passing Month', passYear: 'Passing Year',
  bloodGroupQuick: 'Blood Group', childrenCount: 'No. of Children',
  confirmAccountNumber: 'Confirm Account Number', bankProofName: 'Bank Proof',
  accountHolderName: 'Account Holder Name', accountNumber: 'Account Number',
  accountType: 'Account Type', bankName: 'Bank Name', upiId: 'UPI ID',
  reason: 'Reason for Leaving', notes: 'Notes', achievements: 'Achievements',
  subject: 'Specialization', division: 'Division', percentage: 'Score (% / CGPA)',
  degree: 'Degree', institute: 'Institute / University', university: 'University',
  employers: 'Employment History', education: 'Education', contacts: 'Contacts',
  dependents: 'Dependents', relation: 'Relation', relationship: 'Relationship',
  occupation: 'Occupation', illness: 'Illness / Condition', gender: 'Gender',
  maritalStatus: 'Marital Status', nationality: 'Nationality', religion: 'Religion',
  fatherName: 'Father / Husband Name', motherName: 'Mother Name',
  spouseName: 'Spouse Name', middleName: 'Middle Name', salutation: 'Salutation',
  taxId: 'Tax ID', taxRegime: 'Tax Regime', pfNominee: 'PF Nominee',
  sal: 'Salutation', fname: 'First Name', lname: 'Last Name',
};
function prettyKey(k: string): string {
  if (PRETTY_LABELS[k]) return PRETTY_LABELS[k];
  return k
    .replace(/_/g, ' ')
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (s) => s.toUpperCase())
    .trim();
}

/** Pretty-print an approver type key. */
function prettyApproverType(t: string): string {
  return APPROVER_TYPE_LABELS[t] || t || 'Approver';
}

// BUG_427 — the wizard stores addresses with perm* (permanent) / curr*
// (current) key prefixes. They render under two sub-headings with the
// qualifier stripped from the label, so "Permanent Address Line 1" reads
// "Address Line 1" under "Permanent address".
const PERM_PREFIX = /^perm[A-Z]/;
const CURR_PREFIX = /^curr[A-Z]/;

function groupedAddressLabel(k: string): string {
  return prettyKey(k).replace(/^(Permanent|Current)\s+/i, '');
}

/** True when a value carries nothing worth printing (BUG_427 — blanks omitted). */
function isBlank(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' || t === '—';
  }
  if (Array.isArray(v)) return v.every(isBlank);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(isBlank);
  return false;
}

/** ISO date values (dob, joinDate…) read as dd Mon yyyy instead of raw ISO. */
function fmtSectionValue(k: string, v: unknown): unknown {
  if (typeof v === 'string' && /(^dob$|Date$|ValidUntil$)/.test(k)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
    if (m) {
      // Parse Y/M/D locally — `new Date(iso)` is UTC and shifts a day in
      // negative-offset timezones.
      const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (!isNaN(dt.getTime())) {
        return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      }
    }
  }
  return v;
}

type Entry = [string, unknown];

function renderEntryList(entries: Entry[], depth: number, labelFor: (k: string) => string = prettyKey): ReactNode {
  return (
    <dl className="ob-dl" style={{ margin: 0 }}>
      {entries.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          {/* BUG_427 — known keys use PRETTY_LABELS, unknown keys are prettified */}
          <dt>{labelFor(k)}</dt>
          <dd>{renderSectionData(fmtSectionValue(k, v), depth + 1)}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Recursively render the JSON payload stored in EmployeeProfileSection.data.
 * Handles objects (as a definition list), arrays (as a list of cards), and
 * primitive values.  This is intentionally generic so any section shape works.
 *
 * BUG_427 — empty / blank values are omitted entirely (no "—" rows), address
 * fields are grouped under Permanent / Current sub-headings, booleans read as
 * Yes/No. `empty` is rendered when nothing of substance is left.
 */
function renderSectionData(data: unknown, depth = 0, empty: ReactNode = null): ReactNode {
  // BUG_427 — booleans read as Yes/No instead of raw true/false.
  if (typeof data === 'boolean') return <span>{data ? 'Yes' : 'No'}</span>;
  if (data == null || data === '') return depth === 0 ? empty : null;
  if (typeof data !== 'object') return <span>{String(data)}</span>;

  if (Array.isArray(data)) {
    const items = data.filter((item) => !isBlank(item));
    if (items.length === 0) return depth === 0 ? empty : null;
    return (
      <div className="stack g8">
        {items.map((item, i) => (
          <div
            key={i}
            style={{
              border: '1px solid var(--bd2)',
              borderRadius: 8,
              padding: 10,
              background: '#fafcfb',
            }}
          >
            <div className="muted xs" style={{ marginBottom: 4 }}>#{i + 1}</div>
            {renderSectionData(item, depth + 1, empty)}
          </div>
        ))}
      </div>
    );
  }

  const entries = (Object.entries(data as Record<string, unknown>) as Entry[])
    .filter(([, v]) => !isBlank(v));
  if (entries.length === 0) return depth === 0 ? empty : null;

  // BUG_427 — group the perm*/curr* address fields under sub-headings.
  const perm = entries.filter(([k]) => PERM_PREFIX.test(k));
  const curr = entries.filter(([k]) => CURR_PREFIX.test(k));
  if (perm.length > 0 || curr.length > 0) {
    const rest = entries.filter(([k]) => !PERM_PREFIX.test(k) && !CURR_PREFIX.test(k));
    return (
      <div className="stack g10">
        {perm.length > 0 && (
          <div>
            <div className="muted xs strong" style={{ marginBottom: 4 }}>Permanent address</div>
            {renderEntryList(perm, depth, groupedAddressLabel)}
          </div>
        )}
        {curr.length > 0 && (
          <div>
            <div className="muted xs strong" style={{ marginBottom: 4 }}>Current address</div>
            {renderEntryList(curr, depth, groupedAddressLabel)}
          </div>
        )}
        {rest.length > 0 && renderEntryList(rest, depth)}
      </div>
    );
  }

  return renderEntryList(entries, depth);
}

// ─── Action result banner (BUG_420) ────────────────────────────────────────
// Lives in the page component so it survives the OnboardDetail remount that
// follows every refresh (key = D.id + refreshKey). Message text is derived
// from the *refreshed* section rows at render time, so counts are never stale.
interface ActionBanner {
  /** Identifies one action — used to scroll the linked section once. */
  at: number;
  tone: 'green' | 'red';
  /** Final text for actions whose counts come from the API response. */
  text?: string;
  /** Section the action touched — enables the "Jump to section" link. */
  sectionKey?: string;
  /** 'verify' | 'needs_correction' | 'send_back' | 'return_all' | 'verify_all' | 'document' | 'blocked' */
  action?: string;
  /** Document label + resulting status for per-document actions. */
  docLabel?: string;
  docStatus?: 'verified' | 'needs_correction';
}

/** BUG_420 — banner text derived from the CURRENT rows so counts are never stale. */
function describeBanner(b: ActionBanner, sections: SectionRow[]): string {
  if (b.text) return b.text;
  const row = b.sectionKey ? sections.find((s) => s.sectionKey === b.sectionKey) : undefined;
  const label = b.action === 'document' ? b.docLabel || 'Document' : row?.sectionName || b.sectionKey || 'Section';
  const verb =
    b.action === 'verify' || (b.action === 'document' && b.docStatus === 'verified')
      ? 'verified'
      : b.action === 'needs_correction' || b.action === 'send_back' ||
          (b.action === 'document' && b.docStatus === 'needs_correction')
        ? 'sent back for correction'
        : (b.action || '').replace(/_/g, ' ');
  const head = `${label} ${verb}`;
  // While the post-action refresh is still in flight the rows are
  // placeholders — printing their counts would read "0/8" for a moment and
  // contradict the refreshed figures that land right after.
  if (sections.length === 0) return `${head}.`;
  const total = sections.length;
  const verified = sections.filter((s) => s.status === 'verified').length;
  const needs = sections.filter((s) => s.status === 'needs_correction').length;
  const parts: string[] = [];
  if (needs > 0) {
    parts.push(`${needs} section${needs === 1 ? '' : 's'} need${needs === 1 ? 's' : ''} correction`);
  }
  parts.push(`${verified}/${total} sections verified`);
  return `${head} — ${parts.join(' · ')}.`;
}

/** BUG_415 — "2 needs correction, 1 not started" from the API's skipped list. */
function describeSkipped(skipped: { reason?: string }[]): string {
  const counts = new Map<string, number>();
  for (const s of skipped) {
    // "needs correction — employee must resubmit first" → "needs correction"
    const key = (s.reason || 'not verifiable').split(' — ')[0].trim();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].map(([r, n]) => `${n} ${r}`).join(', ') || 'nothing left to verify';
}

// ─── Page ─────────────────────────────────────────────────────────────────

export default function OnboardingTrackerPage() {
  const router = useRouter();
  const [joiners, setJoiners] = useState<Joiner[]>([]);
  const [bucket, setBucket] = useState<string>('All');
  const [filter, setFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // "Loading" is derived: the latest refresh (refreshKey) has not landed yet.
  // Starts at -1 so the first paint is a spinner without a sync setState.
  const [loadedKey, setLoadedKey] = useState(-1);
  const loading = loadedKey !== refreshKey;
  // BUG_420 — lifted here so the banner survives the detail remount.
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);

  // BUG_416 — selecting an employee opens their Profile Sections in a
  // slide-over drawer with an explicit "Back to list" action (QA: the inline
  // panel below the list made HR scroll and gave no cue that it opened).
  const [drawerOpen, setDrawerOpen] = useState(false);
  const openDetail = (id: string) => {
    // A different joiner's result must never leak into the next drawer.
    if (id !== sel) setActionBanner(null);
    setSel(id);
    setDrawerOpen(true);
  };
  const closeDrawer = () => {
    setDrawerOpen(false);
    setActionBanner(null);
  };

  // Fetch joiners whenever refreshKey changes
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/employees/onboarding-tracker?limit=100'), { headers: getAuthHeaders() })
      .then((r) => r.json().catch(() => ({})))
      .then((json: { joiners?: Joiner[] }) => {
        if (cancelled) return;
        const list = json.joiners || [];
        setJoiners(list);
        setSel((prev) => prev || (list.length > 0 ? list[0].id : null));
      })
      .catch(() => { /* leave empty */ })
      .finally(() => { if (!cancelled) setLoadedKey(refreshKey); });
    return () => { cancelled = true; };
  }, [refreshKey]);

  // Decorate each joiner with a lifecycleStatus (from API if available, else
  // derived from the legacy `stage` field).
  const joinersWithLc = useMemo(
    () =>
      joiners.map((j) => ({
        ...j,
        lifecycleStatus:
          (j.lifecycleStatus as LifecycleStatus | undefined) ||
          stageToLifecycle(j.stage, typeof j.invited === 'string' ? j.invited : undefined),
      })),
    [joiners],
  );

  const count = (k: LifecycleStatus): number =>
    joinersWithLc.filter((j) => j.lifecycleStatus === k).length;

  const stats: { label: string; value: number; tone: string; sub: string }[] = [
    {
      label: 'Pending Joining',
      value: count('pending_joining') + count('invitation_sent'),
      tone: 'blue',
      sub: 'Invited / awaiting acceptance',
    },
    {
      label: 'In Progress',
      value: count('profile_in_progress'),
      tone: 'blue',
      sub: 'Employee filling profile',
    },
    {
      label: 'Awaiting HR Verification',
      value:
        count('submitted_for_verification') +
        count('verification_in_progress') +
        count('resubmitted'),
      tone: 'amber',
      sub: 'Submitted by employee',
    },
    {
      label: 'Needs Correction',
      value: count('needs_correction'),
      tone: 'red',
      sub: 'Sent back to employee',
    },
    {
      label: 'Pending Approval',
      value: count('pending_approval'),
      tone: 'purple',
      sub: 'Activation approval chain',
    },
    {
      label: 'Activated',
      value: count('active'),
      tone: 'green',
      sub: 'Onboarding complete',
    },
  ];

  // High-level bucket tabs (in addition to the detailed lifecycle Select filter)
  const bucketTabs: [string, number][] = [
    ['All', joinersWithLc.length],
    ['Awaiting Verification',
      count('submitted_for_verification') + count('verification_in_progress') + count('resubmitted')],
    ['Needs Correction', count('needs_correction')],
    ['In Approval', count('pending_approval')],
    ['Activated', count('active')],
  ];

  const inBucket = (lc: LifecycleStatus): boolean => {
    if (bucket === 'All') return true;
    if (bucket === 'Awaiting Verification')
      return ['submitted_for_verification', 'verification_in_progress', 'resubmitted'].includes(lc);
    if (bucket === 'Needs Correction') return lc === 'needs_correction';
    if (bucket === 'In Approval') return lc === 'pending_approval';
    if (bucket === 'Activated') return lc === 'active';
    return true;
  };

  const filterOptions = ['All', ...Object.values(LIFECYCLE_LABELS)];

  const filteredList = useMemo(() => {
    const lower = search.trim().toLowerCase();
    return joinersWithLc.filter((j) => {
      const lc = j.lifecycleStatus as LifecycleStatus;
      if (!inBucket(lc)) return false;
      if (filter !== 'All' && LIFECYCLE_LABELS[lc] !== filter) return false;
      if (lower && !(`${j.name} ${j.employeeId}`.toLowerCase().includes(lower))) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinersWithLc, bucket, filter, search]);

  // BUG_416 — the drawer renders the selected joiner directly; no default
  // selection fallback is needed anymore.
  const D: Joiner | undefined = joinersWithLc.find((j) => j.id === sel) || undefined;

  return (
    <div className="content-in">
      <PageHeader
        icon="userCheck"
        title="Onboarding Tracker"
        sub="Verify what new joiners filled in ESS, send corrections back section-by-section, and route through the activation approval chain (§6, §7, §9)"
        actions={
          <>
            <Btn icon="download" onClick={() => toast('Exporting onboarding tracker…', 'blue')}>
              Export
            </Btn>
            <Btn variant="primary" icon="userPlus" onClick={() => router.push('/employees/add')}>
              Add Employee
            </Btn>
          </>
        }
      />

      <Grid cols={6} gap={12} style={{ marginBottom: 16 }}>
        {stats.map((s) => (
          <div key={s.label} className={`stat st-${s.tone}`}>
            <span>{s.label}</span>
            <b>{s.value}</b>
            <small>{s.sub}</small>
          </div>
        ))}
      </Grid>

      <Card
        pad={false}
        title="New joiners"
        sub={`${joinersWithLc.length} employees in onboarding`}
        actions={
          <div className="row g8 wrap">
            <Input
              placeholder="Search by name / ID…"
              value={search}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setSearch(e.target.value)}
              style={{ height: 32, width: 220 }}
            />
            <Select
              options={filterOptions}
              defaultValue={filter}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setFilter(e.target.value)}
              placeholder="All statuses"
            />
          </div>
        }
      >
        <Tabs tabs={bucketTabs} value={bucket} onChange={setBucket} />

        {loading ? (
          <div className="center muted" style={{ padding: 60, textAlign: 'center' }}>
            <div
              style={{
                width: 36,
                height: 36,
                border: '3px solid #eef2f0',
                borderTopColor: '#16a34a',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
                margin: '0 auto 12px',
              }}
            />
            Loading onboarding tracker…
          </div>
        ) : filteredList.length === 0 ? (
          <div className="empty-st">
            <Icon name="userCheck" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No new joiners in this stage.</div>
            <div className="muted xs">
              Add employees and they&apos;ll appear here for onboarding verification.
            </div>
          </div>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Joiner</th>
                  <th>Dept · Desig</th>
                  <th>Joining</th>
                  <th>Manager</th>
                  <th>Lifecycle</th>
                </tr>
              </thead>
              <tbody>
                {filteredList.map((j) => {
                  const lc = j.lifecycleStatus as LifecycleStatus;
                  // BUG_474 — "Activated" only once the lifecycle is active.
                  const activated = lc === 'active' || j.hrApproved === true;
                  return (
                    <tr
                      key={j.id}
                      className={`click ${sel === j.id ? 'sel' : ''}`}
                      onClick={() => openDetail(j.id)}
                    >
                      <td>
                        <div className="row g10">
                          <Avatar name={j.name} photo={typeof j.photoUrl === 'string' ? j.photoUrl : undefined} />
                          <div>
                            <div className="strong">{j.name}</div>
                            <div className="muted xs mono">{j.employeeId}</div>
                          </div>
                        </div>
                      </td>
                      <td className="xs">
                        {j.dept}
                        <div className="muted">{j.desig}</div>
                      </td>
                      <td className="xs">{fmtDate(j.doj)}</td>
                      <td className="xs">{j.mgr}</td>
                      <td>
                        <Badge tone={LIFECYCLE_TONES[lc]}>{LIFECYCLE_LABELS[lc]}</Badge>
                        <div className="mt4">
                          {/* BUG_474 — activation label follows the LIFECYCLE, never the
                              legacy `status` column (it defaults to 'active' at creation,
                              which printed "Active" before any approval). */}
                          <span
                            className="ot-hrflag"
                            // BUG_062: internal flag wording ("HR flag 0/1") removed from the
                            // UI — show the business meaning instead. The flag itself still
                            // drives ESS access and is visible via the tooltip.
                            title={activated ? 'Activated — ESS access enabled' : 'Not activated yet — ESS access opens once HR approves the profile'}
                            style={{
                              display: 'inline-flex', alignItems: 'center', gap: 4,
                              fontSize: 10, fontWeight: 600, padding: '1px 7px', borderRadius: 999,
                              background: activated ? '#dcfce7' : '#f1f5f3',
                              color: activated ? '#15803d' : '#64748b',
                            }}
                          >
                            {activated ? 'Activated' : 'Not Activated'}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {drawerOpen && D && (
          <div className="ot-drawer-wrap open">
            <div className="ot-drawer-bg" onClick={closeDrawer} />
            <aside className="ot-drawer" role="dialog" aria-modal="true">
              <div className="ot-drawer-h">
                <div>
                  <b>{D.name}</b>
                  <div className="muted xs mono">{D.employeeId} · {D.desig || D.dept || 'Profile Sections'}</div>
                </div>
                <Btn icon="left" onClick={closeDrawer}>Back to list</Btn>
              </div>
              <div className="ot-drawer-b">
                <OnboardDetail
                  key={D.id + '-' + refreshKey}
                  joiner={D}
                  banner={actionBanner}
                  setBanner={setActionBanner}
                  onRefresh={() => setRefreshKey((k) => k + 1)}
                  go={(p: string) => router.push(p)}
                />
              </div>
            </aside>
          </div>
      )}
    </div>
  );
}

// ─── Detail view ──────────────────────────────────────────────────────────

interface OnboardDetailProps {
  joiner: Joiner;
  /** BUG_420 — result banner owned by the page so it survives remounts. */
  banner: ActionBanner | null;
  setBanner: (b: ActionBanner | null) => void;
  onRefresh: () => void;
  go: (p: string) => void;
}

function OnboardDetail({ joiner, banner, setBanner, onRefresh, go }: OnboardDetailProps) {
  // section-verification response
  const [detail, setDetail] = useState<SectionVerificationResponse | null>(null);
  // activation response
  const [activation, setActivation] = useState<ActivationResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);

  // Correction modal (single section)
  const [correctionModal, setCorrectionModal] = useState<{
    sectionKey: string;
    sectionName: string;
  } | null>(null);
  const [correctionRemarks, setCorrectionRemarks] = useState('');
  const [correctionErr, setCorrectionErr] = useState('');

  // BUG_471 — per-document correction modal (one uploaded version)
  const [docCorrectionModal, setDocCorrectionModal] = useState<{
    docId: string;
    versionId: string;
    label: string;
  } | null>(null);
  const [docRemarks, setDocRemarks] = useState('');
  const [docErr, setDocErr] = useState('');

  // Return-all modal (entire profile)
  const [returnAllModal, setReturnAllModal] = useState(false);
  const [returnAllRemarks, setReturnAllRemarks] = useState('');
  const [returnAllErr, setReturnAllErr] = useState('');

  // Activation action modal (approve / reject / send_back)
  const [approvalModal, setApprovalModal] = useState<{
    tier: number;
    action: 'approve' | 'reject' | 'send_back';
  } | null>(null);
  const [approvalComments, setApprovalComments] = useState('');

  // Document versions modal (BUG_423/471) — the same payload feeds the
  // per-document list inside the Documents section card.
  const [docsModal, setDocsModal] = useState(false);
  const [docsData, setDocsData] = useState<DocumentVersionsResponse | null>(null);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsErr, setDocsErr] = useState('');

  // Track which sections are expanded to show submitted data
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});

  // ─── Data fetching ────────────────────────────────────────────────────

  // Sections + activation chain. OnboardDetail is remounted after every
  // action (page key = joiner.id + refreshKey), so a mount-time fetch is also
  // the post-action refresh — loadingDetail starts true and is only cleared
  // here, never set synchronously inside the effect.
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(apiUrl(`/api/employees/section-verification?employeeId=${joiner.id}`), { headers: getAuthHeaders() })
        .then((r) => r.json().catch(() => ({}))) as Promise<SectionVerificationResponse>,
      fetch(apiUrl(`/api/employees/activation/${joiner.id}`), { headers: getAuthHeaders() })
        .then((r) => r.json().catch(() => ({}))) as Promise<ActivationResponse>,
    ])
      .then(([sv, ac]) => {
        if (cancelled) return;
        setDetail(sv);
        setActivation(ac);
      })
      .catch(() => { /* leave empty */ })
      .finally(() => { if (!cancelled) setLoadingDetail(false); });
    return () => { cancelled = true; };
  }, [joiner.id]);

  // BUG_471 — the employee's documents (with version history) drive the
  // per-document Verify / Needs Correction rows and the Document Versions
  // modal. The payload is stripped of file bytes (see document-versions GET),
  // so this is a light request; it is deliberately NOT awaited by the section
  // load above.
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl(`/api/employees/${joiner.id}/document-versions`), { headers: getAuthHeaders() })
      .then((r) => r.json().catch(() => ({})))
      .then((json: DocumentVersionsResponse & { error?: string }) => {
        if (cancelled) return;
        if (json.error) { setDocsErr(json.error); return; }
        setDocsData(json);
      })
      .catch((e: unknown) => {
        if (!cancelled) setDocsErr(e instanceof Error ? e.message : 'Could not load documents');
      })
      .finally(() => { if (!cancelled) setDocsLoading(false); });
    return () => { cancelled = true; };
  }, [joiner.id]);

  // ─── Derived data ─────────────────────────────────────────────────────

  // BUG_418/419 — verify only employee-filled sections; HR-owned and removed
  // sections render separately below (never dropped silently if rows exist).
  const sections: SectionRow[] = useMemo(() => {
    const fromApi = detail?.sections || [];
    const map = new Map(fromApi.map((s) => [s.sectionKey, s]));
    return EMPLOYEE_SECTIONS.map((s) =>
      map.get(s.key) || {
        sectionKey: s.key,
        sectionName: s.name,
        status: 'not_started' as SectionStatus,
        data: null,
        previousData: null,
        remarks: null,
        submittedAt: null,
        verifiedAt: null,
        verifiedByName: null,
        resubmittedAt: null,
        submissionVersion: 0,
      },
    );
  }, [detail]);

  const hrSections: SectionRow[] = useMemo(() => {
    const fromApi = detail?.sections || [];
    const known = new Set([...EMPLOYEE_SECTIONS, ...HR_SECTIONS].map((s) => s.key));
    const map = new Map(fromApi.map((s) => [s.sectionKey, s]));
    return [
      ...HR_SECTIONS.map((s) => map.get(s.key)).filter(Boolean) as SectionRow[],
      ...fromApi.filter((s) => !known.has(s.sectionKey)),
    ];
  }, [detail]);

  const employee: EmployeeSummary = activation?.employee || detail?.employee || {
    id: joiner.id, employeeId: joiner.employeeId,
  };
  const employeeName =
    `${employee.firstName || ''} ${employee.lastName || ''}`.trim() ||
    joiner.name ||
    'Employee';
  const lifecycleStatus = (
    employee.lifecycleStatus ||
    stageToLifecycle(joiner.stage, typeof joiner.invited === 'string' ? joiner.invited : undefined)
  ) as LifecycleStatus;

  const approvals: ApprovalRow[] = activation?.approvals || [];
  const lifecycleHistory: LifecycleHistoryRow[] = activation?.lifecycleHistory || detail?.history || [];
  const currentTierPending: number | null = activation?.currentTierPending ?? null;
  const allApproved: boolean = !!activation?.allApproved;
  const anyRejected: boolean = !!activation?.anyRejected;

  // Section counts
  const verifiedCount = sections.filter((s) => s.status === 'verified').length;
  const submittedCount = sections.filter((s) =>
    ['submitted', 'under_review', 'verified'].includes(s.status),
  ).length;
  const correctionCount = sections.filter(
    (s) => s.status === 'needs_correction',
  ).length;

  // Action availability
  // BUG_415 — "Verify All" only applies to sections awaiting HR (submitted /
  // under review / resubmitted). needs_correction rows must be resubmitted by
  // the employee first, so they no longer enable the button (and the API skips
  // them instead of silently verifying them).
  const VERIFIABLE = ['submitted', 'under_review', 'resubmitted'];
  const canVerifyAll = sections.some((s) => VERIFIABLE.includes(s.status));
  const canReturnAll = sections.some((s) => s.status !== 'not_started');
  // Anchor verify_all on the first section that actually needs HR action
  // (BUG_415 — sections[0] is often not_started with no DB row; the API only
  // uses the key for the audit entry, never for a write).
  const verifyAllAnchor = sections.find((s) => VERIFIABLE.includes(s.status)) || sections[0];
  // BUG_422/454 — activation gating uses the SAME computation as the activate
  // API (section-verification GET → activationPending). The local fallback
  // mirrors it: a required section must be verified; the optional Overseas
  // section only blocks when the joiner actually submitted it.
  const pendingForActivation: { sectionKey: string; sectionName: string }[] =
    detail?.activationPending
      ? detail.activationPending
      : sections.filter((s) =>
          OPTIONAL_SECTIONS.has(s.sectionKey)
            ? s.status !== 'not_started' && s.status !== 'verified'
            : s.status !== 'verified',
        );
  const canActivate = pendingForActivation.length === 0;
  const activationTooltip = canActivate
    ? 'All required sections verified — approve to activate the employee'
    : `Waiting for: ${pendingForActivation.map((s) => s.sectionName).join(', ')}`;
  const canResendInvitation = ['pending_joining', 'invitation_sent'].includes(
    lifecycleStatus,
  );

  // BUG_420 — the result banner lives in the page (survives the remount that
  // follows every refresh); its text is derived from the refreshed rows, and
  // carries no counts until those rows have loaded (placeholders read 0/8).
  const bannerText = useMemo(
    () => (banner ? describeBanner(banner, loadingDetail ? [] : sections) : null),
    [banner, sections, loadingDetail],
  );
  // "Jump to section": expand + scroll. Auto-scrolls once per banner, after the
  // refreshed rows have rendered (DOM-only — no state is set in the effect).
  const jumpedAtRef = useRef(0);
  const jumpToSection = (key: string) => {
    setExpandedSections((m) => ({ ...m, [key]: true }));
    requestAnimationFrame(() => {
      document.getElementById(`ot-sec-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };
  useEffect(() => {
    if (!banner?.sectionKey || banner.at === jumpedAtRef.current || loadingDetail) return;
    jumpedAtRef.current = banner.at;
    requestAnimationFrame(() => {
      document.getElementById(`ot-sec-${banner.sectionKey}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [banner, loadingDetail]);

  // ─── Action handlers ──────────────────────────────────────────────────

  /** PATCH /api/employees/section-verification — verify / needs_correction / send_back / verify_all / return_all */
  const sectionAction = async (
    sectionKey: string,
    action: string,
    remarks?: string,
  ) => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/section-verification'), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: joiner.id,
          sectionKey,
          action,
          remarks: remarks || null,
          actorName: getActorName(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = data.error || `Action failed — nothing was changed (${res.status})`;
        toast(`Failed: ${err}`, 'red');
        setBanner({
          at: Date.now(), tone: 'red', text: err, action: 'blocked',
          sectionKey: action === 'verify_all' || action === 'return_all' ? undefined : sectionKey,
        });
        return;
      }
      if (action === 'verify_all') {
        // BUG_415 — the API reports what it verified and what it skipped, so
        // the UI never claims "all verified" when nothing was verifiable.
        const skippedCount = Number(data.skippedCount || 0);
        const verifiedCount = Number(data.verifiedCount || 0);
        // Reasons come straight from the API's skipped list (needs correction /
        // not started / already verified) so HR knows exactly what was left.
        const reasons = describeSkipped(Array.isArray(data.skipped) ? data.skipped : []);
        const text =
          skippedCount > 0
            ? `Verified ${verifiedCount} section${verifiedCount === 1 ? '' : 's'} · skipped ${skippedCount} (${reasons}).`
            : `Verified ${verifiedCount} section${verifiedCount === 1 ? '' : 's'}.`;
        toast(`Verified ${verifiedCount} section${verifiedCount === 1 ? '' : 's'} · skipped ${skippedCount} (${reasons})`, skippedCount > 0 ? 'blue' : 'green');
        setBanner({ at: Date.now(), tone: 'green', text, sectionKey: data.verified?.[0]?.sectionKey, action: 'verify_all' });
      } else if (action === 'return_all') {
        const returned = Number(data.returnedCount || 0);
        toast(`Returned ${returned} section(s) for correction`, 'green');
        setBanner({ at: Date.now(), tone: 'green', text: `Entire profile returned to employee — ${returned} section${returned === 1 ? '' : 's'} reopened for correction.`, sectionKey: data.returned?.[0]?.sectionKey, action: 'return_all' });
      } else {
        // BUG_420 — success toast + a persistent banner. The banner text is
        // derived from the refreshed rows (describeBanner) and the banner
        // itself survives the remount triggered by onRefresh().
        const row = sections.find((s) => s.sectionKey === sectionKey);
        const verb = action === 'verify' ? 'verified' : 'sent back for correction';
        toast(`${row?.sectionName || sectionKey} ${verb}`, 'green');
        setBanner({ at: Date.now(), tone: 'green', sectionKey, action });
      }
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** PATCH /api/employees/section-verification { action: 'document' } —
   *  BUG_471: verify / send back ONE uploaded document version. */
  const documentAction = async (
    docId: string,
    versionId: string,
    docLabel: string,
    status: 'verified' | 'needs_correction',
    remarks?: string,
  ) => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/section-verification'), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'document',
          employeeId: joiner.id,
          docId,
          versionId,
          status,
          remarks: remarks || null,
          actorName: getActorName(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = data.error || `Could not update ${docLabel} (${res.status})`;
        toast(`Failed: ${err}`, 'red');
        setBanner({ at: Date.now(), tone: 'red', text: err, sectionKey: 'documents', action: 'blocked' });
        return;
      }
      const verb = status === 'verified' ? 'verified' : 'sent back for correction';
      toast(`${docLabel} ${verb}`, 'green');
      setBanner({ at: Date.now(), tone: 'green', sectionKey: 'documents', action: 'document', docLabel, docStatus: status });
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** PATCH /api/employees/activation/[id] — approve / reject / send_back a tier */
  const activationAction = async (
    tier: number,
    action: 'approve' | 'reject' | 'send_back',
    comments?: string,
  ) => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/activation/${joiner.id}`), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          tier,
          action,
          comments: comments || null,
          actorName: getActorName(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(`Failed: ${data.error || res.statusText}`, 'red');
        return;
      }
      toast(
        data.activated
          ? 'Employee activated — ESS access enabled'
          : `Tier ${tier} ${action}d`,
        'green',
      );
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** PATCH /api/employees/onboarding-tracker — direct HR approval (flag 0 → 1).
   *  Activates the joiner: lifecycleStatus → 'active', hrApproved → true and
   *  ESS access is enabled immediately (used when HR approves from here).
   *  BUG_422/454 — the server refuses (400 + pendingSections) while any required
   *  profile section is unverified; the banner then links to the first one. */
  const approveAndActivate = async () => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/onboarding-tracker'), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: joiner.id,
          action: 'activate',
          comments: 'HR approved the profile from the Onboarding Tracker',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = data.error || res.statusText;
        toast(`Failed: ${err}`, 'red');
        const pending: PendingActivationRow[] = Array.isArray(data.pendingSections) ? data.pendingSections : [];
        setBanner({
          at: Date.now(), tone: 'red', text: err,
          sectionKey: pending[0]?.sectionKey, action: 'blocked',
        });
        return;
      }
      toast('Profile approved by HR — employee activated, ESS access enabled', 'green');
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** POST /api/employees/invitations — resend the onboarding invitation */
  const resendInvitation = async () => {
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employees/invitations'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: joiner.id,
          resend: true,
          actorName: getActorName(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(`Failed: ${data.error || res.statusText}`, 'red');
        return;
      }
      toast('Invitation resent', 'green');
      onRefresh();
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  // ─── Modal submit handlers ────────────────────────────────────────────

  const submitCorrection = () => {
    if (!correctionModal) return;
    if (!correctionRemarks.trim()) {
      setCorrectionErr(
        'Remarks are mandatory when sending a section back for correction (§7.3).',
      );
      return;
    }
    setCorrectionErr('');
    sectionAction(correctionModal.sectionKey, 'needs_correction', correctionRemarks);
    setCorrectionModal(null);
    setCorrectionRemarks('');
  };

  const submitReturnAll = () => {
    if (!returnAllRemarks.trim()) {
      setReturnAllErr(
        'Remarks are mandatory when returning the entire profile (§7.3).',
      );
      return;
    }
    setReturnAllErr('');
    // The API requires a sectionKey for any action. For return_all, the API
    // fans the action out to ALL sections — we pass the first non-verified
    // section as the anchor (or the first section as a fallback).
    const primary: SectionRow =
      sections.find((s) => s.status !== 'verified') || sections[0];
    sectionAction(primary.sectionKey, 'return_all', returnAllRemarks);
    setReturnAllModal(false);
    setReturnAllRemarks('');
  };

  const submitApproval = () => {
    if (!approvalModal) return;
    activationAction(approvalModal.tier, approvalModal.action, approvalComments);
    setApprovalModal(null);
    setApprovalComments('');
  };

  // BUG_471 — remarks are mandatory when sending one document back.
  const submitDocCorrection = () => {
    if (!docCorrectionModal) return;
    if (!docRemarks.trim()) {
      setDocErr('Remarks are mandatory when sending a document back for correction (§7.3).');
      return;
    }
    setDocErr('');
    documentAction(
      docCorrectionModal.docId,
      docCorrectionModal.versionId,
      docCorrectionModal.label,
      'needs_correction',
      docRemarks,
    );
    setDocCorrectionModal(null);
    setDocRemarks('');
  };

  // The banner's section opens by default (BUG_420 — "jump" lands on the data,
  // not a collapsed card); an explicit Hide/View toggle still wins.
  const isExpanded = (key: string): boolean => {
    const explicit = expandedSections[key];
    return explicit === undefined ? banner?.sectionKey === key : explicit;
  };
  const toggleSection = (key: string) =>
    setExpandedSections((m) => ({ ...m, [key]: !isExpanded(key) }));

  // Post-action refresh: the page remounts OnboardDetail (key = joiner.id +
  // refreshKey) so its mount-time effects re-fetch everything — the old
  // "clear detail then refetch" effect here only ever duplicated the first
  // request (BUG_420 — it also raced the remount and erased the banner).

  // ─── Render ───────────────────────────────────────────────────────────

  return (
    <div className="ot-detail-grid mt16">
      {/* LEFT: profile sections */}
      <Card
        title={`Profile Sections · ${joiner.name}`}
        sub={`${verifiedCount}/${sections.length} verified · ${submittedCount} submitted · ${correctionCount} needs correction`}
        actions={
          <div className="row g8 wrap">
            {lifecycleStatus !== 'active' && (
              <span title={activationTooltip} style={{ display: 'inline-flex' }}>
                <Btn
                  small
                  variant="primary"
                  icon="shield"
                  disabled={!canActivate || actionLoading}
                  onClick={approveAndActivate}
                >
                  {/* BUG_422 — the label says what the button does (the old "Active"
                      read as a status, not an action). */}
                  Approve &amp; Activate
                </Btn>
              </span>
            )}
            {/* BUG_423 — opens instantly on the payload already loaded at mount
                (stripped of file bytes); no request on click. */}
            <Btn small icon="file" onClick={() => setDocsModal(true)}>
              Document Versions
            </Btn>
            <Btn
              small
              icon="x"
              disabled={!canReturnAll || actionLoading}
              onClick={() => setReturnAllModal(true)}
            >
              Return Entire Profile
            </Btn>
            <Btn
              small
              variant="primary"
              icon="check"
              disabled={!canVerifyAll || actionLoading}
              onClick={() => verifyAllAnchor && sectionAction(verifyAllAnchor.sectionKey, 'verify_all')}
            >
              Verify All Sections
            </Btn>
          </div>
        }
      >
        {/* BUG_420 — the result banner sits ABOVE the loading/section switch, so
            it survives the post-action reload; its text comes from the refreshed
            rows (describeBanner) and links straight to the affected section. */}
        {banner && bannerText && (
          <div
            className="info-b"
            style={{
              marginBottom: 12,
              borderColor: banner.tone === 'green' ? '#bbf7d0' : '#fecaca',
              background: banner.tone === 'green' ? '#f0fdf4' : '#fef2f2',
            }}
          >
            <Icon name={banner.tone === 'green' ? 'check' : 'x'} size={15} />
            <div style={{ flex: 1 }}>{bannerText}</div>
            {banner.sectionKey && sections.some((s) => s.sectionKey === banner.sectionKey) && (
              <Btn small icon="right" onClick={() => banner.sectionKey && jumpToSection(banner.sectionKey)}>
                Jump to section
              </Btn>
            )}
            <Btn small onClick={() => setBanner(null)}>Dismiss</Btn>
          </div>
        )}
        {loadingDetail ? (
          <div className="center muted" style={{ padding: 60, textAlign: 'center' }}>
            <div
              style={{
                width: 36,
                height: 36,
                border: '3px solid #eef2f0',
                borderTopColor: '#16a34a',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
                margin: '0 auto 12px',
              }}
            />
            Loading profile sections…
          </div>
        ) : (
          <div className="stack g10">
            {sections.map((s) => {
              const status = s.status;
              const expanded = isExpanded(s.sectionKey);
              const hasData =
                s.data &&
                typeof s.data === 'object' &&
                Object.keys(s.data).length > 0;
              const canVerify = [
                'submitted',
                'under_review',
                'resubmitted',
                'needs_correction',
              ].includes(status);
              const canCorrect = [
                'submitted',
                'under_review',
                'resubmitted',
                'verified',
              ].includes(status);
              return (
                <div
                  key={s.sectionKey}
                  id={`ot-sec-${s.sectionKey}`}
                  className="ot-seccard"
                  data-status={status}
                  style={{ scrollMarginTop: 12 }}
                >
                  {/* Header row */}
                  <div className="ot-sechead">
                    <div className="row g10">
                      <span className={`ot-secic s-${status}`}>
                        {status === 'verified' && <Icon name="check" size={11} stroke={3} />}
                        {status === 'needs_correction' && <Icon name="x" size={11} stroke={3} />}
                      </span>
                      <div>
                        <div className="strong">{s.sectionName}</div>
                        <div className="muted xs">
                          {s.submittedAt
                            ? `Submitted ${fmtDateTime(s.submittedAt)}`
                            : 'Not yet submitted'}
                          {s.verifiedAt && ` · Verified ${fmtDateTime(s.verifiedAt)}`}
                          {s.resubmittedAt &&
                            ` · Resubmitted ${fmtDateTime(s.resubmittedAt)}`}
                          {s.submissionVersion > 0 && ` · v${s.submissionVersion}`}
                        </div>
                      </div>
                    </div>
                    <div className="row g8">
                      <Badge tone={SECTION_TONES[status]}>
                        {SECTION_LABELS[status]}
                      </Badge>
                      {hasData && (
                        <Btn
                          small
                          variant="ghost"
                          icon={expanded ? 'down' : 'right'}
                          onClick={() => toggleSection(s.sectionKey)}
                        >
                          {expanded ? 'Hide' : 'View Details'}
                        </Btn>
                      )}
                    </div>
                  </div>

                  {/* BUG_471 — every uploaded document with per-document View /
                      Verify / Needs Correction (status + remarks live on the
                      version row — §8). */}
                  {s.sectionKey === 'documents' && (
                    <DocumentsSectionList
                      employeeId={joiner.id}
                      loading={docsLoading}
                      error={docsErr}
                      documents={docsData?.documents || null}
                      actionLoading={actionLoading}
                      onVerify={(docId, versionId, label) =>
                        documentAction(docId, versionId, label, 'verified')
                      }
                      onCorrect={(docId, versionId, label) =>
                        setDocCorrectionModal({ docId, versionId, label })
                      }
                    />
                  )}

                  {/* HR remarks (red) for needs_correction */}
                  {s.remarks && status === 'needs_correction' && (
                    <div className="warn ot-secremarks">
                      <Icon name="alert" size={15} />
                      <div>
                        <b>HR remarks:</b> {s.remarks}
                      </div>
                    </div>
                  )}

                  {/* Verifier info for verified sections */}
                  {s.verifiedByName && status === 'verified' && (
                    <div className="info-b g ot-secremarks">
                      <Icon name="check" size={15} />
                      <div>
                        Verified by <b>{s.verifiedByName}</b>
                        {s.verifiedAt && ` on ${fmtDateTime(s.verifiedAt)}`}
                      </div>
                    </div>
                  )}

                  {/* Submitted data (expandable) */}
                  {expanded && hasData && (
                    <div className="ot-secbody">
                      <div className="muted xs strong" style={{ marginBottom: 8 }}>
                        Submitted data
                      </div>
                      {renderSectionData(
                        s.data,
                        0,
                        <span className="muted xs">No fields filled</span>,
                      )}
                    </div>
                  )}

                  {/* Action footer */}
                  {(canVerify || canCorrect) && (
                    <div className="ot-secfoot">
                      <span className="muted xs">HR verification actions</span>
                      <div className="row g8">
                        <Btn
                          small
                          icon="x"
                          disabled={!canCorrect || actionLoading}
                          onClick={() =>
                            setCorrectionModal({
                              sectionKey: s.sectionKey,
                              sectionName: s.sectionName,
                            })
                          }
                        >
                          Needs Correction
                        </Btn>
                        <Btn
                          small
                          variant="primary"
                          icon="check"
                          disabled={!canVerify || actionLoading || status === 'verified'}
                          onClick={() => sectionAction(s.sectionKey, 'verify')}
                        >
                          Verify
                        </Btn>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {/* BUG_418/419 — HR-owned + legacy/removed sections shown separately,
                read-only: they are not part of employee verification. */}
            {hrSections.length > 0 && (
              <div className="ot-seccard" style={{ background: '#f8fafc' }}>
                <div className="ot-sechead">
                  <div className="row g10">
                    <div>
                      <div className="strong xs">HR-owned &amp; legacy sections</div>
                      <div className="muted xs">
                        Overview, employment, policies and removed sections — managed by HR, not part of employee verification.
                      </div>
                    </div>
                  </div>
                </div>
                <div style={{ padding: '4px 12px 10px' }}>
                  {hrSections.map((s) => (
                    <div
                      key={s.sectionKey}
                      className="row g10"
                      style={{ alignItems: 'center', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--bd2)' }}
                    >
                      <div className="strong xs">{s.sectionName}</div>
                      <div className="row g10" style={{ alignItems: 'center' }}>
                        <Badge tone={SECTION_TONES[s.status]}>{SECTION_LABELS[s.status]}</Badge>
                        {s.submittedAt && <span className="muted xs">Submitted {fmtDateTime(s.submittedAt)}</span>}
                        {s.verifiedAt && <span className="muted xs">Verified {fmtDateTime(s.verifiedAt)}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* RIGHT: sidebar */}
      <div className="stack">
        {/* Employee summary */}
        <Card title="Employee Summary">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="row g10">
              <Avatar name={employeeName} size={44} photo={typeof joiner.photoUrl === 'string' ? joiner.photoUrl : undefined} />
              <div style={{ minWidth: 0 }}>
                <div className="strong" style={{ fontSize: 14 }}>
                  {employeeName}
                </div>
                <div className="muted xs mono">
                  {employee.employeeId || joiner.employeeId}
                </div>
                <div style={{ marginTop: 4 }}>
                  <Badge tone={LIFECYCLE_TONES[lifecycleStatus]}>
                    {LIFECYCLE_LABELS[lifecycleStatus]}
                  </Badge>
                </div>
              </div>
            </div>

            <Section title="Profile" sub="Personal & employment details">
              <dl className="mini" style={{ marginTop: 0 }}>
                <dt>Department</dt>
                <dd>{employee.department?.name || joiner.dept || '—'}</dd>
                <dt>Designation</dt>
                <dd>{employee.designation?.name || joiner.desig || '—'}</dd>
                <dt>Manager</dt>
                <dd>
                  {employee.reportingManager
                    ? `${employee.reportingManager.firstName || ''} ${employee.reportingManager.lastName || ''}`.trim()
                    : joiner.mgr || '—'}
                </dd>
                <dt>Email</dt>
                <dd style={{ wordBreak: 'break-all' }}>{employee.email || '—'}</dd>
                <dt>Joining</dt>
                <dd>{fmtDate(joiner.doj)}</dd>
              </dl>
            </Section>

            <div className="row g8 wrap">
              <Btn small icon="eye" onClick={() => go(`/employees/${joiner.id}`)}>
                Open Employee View
              </Btn>
              {canResendInvitation && (
                <Btn
                  small
                  variant="primary"
                  icon="send"
                  disabled={actionLoading}
                  onClick={resendInvitation}
                >
                  Resend Invitation
                </Btn>
              )}
            </div>
          </div>
        </Card>

        {/* Activation status banner */}
        {allApproved && (
          <div className="info-b g">
            <Icon name="check" size={15} />
            <div>
              <b>Employee Activated.</b> ESS access enabled. Onboarding complete.
            </div>
          </div>
        )}
        {anyRejected && !allApproved && (
          <div className="warn">
            <Icon name="alert" size={15} />
            <div>
              <b>Activation rejected.</b> Review the approval chain below.
            </div>
          </div>
        )}

        {/* Activation approval chain */}
        <Card
          title="Activation Approval Chain"
          sub={
            approvals.length > 0
              ? `${approvals.filter((a) => a.status === 'approved').length}/${approvals.length} tiers approved`
              : 'No approval chain created yet'
          }
        >
          {approvals.length === 0 ? (
            <div className="muted xs">
              {/* BUG_474 — real employee-section count (8), matching the header. */}
              The approval chain will be created automatically once all {sections.length} profile
              sections are verified. The employee will then move to
              <b> Pending Approval</b>.
            </div>
          ) : (
            <div className="stack g10">
              {approvals.map((a, i) => (
                <div
                  key={a.id || i}
                  className="ot-tier"
                  data-status={a.status}
                >
                  <div className="row jb">
                    <div>
                      <div className="strong sm">
                        Tier {a.tier} · {prettyApproverType(a.approverType)}
                      </div>
                      <div className="muted xs">
                        {a.approverName || 'Pending assignment'}
                      </div>
                    </div>
                    <Badge tone={APPROVAL_TONES[a.status] || 'gray'}>
                      {APPROVAL_LABELS[a.status] || a.status}
                    </Badge>
                  </div>
                  {a.comments && (
                    <div className="muted xs mt8" style={{ fontStyle: 'italic' }}>
                      &ldquo;{a.comments}&rdquo;
                    </div>
                  )}
                  {a.actedAt && (
                    <div className="muted xs mt4">Acted {fmtDateTime(a.actedAt)}</div>
                  )}
                  {a.slaAt && a.status === 'pending' && (
                    <div className="muted xs">SLA: {fmtDate(a.slaAt)}</div>
                  )}
                </div>
              ))}
              {currentTierPending && !allApproved && !anyRejected && (
                <div className="ffoot" style={{ padding: '8px 0 0', marginTop: 4 }}>
                  <span className="muted xs">
                    Acting on Tier {currentTierPending}
                  </span>
                  <div className="row g8 wrap">
                    <Btn
                      small
                      icon="left"
                      disabled={actionLoading}
                      onClick={() =>
                        setApprovalModal({
                          tier: currentTierPending,
                          action: 'send_back',
                        })
                      }
                    >
                      Send Back
                    </Btn>
                    <Btn
                      small
                      icon="x"
                      disabled={actionLoading}
                      onClick={() =>
                        setApprovalModal({
                          tier: currentTierPending,
                          action: 'reject',
                        })
                      }
                    >
                      Reject
                    </Btn>
                    <Btn
                      small
                      variant="primary"
                      icon="check"
                      disabled={actionLoading}
                      onClick={() =>
                        setApprovalModal({
                          tier: currentTierPending,
                          action: 'approve',
                        })
                      }
                    >
                      Approve
                    </Btn>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>

        {/* Lifecycle timeline */}
        <Card
          title="Lifecycle Timeline"
          sub={`${lifecycleHistory.length} events`}
        >
          {lifecycleHistory.length === 0 ? (
            <div className="muted xs">No lifecycle events recorded yet.</div>
          ) : (
            <Timeline
              items={lifecycleHistory.map((h, i) => {
                const lc = h.status as LifecycleStatus;
                const isCurrent = i === 0;
                return {
                  t: LIFECYCLE_LABELS[lc] || h.status,
                  s: `${h.actorName || 'System'} · ${fmtDateTime(h.createdAt)}${h.reason ? ` · ${h.reason}` : ''}`,
                  state: isCurrent ? 'cur' : 'done',
                };
              })}
            />
          )}
        </Card>
      </div>

      {/* ─── Modals ──────────────────────────────────────────────────── */}

      {/* Needs Correction (single section) */}
      <Modal
        open={!!correctionModal}
        onClose={() => {
          setCorrectionModal(null);
          setCorrectionRemarks('');
          setCorrectionErr('');
        }}
        w={520}
        title="Needs Correction"
        sub={
          correctionModal
            ? `${correctionModal.sectionName} · ${joiner.name} will see these remarks in ESS`
            : ''
        }
        footer={
          <>
            <Btn
              onClick={() => {
                setCorrectionModal(null);
                setCorrectionRemarks('');
                setCorrectionErr('');
              }}
            >
              Cancel
            </Btn>
            <Btn
              variant="primary"
              icon="send"
              disabled={actionLoading}
              onClick={submitCorrection}
            >
              Send Back for Correction
            </Btn>
          </>
        }
      >
        <Field
          label="HR Remarks"
          req
          hint="Mandatory — the employee will see these remarks in their onboarding portal (§7.3)"
        >
          <Textarea
            value={correctionRemarks}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => {
              setCorrectionRemarks(e.target.value);
              setCorrectionErr('');
            }}
            placeholder="e.g. The PAN card copy is blurry. Please re-upload a clear scan."
            rows={4}
          />
        </Field>
        {correctionErr && (
          <div className="warn" style={{ marginTop: 8 }}>
            <Icon name="alert" size={14} />
            <div>{correctionErr}</div>
          </div>
        )}
      </Modal>

      {/* Return Entire Profile */}
      <Modal
        open={returnAllModal}
        onClose={() => {
          setReturnAllModal(false);
          setReturnAllRemarks('');
          setReturnAllErr('');
        }}
        w={520}
        title="Return Entire Profile"
        sub={`${joiner.name} will see these remarks against every section. All verified sections will be reopened.`}
        footer={
          <>
            <Btn
              onClick={() => {
                setReturnAllModal(false);
                setReturnAllRemarks('');
                setReturnAllErr('');
              }}
            >
              Cancel
            </Btn>
            <Btn
              variant="primary"
              icon="send"
              disabled={actionLoading}
              onClick={submitReturnAll}
            >
              Return All Sections
            </Btn>
          </>
        }
      >
        <Field
          label="HR Remarks"
          req
          hint={`Mandatory — applies to all ${sections.length} sections (§7.3)`}
        >
          <Textarea
            value={returnAllRemarks}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => {
              setReturnAllRemarks(e.target.value);
              setReturnAllErr('');
            }}
            placeholder="e.g. Multiple sections need rework — please review the entire profile."
            rows={4}
          />
        </Field>
        {returnAllErr && (
          <div className="warn" style={{ marginTop: 8 }}>
            <Icon name="alert" size={14} />
            <div>{returnAllErr}</div>
          </div>
        )}
      </Modal>

      {/* Activation approval action */}
      <Modal
        open={!!approvalModal}
        onClose={() => {
          setApprovalModal(null);
          setApprovalComments('');
        }}
        w={500}
        title={
          approvalModal
            ? `Tier ${approvalModal.tier} · ${
                approvalModal.action === 'approve'
                  ? 'Approve'
                  : approvalModal.action === 'reject'
                    ? 'Reject'
                    : 'Send Back'
              }`
            : ''
        }
        sub={
          approvalModal?.action === 'approve'
            ? 'If this is the last pending tier, the employee will be activated immediately.'
            : approvalModal?.action === 'reject'
              ? 'The employee will remain in pending approval. HR will need to decide next steps.'
              : 'The employee will be moved back to needs_correction.'
        }
        footer={
          <>
            <Btn
              onClick={() => {
                setApprovalModal(null);
                setApprovalComments('');
              }}
            >
              Cancel
            </Btn>
            <Btn
              variant="primary"
              icon="check"
              disabled={actionLoading}
              onClick={submitApproval}
            >
              Confirm {approvalModal?.action}
            </Btn>
          </>
        }
      >
        <Field
          label="Comments"
          hint="Optional for approve, recommended for reject / send_back (recorded in the audit log)"
        >
          <Textarea
            value={approvalComments}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setApprovalComments(e.target.value)}
            placeholder="Add any comments for the audit log…"
            rows={4}
          />
        </Field>
      </Modal>

      {/* BUG_471 — Needs Correction for ONE uploaded document */}
      <Modal
        open={!!docCorrectionModal}
        onClose={() => {
          setDocCorrectionModal(null);
          setDocRemarks('');
          setDocErr('');
        }}
        w={520}
        title="Needs Correction — Document"
        sub={
          docCorrectionModal
            ? `${docCorrectionModal.label} · ${joiner.name} will see these remarks in ESS`
            : ''
        }
        footer={
          <>
            <Btn
              onClick={() => {
                setDocCorrectionModal(null);
                setDocRemarks('');
                setDocErr('');
              }}
            >
              Cancel
            </Btn>
            <Btn
              variant="primary"
              icon="send"
              disabled={actionLoading}
              onClick={submitDocCorrection}
            >
              Send Back for Correction
            </Btn>
          </>
        }
      >
        <Field
          label="HR Remarks"
          req
          hint="Mandatory — the employee will see these remarks against the document in their onboarding portal (§7.3)"
        >
          <Textarea
            value={docRemarks}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => {
              setDocRemarks(e.target.value);
              setDocErr('');
            }}
            placeholder="e.g. The PAN card copy is blurry. Please re-upload a clear scan."
            rows={4}
          />
        </Field>
        {docErr && (
          <div className="warn" style={{ marginTop: 8 }}>
            <Icon name="alert" size={14} />
            <div>{docErr}</div>
          </div>
        )}
      </Modal>

      {/* Document Versions — BUG_423: opens on the payload loaded at mount
          (file bytes stripped server-side), full history per document:
          file name, version, uploaded by, date, status, remarks. */}
      <Modal
        open={docsModal}
        onClose={() => setDocsModal(false)}
        w={900}
        title="Document Versions"
        sub={`${joiner.name} · ${docsData?.documents?.length || 0} documents`}
        footer={<Btn onClick={() => setDocsModal(false)}>Close</Btn>}
      >
        {/* BUG_424 — status legend so HR never has to guess what a version state means */}
        <div className="muted xs" style={{ marginBottom: 10, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          <span><DocStatus s="active" /> current file in use</span>
          <span><DocStatus s="superseded" /> replaced by a newer upload (kept for audit)</span>
          <span><DocStatus s="needs_correction" /> rejected by HR — re-upload needed</span>
          <span><DocStatus s="verified" /> checked and accepted by HR</span>
        </div>
        {docsErr ? (
          <div className="warn" style={{ marginBottom: 10 }}>
            <Icon name="alert" size={14} />
            <div>{docsErr}</div>
          </div>
        ) : null}
        {docsLoading ? (
          <div className="center muted" style={{ padding: 40, textAlign: 'center' }}>
            <div
              style={{
                width: 30,
                height: 30,
                border: '3px solid #eef2f0',
                borderTopColor: '#16a34a',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
                margin: '0 auto 10px',
              }}
            />
            Loading documents…
          </div>
        ) : !docsData?.documents || docsData.documents.length === 0 ? (
          <div className="empty-st">
            <Icon name="file" size={24} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No documents uploaded yet.</div>
          </div>
        ) : (
          <div className="stack g12">
            {docsData.documents.map((d) => (
              <div
                key={d.id}
                style={{
                  border: '1px solid var(--bd)',
                  borderRadius: 10,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    padding: '10px 14px',
                    background: '#fafcfb',
                    borderBottom: '1px solid var(--bd2)',
                  }}
                >
                  <div className="row jb wrap g8">
                    <div>
                      <div className="strong">{d.name}</div>
                      <div className="muted xs row g6 wrap">
                        <span>{d.type}</span>
                        <span>·</span>
                        <span>{d.category}</span>
                        <span>·</span>
                        <DocStatus s={d.status || 'active'} />
                      </div>
                    </div>
                    {(d.fileUrl || d.hasFile) && (
                      <ViewDocButton
                        employeeId={joiner.id}
                        docId={d.id}
                        versionId=""
                        externalUrl={d.fileUrl}
                        label="View Current"
                      />
                    )}
                  </div>
                </div>
                {d.versions && d.versions.length > 0 ? (
                  <div className="tbl-wrap">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>V</th>
                          <th>Filename</th>
                          <th>Uploaded By</th>
                          <th>Date</th>
                          <th>Status</th>
                          <th>Remarks</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.versions.map((v) => (
                          <tr key={v.id}>
                            <td className="mono">v{v.versionNumber}</td>
                            <td className="xs">{v.fileName || '—'}</td>
                            <td className="xs">{v.uploadedByName || '—'}</td>
                            <td className="xs">{fmtDateTime(v.createdAt)}</td>
                            <td><DocStatus s={v.status} /></td>
                            <td className="xs">{v.remarks || '—'}</td>
                            <td>
                              {(v.fileUrl || v.hasFile) && (
                                <ViewDocButton
                                  employeeId={joiner.id}
                                  docId={d.id}
                                  versionId={v.id}
                                  externalUrl={v.fileUrl}
                                />
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="muted xs" style={{ padding: 14 }}>
                    No version history available.
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Modal>

      {/* ─── Page-specific styles (responsive + section card layout) ─── */}
      <style>{`
        .ot-detail-grid {
          display: grid;
          grid-template-columns: minmax(0, 1fr) 340px;
          gap: 16px;
          margin-bottom: 16px;
          align-items: start;
        }
        @media (max-width: 1024px) {
          .ot-detail-grid {
            grid-template-columns: 1fr;
          }
        }
        .ot-seccard {
          border: 1px solid var(--bd);
          border-radius: 10px;
          overflow: hidden;
          background: #fff;
        }
        .ot-seccard[data-status="verified"] {
          border-color: #bbf7d0;
          background: #fafffd;
        }
        .ot-seccard[data-status="needs_correction"] {
          border-color: #fecaca;
          background: #fefcfc;
        }
        .ot-sechead {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 12px 14px;
          background: #fafcfb;
          gap: 10px;
          flex-wrap: wrap;
        }
        .ot-seccard[data-status="verified"] .ot-sechead {
          background: #f0fdf4;
        }
        .ot-seccard[data-status="needs_correction"] .ot-sechead {
          background: #fef2f2;
        }
        .ot-secic {
          width: 18px;
          height: 18px;
          border-radius: 50%;
          border: 1.5px solid #cbd5d1;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex: none;
          color: #fff;
        }
        .ot-secic.s-not_started { border-color: #cbd5d1; background: #fff; color: transparent; }
        .ot-secic.s-in_progress { border-color: var(--blue); background: #eff6ff; color: var(--blue); }
        .ot-secic.s-submitted { border-color: var(--amber); background: #fffbeb; color: var(--amber); }
        .ot-secic.s-under_review { border-color: var(--amber); background: #fffbeb; color: var(--amber); }
        .ot-secic.s-verified { background: var(--g); border-color: var(--g); color: #fff; }
        .ot-secic.s-needs_correction { background: var(--red); border-color: var(--red); color: #fff; }
        .ot-secic.s-resubmitted { border-color: var(--purple); background: #f5f3ff; color: var(--purple); }
        .ot-secremarks {
          margin: 0 14px 12px;
        }
        .ot-secbody {
          padding: 0 14px 14px;
          border-top: 1px solid var(--bd2);
          padding-top: 12px;
        }
        .ot-secfoot {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 10px 14px;
          border-top: 1px solid var(--bd2);
          background: #fafcfb;
          gap: 8px;
          flex-wrap: wrap;
        }
        /* BUG_471 — per-document rows inside the Documents section card */
        .ot-doclist {
          border-top: 1px solid var(--bd2);
        }
        .ot-docrow {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          padding: 9px 14px;
          border-bottom: 1px solid var(--bd2);
          flex-wrap: wrap;
        }
        .ot-docrow:last-child { border-bottom: 0; }
        .ot-docmain { min-width: 0; flex: 1 1 240px; }
        .ot-doclist-note { padding: 10px 14px 0; }
        .ot-tier {
          border: 1px solid var(--bd2);
          border-radius: 8px;
          padding: 10px;
          background: #fafcfb;
        }
        .ot-tier[data-status="pending"] { background: #fffbeb; border-color: #fde68a; }
        .ot-tier[data-status="approved"] { background: #f0fdf4; border-color: #bbf7d0; }
        .ot-tier[data-status="rejected"], .ot-tier[data-status="send_back"] {
          background: #fef2f2;
          border-color: #fecaca;
        }
        @media (max-width: 760px) {
          .stats4 { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
          .ot-sechead { flex-direction: column; align-items: flex-start; }
          .ot-secfoot { flex-direction: column; align-items: stretch; }
          .ot-secfoot .row { justify-content: flex-end; }
          .ot-docrow { flex-direction: column; align-items: stretch; }
          .ot-docrow .row { justify-content: flex-end; }
        }
      `}</style>
    </div>
  );
}

// ─── Document status pill (BUG_424) ────────────────────────────────────────

const DOC_STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  superseded: 'Superseded',
  needs_correction: 'Needs Correction',
  verified: 'Verified',
};
const DOC_STATUS_TONES: Record<string, string> = {
  active: 'green',
  superseded: 'gray',
  needs_correction: 'red',
  verified: 'green',
};

/** Capitalised document-version status — the shared <Status> prints the raw key. */
function DocStatus({ s }: { s: string }) {
  const key = (s || '').toLowerCase();
  const label =
    DOC_STATUS_LABELS[key] ||
    (s ? s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '—');
  return <Badge tone={DOC_STATUS_TONES[key] || 'gray'}>{label}</Badge>;
}

/**
 * BUG_425/472 — open a document in a new tab through the signed-link endpoint.
 * The raw file URL answered {"error":"Unauthorized"} in a browser tab (no
 * Authorization header there); the link endpoint mints a short-lived signed
 * URL on click, which the tab then loads. External http(s) files open directly.
 */
function ViewDocButton({
  employeeId,
  docId,
  versionId,
  externalUrl,
  label = 'View',
}: {
  employeeId: string;
  docId: string;
  versionId: string;
  externalUrl?: string | null;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (externalUrl) {
      window.open(externalUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    // The tab must be opened synchronously inside the click (popup blockers only
    // honour user gestures); it is navigated once the signed link arrives.
    const win = window.open('', '_blank');
    if (!win) {
      toast('Popup blocked — allow popups for this site to view documents', 'red');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(
        apiUrl(`/api/employees/${employeeId}/documents/${docId}/file/link?version=${encodeURIComponent(versionId)}`),
        { headers: getAuthHeaders() },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) {
        win.close();
        toast(`Could not open document — ${data.error || res.statusText}`, 'red');
        return;
      }
      // data.url already carries the tenant / company scope of this request.
      win.location.href = data.url;
    } catch {
      win.close();
      toast('Could not open document — network error', 'red');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Btn small icon="eye" onClick={open} disabled={busy} title="Opens in a new tab">
      {busy ? 'Opening…' : label}
    </Btn>
  );
}

/** BUG_471 — every uploaded document with per-document actions, rendered inside
 *  the Documents section card. Actions target the current (latest) version. */
function DocumentsSectionList({
  employeeId,
  loading,
  error,
  documents,
  actionLoading,
  onVerify,
  onCorrect,
}: {
  employeeId: string;
  loading: boolean;
  error: string;
  documents: DocumentRow[] | null;
  actionLoading: boolean;
  onVerify: (docId: string, versionId: string, label: string) => void;
  onCorrect: (docId: string, versionId: string, label: string) => void;
}) {
  if (loading && !documents) {
    return <div className="muted xs ot-doclist-note">Loading documents…</div>;
  }
  if (error) {
    return (
      <div className="warn ot-secremarks">
        <Icon name="alert" size={14} />
        <div>{error}</div>
      </div>
    );
  }
  if (!documents || documents.length === 0) {
    return (
      <div className="muted xs ot-doclist-note">
        No documents uploaded yet — files the joiner uploads in ESS appear here for verification.
      </div>
    );
  }
  return (
    <div className="ot-doclist">
      {documents.map((d) => {
        // document-versions GET orders versions newest-first.
        const v = d.versions[0] || null;
        const versionId = v?.id || '';
        const label = `${d.name}${v ? ` (v${v.versionNumber})` : ''}`;
        const status = (v?.status || d.status || 'active').toLowerCase();
        const hasFile = !!(v?.fileUrl || v?.hasFile || d.fileUrl || d.hasFile);
        const external = v?.fileUrl || d.fileUrl || null;
        const canAct = !!v && status !== 'superseded';
        const uploader = v?.uploadedByName || d.uploadedByName || null;
        return (
          <div key={d.id} className="ot-docrow">
            <div className="ot-docmain">
              <div className="row g6 wrap" style={{ alignItems: 'center' }}>
                <span className="strong xs">{d.name}</span>
                {d.type && <span className="muted xs mono">{d.type.replace(/_/g, ' ')}</span>}
                {v && <span className="muted xs mono">v{v.versionNumber}</span>}
                <DocStatus s={status} />
              </div>
              <div className="muted xs">
                {v?.fileName && v.fileName !== d.name ? `${v.fileName} · ` : ''}
                Uploaded {fmtDateTime(v?.createdAt || d.uploadedAt)}
                {uploader ? ` by ${uploader}` : ''}
              </div>
              {v?.remarks && status === 'needs_correction' && (
                <div className="xs" style={{ color: '#b91c1c', marginTop: 2 }}>
                  <b>HR remarks:</b> {v.remarks}
                </div>
              )}
            </div>
            <div className="row g6 wrap" style={{ justifyContent: 'flex-end' }}>
              {hasFile && (
                <ViewDocButton employeeId={employeeId} docId={d.id} versionId={versionId} externalUrl={external} />
              )}
              {canAct && (
                <>
                  <Btn
                    small
                    icon="x"
                    disabled={actionLoading}
                    onClick={() => onCorrect(d.id, versionId, label)}
                  >
                    Needs Correction
                  </Btn>
                  <Btn
                    small
                    variant="primary"
                    icon="check"
                    disabled={actionLoading || status === 'verified'}
                    onClick={() => onVerify(d.id, versionId, label)}
                  >
                    Verify
                  </Btn>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
