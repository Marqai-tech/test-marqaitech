'use client';
import { useState, useEffect, useMemo, useCallback, type ChangeEvent, type SyntheticEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, SearchBox, toast,
  getAuthHeaders, apiUrl, useCompanyOptions, useEmployeeMasters,
} from '@/components/emp-ui';
import './emp-styles.css';
import { useEmpAccess } from './_empui/use-emp-access';
import PresenceDot from '@/components/presence/PresenceDot';
// HRMS_BUG_556 — one shared lifecycle → colour map (portal / ESS / tracker / list).
import { LIFECYCLE_STATUS_TONES } from '@/lib/status-tones';

/* ────────────────────────────────────────────────────────────────────────────
 * Task 9 — §14 HR Admin Employee Management page
 *
 * 8 lifecycle tabs + per-record expandable detail panel that lazy-loads:
 *   • Onboarding Progress (8 employee-section bar — BUG_474: aligned with the
 *     Onboarding Tracker; Health / Statutory and HR-owned sections are gone)
 *   • Section Verification Status (8 sections + last action + verifier)
 *   • Document Verification Status (versions per document)
 *   • Correction History (needs_correction / send_back / resubmit)
 *   • Approval History (activation approval chain + lifecycle history)
 *   • Invitation Status (sent / accepted / expired / revoked)
 *   • Current Lifecycle Status (prominent badge)
 *
 * /api/employees returns lifecycleStatus on each row; when it is missing
 * (legacy rows) we DERIVE a display lifecycle status client-side from
 * `status` / `employeeStatus` / `userId`. The expansion panel then pulls the
 * authoritative value from /api/employees/lifecycle.
 * ──────────────────────────────────────────────────────────────────────────── */

// §5.2 — the 8 employee-filled onboarding sections. Mirrors EMPLOYEE_SECTIONS in
// the Onboarding Tracker so "Onboarding Progress" denominators match it
// (BUG_474 — the old list carried 13 keys incl. Health / Statutory, which were
// removed from onboarding, and HR-owned sections the employee never fills).
const PROFILE_SECTIONS: { key: string; name: string }[] = [
  { key: 'personal', name: 'Personal Details' },
  { key: 'address', name: 'Address' },
  { key: 'bank', name: 'Bank Details' },
  { key: 'emergency', name: 'Emergency Contact' },
  { key: 'family', name: 'Family & Dependents' },
  { key: 'overseas', name: 'Overseas' },
  { key: 'experience', name: 'Experience & Education' },
  { key: 'documents', name: 'Documents' },
];

const LIFECYCLE_LABELS: Record<string, string> = {
  draft: 'Draft',
  pending_joining: 'Pending Joining',
  invitation_sent: 'Invitation Sent',
  // BUG_483 — credentialsStatus value (never a lifecycle stage): the invite
  // email did NOT deliver, so the record must not read "Invitation Sent".
  invite_failed: 'Invite failed',
  profile_in_progress: 'Profile In Progress',
  submitted_for_verification: 'Submitted for Verification',
  verification_in_progress: 'Verification In Progress',
  needs_correction: 'Needs Correction',
  resubmitted: 'Resubmitted',
  pending_approval: 'Pending Approval',
  active: 'Active',
  exited: 'Exited',
};

// HRMS_BUG_556 — derived from the shared map so a status never reads green
// here and amber on the tracker / portal (submitted = green, awaiting
// verification or approval = amber, needs correction = red).
const LIFECYCLE_TONES: Record<string, 'gray' | 'green' | 'amber' | 'red' | 'blue' | 'purple'> = { ...LIFECYCLE_STATUS_TONES };

// §14 — the 8 tabs and the lifecycleStatus values each tab surfaces.
type TabDef = { key: string; label: string; statuses: string[] | null };
const TAB_DEFS: TabDef[] = [
  { key: 'all', label: 'All Employees', statuses: null },
  { key: 'pending_joining', label: 'Pending Joining', statuses: ['pending_joining'] },
  { key: 'invitation_sent', label: 'Invitations Sent', statuses: ['invitation_sent'] },
  { key: 'profile_in_progress', label: 'Profile In Progress', statuses: ['profile_in_progress'] },
  {
    key: 'submitted',
    label: 'Submitted for Verification',
    statuses: ['submitted_for_verification', 'verification_in_progress'],
  },
  { key: 'needs_correction', label: 'Needs Correction', statuses: ['needs_correction', 'resubmitted'] },
  { key: 'pending_approval', label: 'Pending Approval', statuses: ['pending_approval'] },
  { key: 'active', label: 'Active Employees', statuses: ['active'] },
];

// BUG_454 — Employment Type labels come from the Company employee-types master
// (useEmployeeMasters('employment_type')) where possible; this static map is the
// fallback for enums the master does not list. 'Probation' is a STATUS
// (employeeStatus), never an employment type, so it is not offered as a type.
const EMPLOYEE_TYPES: { value: string; label: string }[] = [
  { value: 'full_time', label: 'Full-time' },
  { value: 'part_time', label: 'Part-time' },
  { value: 'contract', label: 'Contract' },
  { value: 'temporary', label: 'Temporary' },
  { value: 'consultant', label: 'Consultant' },
  { value: 'intern', label: 'Intern' },
  { value: 'trainee', label: 'Trainee' },
  // values Add Employee stores (Permanent / Casual / Apprentice) normalize to
  // the same display labels instead of raw text.
  { value: 'permanent', label: 'Permanent' },
  { value: 'casual', label: 'Casual' },
  { value: 'apprentice', label: 'Apprentice' },
];

const EMPLOYEE_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  EMPLOYEE_TYPES.map((t) => [t.value, t.label]),
);

// BUG_454 — master label ('Full-time') → Employee.employeeType enum, the same
// inversion the HR detail editor uses; unknown master rows fall back to the raw value.
const EMPLOYEE_TYPE_ENUM_BY_LABEL: Record<string, string> = {
  'full-time': 'full_time', permanent: 'permanent', contract: 'contract', contractor: 'contract',
  casual: 'casual', apprentice: 'apprentice', intern: 'intern', trainee: 'trainee',
  'part-time': 'part_time', consultant: 'consultant',
};

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'on_leave', label: 'On Leave' },
  // HRMS_BUG_300 — 'Probation' is not a status peer of Active / Inactive (it is tracked by the
  // Probation module), so it is no longer offered in the Directory status filter; the
  // ?status=probation API value is untouched for other callers.
  { value: 'notice', label: 'Notice Period' },
  { value: 'terminated', label: 'Terminated' },
  { value: 'resigned', label: 'Resigned' },
  { value: 'inactive', label: 'Inactive' },
];

/** HRMS_BUG_580 — "Inactive" means not currently employed: the same set the API uses for ?status=inactive. */
const INACTIVE_STATUSES = ['inactive', 'terminated', 'resigned'];
/** HRMS_BUG_580 — a separated employee reads by the separation the server recorded once it is effective. */
const SEPARATION_LABELS: Record<string, string> = { terminated: 'Terminated', resigned: 'Resigned', inactive: 'Inactive' };

function separationLabel(statusRaw: string): string | null {
  return SEPARATION_LABELS[statusRaw] || null;
}

// ─── row shapes (loose — /api/employees returns ~40 HR fields read by name) ──

/** One employee row from /api/employees before display fields are derived. */
type EmpRow = Record<string, unknown> & { id: string };

/** Display fields derived once per fetch (prefixed with `_`). */
interface RowMeta {
  _name: string;
  _empId: string;
  _dept: string;
  _desig: string;
  _branch: string;
  _mgr: string;
  _type: string;
  _doj: string;
  _lifecycle: string;
  _typeRaw: string;
  _statusRaw: string;
  _email: string;
  // BUG_452 — extra HR-entered columns for the column selector
  // BUG_515 — the Company / Legal Entity column was removed: the tenant-wide
  // list always renders every tenant employee regardless of company mappings.
  _grade: string;
  _statusLabel: string;
  _phone: string;
  _workMode: string;
  _gender: string;
  _costCenter: string;
  _shift: string;
  _sourceOfHire: string;
  _experience: string;
  _languages: string;
  // BUG_452 — remaining "Set by HR" fields (Salutation / Sub Type / Skill)
  _salutation: string;
  _subType: string;
  _skill: string;
  // BUG_454 — an Active row missing the mandatory Branch / Reporting Manager
  _missingMandatory: string | null;
}

type ListRow = EmpRow & RowMeta;

// BUG_452 — column selector: every HR-entered field the list API returns can
// be shown as a list column (Grade, Salutation, Sub Type, Skill, Work Email,
// Status, Phone, Work Mode, Gender, Cost Center, Shift, Source of Hire,
// Experience, Languages). DOJ / Branch / Reporting Manager / Employment Type
// are already fixed columns of the table. The selection persists in localStorage
// so HR keeps their view between visits. (Company / Legal Entity is removed per BUG_515.)
type ExtraCol = { key: string; label: string; get: (r: ListRow) => string };
const EXTRA_LIST_COLS: ExtraCol[] = [
  { key: 'grade', label: 'Grade', get: (r) => r._grade },
  { key: 'salutation', label: 'Salutation', get: (r) => r._salutation },
  { key: 'subType', label: 'Employee Sub Type', get: (r) => r._subType },
  { key: 'skill', label: 'Skill', get: (r) => r._skill },
  { key: 'workEmail', label: 'Work Email', get: (r) => r._email || '—' },
  { key: 'status', label: 'Status (activation)', get: (r) => r._statusLabel },
  { key: 'phone', label: 'Mobile / Phone', get: (r) => r._phone },
  { key: 'workMode', label: 'Work Mode', get: (r) => r._workMode },
  { key: 'gender', label: 'Gender', get: (r) => r._gender },
  { key: 'costCenter', label: 'Cost Center', get: (r) => r._costCenter },
  { key: 'shift', label: 'Shift', get: (r) => r._shift },
  { key: 'sourceOfHire', label: 'Source of Hire', get: (r) => r._sourceOfHire },
  { key: 'experience', label: 'Experience (yrs)', get: (r) => r._experience },
  { key: 'languages', label: 'Languages Known', get: (r) => r._languages },
];

// ─── helpers ────────────────────────────────────────────────────────────────

const str = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (v == null) return '';
  return typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
};

const titleCase = (s: string): string => (s ? s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : s);

/** Nested object field read: `pick(e, 'department', 'name')`. */
const pick = (e: Record<string, unknown>, key: string, prop: string): unknown => {
  const v = e[key];
  return v && typeof v === 'object' ? (v as Record<string, unknown>)[prop] : undefined;
};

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
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function fmtName(e: EmpRow): string {
  const middle = str(e.middleName);
  return (
    str(e.name) ||
    `${str(e.firstName)} ${middle ? middle + ' ' : ''}${str(e.lastName)}`.trim() ||
    '—'
  );
}

function fmtEmpId(e: EmpRow): string {
  return str(e.employeeId) || str(e.employeeCode) || e.id || '';
}

function fmtDept(e: EmpRow): string {
  return str(pick(e, 'department', 'name')) || str(e.department) || '—';
}
function fmtDesig(e: EmpRow): string {
  return str(pick(e, 'designation', 'title')) || str(pick(e, 'designation', 'name')) || str(e.designation) || '—';
}
function fmtBranch(e: EmpRow): string {
  return str(pick(e, 'branch', 'name')) || str(e.branch) || str(e.location) || '—';
}
function fmtManager(e: EmpRow): string {
  const m = e.reportingManager;
  if (!m || typeof m !== 'object') return '—';
  const mgr = m as Record<string, unknown>;
  return `${str(mgr.firstName)} ${str(mgr.lastName)}`.trim() || str(mgr.name) || '—';
}

/** BUG_454 — label for a stored employeeType enum: the Company employee-types master label first, then the static map, then pretty text. */
function typeLabel(raw: string, masterLabelByEnum: Record<string, string>): string {
  return masterLabelByEnum[raw] || EMPLOYEE_TYPE_LABELS[raw] || (raw ? titleCase(raw) : '—');
}

/**
 * Derive a display lifecycle status from the fields /api/employees actually
 * returns (lifecycleStatus first; legacy rows fall back to the status columns).
 */
function deriveLifecycle(e: EmpRow): string {
  const lc = str(e.lifecycleStatus);
  if (lc) return lc;
  const status = str(e.status).toLowerCase();
  const empStatus = str(e.employeeStatus).toLowerCase();
  if (['terminated', 'resigned', 'inactive', 'separated', 'exit'].includes(status) || empStatus === 'separated') {
    return 'exited';
  }
  if (['active', 'on_leave'].includes(status) || status === 'probation' || status === 'notice') {
    return 'active';
  }
  // Some legacy rows carry a lifecycle key in `status` (pending_joining,
  // invitation_sent…) — honour it before guessing (BUG_474).
  if (LIFECYCLE_LABELS[status]) return status;
  // No login → onboarding has not started (HR record exists, ESS account not yet created).
  if (!e.userId && !e.user) {
    return 'pending_joining';
  }
  if (!status) {
    return 'profile_in_progress';
  }
  return 'active';
}

/**
 * BUG_474 — the "Status" column follows the LIFECYCLE, never the legacy
 * `status` column (it defaults to 'active' at creation, so every new joiner
 * read "Active" before any approval). Only lifecycle = active prints "Active";
 * pre-activation stages read "Not Activated".
 */
function activationStatusLabel(lifecycle: string): string {
  if (lifecycle === 'active') return 'Active';
  if (lifecycle === 'exited') return 'Exited';
  return 'Not Activated';
}

function lifecycleBadge(lc: string, statusRaw?: string) {
  // HRMS_BUG_580 — Terminated / Resigned / Inactive once the separation is effective, else the lifecycle stage
  const label = (statusRaw && SEPARATION_LABELS[statusRaw]) || LIFECYCLE_LABELS[lc] || lc || 'Unknown';
  const tone = LIFECYCLE_TONES[lc] || 'gray';
  return <Badge tone={tone}>{label}</Badge>;
}

function sectionStatusTone(s: string): 'gray' | 'green' | 'amber' | 'red' | 'blue' {
  switch (s) {
    case 'verified':
      return 'green';
    case 'needs_correction':
      return 'red';
    case 'resubmitted':
      return 'amber';
    case 'submitted':
    case 'under_review':
    case 'in_progress':
      return 'blue';
    default:
      return 'gray';
  }
}

function sectionStatusLabel(s: string): string {
  const map: Record<string, string> = {
    not_started: 'Not Started',
    in_progress: 'In Progress',
    submitted: 'Submitted',
    under_review: 'Under Review',
    verified: 'Verified',
    needs_correction: 'Needs Correction',
    resubmitted: 'Resubmitted',
  };
  return map[s] || (s ? titleCase(s) : 'Not Started');
}

function safeJson<T>(p: Promise<Response>): Promise<T> {
  return p.then((r) => (r.ok ? r.json() : r.json().catch(() => ({})))).catch(() => ({} as T));
}

// ─── expanded-detail API shapes ──────────────────────────────────────────────

type SectionApiRow = {
  sectionKey: string;
  status?: string;
  lastActionAt?: string;
  updatedAt?: string;
  createdAt?: string;
  lastActionByName?: string;
  verifierName?: string;
};
/** EmployeeSectionVerification history row (correction trail). */
type VerificationHistoryRow = {
  id: string;
  sectionKey?: string;
  action?: string;
  createdAt: string;
  actorName?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  remarks?: string | null;
};
/** EmployeeLifecycleHistory row (lifecycle transitions). */
type LifecycleHistoryApiRow = {
  id: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  reason?: string | null;
  remarks?: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
  createdAt: string;
};
type ActivationApiRow = {
  id: string;
  tier: number;
  approverType?: string;
  approverName?: string | null;
  status: string;
  actedAt?: string | null;
  comments?: string | null;
};
type DocVersionApiRow = { id: string; versionNumber?: number; status?: string; createdAt?: string };
type DocApiRow = {
  id: string;
  name?: string;
  type?: string;
  category?: string;
  status?: string;
  uploadedAt?: string;
  currentVersion?: DocVersionApiRow | null;
  versions?: DocVersionApiRow[];
};
type InvitationApiRow = {
  id: string;
  status: string;
  sentAt?: string;
  createdAt?: string;
  expiresAt?: string;
  acceptedAt?: string;
  deliveryStatus?: string;
  sentByName?: string;
};

type ApiError = { error?: string };

type ExpandedData = {
  lifecycle?: { currentStatus?: string; currentStatusLabel?: string; employee?: { lifecycleStatus?: string }; history?: LifecycleHistoryApiRow[] };
  sections?: { sections?: SectionApiRow[]; history?: VerificationHistoryRow[] };
  activation?: { approvals?: ActivationApiRow[]; lifecycleHistory?: LifecycleHistoryApiRow[]; allApproved?: boolean; anyRejected?: boolean; currentTierPending?: number | null };
  invitations?: { invitations?: InvitationApiRow[] };
  documents?: { documents?: DocApiRow[] };
  editLog?: { entries?: unknown[] };
  errors: Partial<Record<'lifecycle' | 'sections' | 'activation' | 'invitations' | 'documents' | 'editLog', string>>;
};

// ─── main page ──────────────────────────────────────────────────────────────
export default function EmployeeListPage() {
  const router = useRouter();
  const { departments, branches, designations } = useCompanyOptions();
  // Access & Permissions matrix (Employee Configuration → Access & Permissions)
  const empAccess = useEmpAccess();
  const canProfileCreate = empAccess.can('Employee Profile', 'Create');
  const canProfileExport = empAccess.can('Employee Profile', 'Export');
  const canBulkOps = empAccess.can('Bulk Operations', 'Create');

  const [raw, setRaw] = useState<EmpRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [desigFilter, setDesigFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  // BUG_452 — filters for the remaining HR-entered list fields
  const [gradeFilter, setGradeFilter] = useState('');
  const [subTypeFilter, setSubTypeFilter] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // BUG_454 — employment-type labels follow the Company employee-types master
  const { names: employmentTypeNames } = useEmployeeMasters('employment_type');
  const masterLabelByEnum = useMemo(() => {
    const m: Record<string, string> = {};
    for (const n of employmentTypeNames) {
      const e = EMPLOYEE_TYPE_ENUM_BY_LABEL[String(n).trim().toLowerCase()];
      if (e && !m[e]) m[e] = n;
    }
    return m;
  }, [employmentTypeNames]);

  // Fetch the FULL list by paging through the API. The endpoint caps each
  // response at 100 rows even when a bigger `limit` is requested (a silent
  // cap that made every employee past row 100 disappear from this page —
  // the "new joiner approved but missing from the employee list" bug).
  // We page until pagination.total is collected (hard cap 20 pages = 2000).
  useEffect(() => {
    let cancelled = false;
    const PAGE = 100;
    const MAX_PAGES = 20;
    (async () => {
      const collected: EmpRow[] = [];
      let total = Infinity;
      for (let p = 1; p <= MAX_PAGES; p++) {
        try {
          const r = await fetch(apiUrl(`/api/employees?limit=${PAGE}&page=${p}`), { headers: getAuthHeaders() });
          const d = (await r.json().catch(() => ({}))) as {
            employees?: EmpRow[]; data?: EmpRow[]; items?: EmpRow[]; pagination?: { total?: number };
          };
          const list = d.employees || d.data || d.items || [];
          const rows = Array.isArray(list) ? list : [];
          collected.push(...rows);
          total = Number(d?.pagination?.total ?? collected.length);
          if (rows.length < PAGE || collected.length >= total) break;
        } catch {
          break;
        }
      }
      if (cancelled) return;
      setRaw(collected);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Normalise + derive lifecycle status once per fetch.
  const rows = useMemo<ListRow[]>(
    () =>
      raw.map((e) => {
        const lifecycle = deriveLifecycle(e);
        const branch = fmtBranch(e);
        const manager = fmtManager(e);
        const statusRaw = str(e.status).toLowerCase();
        return {
          ...e,
          _name: fmtName(e),
          _empId: fmtEmpId(e),
          _dept: fmtDept(e),
          _desig: fmtDesig(e),
          _branch: branch,
          _mgr: manager,
          // BUG_454 — master-driven label for the stored employeeType enum
          _type: typeLabel(str(e.employeeType) || str(e.type), masterLabelByEnum),
          _doj: fmtDate(e.dateOfJoining || e.doj || e.joiningDate),
          _lifecycle: lifecycle,
          _typeRaw: str(e.employeeType) || str(e.type),
          _statusRaw: statusRaw,
          _email: str(e.email) || str(e.officialEmail),
          // BUG_452 — extra HR-entered columns for the column selector
          // BUG_515 — company column removed (tenant-wide list)
          _grade: str(e.grade) || '—',
          // BUG_474 — lifecycle-derived, see activationStatusLabel().
          // HRMS_BUG_580 — a separated employee (status set once the separation is effective) reads Terminated / Resigned / Inactive
          _statusLabel: separationLabel(statusRaw) || activationStatusLabel(lifecycle),
          _phone: str(e.phone) || str(e.alternatePhone) || '—',
          _workMode: titleCase(str(e.workMode)) || '—',
          _gender: str(e.gender) || '—',
          _costCenter: str(e.costCenter) || '—',
          _shift: str(e.shift) || '—',
          _sourceOfHire: titleCase(str(e.sourceOfHire)) || '—',
          _experience: typeof e.experienceYears === 'number' ? String(e.experienceYears) : '—',
          _languages: str(e.languagesKnown) || '—',
          _salutation: str(e.salutation) || '—',
          _subType: str(e.employeeSubType) || str(e.subType) || '—',
          _skill: str(e.skill) || '—',
          // BUG_454 — an Active employee must have the mandatory Branch / Work
          // Location and Reporting Manager (same rule the activation guard applies)
          _missingMandatory: lifecycle === 'active'
            ? ([branch === '—' ? 'Branch / Work Location' : null, manager === '—' ? 'Reporting Manager' : null].filter(Boolean) as string[]).join(' and ') || null
            : null,
        };
      }),
    [raw, masterLabelByEnum],
  );

  // Per-tab counts drive the tab pill numbers.
  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const t of TAB_DEFS) {
      out[t.key] = t.statuses
        ? rows.filter((r) => t.statuses!.includes(r._lifecycle)).length
        : rows.length;
    }
    return out;
  }, [rows]);

  // Derive filter dropdown options from the list itself (sufficient for now
  // per the task spec — /api/departments etc. are also loaded by
  // useCompanyOptions and could be swapped in if needed).
  const deptOptions = useMemo(() => {
    const s = new Set<string>();
    rows.forEach((r) => { if (r._dept && r._dept !== '—') s.add(r._dept); });
    return Array.from(s).sort();
  }, [rows]);
  const desigOptions = useMemo(() => {
    const s = new Set<string>();
    rows.forEach((r) => { if (r._desig && r._desig !== '—') s.add(r._desig); });
    return Array.from(s).sort();
  }, [rows]);
  const branchOptions = useMemo(() => {
    const s = new Set<string>();
    rows.forEach((r) => { if (r._branch && r._branch !== '—') s.add(r._branch); });
    return Array.from(s).sort();
  }, [rows]);
  const typeOptions = useMemo(() => {
    // BUG_454 — the filter offers the Company employee-types master values (as
    // employeeType enums); rows carrying a legacy value outside the master stay
    // selectable too.
    const master = employmentTypeNames
      .map((n) => EMPLOYEE_TYPE_ENUM_BY_LABEL[String(n).trim().toLowerCase()] || n)
      .filter(Boolean);
    const fromRows = new Set<string>();
    rows.forEach((r) => { if (r._typeRaw) fromRows.add(r._typeRaw); });
    return Array.from(new Set([...master, ...Array.from(fromRows).sort()]));
  }, [rows, employmentTypeNames]);
  // BUG_452 — Grade / Sub Type filters over the values present in the list
  const gradeOptions = useMemo(() => {
    const s = new Set<string>();
    rows.forEach((r) => { if (r._grade !== '—') s.add(r._grade); });
    return Array.from(s).sort();
  }, [rows]);
  const subTypeOptions = useMemo(() => {
    const s = new Set<string>();
    rows.forEach((r) => { if (r._subType !== '—') s.add(r._subType); });
    return Array.from(s).sort();
  }, [rows]);

  // BUG_452 — column selector (EXTRA_LIST_COLS above). Persisted in localStorage
  // so HR keeps their view between visits.
  const [extraCols, setExtraCols] = useState<string[]>(() => {
    // BUG_515 — the company column is gone; persisted selections that still
    // name it are ignored by the filter below (no 'company' key exists).
    try { return JSON.parse(localStorage.getItem('emp_list_cols') || '[]'); } catch { return []; }
  });
  useEffect(() => { try { localStorage.setItem('emp_list_cols', JSON.stringify(extraCols)); } catch { /* ignore */ } }, [extraCols]);
  const toggleCol = (k: string) => setExtraCols((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]));
  const visibleCols = useMemo<ExtraCol[]>(
    () => EXTRA_LIST_COLS.filter((c) => extraCols.includes(c.key)),
    [extraCols],
  );

  // Combined filter: tab → filters → search.
  const filtered = useMemo(() => {
    const tabDef = TAB_DEFS.find((t) => t.key === tab);
    let r: ListRow[] = rows;
    if (tabDef && tabDef.statuses) {
      r = r.filter((e) => tabDef.statuses!.includes(e._lifecycle));
    }
    if (deptFilter) r = r.filter((e) => e._dept === deptFilter);
    if (desigFilter) r = r.filter((e) => e._desig === desigFilter);
    if (branchFilter) r = r.filter((e) => e._branch === branchFilter);
    if (typeFilter) r = r.filter((e) => e._typeRaw === typeFilter);
    // HRMS_BUG_580 — the Inactive filter covers every separated employee (terminated / resigned / inactive)
    if (statusFilter) r = r.filter((e) => (statusFilter === 'inactive' ? INACTIVE_STATUSES.includes(e._statusRaw) : e._statusRaw === statusFilter));
    if (gradeFilter) r = r.filter((e) => e._grade === gradeFilter);
    if (subTypeFilter) r = r.filter((e) => e._subType === subTypeFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      r = r.filter(
        (e) =>
          `${e._name} ${e._empId} ${e._email} ${e._desig} ${e._branch} ${e._grade} ${e._subType} ${e._skill}`.toLowerCase().includes(q),
      );
    }
    return r;
  }, [rows, tab, deptFilter, desigFilter, branchFilter, typeFilter, statusFilter, gradeFilter, subTypeFilter, search]);

  const toggleExpand = useCallback((id: string) => {
    setExpandedId((cur) => (cur === id ? null : id));
  }, []);

  const clearFilters = () => {
    setDeptFilter('');
    setDesigFilter('');
    setBranchFilter('');
    setTypeFilter('');
    setStatusFilter('');
    setGradeFilter('');
    setSubTypeFilter('');
  };
  const anyFilter = deptFilter || desigFilter || branchFilter || typeFilter || statusFilter || gradeFilter || subTypeFilter;
  // BUG_454 — Active rows missing the mandatory Branch / Reporting Manager
  const flaggedCount = useMemo(() => rows.filter((r) => r._lifecycle === 'active' && r._missingMandatory).length, [rows]);

  return (
    <div className="content-in">
      <PageHeader
        icon="users"
        title="Employee Management"
        sub="Onboard, verify and activate employees across every lifecycle stage (§14)"
        actions={
          <>
            {canProfileExport && (
              <Btn icon="download" onClick={() => toast('Export started', 'blue')}>
                Export
              </Btn>
            )}
            {canBulkOps && (
              <Btn icon="upload" onClick={() => router.push('/employees/bulk-import')}>
                Import
              </Btn>
            )}
            {canProfileCreate && (
              <Btn variant="primary" icon="userPlus" onClick={() => router.push('/employees/add')}>
                Add Employee
              </Btn>
            )}
          </>
        }
      />

      {/* §14 — 8 lifecycle tabs with live counts */}
      <div className="tabs" style={{ flexWrap: 'wrap', marginBottom: 14 }}>
        {TAB_DEFS.map((t) => (
          <button
            key={t.key}
            className={tab === t.key ? 'on' : ''}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            <span>{counts[t.key] ?? 0}</span>
          </button>
        ))}
      </div>

      {/* BUG_515 — company-context banner removed: the tenant-wide list always
          renders every tenant employee regardless of the company switcher. */}
      {/* BUG_454 — Active employees must have the mandatory Branch / Reporting Manager */}
      {flaggedCount > 0 && (
        <div className="info-b" style={{ marginBottom: 12 }}>
          <Icon name="alert" size={15} />
          <div>
            <b>{flaggedCount} active employee{flaggedCount !== 1 ? 's are' : ' is'} missing the mandatory Branch / Work Location or Reporting Manager</b>
            {' '}— marked with a warning in the list; open <b>Edit</b> on the record to set them (activation is blocked until they are set).
          </div>
        </div>
      )}

      <Card pad={false}>
        {/* Filters toolbar */}
        <div className="toolbar" style={{ flexWrap: 'wrap' }}>
          <SearchBox
            placeholder="Search by name, ID, email…"
            value={search}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setSearch(e.target.value)}
            w={240}
          />
          <FilterSelect
            label="Department"
            value={deptFilter}
            onChange={setDeptFilter}
            options={deptOptions.length ? deptOptions : departments}
          />
          <FilterSelect
            label="Designation"
            value={desigFilter}
            onChange={setDesigFilter}
            options={desigOptions.length ? desigOptions : designations}
          />
          <FilterSelect
            label="Branch / Plant"
            value={branchFilter}
            onChange={setBranchFilter}
            options={branchOptions.length ? branchOptions : branches}
          />
          {/* BUG_454 — "Employment Type" from the Company employee-types master; Probation is a status, not a type */}
          <FilterSelect
            label="Employment Type"
            value={typeFilter}
            onChange={setTypeFilter}
            options={typeOptions}
            labelMap={(v) => typeLabel(v, masterLabelByEnum)}
          />
          <FilterSelect
            label="Status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUS_OPTIONS.map((s) => s.value)}
            labelMap={(v) => STATUS_OPTIONS.find((s) => s.value === v)?.label || v}
          />
          {/* BUG_452 — Grade / Sub Type filters */}
          <FilterSelect label="Grade" value={gradeFilter} onChange={setGradeFilter} options={gradeOptions} />
          <FilterSelect label="Sub Type" value={subTypeFilter} onChange={setSubTypeFilter} options={subTypeOptions} />
          {anyFilter && (
            <Btn small variant="ghost" icon="x" onClick={clearFilters}>
              Clear
            </Btn>
          )}
          {/* BUG_452 — column selector (all HR-entered fields available) */}
          <details className="emp-colsel">
            <summary>
              <Icon name="sliders" size={13} /> Columns
            </summary>
            <div className="emp-colsel-pop">
              {EXTRA_LIST_COLS.map((c) => (
                <label key={c.key} className="chk" onClick={(ev: SyntheticEvent<HTMLElement>) => { ev.preventDefault(); toggleCol(c.key); }}>
                  <span className={`cbx ${extraCols.includes(c.key) ? 'on' : ''}`}>{extraCols.includes(c.key) && <Icon name="check" size={11} stroke={3} />}</span>
                  {c.label}
                </label>
              ))}
            </div>
          </details>
          <div className="f1" />
          <span className="muted xs" style={{ alignSelf: 'center' }}>
            Showing <b style={{ color: 'var(--tx)' }}>{filtered.length}</b> of {rows.length}
          </span>
        </div>

        {/* Table */}
        {loading ? (
          <div style={{ padding: 48, textAlign: 'center' }} className="muted">
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            Loading employees…
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 48, textAlign: 'center' }} className="muted">
            <Icon name="users" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No employees match this view.</div>
            <div className="muted xs">Try a different tab, clear filters, or add a new employee.</div>
          </div>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th style={{ width: 30 }} />
                  <th>Employee</th>
                  <th>Emp ID</th>
                  <th>Department</th>
                  <th>Designation</th>
                  <th>Branch</th>
                  <th>Reporting Manager</th>
                  {visibleCols.map((c) => (
                    <th key={c.key}>{c.label}</th>
                  ))}
                  <th>Employment Type</th>
                  <th>Joined</th>
                  <th>Lifecycle</th>
                  <th style={{ width: 110, textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => {
                  const open = expandedId === e.id;
                  return (
                    <RowPair
                      key={e.id}
                      e={e}
                      visibleCols={visibleCols}
                      open={open}
                      onToggle={() => toggleExpand(e.id)}
                      onView={() => router.push(`/employees/${e.id}`)}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="pager">
          <span className="muted xs">
            {filtered.length} record{filtered.length === 1 ? '' : 's'} · lifecycle view
          </span>
          <div className="row g6">
            <Btn small icon="left" />
            <Btn small variant="primary">
              1
            </Btn>
            <Btn small icon="right" />
          </div>
        </div>
      </Card>
    </div>
  );
}

// ─── Filter dropdown (small wrapper around the .sel/.inp pattern) ────────────
function FilterSelect({
  label,
  value,
  onChange,
  options,
  labelMap,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  labelMap?: (v: string) => string;
}) {
  return (
    <div className="sel">
      <select
        className="inp"
        value={value}
        onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}
        title={label}
      >
        <option value="">{label}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {labelMap ? labelMap(o) : o}
          </option>
        ))}
      </select>
      <Icon name="down" size={14} />
    </div>
  );
}

// ─── Row + expandable detail pair ────────────────────────────────────────────
function RowPair({
  e,
  visibleCols,
  open,
  onToggle,
  onView,
}: {
  e: ListRow;
  visibleCols: { key: string; get: (r: ListRow) => string }[];
  open: boolean;
  onToggle: () => void;
  onView: () => void;
}) {
  return (
    <>
      <tr className={`emp-row ${open ? 'sel' : ''}`} onClick={onToggle}>
        <td style={{ textAlign: 'center' }}>
          <span className="emp-chev">
            <Icon name="right" size={13} stroke={2.4} />
          </span>
        </td>
        <td>
          <div className="row g10">
            <PresenceDot employeeId={e.id}>
              <Avatar name={e._name} size={32} photo={str(e.avatar) || undefined} />
            </PresenceDot>
            <div style={{ minWidth: 0 }}>
              <div className="strong">
                {e._name}
                {/* BUG_454 — Active employee missing the mandatory Branch / Reporting Manager */}
                {e._missingMandatory && (
                  <span title={`Active employee missing ${e._missingMandatory} — set it from Edit Employee`} style={{ marginLeft: 6, color: '#d97706', cursor: 'help' }}>
                    <Icon name="alert" size={13} />
                  </span>
                )}
              </div>
              <div className="muted xs" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {e._email || '—'}
              </div>
            </div>
          </div>
        </td>
        <td className="mono xs">{e._empId || '—'}</td>
        <td>{e._dept}</td>
        <td>{e._desig}</td>
        <td>{e._branch}</td>
        <td>{e._mgr}</td>
        {visibleCols.map((c) => (
          <td key={c.key} className="xs">{c.get(e)}</td>
        ))}
        <td>
          <Badge tone="gray">{e._type}</Badge>
        </td>
        <td className="xs">{e._doj}</td>
        <td>{lifecycleBadge(e._lifecycle, e._statusRaw)}</td>
        <td style={{ textAlign: 'right' }}>
          <div className="row g6" style={{ justifyContent: 'flex-end' }} onClick={(ev) => ev.stopPropagation()}>
            <Btn small variant="ghost" icon="eye" onClick={onView}>
              View
            </Btn>
            <Btn small variant="ghost" icon="edit" onClick={onView}>
              Edit
            </Btn>
          </div>
        </td>
      </tr>
      {open && (
        <tr className="emp-exp">
          <td colSpan={11 + visibleCols.length}>
            <ExpandedDetails employee={e} />
          </td>
        </tr>
      )}
    </>
  );
}

// ─── Expanded details panel (lazy-loads all 6 endpoints on mount) ────────────
type SubTab =
  | 'progress'
  | 'sections'
  | 'documents'
  | 'corrections'
  | 'approvals'
  | 'invitations';

const SUB_TABS: { key: SubTab; label: string; icon: string }[] = [
  { key: 'progress', label: 'Onboarding Progress', icon: 'sliders' },
  { key: 'sections', label: 'Section Verification', icon: 'list' },
  { key: 'documents', label: 'Document Verification', icon: 'file' },
  { key: 'corrections', label: 'Correction History', icon: 'alert' },
  { key: 'approvals', label: 'Approval History', icon: 'shield' },
  { key: 'invitations', label: 'Invitation Status', icon: 'mail' },
];

// Module-level cache so re-opening the same row is instant. Keyed by employeeId.
const detailCache = new Map<string, ExpandedData>();

function ExpandedDetails({ employee }: { employee: ListRow }) {
  const [sub, setSub] = useState<SubTab>('progress');
  const [data, setData] = useState<ExpandedData>(() => detailCache.get(employee.id) || { errors: {} });
  const [loading, setLoading] = useState(!detailCache.has(employee.id));

  useEffect(() => {
    let cancelled = false;
    // Cache hit — initial state already reflects it, no fetch needed.
    if (detailCache.has(employee.id)) return;
    const headers = getAuthHeaders();
    const id = employee.id;
    Promise.all([
      safeJson<ExpandedData['lifecycle'] & ApiError>(fetch(apiUrl(`/api/employees/lifecycle?employeeId=${id}`), { headers })),
      safeJson<ExpandedData['sections'] & ApiError>(fetch(apiUrl(`/api/employees/section-verification?employeeId=${id}`), { headers })),
      safeJson<ExpandedData['activation'] & ApiError>(fetch(apiUrl(`/api/employees/activation/${id}`), { headers })),
      safeJson<ExpandedData['invitations'] & ApiError>(fetch(apiUrl(`/api/employees/invitations?employeeId=${id}`), { headers })),
      safeJson<ExpandedData['documents'] & ApiError>(fetch(apiUrl(`/api/employees/${id}/document-versions`), { headers })),
      safeJson<ExpandedData['editLog'] & ApiError>(fetch(apiUrl(`/api/employees/edit-log?employeeId=${id}&limit=50`), { headers })),
    ])
      .then(([lc, sv, ac, inv, docs, el]) => {
        if (cancelled) return;
        const next: ExpandedData = {
          lifecycle: lc && !lc.error ? lc : undefined,
          sections: sv && !sv.error ? sv : undefined,
          activation: ac && !ac.error ? ac : undefined,
          invitations: inv && !inv.error ? inv : undefined,
          documents: docs && !docs.error ? docs : undefined,
          editLog: el && !el.error ? el : undefined,
          errors: {
            lifecycle: lc?.error,
            sections: sv?.error,
            activation: ac?.error,
            invitations: inv?.error,
            documents: docs?.error,
            editLog: el?.error,
          },
        };
        detailCache.set(employee.id, next);
        setData(next);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [employee.id]);

  // Authoritative lifecycle status from /api/employees/lifecycle (falls back
  // to the client-derived value if the endpoint is unavailable).
  const realLifecycle: string =
    data.lifecycle?.currentStatus || data.lifecycle?.employee?.lifecycleStatus || employee._lifecycle;
  const realLabel: string =
    data.lifecycle?.currentStatusLabel || LIFECYCLE_LABELS[realLifecycle] || realLifecycle;

  // 8-section progress (BUG_474 — same employee sections as the Onboarding
  // Tracker). Sections come from /api/employees/section-verification; if the
  // employee has no EmployeeProfileSection rows yet, every section is "Not
  // Started" (the bar still renders 0/8 so HR can see onboarding hasn't started).
  type DisplaySection = { key: string; name: string; status: string; lastActionAt?: string; verifier?: string };
  const sections: DisplaySection[] =
    useMemo(() => {
      const sv = data.sections;
      const byKey: Record<string, SectionApiRow> = {};
      if (Array.isArray(sv?.sections)) {
        sv!.sections!.forEach((s) => {
          byKey[s.sectionKey] = s;
        });
      }
      return PROFILE_SECTIONS.map((p) => {
        const row = byKey[p.key];
        return {
          key: p.key,
          name: p.name,
          status: row?.status || 'not_started',
          lastActionAt: row?.lastActionAt || row?.updatedAt || row?.createdAt,
          verifier: row?.lastActionByName || row?.verifierName || '—',
        };
      });
    }, [data.sections]);

  const verifiedCount = sections.filter((s) => s.status === 'verified').length;
  const needsCorrectionCount = sections.filter((s) =>
    ['needs_correction', 'resubmitted'].includes(s.status),
  ).length;
  const pct = Math.round((verifiedCount / PROFILE_SECTIONS.length) * 100);

  // Correction history — filter the section-verification history to the
  // correction actions per the task spec.
  const corrections: VerificationHistoryRow[] = useMemo(() => {
    const hist = Array.isArray(data.sections?.history) ? data.sections!.history! : [];
    return hist.filter(
      (h) =>
        h.action === 'needs_correction' || h.action === 'send_back' || h.action === 'resubmit',
    );
  }, [data.sections]);

  const invitations: InvitationApiRow[] = Array.isArray(data.invitations?.invitations)
    ? data.invitations!.invitations!
    : [];
  const documents: DocApiRow[] = Array.isArray(data.documents?.documents)
    ? data.documents!.documents!
    : [];
  const approvals: ActivationApiRow[] = Array.isArray(data.activation?.approvals)
    ? data.activation!.approvals!
    : [];
  const lifecycleHistory: LifecycleHistoryApiRow[] = Array.isArray(data.activation?.lifecycleHistory)
    ? data.activation!.lifecycleHistory!
    : Array.isArray(data.lifecycle?.history)
      ? data.lifecycle!.history!
      : [];

  const subTabCounts: Record<SubTab, number> = {
    progress: verifiedCount,
    sections: sections.length,
    documents: documents.length,
    corrections: corrections.length,
    approvals: approvals.length + lifecycleHistory.length,
    invitations: invitations.length,
  };

  return (
    <div className="emp-exp-inner">
      {/* Current lifecycle status hero */}
      <div className="lc-hero">
        <div className="lc-ic">
          <Icon name="userCheck" size={22} />
        </div>
        <div>
          <div className="lc-label">Current Lifecycle Status</div>
          <div className="lc-value">{realLabel}</div>
          <div className="lc-meta">
            {employee._name} · {employee._empId} · {employee._dept} · Joined {employee._doj}
          </div>
        </div>
        <Badge tone={LIFECYCLE_TONES[realLifecycle] || 'gray'}>{realLabel}</Badge>
      </div>

      {/* Sub-tabs */}
      <div className="lc-subtabs">
        {SUB_TABS.map((t) => (
          <button
            key={t.key}
            className={sub === t.key ? 'on' : ''}
            onClick={() => setSub(t.key)}
          >
            <Icon name={t.icon} size={13} />
            {t.label}
            <span className="cnt">{subTabCounts[t.key] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="lc-section">
        {loading ? (
          <div className="lc-skel">
            <span className="spin" />
            Loading onboarding details for {employee._name?.split(' ')[0] || 'employee'}…
          </div>
        ) : sub === 'progress' ? (
          <ProgressPanel
            sections={sections}
            verifiedCount={verifiedCount}
            needsCorrectionCount={needsCorrectionCount}
            pct={pct}
            lifecycleLabel={realLabel}
            lifecycle={realLifecycle}
            error={data.errors.sections}
          />
        ) : sub === 'sections' ? (
          <SectionsPanel sections={sections} error={data.errors.sections} />
        ) : sub === 'documents' ? (
          <DocumentsPanel documents={documents} error={data.errors.documents} />
        ) : sub === 'corrections' ? (
          <CorrectionsPanel corrections={corrections} error={data.errors.sections} />
        ) : sub === 'approvals' ? (
          <ApprovalsPanel
            approvals={approvals}
            lifecycleHistory={lifecycleHistory}
            activation={data.activation}
            error={data.errors.activation}
          />
        ) : sub === 'invitations' ? (
          <InvitationsPanel invitations={invitations} error={data.errors.invitations} />
        ) : null}
      </div>
    </div>
  );
}

// ─── Sub-tab panels ──────────────────────────────────────────────────────────

function ProgressPanel({
  sections,
  verifiedCount,
  needsCorrectionCount,
  pct,
  lifecycleLabel,
  lifecycle,
  error,
}: {
  sections: { key: string; name: string; status: string }[];
  verifiedCount: number;
  needsCorrectionCount: number;
  pct: number;
  lifecycleLabel: string;
  lifecycle: string;
  error?: string;
}) {
  if (error) return <div className="lc-err">Could not load onboarding progress — {error}</div>;
  const remaining = PROFILE_SECTIONS.length - verifiedCount;
  return (
    <div>
      <div className="lc-prog">
        <div className="bar">
          <i style={{ width: `${pct}%` }} />
        </div>
        <b>
          {verifiedCount} / {PROFILE_SECTIONS.length}
        </b>
        <span className="mu">sections verified</span>
        <Badge tone={pct === 100 ? 'green' : pct > 0 ? 'blue' : 'gray'}>{pct}%</Badge>
      </div>
      <div className="lc-statline">
        <span>
          <b style={{ color: '#15803d' }}>{verifiedCount}</b> verified
        </span>
        <span>
          <b style={{ color: 'var(--red)' }}>{needsCorrectionCount}</b> need correction
        </span>
        <span>
          <b style={{ color: 'var(--tx)' }}>{remaining}</b> remaining
        </span>
        <span>
          Lifecycle: <b style={{ color: 'var(--tx)' }}>{lifecycleLabel}</b> ({lifecycle})
        </span>
      </div>
      <div className="lc-pills">
        {sections.map((s) => (
          <div key={s.key} className={`lc-pill s-${s.status}`}>
            <div className="nm">
              <Icon
                name={s.status === 'verified' ? 'check' : s.status === 'needs_correction' || s.status === 'resubmitted' ? 'alert' : 'list'}
                size={12}
              />
              {s.name}
            </div>
            <div className="st">
              <Badge tone={sectionStatusTone(s.status)}>{sectionStatusLabel(s.status)}</Badge>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SectionsPanel({
  sections,
  error,
}: {
  sections: { key: string; name: string; status: string; lastActionAt?: string; verifier?: string }[];
  error?: string;
}) {
  if (error) return <div className="lc-err">Could not load section verification — {error}</div>;
  return (
    <div className="tbl-wrap">
      <table className="lc-table">
        <thead>
          <tr>
            <th style={{ width: 28 }}>#</th>
            <th>Section</th>
            <th style={{ width: 160 }}>Status</th>
            <th style={{ width: 150 }}>Last Action</th>
            <th style={{ width: 180 }}>Verifier</th>
          </tr>
        </thead>
        <tbody>
          {sections.map((s, i) => (
            <tr key={s.key}>
              <td className="muted xs">{i + 1}</td>
              <td>
                <div className="strong">{s.name}</div>
                <div className="muted xs mono">{s.key}</div>
              </td>
              <td>
                <Badge tone={sectionStatusTone(s.status)}>{sectionStatusLabel(s.status)}</Badge>
              </td>
              <td className="xs">{fmtDate(s.lastActionAt)}</td>
              <td className="xs">{s.verifier || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DocumentsPanel({ documents, error }: { documents: DocApiRow[]; error?: string }) {
  if (error) return <div className="lc-err">Could not load document versions — {error}</div>;
  if (documents.length === 0) {
    return (
      <div className="lc-empty">
        <Icon name="file" size={20} style={{ opacity: 0.4 }} />
        <div>No documents uploaded yet.</div>
        <div className="muted xs">Documents uploaded by the employee during onboarding will appear here.</div>
      </div>
    );
  }
  return (
    <div className="tbl-wrap">
      <table className="lc-table">
        <thead>
          <tr>
            <th>Document</th>
            <th style={{ width: 120 }}>Category</th>
            <th style={{ width: 90 }}>Versions</th>
            <th style={{ width: 150 }}>Latest Version Status</th>
            <th style={{ width: 150 }}>Uploaded</th>
          </tr>
        </thead>
        <tbody>
          {documents.map((d) => {
            const versions: DocVersionApiRow[] = Array.isArray(d.versions) ? d.versions : [];
            const current = d.currentVersion || versions[0] || null;
            return (
              <tr key={d.id}>
                <td>
                  <div className="strong">{d.name || d.type || 'Document'}</div>
                  {d.type && <div className="muted xs mono">{d.type}</div>}
                </td>
                <td className="xs">{d.category || '—'}</td>
                <td>
                  <b>{versions.length}</b>
                  {current && (
                    <span className="muted xs"> · v{current.versionNumber ?? versions.length}</span>
                  )}
                </td>
                <td>
                  {current ? (
                    <Badge tone={docStatusTone(current.status || d.status || '')}>
                      {docStatusLabel(current.status || d.status || '')}
                    </Badge>
                  ) : (
                    <span className="muted xs">—</span>
                  )}
                </td>
                <td className="xs">{fmtDate(d.uploadedAt || current?.createdAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function docStatusTone(s: string): 'gray' | 'green' | 'amber' | 'red' | 'blue' {
  // Same palette as the tracker's DocStatus pill (BUG_424).
  switch ((s || '').toLowerCase()) {
    case 'active':
    case 'verified':
    case 'approved':
      return 'green';
    case 'pending':
    case 'in_review':
    case 'under_review':
      return 'amber';
    case 'rejected':
    case 'needs_correction':
      return 'red';
    case 'superseded':
    case 'draft':
      return 'gray';
    default:
      return 'blue';
  }
}
function docStatusLabel(s: string): string {
  if (!s) return '—';
  return titleCase(s);
}

function CorrectionsPanel({ corrections, error }: { corrections: VerificationHistoryRow[]; error?: string }) {
  if (error) return <div className="lc-err">Could not load correction history — {error}</div>;
  if (corrections.length === 0) {
    return (
      <div className="lc-empty">
        <Icon name="check" size={20} style={{ opacity: 0.4, color: '#16a34a' }} />
        <div>No corrections sent back to the employee.</div>
        <div className="muted xs">Sections returned for correction (needs_correction / send_back / resubmit) will be listed here.</div>
      </div>
    );
  }
  return (
    <div className="lc-corr">
      {corrections.map((c) => {
        const secName =
          PROFILE_SECTIONS.find((p) => p.key === c.sectionKey)?.name ||
          c.sectionKey ||
          'Section';
        return (
          <div key={c.id} className="lc-corr-i">
            <div className="hd">
              <b>
                {secName} · <span style={{ textTransform: 'capitalize' }}>{(c.action || '').replace(/_/g, ' ')}</span>
              </b>
              <span>{fmtDateTime(c.createdAt)}</span>
            </div>
            <div className="muted xs">
              By {c.actorName || c.actorEmail || '—'}
              {c.actorRole ? ` · ${c.actorRole}` : ''}
            </div>
            {c.remarks && <div className="rm">{c.remarks}</div>}
          </div>
        );
      })}
    </div>
  );
}

function ApprovalsPanel({
  approvals,
  lifecycleHistory,
  activation,
  error,
}: {
  approvals: ActivationApiRow[];
  lifecycleHistory: LifecycleHistoryApiRow[];
  activation?: ExpandedData['activation'];
  error?: string;
}) {
  if (error) return <div className="lc-err">Could not load approval chain — {error}</div>;

  const allApproved = activation?.allApproved;
  const anyRejected = activation?.anyRejected;
  const currentTier = activation?.currentTierPending;
  const currentApprover = currentTier
    ? approvals.find((a) => a.tier === currentTier)?.approverName
    : undefined;

  const banner = allApproved ? (
    <div className="lc-banner ok">
      <Icon name="check" size={16} />
      <span>All approval tiers approved — employee activated.</span>
    </div>
  ) : anyRejected ? (
    <div className="lc-banner no">
      <Icon name="x" size={16} />
      <span>An approval tier was rejected — sent back for correction.</span>
    </div>
  ) : currentTier ? (
    <div className="lc-banner wait">
      <Icon name="clock" size={16} />
      <span>
        Awaiting Tier {currentTier} approval
        {currentApprover ? ` — ${currentApprover}` : ''}.
      </span>
    </div>
  ) : approvals.length === 0 ? (
    <div className="lc-banner info">
      <Icon name="info" size={16} />
      {/* BUG_474 — real employee-section count (8). */}
      <span>No activation approval chain created yet — it is created automatically when all {PROFILE_SECTIONS.length} sections are verified.</span>
    </div>
  ) : null;

  return (
    <div>
      {banner}
      {approvals.length > 0 && (
        <>
          <div className="strong sm" style={{ margin: '4px 0 8px' }}>
            Activation approval chain
          </div>
          <div className="lc-tier lc-tier-hd">
            <span>Tier</span>
            <span>Approver</span>
            <span>Status</span>
          </div>
          {approvals.map((a) => (
            <div key={a.id} className="lc-tier">
              <span className="tg">T{a.tier}</span>
              <div>
                <div className="ap">{a.approverName || a.approverType || '—'}</div>
                <div className="cm">
                  {(a.approverType || '').replace(/_/g, ' ')}
                  {a.actedAt ? ` · acted ${fmtDateTime(a.actedAt)}` : ''}
                  {a.comments ? ` · ${a.comments}` : ''}
                </div>
              </div>
              <span className="lc-tier-st">
                <Badge tone={approvalTone(a.status)}>{a.status || '—'}</Badge>
              </span>
            </div>
          ))}
        </>
      )}

      <div className="strong sm" style={{ margin: '14px 0 8px' }}>
        Lifecycle history
      </div>
      {lifecycleHistory.length === 0 ? (
        <div className="lc-empty">No lifecycle transitions recorded.</div>
      ) : (
        <div className="tbl-wrap">
          <table className="lc-table">
            <thead>
              <tr>
                <th style={{ width: 160 }}>When</th>
                <th style={{ width: 150 }}>From</th>
                <th style={{ width: 150 }}>To</th>
                <th>Reason</th>
                <th style={{ width: 160 }}>Actor</th>
              </tr>
            </thead>
            <tbody>
              {lifecycleHistory.map((h) => (
                <tr key={h.id}>
                  <td className="xs">{fmtDateTime(h.createdAt)}</td>
                  <td>
                    <Badge tone={LIFECYCLE_TONES[h.fromStatus || ''] || 'gray'}>
                      {LIFECYCLE_LABELS[h.fromStatus || ''] || h.fromStatus || '—'}
                    </Badge>
                  </td>
                  <td>
                    <Badge tone={LIFECYCLE_TONES[h.toStatus || ''] || 'gray'}>
                      {LIFECYCLE_LABELS[h.toStatus || ''] || h.toStatus || '—'}
                    </Badge>
                  </td>
                  <td className="xs">
                    {h.reason || '—'}
                    {h.remarks ? <div className="muted xs">{h.remarks}</div> : null}
                  </td>
                  <td className="xs">{h.actorName || h.actorEmail || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function approvalTone(s: string): 'gray' | 'green' | 'amber' | 'red' | 'blue' {
  switch ((s || '').toLowerCase()) {
    case 'approved':
      return 'green';
    case 'pending':
      return 'amber';
    case 'rejected':
      return 'red';
    case 'send_back':
    case 'sent_back':
      return 'red';
    default:
      return 'gray';
  }
}

function InvitationsPanel({ invitations, error }: { invitations: InvitationApiRow[]; error?: string }) {
  if (error) return <div className="lc-err">Could not load invitation history — {error}</div>;
  if (invitations.length === 0) {
    return (
      <div className="lc-empty">
        <Icon name="mail" size={20} style={{ opacity: 0.4 }} />
        <div>No onboarding invitations sent yet.</div>
        <div className="muted xs">Use the Onboarding Tracker to send an invitation to this employee.</div>
      </div>
    );
  }
  return (
    <div className="tbl-wrap">
      <table className="lc-table">
        <thead>
          <tr>
            <th style={{ width: 140 }}>Status</th>
            <th style={{ width: 170 }}>Sent</th>
            <th style={{ width: 170 }}>Expires</th>
            <th style={{ width: 170 }}>Accepted</th>
            <th>Delivery</th>
          </tr>
        </thead>
        <tbody>
          {invitations.map((inv) => (
            <tr key={inv.id}>
              <td>
                <Badge tone={invitationTone(inv.status)}>{invitationLabel(inv.status)}</Badge>
              </td>
              <td className="xs">{fmtDateTime(inv.sentAt || inv.createdAt)}</td>
              <td className="xs">
                {fmtDateTime(inv.expiresAt)}
                {inv.status === 'expired' && (
                  <div className="muted xs" style={{ color: 'var(--red)' }}>
                    Expired
                  </div>
                )}
              </td>
              <td className="xs">{fmtDateTime(inv.acceptedAt)}</td>
              <td className="xs">
                {inv.deliveryStatus || '—'}
                {inv.sentByName ? <div className="muted xs">by {inv.sentByName}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function invitationTone(s: string): 'gray' | 'green' | 'amber' | 'red' | 'blue' {
  switch ((s || '').toLowerCase()) {
    case 'accepted':
      return 'green';
    case 'sent':
      return 'blue';
    case 'pending':
    case 'queued':
      return 'amber';
    case 'expired':
      return 'red';
    case 'revoked':
      return 'red';
    default:
      return 'gray';
  }
}
function invitationLabel(s: string): string {
  if (!s) return 'Pending';
  return titleCase(s);
}
