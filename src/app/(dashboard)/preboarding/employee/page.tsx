'use client';

/**
 * PB-12 — EMPLOYEE SETUP & ACCESS (Step 4) — indigo theme.
 *
 * NO passwords, ever. Creating the employee issues the next auto employee
 * code, links the EXISTING candidate login (or sends a secure set-password
 * activation link) and marks the hire provisional until the gates (BGV +
 * joining) promote it to active/full access. Provisional rows get a
 * "Confirm joining & promote" quick action that surfaces any pending gates.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'next/navigation';
import { FiSearch, FiUserPlus, FiX, FiMail, FiCheckCircle, FiClock, FiAlertTriangle, FiLock, FiShield } from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, PbShell, Avatar, Pill, getAuthHeaders, fmtDate, BgvPill, AccessPill,
} from '@/components/preboarding/pb-ui';

type Filter = 'all' | 'not_created' | 'provisional' | 'hired';

interface Prefill {
  candidate: {
    id: string; candidateName: string; candidateEmail: string; candidatePhone: string | null;
    jobTitle: string | null; companyEmail: string | null;
    departmentId: string | null; designationId: string | null; reportingManagerId: string | null;
    employmentType: string | null; workMode: string | null; workLocation: string | null;
    dateOfJoining: string | null; ctc: number | null;
    bgvStatus: string; onboardingStatus: string; employeeLinked: boolean;
  };
  nextEmployeeCode: string;
  readiness: {
    documentsTotal: number; documentsApproved: number; allDocsApproved: boolean;
    blockers: Array<{ documentLabel?: string }>; canCreate: boolean;
    bgvTiming: 'parallel' | 'strict'; bgvStatus: string; bgvBlocking: boolean; alreadyLinked: boolean;
  };
  options: {
    departments: Array<{ id: string; name: string }>;
    designations: Array<{ id: string; title: string }>;
    managers: Array<{ id: string; name: string; employeeId?: string }>;
  };
}

interface CreateResult {
  employeeCode: string;
  loginEmail: string;
  emailSent: boolean;
  activationLink: string | null;
  employeeStatus: string;
  promotion: { promoted: boolean; gates?: { employeeLinked: boolean; bgvCleared: boolean; joiningGate: boolean } } | null;
  accessTier: string | null;
}

/** Unified rows carry a few fields the shared type does not declare yet. */
type Row = PbRow & {
  provisional?: boolean;
  joiningGatePassed?: boolean;
  consentRecorded?: boolean;
};

/** Inner component — needs Suspense above it because it reads ?candidateId=. */
function CreateEmployeeInner() {
  const params = useSearchParams();
  const candidateParam = params.get('candidateId') || '';

  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [active, setActive] = useState<PbRow | null>(null);
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  const [prefillLoading, setPrefillLoading] = useState(false);

  // create form state (NO password field by design)
  const [companyEmail, setCompanyEmail] = useState('');
  const [deptId, setDeptId] = useState('');
  const [desigId, setDesigId] = useState('');
  const [mgrId, setMgrId] = useState('');
  const [location, setLocation] = useState('');
  const [employmentType, setEmploymentType] = useState('full_time');
  const [workMode, setWorkMode] = useState('office');
  const [doj, setDoj] = useState('');

  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<CreateResult | null>(null);
  /** Per-row busy state for the "Confirm joining & promote" quick action. */
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [promoteError, setPromoteError] = useState<{ id: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/preboarding/brd/unified', { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load');
      setData(json);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [load]);

  const rows = useMemo(() => ((data?.rows || []) as Row[]).filter(r => r.source === 'preboarding'), [data]);
  const filtered = useMemo(() => {
    let out = rows;
    if (filter === 'not_created') out = out.filter(r => !r.hired && !r.provisional);
    if (filter === 'provisional') out = out.filter(r => Boolean(r.provisional) && !r.hired);
    if (filter === 'hired') out = out.filter(r => r.hired);
    const s = search.trim().toLowerCase();
    if (s) out = out.filter(r => [r.candidateName, r.candidateEmail, r.preboardingId, r.employeeCode].some(v => String(v || '').toLowerCase().includes(s)));
    return out;
  }, [rows, filter, search]);

  const counts = {
    all: rows.length,
    not_created: rows.filter(r => !r.hired && !r.provisional).length,
    provisional: rows.filter(r => Boolean(r.provisional) && !r.hired).length,
    hired: rows.filter(r => r.hired).length,
  };

  const openCreate = useCallback(async (r: PbRow) => {
    setActive(r);
    setResult(null);
    setPrefill(null);
    setPrefillLoading(true);
    try {
      const res = await fetch(`/api/onboarding/convert-to-employee?preboardingCandidateId=${r.id}`, { headers: getAuthHeaders() });
      const json: Prefill = await res.json();
      if (!res.ok) throw new Error((json as unknown as { error?: string }).error || 'Failed to load prefill');
      setPrefill(json);
      setCompanyEmail(json.candidate.companyEmail || '');
      setDeptId(json.candidate.departmentId || '');
      setDesigId(json.candidate.designationId || '');
      setMgrId(json.candidate.reportingManagerId || '');
      setLocation(json.candidate.workLocation || '');
      setEmploymentType(json.candidate.employmentType || 'full_time');
      setWorkMode(json.candidate.workMode || 'office');
      setDoj(json.candidate.dateOfJoining ? new Date(json.candidate.dateOfJoining).toISOString().slice(0, 10) : '');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load candidate details');
      setActive(null);
    } finally {
      setPrefillLoading(false);
    }
  }, [load]);

  /** Deep-link support: /preboarding/employee?candidateId=<id> (linked from the
   *  candidate profile Employee tab and the Tasks & Readiness blockers) opens
   *  the setup dialog for that candidate automatically once rows arrive.
   *  Uses a ref (not state) + deferred callback so no setState runs in the
   *  effect body — same pattern as the deferred load() calls above. */
  const autoOpenedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!candidateParam || loading || autoOpenedRef.current === candidateParam) return;
    autoOpenedRef.current = candidateParam;
    const t = setTimeout(() => {
      const r = rows.find(x => x.id === candidateParam);
      if (!r) return;
      if (r.hired || r.provisional) {
        toast.error(`${r.candidateName} already has an employee record — promote from the row or the profile.`);
        return;
      }
      void openCreate(r);
    }, 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [candidateParam, loading, rows, openCreate]);

  const createEmployee = async () => {
    if (!active || !prefill) return;
    setCreating(true);
    try {
      const res = await fetch('/api/onboarding/convert-to-employee', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          preboardingCandidateId: active.id,
          companyEmail: companyEmail || undefined,
          departmentId: deptId || undefined,
          designationId: desigId || undefined,
          reportingManagerId: mgrId || undefined,
          dateOfJoining: doj || undefined,
          employmentType: employmentType || undefined,
          workMode: workMode || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to create employee');
      setResult({
        employeeCode: json.employeeCode,
        loginEmail: json.loginEmail,
        emailSent: Boolean(json.emailSent),
        activationLink: json.activationLink || null,
        employeeStatus: json.employeeStatus || 'provisional_employee',
        promotion: json.promotion || null,
        accessTier: json.accessTier || null,
      });
      await load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to create employee');
    } finally {
      setCreating(false);
    }
  };

  /** Quick action on provisional rows: confirm joining, then promote. */
  const confirmAndPromote = async (r: PbRow) => {
    setPromotingId(r.id);
    setPromoteError(null);
    try {
      const cRes = await fetch(`/api/preboarding/brd/candidate/${r.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'confirm-joining' }),
      });
      const cJson = await cRes.json().catch(() => ({}));
      if (!cRes.ok) throw new Error(cJson.error || 'Failed to confirm joining');
      const pRes = await fetch(`/api/preboarding/brd/candidate/${r.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'promote-access' }),
      });
      const pJson = await pRes.json().catch(() => ({}));
      if (!pRes.ok) {
        if (pJson.code === 'GATES_PENDING' && pJson.gates) {
          const g = pJson.gates as { employeeLinked?: boolean; bgvCleared?: boolean; joiningGate?: boolean };
          const missing: string[] = [];
          if (g.employeeLinked === false) missing.push('employee linked');
          if (g.bgvCleared === false) missing.push('BGV passed');
          if (g.joiningGate === false) missing.push('joining gate');
          throw new Error(`Gates pending: ${missing.join(', ') || 'unknown gates'}`);
        }
        throw new Error(pJson.error || 'Failed to promote access');
      }
      toast.success(`${r.candidateName}: joining confirmed, promoted to full access.`);
      await load();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Action failed';
      setPromoteError({ id: r.id, message: msg });
      toast.error(msg);
    } finally {
      setPromotingId(null);
    }
  };

  const chip = (key: Filter, label: string, count: number) => (
    <button key={key} onClick={() => setFilter(key)}
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition
        ${filter === key ? 'bg-indigo-600 text-white shadow-sm' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}>
      {label}
      <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${filter === key ? 'bg-white/25' : 'bg-slate-100'}`}>{count}</span>
    </button>
  );

  const bgvTiming = data?.meta.bgvTiming || 'parallel';

  return (
    <div className="space-y-4">
      <PbShell
        title="Employee Setup & Access"
        subtitle="Step 4 — create the employee, link the existing login and promote access when the gates are met (no passwords)"
        current="employee"
        done={['invitation', 'documents', 'bgv']}
        onRefresh={load}
        refreshing={loading}
      />

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {chip('all', 'All', counts.all)}
        {chip('not_created', 'Not Created', counts.not_created)}
        {chip('provisional', 'Provisional', counts.provisional)}
        {chip('hired', 'Hired / Active', counts.hired)}
        <div className="relative ml-auto">
          <FiSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, EmpID…"
            className="w-56 rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100" />
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="min-w-full divide-y divide-slate-100 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Candidate</th>
              <th className="px-4 py-3">Documents</th>
              <th className="px-4 py-3">BGV</th>
              <th className="px-4 py-3">Employee</th>
              <th className="px-4 py-3">Access</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-400">Loading…</td></tr>
            ) : !filtered.length ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center">
                  <p className="text-sm font-medium text-slate-600">No candidates{filter !== 'all' ? ' in this filter' : ''}</p>
                  <p className="mt-1 text-xs text-slate-400">Employees are created from preboarding candidates whose documents are approved.</p>
                </td>
              </tr>
            ) : filtered.map(r => {
              const docsOk = r.docsTotal > 0 && r.docsApproved === r.docsTotal;
              const isProvisional = Boolean(r.provisional) && !r.hired;
              return (
                <tr key={r.key} className="hover:bg-indigo-50/40">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={r.candidateName} />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-800">
                          {r.candidateName}
                          {r.preboardingId && <span className="ml-1.5 text-[10px] font-normal text-slate-400">{r.preboardingId}</span>}
                        </div>
                        <div className="truncate text-xs text-slate-400">{r.jobTitle || r.candidateEmail}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`text-xs font-semibold ${docsOk ? 'text-emerald-600' : 'text-slate-500'}`}>{r.docsApproved}/{r.docsTotal} approved</span>
                  </td>
                  <td className="px-4 py-3"><BgvPill r={r} /></td>
                  <td className="px-4 py-3">
                    {r.hired ? (
                      <div>
                        <div className="text-xs font-bold text-indigo-700">{r.employeeCode || 'Employee'}</div>
                        <div className="text-[11px] text-slate-400">Joined {fmtDate(r.hiredAt)}</div>
                      </div>
                    ) : isProvisional ? (
                      <div>
                        <div className="text-xs font-bold text-teal-700">{r.employeeCode || 'Employee'}</div>
                        <div className="text-[11px] text-slate-400">Provisional — onboarding only</div>
                      </div>
                    ) : (
                      <Pill tone="not_created"><FiClock className="h-3 w-3" /> Not Created</Pill>
                    )}
                  </td>
                  <td className="px-4 py-3"><AccessPill r={r} /></td>
                  <td className="px-4 py-3 text-right">
                    {r.hired ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600"><FiCheckCircle className="h-3 w-3" /> Hired</span>
                    ) : isProvisional ? (
                      <div className="inline-flex flex-col items-end gap-1">
                        <button onClick={() => confirmAndPromote(r)} disabled={promotingId === r.id}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-60">
                          <FiCheckCircle className="h-3 w-3" /> {promotingId === r.id ? 'Working…' : 'Confirm joining & promote'}
                        </button>
                        {promoteError?.id === r.id && (
                          <span className="max-w-56 text-right text-[10px] font-medium text-amber-600">{promoteError.message}</span>
                        )}
                      </div>
                    ) : docsOk ? (
                      <button onClick={() => openCreate(r)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                        <FiUserPlus className="h-3 w-3" /> Create Employee
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">{r.docsTotal === 0 ? 'Awaiting documents' : 'Documents pending'}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Create popup — NO password anywhere */}
      {active && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => !creating && setActive(null)}>
          <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-3 flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-800">Create Employee</h3>
                <p className="text-xs text-slate-500">{active.candidateName} · {active.preboardingId}</p>
              </div>
              <button onClick={() => setActive(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><FiX className="h-4 w-4" /></button>
            </div>

            {result ? (
              <div className="rounded-xl bg-emerald-50 p-4 text-center">
                <FiCheckCircle className="mx-auto mb-2 h-8 w-8 text-emerald-600" />
                <div className="text-lg font-bold text-emerald-700">{result.employeeCode} — created</div>
                <p className="mt-1 text-xs text-emerald-700">Login email: {result.loginEmail}</p>
                <p className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                  <FiMail className="h-3 w-3" /> {result.emailSent
                    ? 'Secure activation email sent — the employee sets their own password'
                    : 'Email could not be sent'}
                </p>
                <p className="mt-1 text-xs text-emerald-700">
                  Status: {result.employeeStatus === 'active_employee' ? 'Active employee' : 'Provisional employee'} ·
                  Access tier: {result.accessTier || 'onboarding-only while BGV pending'}
                </p>
                {result.activationLink && (
                  <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-left text-xs text-amber-800">
                    <div className="font-bold"><FiAlertTriangle className="mr-1 inline h-3 w-3" /> Email failed — activation link (share via secure channel only)</div>
                    <div className="mt-1 break-all font-mono text-[10px]">{result.activationLink}</div>
                  </div>
                )}
                {result.promotion && !result.promotion.promoted && (
                  <p className="mt-2 text-xs text-amber-700">
                    Record stays provisional until BGV pass + joining gate — promote from the profile or the table above.
                  </p>
                )}
                <button onClick={() => setActive(null)} className="mt-3 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">Done</button>
              </div>
            ) : prefillLoading ? (
              <div className="p-8 text-center text-sm text-slate-400">Loading…</div>
            ) : prefill ? (
              <>
                {prefill.readiness.bgvBlocking && (
                  <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700">
                    <FiAlertTriangle className="mr-1 inline h-3.5 w-3.5" />
                    Strict BGV timing is ON (Settings): BGV must be passed before creating the employee.
                  </div>
                )}
                {!prefill.readiness.allDocsApproved && (
                  <div className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                    All documents must be approved first — not approved: {prefill.readiness.blockers.map(b => b.documentLabel).join(', ') || 'unknown'}
                  </div>
                )}

                {/* Prefilled accepted candidate data */}
                <div className="mb-3 rounded-lg bg-slate-50 px-3 py-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Accepted candidate (prefilled)</div>
                  <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-600 md:grid-cols-3">
                    <div><span className="text-slate-400">Name:</span> <b>{prefill.candidate.candidateName}</b></div>
                    <div className="truncate"><span className="text-slate-400">Email:</span> {prefill.candidate.candidateEmail}</div>
                    <div><span className="text-slate-400">Phone:</span> {prefill.candidate.candidatePhone || '—'}</div>
                    <div><span className="text-slate-400">Role:</span> {prefill.candidate.jobTitle || '—'}</div>
                    <div><span className="text-slate-400">CTC:</span> {prefill.candidate.ctc ?? '—'}</div>
                    <div><span className="text-slate-400">BGV:</span> {prefill.candidate.bgvStatus}</div>
                  </div>
                </div>

                {/* Auto employee ID preview */}
                <div className="mb-3 rounded-lg bg-indigo-50 px-3 py-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-indigo-500">Employee ID (auto)</div>
                  <div className="text-xl font-bold text-indigo-700">{prefill.nextEmployeeCode}</div>
                  <div className="text-[11px] text-indigo-500">Continues automatically from the last employee number</div>
                </div>

                {/* Identity link preview */}
                <div className="mb-3 rounded-lg border border-indigo-100 bg-white px-3 py-2 text-xs text-slate-600 ring-1 ring-indigo-100">
                  <FiLock className="mr-1 inline h-3 w-3 text-indigo-500" />
                  <b>Existing candidate login will be linked</b> — no new account is created and no password is set or changed by HR.
                </div>

                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  <label className="text-xs font-semibold text-slate-600">
                    Department
                    <select value={deptId} onChange={e => setDeptId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
                      <option value="">Select…</option>
                      {prefill.options.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Designation
                    <select value={desigId} onChange={e => setDesigId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
                      <option value="">Select…</option>
                      {prefill.options.designations.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Manager
                    <select value={mgrId} onChange={e => setMgrId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
                      <option value="">None</option>
                      {prefill.options.managers.map(m => <option key={m.id} value={m.id}>{m.name}{m.employeeId ? ` (${m.employeeId})` : ''}</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Joining date
                    <input type="date" value={doj} onChange={e => setDoj(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Employment type
                    <select value={employmentType} onChange={e => setEmploymentType(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
                      {['full_time', 'part_time', 'contract', 'intern'].map(v => <option key={v} value={v}>{v.replace('_', ' ')}</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Work mode
                    <select value={workMode} onChange={e => setWorkMode(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
                      {['office', 'hybrid', 'remote'].map(v => <option key={v} value={v}>{v}</option>)}
                    </select>
                  </label>
                  <label className="col-span-2 text-xs font-semibold text-slate-600 md:col-span-1">
                    Work location
                    <input value={location} onChange={e => setLocation(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
                  </label>
                  <label className="col-span-2 text-xs font-semibold text-slate-600 md:col-span-2">
                    Company email (optional — defaults to the candidate email for the login)
                    <input value={companyEmail} onChange={e => setCompanyEmail(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
                  </label>
                </div>

                {/* BGV mode + access tier preview */}
                <div className="mt-3 grid gap-2 md:grid-cols-2">
                  <div className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                    <FiShield className="mr-1 inline h-3 w-3 text-indigo-500" />
                    BGV mode: <b>{bgvTiming === 'strict' ? 'Strict (BGV must pass before promotion)' : 'Parallel (BGV runs while the employee is provisional)'}</b>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                    <FiLock className="mr-1 inline h-3 w-3 text-indigo-500" />
                    Access tier: <b>{bgvTiming === 'strict' && !prefill.readiness.allDocsApproved ? 'Blocked until gates' : 'Onboarding-only while BGV pending — full access after gates'}</b>
                  </div>
                </div>

                <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
                  <b>Secure activation:</b> a secure set-password link is emailed — no credentials in email.
                  {' '}<b>Duplicate protection:</b> the server refuses a second employee record for the same candidate.
                </div>

                <div className="mt-4 flex justify-end gap-2">
                  <button onClick={() => setActive(null)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">Cancel</button>
                  <button onClick={createEmployee} disabled={creating}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                    <FiUserPlus className="h-3.5 w-3.5" /> {creating ? 'Creating…' : 'Create Employee & Send Activation'}
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

export default function CreateEmployeePage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-slate-400">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-500" /> Loading employee setup…
      </div>
    }>
      <CreateEmployeeInner />
    </Suspense>
  );
}
