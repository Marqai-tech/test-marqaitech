'use client';

/**
 * Onboarding 2 — Screen 1: Dashboard.
 * Employees produced by the real Preboarding → employee-account handoff
 * (account created + able to sign in). BGV runs in parallel and never
 * blocks onboarding work. Every control leads to a real screen/action.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { FiArrowRight, FiSearch, FiShield, FiUsers, FiUserCheck, FiAlertCircle, FiRefreshCw } from 'react-icons/fi';
import { getAuthHeaders } from '@/lib/token-storage';
import {
  Onb2Header, Onb2Journey, Onb2Stat, Onb2Badge, Onb2Progress, Onb2Panel, Onb2Empty, Onb2Note, Onb2Spinner,
  bgvTone, bgvLabel, initials, fmtDate,
} from '@/components/onboarding2/ui';

type Employee = {
  id: string; code: string; name: string; email: string; jobTitle: string | null; department: string | null;
  joiningDate: string | null;
  manager: { id: string; name: string | null } | null;
  buddy: { id: string; name: string | null } | null;
  onboardingStatus: string | null;
  accessState: string;
  credentialsStatus: string | null;
  bgv: { status: string; source: string; caseNumber: string | null; updatedAt: string | null };
  progress: { percent: number };
  nextAction: { label: string; href: string };
};

type Payload = { employees: Employee[]; stats: { ready: number; inProgress: number; bgvPassed: number; bgvAttention: number }; viewer: { role: string } };

export default function Onboarding2DashboardPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [deptFilter, setDeptFilter] = useState('all');
  const [bgvFilter, setBgvFilter] = useState('all');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/onboarding-2/dashboard', { headers: getAuthHeaders() });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not load the dashboard');
      setData(payload);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load the dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const departments = useMemo(() => Array.from(new Set((data?.employees || []).map((e) => e.department).filter(Boolean))) as string[], [data]);

  const filtered = useMemo(() => (data?.employees || []).filter((e) => {
    const term = query.trim().toLowerCase();
    return (!term || `${e.name} ${e.code} ${e.jobTitle || ''} ${e.department || ''}`.toLowerCase().includes(term))
      && (deptFilter === 'all' || e.department === deptFilter)
      && (bgvFilter === 'all' || e.bgv.status === bgvFilter);
  }), [data, query, deptFilter, bgvFilter]);

  return <main className="space-y-5 pb-10">
    <Onb2Header
      title="Onboarding Dashboard"
      description="Employees whose accounts are active after preboarding are ready to begin onboarding. BGV runs in parallel."
      actions={<button type="button" onClick={() => void load()} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"><FiRefreshCw className="h-4 w-4" />Refresh</button>}
    />
    <Onb2Journey current="dashboard" />

    {loading ? <div className="rounded-xl border border-slate-200 bg-white shadow-sm"><Onb2Spinner /></div> : !data ? (
      <Onb2Note tone="red">The dashboard could not be loaded. Check your connection and try again.</Onb2Note>
    ) : <>
      <section aria-label="Summary" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Onb2Stat label="Ready for onboarding" value={data.stats.ready} detail="Employee accounts created" tone="emerald" />
        <Onb2Stat label="Onboarding in progress" value={data.stats.inProgress} detail="Active employee journeys" tone="blue" />
        <Onb2Stat label="BGV passed" value={data.stats.bgvPassed} detail="Verification completed" tone="emerald" />
        <Onb2Stat label="BGV needs attention" value={data.stats.bgvAttention} detail="HR review required" tone="rose" />
      </section>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <Onb2Panel
          title="Employees ready for onboarding"
          subtitle="Preboarding ends after employee account creation and successful employee sign-in."
          headerExtra={<Onb2Badge tone="green">{filtered.length} employee{filtered.length === 1 ? '' : 's'}</Onb2Badge>}
          toolbar={<>
            <label className="relative min-w-[210px] flex-1">
              <FiSearch className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search employee, role or ID" aria-label="Search employees" className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-xs outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
            </label>
            <select aria-label="Filter by department" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
              <option value="all">All departments</option>
              {departments.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <select aria-label="Filter by BGV status" value={bgvFilter} onChange={(e) => setBgvFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
              <option value="all">All BGV statuses</option>
              <option value="in_progress">In progress</option>
              <option value="passed">Passed</option>
              <option value="failed">Failed</option>
              <option value="pending">Pending</option>
            </select>
          </>}
        >
          {filtered.length ? <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-left text-xs">
            <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
              <tr><th className="px-4 py-3">Employee</th><th className="px-4 py-3">Department · joining</th><th className="px-4 py-3">Manager · buddy</th><th className="px-4 py-3">BGV status</th><th className="px-4 py-3">Progress</th><th className="px-4 py-3">Next</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((e) => (
                <tr key={e.id} className={e.accessState === 'held' ? 'bg-amber-50/40 hover:bg-amber-50/70' : 'hover:bg-slate-50/70'}>
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-[9px] font-bold text-emerald-700">{initials(e.name)}</span>
                      <div><b className="block text-[12px] font-semibold text-slate-900">{e.name}</b><small className="block text-[10px] text-slate-500">{e.code}{e.jobTitle ? ` · ${e.jobTitle}` : ''}{e.accessState === 'held' ? ' · On hold' : ''}</small></div>
                    </div>
                  </td>
                  <td className="px-4 py-3.5 text-slate-700">{e.department || '—'}<small className="block text-[10px] text-slate-500">{fmtDate(e.joiningDate)}</small></td>
                  <td className="px-4 py-3.5 text-slate-700">{e.manager?.name || 'Unassigned'}<small className="block text-[10px] text-slate-500">Buddy: {e.buddy?.name || 'Not assigned'}</small></td>
                  <td className="px-4 py-3.5"><Onb2Badge tone={bgvTone(e.bgv.status)}>{bgvLabel(e.bgv.status)}</Onb2Badge></td>
                  <td className="px-4 py-3.5"><Onb2Progress percent={e.progress.percent} /></td>
                  <td className="px-4 py-3.5">
                    {e.bgv.status === 'failed'
                      ? <Link href="/onboarding-2/bgv" className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-3 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100">Review BGV <FiArrowRight className="h-3 w-3" /></Link>
                      : <Link href={e.nextAction.href} className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100">{e.nextAction.label} <FiArrowRight className="h-3 w-3" /></Link>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div> : <Onb2Empty icon={<FiUsers className="h-4 w-4" />} title="No employees ready for onboarding" hint="Employees appear here once Preboarding creates their employee account (Create Employee in Preboarding). BGV-only or not-yet-converted candidates are not part of Onboarding 2." />}
        </Onb2Panel>

        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-[13px] font-bold text-slate-900">Next step</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-500">Start the onboarding journey for employees whose employee accounts are ready.</p>
            <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-[11px]"><span className="text-slate-500">Starting point</span><b className="text-slate-800">Employee account active</b></div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-[13px] font-bold text-slate-900">BGV runs separately</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-500">Pending checks do not block regular onboarding tasks. Review failed cases in the BGV tab.</p>
            <Link href="/onboarding-2/bgv" className="mt-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-blue-50 px-3 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"><FiShield className="h-3.5 w-3.5" />Open BGV cases</Link>
          </div>
          <Onb2Note tone="blue"><span className="flex items-center gap-1.5 font-semibold"><FiUserCheck className="h-3.5 w-3.5" />Handoff rule</span>
            <span className="mt-1 block text-blue-900/75">Only employees created through Preboarding → Create Employee (with a working login) enter this module. Everything shown comes from the live tenant records.</span>
          </Onb2Note>
          {(data.stats.bgvAttention > 0) ? <Onb2Note tone="red"><span className="flex items-center gap-1.5 font-semibold"><FiAlertCircle className="h-3.5 w-3.5" />{data.stats.bgvAttention} failed BGV case{data.stats.bgvAttention === 1 ? '' : 's'}</span>
            <span className="mt-1 block text-rose-900/75">HR can place the employee on hold or revoke portal access — only for failed cases, with a recorded reason.</span>
          </Onb2Note> : null}
        </div>
      </div>
    </>}
  </main>;
}
