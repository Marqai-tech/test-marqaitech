'use client';

/**
 * PREBOARDING STEP 4 — CREATE EMPLOYEE (Tab 5).
 *
 * ALL candidates are listed with their employee status (Not Created / Created
 * with the auto Employee ID). "Create Employee" issues the next MarqNNN code
 * (auto — continues from the last employee), sets the HR-created password,
 * emails the invitation and marks the candidate HIRED. If the tenant enabled
 * strict BGV timing in Settings, creation is blocked until BGV is passed.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { FiUserPlus, FiX, FiMail, FiLock, FiCheckCircle, FiClock, FiAlertTriangle, FiRefreshCw, FiEye, FiEyeOff } from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, PbShell, Avatar, Pill, getAuthHeaders, fmtDate, BgvPill, AccessPill,
  Chip, Card, CardHead, Btn, SearchBox, PbTable, PbTh, PbTd,
} from '@/components/preboarding/pb-ui';

type Filter = 'all' | 'not_created' | 'full_access' | 'not_full_access';

interface Prefill {
  candidate: { candidateName: string; candidateEmail: string; jobTitle: string | null; departmentId: string | null; designationId: string | null; reportingManagerId: string | null; dateOfJoining: string | null; bgvStatus: string };
  nextEmployeeCode: string;
  readiness: { documentsTotal: number; documentsApproved: number; allDocsApproved: boolean; blockers: Array<{ documentLabel?: string }>; canCreate: boolean; bgvTiming: 'parallel' | 'strict'; bgvStatus: string; bgvBlocking: boolean; alreadyLinked: boolean };
  options: { departments: Array<{ id: string; name: string }>; designations: Array<{ id: string; title: string }>; managers: Array<{ id: string; name: string; employeeId?: string }> };
}

function suggestPassword(name: string): string {
  const base = String(name || 'Welcome').replace(/[^a-zA-Z]/g, '').slice(0, 6) || 'Welcome';
  return `${base}@${new Date().getFullYear()}`;
}

export default function CreateEmployeePage() {
  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('not_created');
  const [active, setActive] = useState<PbRow | null>(null);
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  const [prefillLoading, setPrefillLoading] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [employeeCode, setEmployeeCode] = useState('');
  const [deptId, setDeptId] = useState('');
  const [desigId, setDesigId] = useState('');
  const [mgrId, setMgrId] = useState('');
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<{ employeeCode: string; loginEmail: string; emailSent: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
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
    let active = true;
    void Promise.resolve().then(() => { if (active) return load(); });
    return () => { active = false; };
  }, [load]);

  const rows = useMemo(() => (data?.rows || []).filter(r => r.source === 'preboarding' && !r.cancelled && !r.didNotJoin && (r.hired || (r.profileSubmitted && r.docsTotal > 0 && r.docsApproved === r.docsTotal && r.bgvInitiated && !r.bgvFailed && (data?.meta.bgvTiming !== 'strict' || r.bgvPassed)))), [data]);
  const filtered = useMemo(() => {
    let out = rows;
    if (filter === 'not_created') out = out.filter(r => !r.hired);
    if (filter === 'full_access') out = out.filter(r => r.hired && r.fullAccess);
    if (filter === 'not_full_access') out = out.filter(r => r.hired && !r.fullAccess);
    const s = search.trim().toLowerCase();
    if (s) out = out.filter(r => [r.candidateName, r.candidateEmail, r.preboardingId, r.employeeCode].some(v => String(v || '').toLowerCase().includes(s)));
    return out;
  }, [rows, filter, search]);

  const counts = {
    all: rows.length,
    not_created: rows.filter(r => !r.hired).length,
    full_access: rows.filter(r => r.hired && r.fullAccess).length,
    not_full_access: rows.filter(r => r.hired && !r.fullAccess).length,
  };

  const openCreate = async (r: PbRow) => {
    setActive(r);
    setResult(null);
    setPrefill(null);
    setPrefillLoading(true);
    setPassword(suggestPassword(r.candidateName));
    setEmployeeCode('');
    try {
      const res = await fetch(`/api/onboarding/convert-to-employee?preboardingCandidateId=${r.id}`, { headers: getAuthHeaders() });
      const json: Prefill = await res.json();
      if (!res.ok) throw new Error((json as unknown as { error?: string }).error || 'Failed to load prefill');
      setPrefill(json);
      setEmployeeCode(json.nextEmployeeCode || '');
      setDeptId(json.candidate.departmentId || '');
      setDesigId(json.candidate.designationId || '');
      setMgrId(json.candidate.reportingManagerId || '');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load candidate details');
      setActive(null);
    } finally {
      setPrefillLoading(false);
    }
  };

  const createEmployee = async () => {
    if (!active || !prefill) return;
    if (password.length < 8) { toast.error('Password must be at least 8 characters'); return; }
    setCreating(true);
    try {
      const res = await fetch('/api/onboarding/convert-to-employee', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          preboardingCandidateId: active.id,
          password,
          employeeCode: employeeCode.trim(),
          departmentId: deptId || undefined,
          designationId: desigId || undefined,
          reportingManagerId: mgrId || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to create employee');
      setResult({ employeeCode: json.employeeCode, loginEmail: json.loginEmail, emailSent: Boolean(json.emailSent), message: json.message });
      await load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to create employee');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-4">
      <PbShell
        title="Create Employee"
        subtitle="Create employees after document approval and BGV initiation. Strict BGV settings also require a passed result."
        current="employee"
        image="/preboarding/employee.png"
        done={['invitation', 'documents', 'bgv']}
        onRefresh={() => { setLoading(true); void load(); }}
        refreshing={loading}
      />

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <Chip active={filter === 'all'} onClick={() => setFilter('all')} count={counts.all}>All eligible</Chip>
        <Chip active={filter === 'not_created'} onClick={() => setFilter('not_created')} count={counts.not_created}>Not Created</Chip>
        <Chip active={filter === 'full_access'} onClick={() => setFilter('full_access')} count={counts.full_access}>Full Access</Chip>
        <Chip active={filter === 'not_full_access'} onClick={() => setFilter('not_full_access')} count={counts.not_full_access}>Not Full Access</Chip>
        <SearchBox className="ml-auto w-56" value={search} onChange={setSearch} placeholder="Search name, EmpID…" />
      </div>

      {/* Table */}
      <Card className="overflow-hidden">
        <CardHead title="Candidates" sub={`${filtered.length} shown · only candidates eligible for employee creation or already created`} />
        <PbTable minWidth={900}>
          <thead>
            <tr>
              <PbTh>Candidate</PbTh>
              <PbTh>Documents</PbTh>
              <PbTh>BGV</PbTh>
              <PbTh>Employee</PbTh>
              <PbTh>Access</PbTh>
              <PbTh right>Action</PbTh>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-400">Loading…</td></tr>
            ) : !filtered.length ? (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-400">No candidates{filter !== 'all' ? ' in this filter' : ''}.</td></tr>
            ) : filtered.map(r => {
              const docsOk = r.docsTotal > 0 && r.docsApproved === r.docsTotal;
              return (
                <tr key={r.key} className="transition hover:bg-slate-50/70">
                  <PbTd>
                    <div className="flex items-center gap-2.5">
                      <Avatar name={r.candidateName} />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-slate-800">
                          {r.candidateName}
                          {r.preboardingId && <span className="ml-1.5 text-[10px] font-normal text-slate-400">{r.preboardingId}</span>}
                        </div>
                        <div className="truncate text-xs text-slate-400">{r.jobTitle || r.candidateEmail}</div>
                      </div>
                    </div>
                  </PbTd>
                  <PbTd>
                    <span className={`text-xs font-semibold ${docsOk ? 'text-emerald-600' : 'text-slate-500'}`}>{r.docsApproved}/{r.docsTotal} approved</span>
                  </PbTd>
                  <PbTd><BgvPill r={r} /></PbTd>
                  <PbTd>
                    {r.hired
                      ? <div>
                          <div className="text-xs font-bold text-indigo-700">{r.employeeCode || 'Employee'}</div>
                          <div className="text-[11px] text-slate-400">Hired {fmtDate(r.hiredAt)}</div>
                        </div>
                      : <Pill tone="not_created"><FiClock className="h-3 w-3" /> Not Created</Pill>}
                  </PbTd>
                  <PbTd><AccessPill r={r} /></PbTd>
                  <PbTd right>
                    {r.hired ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600"><FiCheckCircle className="h-3 w-3" /> Hired</span>
                    ) : docsOk ? (
                      <Btn size="sm" onClick={() => openCreate(r)}><FiUserPlus className="h-3 w-3" /> Create Employee</Btn>
                    ) : (
                      <span className="text-xs text-slate-400">{r.docsTotal === 0 ? 'Awaiting documents' : 'Documents pending'}</span>
                    )}
                  </PbTd>
                </tr>
              );
            })}
          </tbody>
        </PbTable>
      </Card>

      {/* Full-screen employee creation workspace */}
      {active && (
        <div className="fixed inset-0 z-50 flex min-h-0 flex-col bg-slate-50">
          <div className="flex h-full w-full flex-col overflow-y-auto bg-white">
            <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h3 className="text-[17px] font-semibold tracking-tight text-slate-900">Create Employee</h3>
                <p className="mt-0.5 text-xs text-slate-500">{active.candidateName} · {active.preboardingId}</p>
              </div>
              <button onClick={() => setActive(null)} className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"><FiX className="h-4 w-4" /></button>
            </div>

            {result ? (
              <div className="p-5">
                <div className="rounded-xl bg-emerald-50 p-6 text-center ring-1 ring-emerald-100">
                  <FiCheckCircle className="mx-auto mb-2 h-9 w-9 text-emerald-600" />
                  <div className="text-lg font-bold tracking-tight text-emerald-700">{result.employeeCode} — Hired</div>
                  <p className="mt-1.5 text-xs text-emerald-700">Login email: {result.loginEmail}</p>
                  <p className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <FiMail className="h-3 w-3" /> {result.emailSent ? 'Invitation emailed to the candidate' : 'Email could not be sent — share the details manually'}
                  </p>
                  <div className="mt-4">
                    <Btn variant="success" onClick={() => setActive(null)}>Done</Btn>
                  </div>
                </div>
              </div>
            ) : prefillLoading ? (
              <div className="p-10 text-center text-sm text-slate-400">Loading…</div>
            ) : prefill ? (
              <>
                <div className="space-y-4 p-5">
                  {prefill.readiness.bgvBlocking && (
                    <div className="flex items-start gap-2 rounded-lg bg-amber-50 px-3.5 py-3 text-xs font-semibold leading-relaxed text-amber-700 ring-1 ring-amber-100">
                      <FiAlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      Strict BGV timing is ON (Settings): BGV must be passed before creating the employee.
                    </div>
                  )}
                  {!prefill.readiness.allDocsApproved && (
                    <div className="flex items-start gap-2 rounded-lg bg-rose-50 px-3.5 py-3 text-xs font-semibold leading-relaxed text-rose-700 ring-1 ring-rose-100">
                      <FiAlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      All documents must be approved first — not approved: {prefill.readiness.blockers.map(b => b.documentLabel).join(', ') || 'unknown'}
                    </div>
                  )}

                  <label className="block max-w-xl text-xs font-semibold text-indigo-700">
                    Employee ID <span className="font-normal text-slate-500">(auto-generated; editable)</span> <span className="text-rose-500">*</span>
                    <input value={employeeCode} onChange={e => setEmployeeCode(e.target.value)} required
                      className="mt-1.5 w-full rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2.5 text-base font-bold tracking-tight text-indigo-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/15" />
                    <span className="mt-1 block text-[11px] font-normal text-slate-500">Suggested ID: {prefill.nextEmployeeCode}. You can change it if needed.</span>
                  </label>

                  <label className="block text-xs font-semibold text-slate-600">
                    <span className="inline-flex items-center gap-1"><FiLock className="h-3 w-3" /> Login password (HR sets — sent in the invitation email)</span> <span className="text-rose-500">*</span>
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      <input type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password"
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2.5 text-sm text-slate-700 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/15" />
                      <button type="button" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                        {showPassword ? <FiEyeOff className="h-3.5 w-3.5" /> : <FiEye className="h-3.5 w-3.5" />}{showPassword ? 'Hide' : 'Show'}
                      </button>
                      <button type="button" onClick={() => { const bytes = crypto.getRandomValues(new Uint8Array(12)); const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%'; setPassword(Array.from(bytes, b => chars[b % chars.length]).join('')); setShowPassword(true); }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
                        <FiRefreshCw className="h-3.5 w-3.5" /> Generate password
                      </button>
                    </div>
                    <span className="mt-1 block text-[11px] font-normal text-slate-500">At least 8 characters. Use Generate password or enter one manually.</span>
                  </label>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block text-xs font-semibold text-slate-600">
                      Department <span className="text-rose-500">*</span>
                      <select value={deptId} onChange={e => setDeptId(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/15">
                        <option value="">Select…</option>
                        {prefill.options.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </select>
                    </label>
                    <label className="block text-xs font-semibold text-slate-600">
                      Designation <span className="text-rose-500">*</span>
                      <select value={desigId} onChange={e => setDesigId(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/15">
                        <option value="">Select…</option>
                        {prefill.options.designations.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
                      </select>
                    </label>
                    <label className="block text-xs font-semibold text-slate-600">
                      Manager
                      <select value={mgrId} onChange={e => setMgrId(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/15">
                        <option value="">None</option>
                        {prefill.options.managers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </select>
                    </label>
                  </div>

                  <div className="rounded-lg bg-slate-50 px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-500">
                    On create: employee record (hired) + HRMS login with this password + invitation email with credentials to {active.candidateEmail}.
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 rounded-b-2xl border-t border-slate-100 bg-slate-50/60 px-5 py-3.5">
                  <Btn variant="ghost" onClick={() => setActive(null)}>Cancel</Btn>
                  <Btn onClick={createEmployee} disabled={creating}>
                    <FiUserPlus className="h-3.5 w-3.5" /> {creating ? 'Creating…' : 'Create & Send Email'}
                  </Btn>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
