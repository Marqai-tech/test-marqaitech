'use client';
import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import type { ReactNode, ChangeEvent } from 'react';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Select, Textarea,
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

interface SectionVerificationResponse {
  employee: EmployeeSummary | null;
  sections: SectionRow[];
  history: LifecycleHistoryRow[];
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

/** Sentinel used when the joiner list has no rows yet. */
const EMPTY_JOINER: Joiner = {
  id: '', employeeId: '', name: '', stage: 'filling',
};

/**
 * Recursively render the JSON payload stored in EmployeeProfileSection.data.
 * Handles objects (as a definition list), arrays (as a list of cards), and
 * primitive values.  This is intentionally generic so any section shape works.
 */
function renderSectionData(data: unknown, depth = 0): ReactNode {
  if (data == null || data === '') return <span className="muted xs">—</span>;
  // BUG_427 — booleans read as Yes/No instead of raw true/false.
  if (typeof data === 'boolean') return <span>{data ? 'Yes' : 'No'}</span>;
  if (typeof data !== 'object') return <span>{String(data)}</span>;

  if (Array.isArray(data)) {
    if (data.length === 0) return <span className="muted xs">Empty list</span>;
    return (
      <div className="stack g8">
        {data.map((item, i) => (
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
            {renderSectionData(item, depth + 1)}
          </div>
        ))}
      </div>
    );
  }

  const entries = Object.entries(data as Record<string, unknown>);
  if (entries.length === 0) return <span className="muted xs">No fields</span>;

  return (
    <dl className="ob-dl" style={{ margin: 0 }}>
      {entries.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt>{prettyKey(k)}</dt>
          <dd>{renderSectionData(v, depth + 1)}</dd>
        </div>
      ))}
    </dl>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────

export default function OnboardingTrackerPage() {
  const router = useRouter();
  const [joiners, setJoiners] = useState<Joiner[]>([]);
  const [loading, setLoading] = useState(true);
  const [bucket, setBucket] = useState<string>('All');
  const [filter, setFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // BUG_416 — selecting an employee opens their Profile Sections in a
  // slide-over drawer with an explicit "Back to list" action (QA: the inline
  // panel below the list made HR scroll and gave no cue that it opened).
  const [drawerOpen, setDrawerOpen] = useState(false);
  const openDetail = (id: string) => {
    setSel(id);
    setDrawerOpen(true);
  };

  // Fetch joiners whenever refreshKey changes
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(apiUrl('/api/employees/onboarding-tracker?limit=100'), { headers: getAuthHeaders() })
      .then((r) => r.json().catch(() => ({})))
      .then((json: { joiners?: Joiner[] }) => {
        if (cancelled) return;
        const list = json.joiners || [];
        setJoiners(list);
        setSel((prev) => prev || (list.length > 0 ? list[0].id : null));
      })
      .catch(() => { /* leave empty */ })
      .finally(() => { if (!cancelled) setLoading(false); });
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
                          <span
                            className="ot-hrflag"
                            // BUG_062: internal flag wording ("HR flag 0/1") removed from the
                            // UI — show the business meaning instead. The flag itself still
                            // drives ESS access and is visible via the tooltip.
                            title={j.hrApproved ? 'HR approved — ESS access enabled' : 'Awaiting HR approval — ESS access not enabled yet'}
                            style={{
                              display: 'inline-flex', alignItems: 'center', gap: 4,
                              fontSize: 10, fontWeight: 600, padding: '1px 7px', borderRadius: 999,
                              background: j.hrApproved ? '#dcfce7' : '#f1f5f3',
                              color: j.hrApproved ? '#15803d' : '#64748b',
                            }}
                          >
                            {j.hrApproved ? 'Activated' : 'Not Activated'}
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
            <div className="ot-drawer-bg" onClick={() => setDrawerOpen(false)} />
            <aside className="ot-drawer" role="dialog" aria-modal="true">
              <div className="ot-drawer-h">
                <div>
                  <b>{D.name}</b>
                  <div className="muted xs mono">{D.employeeId} · {D.desig || D.dept || 'Profile Sections'}</div>
                </div>
                <Btn icon="left" onClick={() => setDrawerOpen(false)}>Back to list</Btn>
              </div>
              <div className="ot-drawer-b">
                <OnboardDetail
                  key={D.id + '-' + refreshKey}
                  joiner={D}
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
  onRefresh: () => void;
  go: (p: string) => void;
}

function OnboardDetail({ joiner, onRefresh, go }: OnboardDetailProps) {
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

  // Document versions modal
  const [docsModal, setDocsModal] = useState(false);
  const [docsData, setDocsData] = useState<DocumentVersionsResponse | null>(null);
  const [docsLoading, setDocsLoading] = useState(false);

  // Track which sections are expanded to show submitted data
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});

  // ─── Data fetching ────────────────────────────────────────────────────

  useEffect(() => {
    let cancelled = false;
    setLoadingDetail(true);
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

  const fetchDocs = () => {
    setDocsLoading(true);
    fetch(apiUrl(`/api/employees/${joiner.id}/document-versions`), { headers: getAuthHeaders() })
      .then((r) => r.json().catch(() => ({})))
      .then((json: DocumentVersionsResponse) => setDocsData(json))
      .catch(() => { /* leave empty */ })
      .finally(() => setDocsLoading(false));
  };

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
      ...fromApi.filter((s: any) => !known.has(s.sectionKey)) as SectionRow[],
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

  // BUG_420 — dismissible action result banner
  const [actionBanner, setActionBanner] = useState<{
    msg: string;
    tone: 'green' | 'red';
  } | null>(null);

  // Action availability
  const canVerifyAll = sections.some(
    (s) => s.status !== 'verified' && s.status !== 'not_started',
  );
  const canReturnAll = sections.some((s) => s.status !== 'not_started');
  // BUG_415 — anchor verify_all on the first section that actually needs HR
  // action (it used to anchor on sections[0] which is often not_started and
  // has no DB row, so the API threw "Profile section overview not found").
  const SUBMITTABLE = ['submitted', 'under_review', 'needs_correction', 'resubmitted'];
  const verifyAllAnchor =
    sections.find((s) => SUBMITTABLE.includes(s.status)) || sections[0];
  // BUG_422 — activation must wait until every required employee section is
  // verified (optional overseas may stay untouched).
  const pendingForActivation = sections.filter(
    (s) => !OPTIONAL_SECTIONS.has(s.sectionKey) && s.status !== 'verified',
  );
  const canActivate = pendingForActivation.length === 0;
  const activationTooltip = canActivate
    ? 'All sections verified — safe to activate'
    : `Waiting for: ${pendingForActivation.map((s) => s.sectionName).join(', ')}`;
  const canResendInvitation = ['pending_joining', 'invitation_sent'].includes(
    lifecycleStatus,
  );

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
        toast(`Failed: ${data.error || res.statusText}`, 'red');
        setActionBanner({ msg: data.error || 'Action failed — nothing was changed', tone: 'red' });
        return;
      }
      // BUG_420 — persistent summary banner at the top of the card (the old
      // toast vanished before HR noticed, especially after Needs Correction).
      const row = sections.find((s) => s.sectionKey === sectionKey);
      const label = row?.sectionName || sectionKey;
      const verb =
        action === 'needs_correction' ? 'sent back for correction'
        : action === 'send_back' ? 'sent back to employee'
        : action === 'verify_all'
          ? 'All submitted sections verified'
          : action === 'return_all'
            ? 'Entire profile returned to employee'
            : action === 'verify' ? 'verified' : action.replace(/_/g, ' ');
      const msg = action === 'verify_all' || action === 'return_all'
        ? `${verb}. ${verifiedCount}/${sections.length} sections verified.`
        : `${label} ${verb} — ${verifiedCount}/${sections.length} sections verified.`;
      setActionBanner({ msg, tone: 'green' });
      onRefresh();
      // Trigger detail refetch by toggling a local state — we use a key prop on
      // the component to force remount, but to refresh without losing scroll,
      // we re-fetch directly here.
      setDetail(null);
      setActivation(null);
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
      setDetail(null);
      setActivation(null);
    } catch {
      toast('Network error', 'red');
    } finally {
      setActionLoading(false);
    }
  };

  /** PATCH /api/employees/onboarding-tracker — direct HR approval (flag 0 → 1).
   *  Activates the joiner: lifecycleStatus → 'active', hrApproved → true and
   *  ESS access is enabled immediately (used when HR approves from here). */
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
        toast(`Failed: ${data.error || res.statusText}`, 'red');
        return;
      }
      toast('Profile approved by HR — employee activated, ESS access enabled', 'green');
      onRefresh();
      setDetail(null);
      setActivation(null);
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
      setDetail(null);
      setActivation(null);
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

  const toggleSection = (key: string) =>
    setExpandedSections((m) => ({ ...m, [key]: !m[key] }));

  // Refetch detail when detail/activation are cleared (post-action)
  useEffect(() => {
    if (detail !== null || activation !== null) return;
    let cancelled = false;
    setLoadingDetail(true);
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
  }, [joiner.id, detail, activation]);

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
                  Active
                </Btn>
              </span>
            )}
            <Btn
              small
              icon="file"
              onClick={() => {
                setDocsModal(true);
                fetchDocs();
              }}
            >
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
            {actionBanner && (
              <div
                className="info-b"
                style={{
                  marginBottom: 4,
                  borderColor: actionBanner.tone === 'green' ? '#bbf7d0' : '#fecaca',
                  background: actionBanner.tone === 'green' ? '#f0fdf4' : '#fef2f2',
                }}
              >
                <Icon name={actionBanner.tone === 'green' ? 'check' : 'x'} size={15} />
                <div style={{ flex: 1 }}>{actionBanner.msg}</div>
                <Btn small onClick={() => setActionBanner(null)}>Dismiss</Btn>
              </div>
            )}
            {sections.map((s) => {
              const status = s.status;
              const expanded = !!expandedSections[s.sectionKey];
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
                  className="ot-seccard"
                  data-status={status}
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
                      {renderSectionData(s.data)}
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
              The approval chain will be created automatically once all 13 profile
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
          hint="Mandatory — applies to all 13 sections (§7.3)"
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

      {/* Document Versions */}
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
          <span><Status s="active" /> current file in use</span>
          <span><Status s="superseded" /> replaced by a newer upload (kept for audit)</span>
          <span><Status s="needs_correction" /> rejected by HR — re-upload needed</span>
        </div>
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
                        <Status s={d.status || 'active'} />
                      </div>
                    </div>
                    {(d.fileUrl || d.hasFile) && (
                      <a
                        href={d.fileUrl || apiUrl(`/api/employees/${joiner.id}/documents/${d.id}/file`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-sm"
                      >
                        <Icon name="eye" size={13} />
                        View Current
                      </a>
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
                            <td><Status s={v.status} /></td>
                            <td className="xs">{v.remarks || '—'}</td>
                            <td>
                              {(v.fileUrl || v.hasFile) && (
                                <a
                                  href={v.fileUrl || apiUrl(`/api/employees/${joiner.id}/documents/${d.id}/file?version=${v.id}`)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn btn-sm"
                                >
                                  View
                                </a>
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
        }
      `}</style>
    </div>
  );
}
