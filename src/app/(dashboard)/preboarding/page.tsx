'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { FiMail, FiFileText, FiShield, FiUserPlus, FiArrowRight, FiRefreshCw, FiUsers } from 'react-icons/fi';
import { Avatar, getAuthHeaders, type UnifiedResponse } from '@/components/preboarding/pb-ui';

export default function PreboardingDashboardPage() {
  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/preboarding/brd/unified', { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load preboarding');
      setData(json);
      setError('');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load preboarding');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) return load(); });
    return () => { active = false; };
  }, [load]);

  const rows = (data?.rows || []).filter(r => !r.cancelled && !r.didNotJoin);
  const approved = (r: typeof rows[number]) => r.docsTotal > 0 && r.docsApproved === r.docsTotal;
  const queues = [
    { title: 'Ready to invite', detail: 'Accepted offers', count: rows.filter(r => r.source === 'offer' && !r.invitationSent && !r.hired).length, href: '/preboarding/invitation', icon: FiMail, tone: 'bg-emerald-50 text-emerald-700' },
    { title: 'Documents to review', detail: 'Submitted documents', count: rows.filter(r => r.source === 'preboarding' && !r.hired && r.docOverall === 'in_review').length, href: '/preboarding/documents', icon: FiFileText, tone: 'bg-amber-50 text-amber-700' },
    { title: 'Ready for BGV', detail: 'Documents approved', count: rows.filter(r => r.source === 'preboarding' && !r.hired && approved(r) && !r.bgvInitiated).length, href: '/preboarding/bgv', icon: FiShield, tone: 'bg-sky-50 text-sky-700' },
    { title: 'Ready to create', detail: 'BGV initiated', count: rows.filter(r => r.source === 'preboarding' && !r.hired && approved(r) && r.bgvInitiated && !r.bgvFailed && (data?.meta.bgvTiming !== 'strict' || r.bgvPassed)).length, href: '/preboarding/employee', icon: FiUserPlus, tone: 'bg-indigo-50 text-indigo-700' },
  ];
  const stages = [
    { label: 'Awaiting invitation', count: data?.counts.toInvite || 0, color: 'bg-slate-400' },
    { label: 'Candidate action', count: data?.counts.awaitingCandidate || 0, color: 'bg-sky-500' },
    { label: 'Document review', count: data?.counts.pendingReview || 0, color: 'bg-amber-500' },
    { label: 'BGV initiation', count: data?.counts.bgvToInitiate || 0, color: 'bg-indigo-500' },
    { label: 'Employee creation', count: data?.counts.employeeToCreate || 0, color: 'bg-teal-500' },
    { label: 'Hired', count: data?.counts.hired || 0, color: 'bg-emerald-600' },
  ];
  const total = stages.reduce((sum, s) => sum + s.count, 0);
  return (
    <div className="space-y-5 text-slate-900">
      <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.16em] text-emerald-700">People operations</p>
            <h1 className="text-[28px] font-bold leading-tight tracking-tight">Preboarding dashboard</h1>
            <p className="mt-1.5 text-sm text-slate-600">Track new hires and open the queue that needs your attention.</p>
          </div>
          <button type="button" onClick={() => { setLoading(true); void load(); }} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:border-emerald-300">
            <FiRefreshCw className={loading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} /> Refresh
          </button>
        </div>
      </header>
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error} <button className="ml-2 font-semibold underline" onClick={load}>Retry</button></div>}
      <section>
        <h2 className="mb-3 text-lg font-bold tracking-tight">Work queues</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {queues.map(({ title, detail, count, href, icon: Icon, tone }) => (
            <Link key={href} href={href} className="group rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-emerald-300 hover:shadow-md">
              <div className="flex items-start justify-between">
                <span className={'grid h-10 w-10 place-items-center rounded-xl ' + tone}><Icon className="h-5 w-5" /></span>
                <FiArrowRight className="h-4 w-4 text-slate-400 group-hover:text-emerald-700" />
              </div>
              <div className="mt-4 text-3xl font-bold tracking-tight">{loading ? '…' : count}</div>
              <div className="mt-1 text-sm font-semibold">{title}</div>
              <div className="mt-0.5 text-xs text-slate-500">{detail}</div>
            </Link>
          ))}
        </div>
      </section>
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-5 py-4">
            <h2 className="text-lg font-bold tracking-tight">Candidate journey</h2>
            <p className="text-xs text-slate-500">Current distribution across preboarding</p>
          </div>
          <div className="p-5">
            <div className="mb-4 flex h-2.5 overflow-hidden rounded-full bg-slate-100">
              {stages.map(s => <span key={s.label} className={s.color} style={{ width: (total ? s.count / total * 100 : 0) + '%' }} />)}
            </div>
            {stages.map(s => <div key={s.label} className="flex items-center gap-3 border-b border-slate-100 py-2.5 last:border-0">
              <span className={'h-2.5 w-2.5 rounded-full ' + s.color} /><span className="flex-1 text-sm text-slate-600">{s.label}</span><b className="text-sm">{loading ? '…' : s.count}</b>
            </div>)}
          </div>
        </section>
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div><h2 className="text-lg font-bold tracking-tight">Needs attention</h2><p className="text-xs text-slate-500">Candidates waiting on HR</p></div>
            <Link href="/preboarding/reports" className="text-xs font-semibold text-emerald-700">Report →</Link>
          </div>
          {loading ? <p className="p-5 text-sm text-slate-500">Loading…</p> : !data?.needsAction.length ? (
            <div className="flex flex-col items-center gap-2 p-8 text-center text-sm text-slate-500"><FiUsers className="h-6 w-6 text-emerald-600" /> No pending HR actions.</div>
          ) : data.needsAction.map((n, i) => (
            <div key={n.id + '-' + i} className="flex items-center gap-3 border-b border-slate-100 px-5 py-3 last:border-0">
              <Avatar name={n.candidateName} />
              <div className="min-w-0 flex-1"><div className="text-sm font-semibold">{n.candidateName}</div><div className="text-xs text-slate-500">{n.action}</div></div>
              <Link href={n.tab === 'documents' ? '/preboarding/documents' : n.tab === 'bgv' ? '/preboarding/bgv' : n.tab === 'invitation' ? '/preboarding/invitation' : '/preboarding/employee'} className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">Open →</Link>
            </div>
          ))}
        </section>
      </div>
      <Link href="/preboarding/settings" className="inline-flex rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-600">Preboarding settings →</Link>
    </div>
  );
}
