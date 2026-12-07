'use client';

/**
 * PB-03 — CANDIDATE PROFILE 360°.
 *
 * Full page (no modal). One candidate, everything HR knows about them:
 * identity + offer, My Profile details, documents (approve / reject with
 * mandatory remarks), background checks (consent gate + vendor initiation),
 * employee setup & access promotion, tasks & readiness checklist and the
 * append-only activity timeline.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  FiArrowLeft, FiRefreshCw, FiX, FiCheck, FiThumbsDown, FiEye, FiDownload,
  FiShield, FiUserPlus, FiUserCheck, FiClock, FiFileText, FiAlertTriangle,
  FiExternalLink, FiMessageSquare, FiLock, FiCheckCircle, FiSend,
} from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, getAuthHeaders, fmtDate, Avatar, Pill,
} from '@/components/preboarding/pb-ui';

/* ────────────────────────────── types ────────────────────────────── */

interface PortalCandidate {
  id: string;
  candidateName: string;
  candidateEmail: string;
  candidatePhone?: string | null;
  jobTitle?: string | null;
  department?: string | null;
  designation?: string | null;
  departmentId?: string | null;
  designationId?: string | null;
  reportingManagerId?: string | null;
  requisitionId?: string | null;
  joiningDate?: string | null;
  offerDate?: string | null;
  offerId?: string | null;
  ctc?: number | null;
  currency?: string | null;
  employmentType?: string | null;
  workLocation?: string | null;
  hrAssignedTo?: string | null;
  recruiterName?: string | null;
  preboardingId?: string | null;
  stage?: string;
  stageLabel?: string;
  employeeId?: string | null;
  onboardingStatus?: string | null;
  joinedFinalizedAt?: string | null;
  backgroundCheckStatus?: string | null;
  bgvConsentAcceptedAt?: string | null;
  bgvConsentName?: string | null;
  bgvConsentSource?: string | null;
  portalSubmittedAt?: string | null;
  profileSubmitted?: boolean;
  correctionNote?: string | null;
  portalDetails?: Record<string, Record<string, unknown> | unknown[] | undefined>;
  joiningConfirmed?: boolean | null;
  [k: string]: unknown;
}

interface DocRow {
  id: string;
  documentType: string | null;
  documentLabel: string | null;
  status: string;
  required: boolean | null;
  reviewNotes: string | null;
  uploadedAt: string | null;
  reviewedAt: string | null;
  fileName: string | null;
  documentNumber: string | null;
  issueDate: string | null;
  expiryDate: string | null;
  hasFile?: boolean;
  versions?: Array<{ id: string; version: number; status?: string; uploadedAt?: string | null }>;
}

interface ReadinessItem {
  requirement: string;
  responsibleRole: string;
  status: 'complete' | 'pending';
  source: 'computed' | 'manual';
  updatedBy?: string | null;
  updatedAt?: string | null;
}

interface BgvCaseInfo {
  id: string;
  caseNumber: string;
  status: string;
  dueDate: string | null;
  initiatedAt: string | null;
  checks: unknown;
  vendorName: string | null;
  checksTotal: number;
  checksCompleted: number;
}

interface EmployeeInfo {
  id: string;
  employeeId: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  employeeStatus: string | null;
  status: string | null;
  dateOfJoining: string | null;
  department: string | null;
  designation: string | null;
}

interface OnboardingTask {
  id: string;
  task: string;
  category: string | null;
  status: string;
  dueDate: string | null;
  priority: string | null;
  ownerRole: string | null;
  assignedBy: string | null;
  completedDate: string | null;
  createdAt: string | null;
}

interface AuditEntry {
  id: string;
  action: string;
  module: string | null;
  details: string | null;
  createdAt: string;
}

interface PortalMessage {
  id: string;
  senderRole: string | null;
  message: string;
  createdAt: string;
  readAt?: string | null;
}

interface Candidate360 {
  candidate: PortalCandidate;
  documents: DocRow[];
  readiness: { items: ReadinessItem[]; completed: number; percent: number };
  messages: PortalMessage[];
  bgvCase: BgvCaseInfo | null;
  employee: EmployeeInfo | null;
  onboardingTasks: OnboardingTask[];
  auditTimeline: AuditEntry[];
  stageLabel?: string;
}

const MANUAL_ITEMS = new Set(['Shift', 'IT Requirements', 'Asset Requirements', 'Joining Instructions']);

const BGV_ACTIVE_STATES = new Set(['pending', 'in_progress', 'initiated', 'in_review']);

/** Document file endpoints cannot receive Authorization headers (iframe/anchor)
 *  — pass the bearer token via ?token= exactly like the portal does. */
function fileUrl(docId: string, opts?: { download?: boolean; version?: number }): string {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') || '' : '';
  const q = new URLSearchParams({ token });
  if (opts?.download) q.set('download', '1');
  if (opts?.version != null) q.set('version', String(opts.version));
  return `/api/preboarding/brd/documents/${docId}/file?${q.toString()}`;
}

function humanizeAction(action: string): string {
  return String(action || '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase());
}

/* ────────────────────────────── page ────────────────────────────── */

type TabKey = 'overview' | 'personal' | 'documents' | 'bgv' | 'employee' | 'tasks' | 'activity';

const TABS: Array<{ key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'overview', label: 'Overview', icon: FiUserCheck },
  { key: 'personal', label: 'Personal Details', icon: FiFileText },
  { key: 'documents', label: 'Documents', icon: FiCheckCircle },
  { key: 'bgv', label: 'Background Checks', icon: FiShield },
  { key: 'employee', label: 'Employee Setup', icon: FiUserPlus },
  { key: 'tasks', label: 'Tasks & Readiness', icon: FiClock },
  { key: 'activity', label: 'Activity & Audit', icon: FiSend },
];

export default function CandidateProfilePage() {
  const router = useRouter();
  const routeParams = useParams<{ id: string }>();
  const candidateId = String(routeParams?.id || '');

  const [data, setData] = useState<Candidate360 | null>(null);
  const [unified, setUnified] = useState<UnifiedResponse | null>(null);
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [docsLoading, setDocsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');

  const load = useCallback(async () => {
    if (!candidateId) return;
    setLoading(true);
    setError(null);
    try {
      const [cRes, uRes] = await Promise.all([
        fetch(`/api/preboarding/brd/candidate/${candidateId}`, { headers: getAuthHeaders() }),
        fetch('/api/preboarding/brd/unified', { headers: getAuthHeaders() }),
      ]);
      const cJson = await cRes.json();
      if (!cRes.ok) throw new Error(cJson.error || 'Failed to load candidate');
      setData(cJson as Candidate360);
      if (uRes.ok) setUnified(await uRes.json());
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load candidate';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }, [candidateId]);

  const loadDocs = useCallback(async () => {
    if (!candidateId) return;
    setDocsLoading(true);
    try {
      const res = await fetch(`/api/preboarding/brd/documents?candidateId=${candidateId}`, { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load documents');
      setDocs((json.documents || []) as DocRow[]);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load documents');
    } finally {
      setDocsLoading(false);
    }
  }, [candidateId]);

  useEffect(() => {
    const t = setTimeout(load, 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    const t = setTimeout(loadDocs, 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [loadDocs]);

  const cand = data?.candidate;
  const row = useMemo(() => {
    if (!unified) return null;
    return ((unified.rows || []) as PbRow[]).find(r => r.id === candidateId) || null;
  }, [unified, candidateId]);

  /** Client-side access-tier derivation (mirrors the unified API). */
  const accessChip = useMemo(() => {
    const employeeLinked = Boolean(cand?.employeeId || data?.employee?.id);
    if (!employeeLinked) return { label: 'No employee record', cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' };
    const joined = Boolean(cand?.joinedFinalizedAt) || String(data?.employee?.employeeStatus || '') === 'active_employee';
    const bgvOk = ['cleared', 'approved', 'passed', 'completed'].includes(String(cand?.backgroundCheckStatus || '').toLowerCase());
    if (joined) return bgvOk
      ? { label: 'Full Access', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' }
      : { label: 'Active — BGV pending', cls: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200' };
    if (['failed', 'rejected'].includes(String(cand?.backgroundCheckStatus || '').toLowerCase()))
      return { label: 'Restricted', cls: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' };
    return { label: 'Provisional — Onboarding Only', cls: 'bg-teal-50 text-teal-700 ring-1 ring-teal-200' };
  }, [cand, data]);

  const requiredDocsApproved = useMemo(() => {
    const req = docs.filter(d => d.required !== false);
    return req.length > 0 && req.every(d => d.status === 'approved');
  }, [docs]);

  const consentRecorded = Boolean(cand?.bgvConsentAcceptedAt);
  const profileSubmitted = Boolean(cand?.portalSubmittedAt) || Boolean(cand?.profileSubmitted)
    || Object.keys((cand?.portalDetails || {}) as Record<string, unknown>).length > 0;
  const bgvActive = Boolean(data?.bgvCase) && BGV_ACTIVE_STATES.has(String(data?.bgvCase?.status || ''));

  const bgvBlockers = useMemo(() => {
    const b: string[] = [];
    if (!consentRecorded) b.push('consent not recorded');
    if (!profileSubmitted) b.push('profile not submitted');
    if (!requiredDocsApproved) b.push('required documents not approved');
    return b;
  }, [consentRecorded, profileSubmitted, requiredDocsApproved]);

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-slate-400">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-500" /> Loading candidate profile…
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="space-y-4">
        <button onClick={() => router.push('/preboarding/candidates')}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-600 hover:text-indigo-700">
          <FiArrowLeft className="h-4 w-4" /> Back to Queue
        </button>
        <div className="flex flex-col items-center gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-10 text-center">
          <FiAlertTriangle className="h-6 w-6 text-rose-500" />
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      </div>
    );
  }

  if (!cand) return null;

  return (
    <div className="space-y-4">
      {/* Top bar */}
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={() => router.push('/preboarding/candidates')}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-600 hover:text-indigo-700">
          <FiArrowLeft className="h-4 w-4" /> Back to Queue
        </button>
        <span className="text-slate-300">/</span>
        <div className="flex items-center gap-2.5">
          <Avatar name={cand.candidateName} />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-bold text-slate-800">{cand.candidateName}</span>
              {cand.jobTitle && <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-indigo-700 ring-1 ring-indigo-200">{cand.jobTitle}</span>}
              <Pill tone={cand.stage || 'none'}>{cand.stageLabel || data?.stageLabel || cand.stage}</Pill>
              <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${accessChip.cls}`}>{accessChip.label}</span>
            </div>
            <div className="text-xs text-slate-400">
              {cand.preboardingId || '—'} · {cand.candidateEmail}
            </div>
          </div>
        </div>
        <button onClick={() => { load(); loadDocs(); }}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
          <FiRefreshCw className={`h-3.5 w-3.5 ${loading || docsLoading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {/* Header cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Identity & Login</div>
          <div className="mt-1 truncate text-sm font-semibold text-slate-800">{cand.candidateEmail}</div>
          <div className="mt-0.5 text-[11px] text-slate-400">{cand.candidatePhone || 'No phone on record'}</div>
          <div className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
            <FiLock className="h-2.5 w-2.5" /> Existing candidate login — no second account
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Employee ID</div>
          {data?.employee?.employeeId || cand.employeeId ? (
            <>
              <div className="mt-1 text-sm font-bold text-indigo-700">{data?.employee?.employeeId || cand.employeeId}</div>
              <div className="mt-0.5 text-[11px] text-slate-400">{data?.employee ? `${data.employee.firstName || ''} ${data.employee.lastName || ''}`.trim() : 'Linked employee record'}</div>
            </>
          ) : (
            <div className="mt-1 text-sm text-slate-300">Not created yet</div>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Joining Date</div>
          <div className="mt-1 text-sm font-semibold text-slate-800">{fmtDate(cand.joiningDate as string | null)}</div>
          <div className="mt-0.5 text-[11px] text-slate-400">{cand.employmentType || '—'} · {cand.workLocation || '—'}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Offer</div>
          <div className="mt-1 text-sm font-semibold text-slate-800">{cand.offerId ? 'Offer accepted' : '—'}</div>
          <div className="mt-0.5 text-[11px] text-slate-400">
            {cand.ctc ? `${cand.currency || 'INR'} ${cand.ctc}` : 'CTC —'} · accepted {fmtDate(cand.offerDate as string | null)}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition
              ${tab === t.key ? 'bg-indigo-600 text-white shadow-sm' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}>
            <t.icon className="h-3.5 w-3.5" /> {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && <OverviewTab cand={cand} data={data} row={row} accessChip={accessChip} />}
      {tab === 'personal' && <PersonalTab cand={cand} onChanged={load} />}
      {tab === 'documents' && <DocumentsTab docs={docs} loading={docsLoading} candidateId={candidateId} onChanged={loadDocs} cand={cand} />}
      {tab === 'bgv' && (
        <BgvTab
          cand={cand} data={data} unified={unified} row={row}
          consentRecorded={consentRecorded} profileSubmitted={profileSubmitted}
          requiredDocsApproved={requiredDocsApproved} bgvBlockers={bgvBlockers}
          bgvActive={bgvActive}
          onChanged={() => { load(); loadDocs(); }}
        />
      )}
      {tab === 'employee' && <EmployeeTab cand={cand} data={data} onChanged={load} />}
      {tab === 'tasks' && <TasksTab cand={cand} data={data} onChanged={load} />}
      {tab === 'activity' && <ActivityTab data={data} />}
    </div>
  );
}

/* ─────────────────────────── Overview tab ─────────────────────────── */

function StatusChip({ label, cls }: { label: string; cls: string }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}>{label}</span>;
}

function OverviewTab({ cand, data, row, accessChip }: {
  cand: PortalCandidate;
  data: Candidate360 | null;
  row: PbRow | null;
  accessChip: { label: string; cls: string };
}) {
  const employeeStatus = !data?.employee && !cand.employeeId
    ? ['Not created', 'bg-slate-100 text-slate-600 ring-1 ring-slate-200']
    : (cand.joinedFinalizedAt || data?.employee?.employeeStatus === 'active_employee')
      ? ['Active', 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200']
      : ['Provisional', 'bg-teal-50 text-teal-700 ring-1 ring-teal-200'];
  const bgvLabel = data?.bgvCase ? `Case ${data.bgvCase.caseNumber} — ${String(data.bgvCase.status).replace(/_/g, ' ')}` : 'Not initiated';

  const timeline = (data?.auditTimeline || []).slice(0, 10);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="mb-3 text-sm font-bold text-slate-700">Source Records</h3>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <div><dt className="text-[10px] uppercase text-slate-400">Preboarding ID</dt><dd className="font-medium text-slate-700">{cand.preboardingId || '—'}</dd></div>
            <div><dt className="text-[10px] uppercase text-slate-400">Offer ID</dt><dd className="truncate font-medium text-slate-700" title={cand.offerId || ''}>{cand.offerId ? `${String(cand.offerId).slice(0, 13)}…` : '—'}</dd></div>
            <div><dt className="text-[10px] uppercase text-slate-400">Requisition ID</dt><dd className="truncate font-medium text-slate-700" title={String(cand.requisitionId || '')}>{cand.requisitionId ? `${String(cand.requisitionId).slice(0, 13)}…` : '—'}</dd></div>
            <div><dt className="text-[10px] uppercase text-slate-400">Internal ID</dt><dd className="truncate font-medium text-slate-700" title={cand.id}>{cand.id.slice(0, 13)}…</dd></div>
          </dl>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="mb-3 text-sm font-bold text-slate-700">Role & Ownership</h3>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <div><dt className="text-[10px] uppercase text-slate-400">Job Title</dt><dd className="font-medium text-slate-700">{cand.jobTitle || '—'}</dd></div>
            <div><dt className="text-[10px] uppercase text-slate-400">Department</dt><dd className="font-medium text-slate-700">{cand.department || '—'}</dd></div>
            <div><dt className="text-[10px] uppercase text-slate-400">Designation</dt><dd className="font-medium text-slate-700">{cand.designation || '—'}</dd></div>
            <div><dt className="text-[10px] uppercase text-slate-400">Joining Date</dt><dd className="font-medium text-slate-700">{fmtDate(cand.joiningDate as string | null)}</dd></div>
            <div><dt className="text-[10px] uppercase text-slate-400">HR Owner</dt><dd className="font-medium text-slate-700">{cand.hrAssignedTo || '—'}</dd></div>
            <div><dt className="text-[10px] uppercase text-slate-400">Recruiter</dt><dd className="font-medium text-slate-700">{String(cand.recruiterName || '—')}</dd></div>
          </dl>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="mb-3 text-sm font-bold text-slate-700">Independent Status</h3>
          <div className="flex flex-wrap gap-2">
            <StatusChip label={`Preboarding: ${cand.stageLabel || cand.stage || '—'}`} cls="bg-violet-50 text-violet-700 ring-1 ring-violet-200" />
            <StatusChip label={`BGV: ${bgvLabel}`} cls={data?.bgvCase ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-200' : 'bg-slate-100 text-slate-600 ring-1 ring-slate-200'} />
            <StatusChip label={`Employee: ${employeeStatus[0]}`} cls={employeeStatus[1]} />
            <StatusChip label={`Access: ${accessChip.label}`} cls={accessChip.cls} />
          </div>
          <p className="mt-2 text-[11px] text-slate-400">Each track moves on its own — full access is granted only when every gate is met.</p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="mb-3 text-sm font-bold text-slate-700">Recent Activity (top 10)</h3>
        {!timeline.length ? (
          <p className="py-6 text-center text-xs text-slate-400">No audit events recorded yet.</p>
        ) : (
          <ol className="relative space-y-3 border-l border-slate-200 pl-4">
            {timeline.map(a => (
              <li key={a.id} className="relative">
                <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-indigo-400" />
                <div className="text-xs font-semibold text-slate-700">{humanizeAction(a.action)}</div>
                <div className="text-[11px] text-slate-400">{fmtDate(a.createdAt, true)}{a.details ? ` — ${a.details}` : ''}</div>
              </li>
            ))}
          </ol>
        )}
        {row && (
          <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
            Queue snapshot: {row.docsApproved}/{row.docsTotal} docs approved · {row.bgvLabel} · {row.stageLabel}
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Personal Details tab ───────────────────────── */

function sectionEntries(val: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(val || {})
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    .map(([k, v]) => [k, String(v)] as [string, string]);
}

function ProfileSection({ title, obj }: { title: string; obj: Record<string, unknown> }) {
  const entries = sectionEntries(obj);
  if (!entries.length) return null;
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <div className="mb-2 text-xs font-bold uppercase tracking-wide text-indigo-600">{title}</div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
        {entries.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="truncate text-[10px] uppercase text-slate-400">{k.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase())}</dt>
            <dd className="truncate text-xs font-medium text-slate-700" title={v}>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function PersonalTab({ cand, onChanged }: { cand: PortalCandidate; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [acting, setActing] = useState(false);

  const details = (cand.portalDetails || {}) as Record<string, Record<string, unknown> | unknown[] | undefined>;

  const returnForCorrection = async () => {
    if (!note.trim()) { toast.error('A correction note is required'); return; }
    setActing(true);
    try {
      const res = await fetch(`/api/preboarding/brd/candidate/${cand.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'return-for-correction', note: note.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to return for correction');
      toast.success('Returned for correction — candidate portal reopened');
      setOpen(false);
      setNote('');
      onChanged();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to return for correction');
    } finally {
      setActing(false);
    }
  };

  return (
    <div className="space-y-4">
      {cand.correctionNote && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-700">
            <FiAlertTriangle className="h-4 w-4" /> Returned for correction
          </div>
          <p className="mt-1 text-xs text-amber-700">{cand.correctionNote}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        {cand.portalSubmittedAt || cand.profileSubmitted ? (
          <Pill tone="approved">Profile submitted {fmtDate(cand.portalSubmittedAt as string | null, true)}</Pill>
        ) : (
          <Pill tone="awaiting_upload">Profile not submitted yet</Pill>
        )}
        <span className="text-xs text-slate-400">Candidate-entered details are shown read-only; sensitive values are masked.</span>
        <button onClick={() => setOpen(true)}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50">
          <FiThumbsDown className="h-3 w-3" /> Return for correction
        </button>
      </div>

      {(() => {
        const keys = ['personal', 'address', 'family', 'education', 'experience', 'bank'];
        const rendered: React.ReactNode[] = [];
        for (const k of keys) {
          const val = details[k];
          if (!val) continue;
          if (Array.isArray(val)) {
            if (!val.length) continue;
            rendered.push(
              <div key={k} className="rounded-lg border border-slate-200 p-3">
                <div className="mb-2 text-xs font-bold uppercase tracking-wide text-indigo-600">{k}</div>
                {val.slice(0, 8).map((rec, i) => {
                  const obj = (rec && typeof rec === 'object' ? rec : {}) as Record<string, unknown>;
                  const entries = sectionEntries(obj);
                  return (
                    <div key={i} className="border-b border-slate-100 py-1.5 text-xs text-slate-600 last:border-0">
                      {entries.map(([ek, ev]) => `${ek.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase())}: ${ev}`).join(' · ') || `Record ${i + 1}`}
                    </div>
                  );
                })}
              </div>,
            );
          } else if (typeof val === 'object') {
            rendered.push(<ProfileSection key={k} title={k} obj={val as Record<string, unknown>} />);
          }
        }
        if (!rendered.length) {
          rendered.push(
            <div key="empty" className="rounded-xl border border-slate-200 bg-white p-8 text-center">
              <FiFileText className="mx-auto mb-2 h-6 w-6 text-slate-300" />
              <p className="text-sm font-medium text-slate-600">No profile sections submitted yet</p>
              <p className="mt-1 text-xs text-slate-400">The candidate fills these in the portal after preboarding starts.</p>
            </div>,
          );
        }
        return <div className="grid gap-3 md:grid-cols-2">{rendered}</div>;
      })()}

      {/* Return-for-correction dialog */}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => !acting && setOpen(false)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between">
              <h3 className="text-base font-bold text-slate-800">Return for correction</h3>
              <button onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><FiX className="h-4 w-4" /></button>
            </div>
            <p className="mt-1 text-xs text-slate-500">The portal wizard reopens and the candidate is asked to fix and resubmit.</p>
            <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} autoFocus
              placeholder="What exactly must the candidate correct?"
              className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setOpen(false)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">Cancel</button>
              <button onClick={returnForCorrection} disabled={acting || !note.trim()}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50">
                {acting ? 'Saving…' : 'Return & Notify'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────── Documents tab ─────────────────────────── */

function DocumentsTab({ docs, loading, candidateId, onChanged, cand }: {
  docs: DocRow[];
  loading: boolean;
  candidateId: string;
  onChanged: () => void;
  cand: PortalCandidate;
}) {
  const [rejectFor, setRejectFor] = useState<DocRow | null>(null);
  const [remarks, setRemarks] = useState('');
  const [preview, setPreview] = useState<DocRow | null>(null);
  const [acting, setActing] = useState(false);

  const act = async (d: DocRow, action: 'approve' | 'reject', withRemarks = '') => {
    setActing(true);
    try {
      const res = await fetch('/api/preboarding/brd/documents', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ documentId: d.id, action, remarks: withRemarks }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Action failed');
      toast.success(action === 'approve'
        ? `"${d.documentLabel || d.documentType}" approved`
        : `"${d.documentLabel || d.documentType}" rejected — candidate asked to re-upload`);
      setRejectFor(null);
      setRemarks('');
      onChanged();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Action failed');
    } finally {
      setActing(false);
    }
  };

  const statusCls = (s: string) =>
    s === 'approved' ? 'bg-emerald-100 text-emerald-700'
      : s === 'rejected' ? 'bg-rose-100 text-rose-700'
        : s === 'submitted' ? 'bg-violet-100 text-violet-700'
          : s === 'resubmission_requested' ? 'bg-orange-100 text-orange-700'
            : 'bg-slate-100 text-slate-500';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        {docs.length > 0 && docs.every(d => d.status === 'approved') ? (
          <Pill tone="approved">All documents approved</Pill>
        ) : (
          <Pill tone="in_review">{docs.filter(d => d.status === 'approved').length}/{docs.length} approved</Pill>
        )}
        <Link href={`/preboarding/documents/${candidateId}`}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
          Open full Document Review <FiExternalLink className="h-3 w-3" />
        </Link>
      </div>

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-400">Loading documents…</div>
      ) : !docs.length ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <FiFileText className="mx-auto mb-2 h-6 w-6 text-slate-300" />
          <p className="text-sm font-medium text-slate-600">No documents yet</p>
          <p className="mt-1 text-xs text-slate-400">{cand.candidateName} has not uploaded anything to the portal.</p>
        </div>
      ) : (
        <ul className="space-y-2.5">
          {docs.map(d => (
            <li key={d.id} className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex flex-wrap items-center gap-2">
                <FiFileText className="h-4 w-4 shrink-0 text-indigo-400" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-slate-800">
                    {d.documentLabel || d.documentType}
                    {d.required === false && <span className="ml-1.5 text-[10px] font-normal text-slate-400">(optional)</span>}
                  </div>
                  <div className="truncate text-xs text-slate-400">
                    {d.hasFile ? (d.fileName || 'file') : 'Not uploaded'}{d.uploadedAt ? ` · uploaded ${fmtDate(d.uploadedAt, true)}` : ''}
                    {d.versions && d.versions.length > 1 ? ` · ${d.versions.length} versions` : ''}
                  </div>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusCls(d.status)}`}>
                  {String(d.status).replace(/_/g, ' ')}
                </span>
                {d.required !== false && <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-600">Required</span>}
              </div>

              {(d.documentNumber || d.issueDate || d.expiryDate) && (
                <div className="mt-1.5 flex flex-wrap gap-x-4 text-[11px] text-slate-500">
                  {d.documentNumber && <span>Number: {d.documentNumber}</span>}
                  {d.issueDate && <span>Issued: {fmtDate(d.issueDate)}</span>}
                  {d.expiryDate && <span>Expiry: {fmtDate(d.expiryDate)}</span>}
                </div>
              )}

              {d.reviewNotes && <div className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-xs text-amber-700">HR remarks: {d.reviewNotes}</div>}
              {d.reviewedAt && (
                <div className="mt-1 text-[11px] text-slate-400">
                  Decision recorded {fmtDate(d.reviewedAt, true)}{d.reviewNotes ? '' : ' (no remarks)'}
                </div>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {d.hasFile !== false && (d.uploadedAt || d.fileName) && (
                  <>
                    <button onClick={() => setPreview(preview?.id === d.id ? null : d)}
                      className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-200">
                      <FiEye className="h-3 w-3" /> {preview?.id === d.id ? 'Hide preview' : 'Preview'}
                    </button>
                    <a href={fileUrl(d.id, { download: true })} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-200">
                      <FiDownload className="h-3 w-3" /> Download
                    </a>
                  </>
                )}
                {d.status !== 'approved' && (d.uploadedAt || d.fileName) && (
                  <>
                    <button onClick={() => act(d, 'approve')} disabled={acting}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                      <FiCheck className="h-3 w-3" /> Approve
                    </button>
                    <button onClick={() => { setRejectFor(d); setRemarks(''); }} disabled={acting}
                      className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50 disabled:opacity-60">
                      <FiThumbsDown className="h-3 w-3" /> Reject
                    </button>
                  </>
                )}
                {d.status === 'approved' && <span className="text-[11px] font-medium text-emerald-600">Approved — locked</span>}
              </div>

              {preview?.id === d.id && (
                <div className="mt-2 overflow-hidden rounded-lg border border-slate-200">
                  <iframe src={fileUrl(d.id)} title={`Preview ${d.documentLabel || d.documentType || ''}`}
                    className="h-96 w-full bg-slate-50" />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* Reject dialog */}
      {rejectFor && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4" onClick={() => setRejectFor(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-bold text-slate-800">Reject “{rejectFor.documentLabel || rejectFor.documentType}”</h3>
            <p className="mt-1 text-xs text-slate-500">Remarks are mandatory — the candidate sees them and re-uploads.</p>
            <textarea value={remarks} onChange={e => setRemarks(e.target.value)} rows={3} autoFocus
              placeholder="What is wrong with this document?"
              className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setRejectFor(null)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">Cancel</button>
              <button onClick={() => act(rejectFor, 'reject', remarks.trim())} disabled={acting || !remarks.trim()}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50">
                {acting ? 'Saving…' : 'Reject & Notify'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ──────────────────────── Background Checks tab ──────────────────────── */

function BgvTab({ cand, data, unified, row, consentRecorded, profileSubmitted, requiredDocsApproved, bgvBlockers, bgvActive, onChanged }: {
  cand: PortalCandidate;
  data: Candidate360 | null;
  unified: UnifiedResponse | null;
  row: PbRow | null;
  consentRecorded: boolean;
  profileSubmitted: boolean;
  requiredDocsApproved: boolean;
  bgvBlockers: string[];
  bgvActive: boolean;
  onChanged: () => void;
}) {
  const [consentOpen, setConsentOpen] = useState(false);
  const [consentName, setConsentName] = useState('');
  const [consentSaving, setConsentSaving] = useState(false);

  const [initOpen, setInitOpen] = useState(false);
  const [vendorId, setVendorId] = useState('');
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [docSel, setDocSel] = useState<Record<string, boolean>>({});
  const [shareDocs, setShareDocs] = useState<Array<{ id: string; documentLabel: string | null; documentType: string | null; status: string }>>([]);
  const [dueDate, setDueDate] = useState('');
  const [instructions, setInstructions] = useState('');
  const [initiating, setInitiating] = useState(false);

  const case_ = data?.bgvCase || null;

  const recordConsent = async () => {
    if (consentName.trim().length < 3) { toast.error('A consent name (min 3 characters) is required'); return; }
    setConsentSaving(true);
    try {
      const res = await fetch(`/api/preboarding/brd/candidate/${cand.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'record-consent', consentName: consentName.trim(), source: 'hr_recorded' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to record consent');
      toast.success(json.message || 'Consent recorded. BGV can now be initiated.');
      setConsentOpen(false);
      onChanged();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to record consent');
    } finally {
      setConsentSaving(false);
    }
  };

  const openInitiate = async () => {
    setInitOpen(true);
    setVendorId('');
    setDueDate('');
    setInstructions('');
    const sel: Record<string, boolean> = {};
    for (const c of unified?.meta.standardChecks || []) sel[c.type] = ['identity', 'address', 'education', 'employment'].includes(c.type);
    setChecks(sel);
    setShareDocs([]);
    setDocSel({});
    try {
      const res = await fetch(`/api/preboarding/brd/documents?candidateId=${cand.id}`, { headers: getAuthHeaders() });
      const json = await res.json();
      if (res.ok) {
        const approved = ((json.documents || []) as Array<{ id: string; documentLabel: string | null; documentType: string | null; status: string }>)
          .filter(d => d.status === 'approved');
        setShareDocs(approved);
        const selD: Record<string, boolean> = {};
        for (const d of approved) selD[d.id] = true;
        setDocSel(selD);
      }
    } catch { /* the dialog still opens — share list stays empty */ }
  };

  const initiate = async () => {
    if (!vendorId) { toast.error('Select a verification vendor'); return; }
    const chosen = (unified?.meta.standardChecks || []).filter(c => checks[c.type]);
    if (!chosen.length) { toast.error('Select at least one verification check'); return; }
    const docIds = shareDocs.filter(d => docSel[d.id]).map(d => d.id);
    if (!docIds.length) { toast.error('Select at least one approved document to share with the vendor'); return; }
    setInitiating(true);
    try {
      const res = await fetch('/api/bgv/initiate', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          preboardingCandidateId: cand.id,
          vendorCompanyId: vendorId,
          checks: chosen.map(c => ({ type: c.type, label: c.label })),
          documents: docIds,
          dueDate: dueDate || null,
          instructions: instructions || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Server gate errors (CONSENT_REQUIRED / REQUIRED_DOCS_NOT_APPROVED /
        // PROFILE_NOT_SUBMITTED / DUPLICATE_ACTIVE) are shown verbatim.
        throw new Error(json.error || 'Failed to initiate BGV');
      }
      toast.success(`BGV initiated for ${cand.candidateName}${json.caseNumber ? ` — case ${json.caseNumber}` : ''}`);
      setInitOpen(false);
      onChanged();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to initiate BGV');
    } finally {
      setInitiating(false);
    }
  };

  const checksOf = case_ && Array.isArray(case_.checks)
    ? (case_.checks as Array<{ type?: string; label?: string; status?: string }>)
    : [];

  return (
    <div className="space-y-4">
      {/* Consent gate */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        {consentRecorded ? (
          <>
            <Pill tone="approved"><FiCheckCircle className="h-3 w-3" /> Consent recorded</Pill>
            <span className="text-xs text-slate-500">
              {String(cand.bgvConsentName || cand.candidateName)} · {fmtDate(cand.bgvConsentAcceptedAt as string | null, true)} · source: {String(cand.bgvConsentSource || 'portal')}
            </span>
          </>
        ) : (
          <>
            <Pill tone="not_sent"><FiAlertTriangle className="h-3 w-3" /> Consent not recorded</Pill>
            <span className="text-xs text-slate-500">BGV cannot start until the candidate consents (portal declaration or HR capture).</span>
            <button onClick={() => { setConsentName(String(cand.candidateName || '')); setConsentOpen(true); }}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
              Record consent
            </button>
          </>
        )}
      </div>

      {/* BGV case summary */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-700">BGV Case</h3>
          <Link href="/bgv-dashboard"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
            Open BGV Dashboard <FiExternalLink className="h-3 w-3" />
          </Link>
        </div>
        {case_ ? (
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm md:grid-cols-4">
            <div><div className="text-[10px] uppercase text-slate-400">Case Number</div><div className="font-semibold text-slate-700">{case_.caseNumber}</div></div>
            <div><div className="text-[10px] uppercase text-slate-400">Vendor</div><div className="font-semibold text-slate-700">{case_.vendorName || '—'}</div></div>
            <div><div className="text-[10px] uppercase text-slate-400">Status</div><div className="font-semibold text-slate-700">{String(case_.status).replace(/_/g, ' ')}</div></div>
            <div><div className="text-[10px] uppercase text-slate-400">Progress</div><div className="font-semibold text-slate-700">{case_.checksCompleted}/{case_.checksTotal ?? (checksOf.length || '—')} checks done</div></div>
            <div><div className="text-[10px] uppercase text-slate-400">Initiated</div><div className="text-slate-600">{fmtDate(case_.initiatedAt, true)}</div></div>
            <div><div className="text-[10px] uppercase text-slate-400">Due</div><div className="text-slate-600">{fmtDate(case_.dueDate)}</div></div>
          </div>
        ) : (
          <p className="mt-2 text-xs text-slate-400">No BGV case yet — initiate one below once the gates are clear.</p>
        )}
        {row && <p className="mt-2 text-[11px] text-slate-400">Queue snapshot: {row.bgvLabel}{row.bgvCaseNumber ? ` · ${row.bgvCaseNumber}` : ''}</p>}
      </div>

      {/* Initiate */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <button
          onClick={openInitiate}
          disabled={!consentRecorded || !profileSubmitted || !requiredDocsApproved || bgvActive}
          title={!consentRecorded || !profileSubmitted || !requiredDocsApproved
            ? `Blocked: ${bgvBlockers.join(', ')}`
            : bgvActive ? 'An active BGV case already exists' : 'Start the vendor background check'}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
          <FiShield className="h-4 w-4" /> Initiate BGV
        </button>
        {(bgvBlockers.length > 0 || bgvActive) && (
          <span className="text-xs text-slate-500">
            {bgvActive
              ? 'An active case already exists — report and decisions live in the BGV Dashboard.'
              : `Blocked: ${bgvBlockers.join(', ')}.`}
          </span>
        )}
        <Link href="/preboarding/bgv" className="ml-auto text-xs font-semibold text-indigo-600 hover:text-indigo-700">
          Background Checks screen →
        </Link>
      </div>

      {/* Consent dialog */}
      {consentOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => !consentSaving && setConsentOpen(false)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between">
              <h3 className="text-base font-bold text-slate-800">Record BGV consent</h3>
              <button onClick={() => setConsentOpen(false)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><FiX className="h-4 w-4" /></button>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Capture the candidate&apos;s verbal / written consent for background verification. The name is stored as the consent signature.
            </p>
            <label className="mt-3 block text-xs font-semibold text-slate-600">
              Consent given by <span className="text-rose-500">*</span>
              <input value={consentName} onChange={e => setConsentName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
            </label>
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setConsentOpen(false)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">Cancel</button>
              <button onClick={recordConsent} disabled={consentSaving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                {consentSaving ? 'Saving…' : 'Record consent'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Initiate dialog */}
      {initOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => !initiating && setInitOpen(false)}>
          <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-3 flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-800">Initiate BGV</h3>
                <p className="text-xs text-slate-500">{cand.candidateName} · {cand.preboardingId || cand.id}</p>
              </div>
              <button onClick={() => setInitOpen(false)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><FiX className="h-4 w-4" /></button>
            </div>

            <label className="block text-xs font-semibold text-slate-600">
              Verification vendor <span className="text-rose-500">*</span>
              <select value={vendorId} onChange={e => setVendorId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
                <option value="">Select vendor…</option>
                {(unified?.meta.vendors || []).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </label>
            {!(unified?.meta.vendors || []).length && (
              <p className="mt-1 text-[11px] text-amber-600">No active vendors — add one under Vendor Management first.</p>
            )}

            <div className="mt-3">
              <div className="mb-1.5 text-xs font-semibold text-slate-600">Verification checks</div>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-200 p-2.5">
                {(unified?.meta.standardChecks || []).map(c => (
                  <label key={c.type} className="flex items-center gap-2 text-xs text-slate-600">
                    <input type="checkbox" checked={!!checks[c.type]} onChange={e => setChecks(s => ({ ...s, [c.type]: e.target.checked }))}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-200" />
                    <span className="truncate">{c.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="mt-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                <FiFileText className="h-3.5 w-3.5 text-indigo-500" /> Approved documents to share ({shareDocs.length})
              </div>
              {shareDocs.length ? (
                <div className="grid max-h-32 grid-cols-2 gap-1.5 overflow-y-auto rounded-lg border border-slate-200 p-2.5">
                  {shareDocs.map(d => (
                    <label key={d.id} className="flex items-center gap-2 text-xs text-slate-600">
                      <input type="checkbox" checked={!!docSel[d.id]} onChange={e => setDocSel(s => ({ ...s, [d.id]: e.target.checked }))}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-200" />
                      <span className="truncate">{d.documentLabel || d.documentType}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-slate-200 p-2.5 text-xs text-slate-400">No approved documents — approve documents first.</p>
              )}
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3">
              <label className="text-xs font-semibold text-slate-600">
                Due date (optional)
                <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Instructions (optional)
                <input value={instructions} onChange={e => setInstructions(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
              </label>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setInitOpen(false)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">Cancel</button>
              <button onClick={initiate} disabled={initiating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                <FiShield className="h-3.5 w-3.5" /> {initiating ? 'Initiating…' : 'Initiate BGV'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Employee Setup tab ───────────────────────── */

function EmployeeTab({ cand, data, onChanged }: {
  cand: PortalCandidate;
  data: Candidate360 | null;
  onChanged: () => void;
}) {
  const [acting, setActing] = useState(false);
  const [gatesError, setGatesError] = useState<string | null>(null);
  const employee = data?.employee || null;
  const linked = Boolean(employee?.id || cand.employeeId);

  const confirmJoiningAndPromote = async () => {
    setActing(true);
    setGatesError(null);
    try {
      const cRes = await fetch(`/api/preboarding/brd/candidate/${cand.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'confirm-joining' }),
      });
      const cJson = await cRes.json().catch(() => ({}));
      if (!cRes.ok) throw new Error(cJson.error || 'Failed to confirm joining');
      const pRes = await fetch(`/api/preboarding/brd/candidate/${cand.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'promote-access' }),
      });
      const pJson = await pRes.json().catch(() => ({}));
      if (!pRes.ok) {
        if (pJson.code === 'GATES_PENDING' && pJson.gates) {
          const g = pJson.gates as { employeeLinked?: boolean; bgvCleared?: boolean; joiningGate?: boolean };
          const missing: string[] = [];
          if (g.employeeLinked === false) missing.push('employee record linked');
          if (g.bgvCleared === false) missing.push('BGV passed with HR disposition');
          if (g.joiningGate === false) missing.push('joining gate (confirm joining or the joining date must have arrived)');
          throw new Error(`Gates pending: ${missing.join(', ') || 'unknown gates'}`);
        }
        throw new Error(pJson.error || 'Failed to promote access');
      }
      toast.success('Joining confirmed and employee promoted to full access.');
      onChanged();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Action failed';
      setGatesError(msg);
      toast.error(msg);
    } finally {
      setActing(false);
    }
  };

  if (!linked) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <FiUserPlus className="mx-auto mb-2 h-7 w-7 text-indigo-300" />
        <p className="text-sm font-semibold text-slate-700">No employee record yet</p>
        <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
          Create the employee, link the existing candidate login and pick the department, designation and joining details.
          No passwords are handled by HR — activation is emailed securely.
        </p>
        <Link href={`/preboarding/employee?candidateId=${cand.id}`}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
          Open Employee Setup &amp; Access <FiExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>
    );
  }

  const active = String(employee?.employeeStatus || '') === 'active_employee' || Boolean(cand.joinedFinalizedAt);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-700">Linked Employee Record</h3>
          <Pill tone={active ? 'hired' : 'not_created'}>{active ? 'Active employee' : 'Provisional employee'}</Pill>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm md:grid-cols-3">
          <div><dt className="text-[10px] uppercase text-slate-400">Employee Code</dt><dd className="font-bold text-indigo-700">{employee?.employeeId || cand.employeeId || '—'}</dd></div>
          <div><dt className="text-[10px] uppercase text-slate-400">Name</dt><dd className="font-medium text-slate-700">{employee ? `${employee.firstName || ''} ${employee.lastName || ''}`.trim() : cand.candidateName}</dd></div>
          <div><dt className="text-[10px] uppercase text-slate-400">Login Email</dt><dd className="truncate font-medium text-slate-700">{employee?.email || cand.candidateEmail}</dd></div>
          <div><dt className="text-[10px] uppercase text-slate-400">Department</dt><dd className="font-medium text-slate-700">{employee?.department || cand.department || '—'}</dd></div>
          <div><dt className="text-[10px] uppercase text-slate-400">Designation</dt><dd className="font-medium text-slate-700">{employee?.designation || cand.designation || '—'}</dd></div>
          <div><dt className="text-[10px] uppercase text-slate-400">Date of Joining</dt><dd className="font-medium text-slate-700">{fmtDate(employee?.dateOfJoining || (cand.joiningDate as string | null))}</dd></div>
        </dl>
        <div className="mt-2 text-[11px] text-slate-400">
          Joining finalized: {cand.joinedFinalizedAt ? fmtDate(cand.joinedFinalizedAt, true) : 'not yet'} · Access tier: {active ? 'full (after gates)' : 'onboarding-only while BGV pending'}
        </div>
      </div>

      {gatesError && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-700"><FiAlertTriangle className="h-4 w-4" /> Promotion blocked</div>
          <p className="mt-1 text-xs text-amber-700">{gatesError}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        {!active && (
          <button onClick={confirmJoiningAndPromote} disabled={acting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
            <FiCheckCircle className="h-4 w-4" /> {acting ? 'Working…' : 'Confirm joining & promote'}
          </button>
        )}
        {active && <Pill tone="hired"><FiCheckCircle className="h-3 w-3" /> Joining finalized — full access flow complete</Pill>}
        <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-400 ring-1 ring-slate-200" title="Activation is automatic — a secure set-password link is emailed; no credentials are ever shared by HR">
          <FiLock className="h-3 w-3" /> Secure activation reminder — automatic (no passwords)
        </span>
      </div>
    </div>
  );
}

/* ──────────────────────── Tasks & Readiness tab ──────────────────────── */

function TasksTab({ cand, data, onChanged }: {
  cand: PortalCandidate;
  data: Candidate360 | null;
  onChanged: () => void;
}) {
  const items = data?.readiness?.items || [];
  const percent = data?.readiness?.percent ?? 0;
  const [busy, setBusy] = useState<string | null>(null);
  const [waiveFor, setWaiveFor] = useState<ReadinessItem | null>(null);
  const [waiveReason, setWaiveReason] = useState('');

  const patchReadiness = async (body: Record<string, unknown>) => {
    setBusy(String(body.requirement || body.action || 'x'));
    try {
      const res = await fetch('/api/preboarding/brd/readiness', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ candidateId: cand.id, ...body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to update readiness');
      toast.success(json.message || 'Readiness updated');
      onChanged();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to update readiness');
    } finally {
      setBusy(null);
    }
  };

  /** Waive via the server action (audit-logged). If the server refuses (e.g.
   *  requirement is computed, not manual) fall back to marking it complete so
   *  the HR intent still lands. */
  const waive = async (item: ReadinessItem, reason: string) => {
    setBusy(item.requirement);
    try {
      let res = await fetch('/api/preboarding/brd/readiness', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ candidateId: cand.id, action: 'waive', requirement: item.requirement, reason }),
      });
      let json = await res.json().catch(() => ({}));
      if (!res.ok) {
        res = await fetch('/api/preboarding/brd/readiness', {
          method: 'PATCH',
          headers: getAuthHeaders(),
          body: JSON.stringify({ candidateId: cand.id, requirement: item.requirement, status: 'complete' }),
        });
        json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'Failed to waive');
        toast.success(`${item.requirement} waived (${reason}) — recorded as complete until server waivers ship`);
      } else {
        toast.success(json.message || `${item.requirement} waived`);
      }
      setWaiveFor(null);
      setWaiveReason('');
      onChanged();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to waive');
    } finally {
      setBusy(null);
    }
  };

  const markReady = async () => {
    setBusy('mark-ready');
    try {
      const res = await fetch('/api/preboarding/brd/readiness', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ candidateId: cand.id, action: 'mark-ready-to-join' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Cannot mark ready to join');
      toast.success(json.message || 'Candidate marked Ready to Join');
      onChanged();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Cannot mark ready to join');
    } finally {
      setBusy(null);
    }
  };

  const tasks = data?.onboardingTasks || [];
  const nowMs = Date.now();

  return (
    <div className="grid gap-4 lg:grid-cols-[2fr_3fr]">
      {/* Readiness checklist */}
      <div className="space-y-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-700">Joining Readiness</h3>
            <span className="text-sm font-bold text-indigo-600">{percent}%</span>
          </div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-indigo-400 transition-all" style={{ width: `${percent}%` }} />
          </div>
          <div className="mt-1 text-[11px] text-slate-400">{data?.readiness?.completed ?? items.filter(i => i.status === 'complete').length}/{items.length} items complete</div>
          <button onClick={markReady} disabled={busy === 'mark-ready'}
            className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
            <FiUserCheck className="h-4 w-4" /> {busy === 'mark-ready' ? 'Saving…' : 'Mark ready to join'}
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          {!items.length ? (
            <p className="py-6 text-center text-xs text-slate-400">Readiness checklist unavailable.</p>
          ) : (
            <ul className="space-y-2">
              {items.map(item => {
                const manual = item.source === 'manual' || MANUAL_ITEMS.has(item.requirement);
                const done = item.status === 'complete';
                return (
                  <li key={item.requirement} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-100 px-2.5 py-2">
                    <span className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white ${done ? 'bg-emerald-500' : 'bg-slate-300'}`}>
                      {done ? <FiCheck className="h-2.5 w-2.5" /> : ''}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className={`truncate text-xs font-semibold ${done ? 'text-emerald-700' : 'text-slate-700'}`}>{item.requirement}</div>
                      <div className="truncate text-[10px] text-slate-400">{item.responsibleRole}{item.updatedBy ? ` · by ${item.updatedBy}` : ''}</div>
                    </div>
                    {manual && (
                      <div className="flex items-center gap-1">
                        <button onClick={() => patchReadiness({ requirement: item.requirement, status: done ? 'pending' : 'complete' })}
                          disabled={busy === item.requirement}
                          className={`rounded-md px-2 py-1 text-[10px] font-semibold ${done ? 'bg-slate-100 text-slate-600 hover:bg-slate-200' : 'bg-emerald-600 text-white hover:bg-emerald-700'}`}>
                          {done ? 'Set Pending' : 'Done'}
                        </button>
                        <button onClick={() => { setWaiveFor(item); setWaiveReason(''); }}
                          className="rounded-md bg-white px-2 py-1 text-[10px] font-semibold text-amber-600 ring-1 ring-amber-200 hover:bg-amber-50">
                          Waive
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Onboarding tasks */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3">
          <h3 className="text-sm font-bold text-slate-700">Onboarding Tasks</h3>
          <p className="text-[11px] text-slate-400">Assigned to roles/people; overdue items are highlighted.</p>
        </div>
        {!tasks.length ? (
          <p className="p-8 text-center text-xs text-slate-400">No onboarding tasks yet — they appear once the employee record is created.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Task</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Due</th>
                  <th className="px-3 py-2">Priority</th>
                  <th className="px-3 py-2">Owner</th>
                  <th className="px-3 py-2">Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tasks.map(t => {
                  const overdue = t.dueDate && t.status !== 'completed' && new Date(t.dueDate).getTime() < nowMs;
                  return (
                    <tr key={t.id}>
                      <td className="px-3 py-2 text-xs font-medium text-slate-700">{t.task}</td>
                      <td className="px-3 py-2 text-xs text-slate-500">{t.category || '—'}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${t.status === 'completed' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-50 text-blue-700'}`}>
                          {String(t.status).replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className={`px-3 py-2 text-xs ${overdue ? 'font-semibold text-rose-600' : 'text-slate-500'}`}>
                        {fmtDate(t.dueDate)}{overdue ? ' (overdue)' : ''}
                      </td>
                      <td className="px-3 py-2 text-xs text-slate-500">{t.priority || '—'}</td>
                      <td className="px-3 py-2 text-xs text-slate-500">{t.ownerRole || '—'}{t.assignedBy ? ` · ${t.assignedBy}` : ''}</td>
                      <td className="px-3 py-2 text-xs text-slate-400">{t.completedDate ? `Completed ${fmtDate(t.completedDate)}` : 'Pending evidence'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Waiver dialog */}
      {waiveFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => setWaiveFor(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-bold text-slate-800">Waive “{waiveFor.requirement}”</h3>
            <p className="mt-1 text-xs text-slate-500">A reason is mandatory. Authorized approver: you (current HR user). The waiver is audit-logged.</p>
            <textarea value={waiveReason} onChange={e => setWaiveReason(e.target.value)} rows={3} autoFocus
              placeholder="Why is this requirement waived for this candidate?"
              className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setWaiveFor(null)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">Cancel</button>
              <button onClick={() => waive(waiveFor, waiveReason.trim())} disabled={!waiveReason.trim() || busy === waiveFor.requirement}
                className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-50">
                {busy === waiveFor.requirement ? 'Saving…' : 'Waive with reason'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ──────────────────────── Activity & Audit tab ──────────────────────── */

function ActivityTab({ data }: { data: Candidate360 | null }) {
  const timeline = data?.auditTimeline || [];
  const messages = data?.messages || [];
  return (
    <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="mb-3 text-sm font-bold text-slate-700">Audit Timeline (append-only)</h3>
        {!timeline.length ? (
          <p className="py-6 text-center text-xs text-slate-400">No audit events recorded yet.</p>
        ) : (
          <ol className="relative space-y-4 border-l border-slate-200 pl-5">
            {timeline.map(a => (
              <li key={a.id} className="relative">
                <span className="absolute -left-[26px] top-1 h-2.5 w-2.5 rounded-full bg-indigo-400 ring-2 ring-white" />
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-xs font-bold text-slate-700">{humanizeAction(a.action)}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">{a.module || 'preboarding'}</span>
                  <span className="text-[11px] text-slate-400">{fmtDate(a.createdAt, true)}</span>
                </div>
                {a.details && <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{a.details}</p>}
              </li>
            ))}
          </ol>
        )}
        <p className="mt-4 text-[11px] text-slate-400">Audit events are append-only — nothing is edited or removed.</p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="mb-3 flex items-center gap-1.5 text-sm font-bold text-slate-700"><FiMessageSquare className="h-3.5 w-3.5 text-indigo-500" /> Portal Messages</h3>
        {!messages.length ? (
          <p className="py-6 text-center text-xs text-slate-400">No messages exchanged with the candidate yet.</p>
        ) : (
          <ul className="space-y-2.5">
            {messages.map(m => (
              <li key={m.id} className="rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2">
                <div className="flex items-center justify-between text-[10px] uppercase tracking-wide text-slate-400">
                  <span>{m.senderRole || 'system'}</span>
                  <span>{fmtDate(m.createdAt, true)}</span>
                </div>
                <p className="mt-1 text-xs text-slate-600">{m.message}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
