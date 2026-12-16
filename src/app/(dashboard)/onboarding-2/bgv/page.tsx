'use client';

/**
 * Onboarding 2 — Screen 5: BGV Cases.
 * Shows every Onboarding 2 employee and their BGV case/status. BGV is
 * parallel — pending/in-progress never blocks onboarding. Hold / revoke
 * portal access buttons are ONLY enabled for Failed cases AND only for
 * HR Admin; the same rules are enforced server-side. Every action needs a
 * reason and lands in the audit trail.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { FiSearch, FiShield, FiAlertTriangle, FiClock, FiCheckCircle, FiXCircle, FiChevronDown, FiChevronUp } from 'react-icons/fi';
import { getAuthHeaders } from '@/lib/token-storage';
import { Onb2Header, Onb2Journey, Onb2Stat, Onb2Badge, Onb2Panel, Onb2Empty, Onb2Note, Onb2Spinner, bgvTone, bgvLabel, initials, fmtDate, fmtDateTime } from '@/components/onboarding2/ui';

type Action = { id: string; action: string; reason: string; bgvStatusAtAction: string; actorName: string | null; actorRole: string | null; createdAt: string };
type Case = {
  id: string; code: string; name: string; email: string; department: string | null; joiningDate: string | null;
  onboardingStatus: string | null; accessState: string;
  bgv: { status: string; source: string; caseNumber: string | null; updatedAt: string | null };
  actions: Action[];
};
type Payload = { cases: Case[]; stats: { total: number; inProgress: number; passed: number; failed: number; pending: number }; viewer: { role: string; canAct: boolean } };

const ACTION_LABELS: Record<string, string> = { hold: 'Placed on hold', resume: 'Resumed', revoke_portal: 'Portal access revoked', restore_portal: 'Portal access restored' };
const RESULT_LABELS: Record<string, string> = { in_progress: 'Vendor checks running', passed: 'Completed', failed: 'Failed result · HR review required', pending: 'Awaiting initiation' };

export default function Onboarding2BgvPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [confirmFor, setConfirmFor] = useState<{ caseRow: Case; action: 'hold' | 'revoke_portal' } | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/onboarding-2/bgv', { headers: getAuthHeaders() });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not load BGV cases');
      setData(payload);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load BGV cases');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const filtered = useMemo(() => (data?.cases || []).filter((c) => {
    const term = query.trim().toLowerCase();
    return (!term || `${c.name} ${c.code} ${c.bgv.caseNumber || ''} ${c.department || ''}`.toLowerCase().includes(term))
      && (statusFilter === 'all' || c.bgv.status === statusFilter);
  }), [data, query, statusFilter]);

  const canAct = Boolean(data?.viewer?.canAct);
  const failedCount = data?.stats.failed || 0;

  const openConfirm = (caseRow: Case, action: 'hold' | 'revoke_portal') => { setConfirmFor({ caseRow, action }); setReason(''); };

  const submitAction = async () => {
    if (!confirmFor) return;
    if (!reason.trim()) { toast.error('A reason is required for this action'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/bgv', {
        method: 'POST', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: confirmFor.caseRow.id, action: confirmFor.action, reason: reason.trim() }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Action failed');
      toast.success(payload.message || 'Action recorded. Audit entry added.');
      setConfirmFor(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally { setBusy(false); }
  };

  const undoAction = async (caseRow: Case, action: 'resume' | 'restore_portal') => {
    const reason = window.prompt('Reason for this action (required):');
    if (!reason || !reason.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/onboarding-2/bgv', {
        method: 'POST', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: caseRow.id, action, reason: reason.trim() }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Action failed');
      toast.success(payload.message || 'Action recorded. Audit entry added.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally { setBusy(false); }
  };

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  };

  return <main className="space-y-5 pb-10">
    <Onb2Header title="BGV Cases" description="Review employee verification status. Failed cases allow HR access actions; pending and in-progress checks never block routine onboarding." />
    <Onb2Journey current="bgv" />

    <section aria-label="BGV summary" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Onb2Stat label="Employees with BGV status" value={data?.stats.total ?? '—'} detail="All onboarding employees" />
      <Onb2Stat label="In progress" value={data?.stats.inProgress ?? '—'} detail="Vendor checks running" tone="amber" />
      <Onb2Stat label="Passed" value={data?.stats.passed ?? '—'} detail="Verification complete" tone="emerald" />
      <Onb2Stat label="Failed" value={data?.stats.failed ?? '—'} detail="HR access action available" tone="rose" />
    </section>

    <Onb2Note tone="red">
      <span className="flex items-center gap-1.5 font-bold"><FiAlertTriangle className="h-4 w-4" />Hold / revoke only when Failed</span>
      <span className="mt-1 block">Pending, in-progress, and passed cases keep hold and revoke actions disabled — in the UI and on the server. Actions require a reason and are recorded with actor, role and timestamp in the audit trail.</span>
      {!canAct ? <span className="mt-1 block font-semibold">You are viewing as {data?.viewer?.role} — only HR Admin can perform these actions.</span> : null}
    </Onb2Note>

    <Onb2Panel
      title="Background verification cases"
      subtitle="All onboarding employees and their latest BGV status."
      headerExtra={<Onb2Badge tone={failedCount ? 'red' : 'neutral'}>{failedCount} failed case{failedCount === 1 ? '' : 's'}</Onb2Badge>}
      toolbar={<>
        <label className="relative min-w-[220px] flex-1">
          <FiSearch className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search employee or BGV case" aria-label="Search BGV cases" className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-xs outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
        </label>
        <select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
          <option value="all">All statuses</option>
          <option value="in_progress">In progress</option>
          <option value="passed">Passed</option>
          <option value="failed">Failed</option>
          <option value="pending">Pending</option>
        </select>
        <span className="text-xs text-slate-500">{filtered.length} case{filtered.length === 1 ? '' : 's'}</span>
      </>}
    >
      {loading ? <Onb2Spinner /> : filtered.length ? <div className="overflow-x-auto"><table className="w-full min-w-[920px] text-left text-xs">
        <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
          <tr><th className="px-4 py-3">Employee</th><th className="px-4 py-3">BGV status</th><th className="px-4 py-3">Latest result</th><th className="px-4 py-3">Updated</th><th className="px-4 py-3">HR actions</th><th className="px-4 py-3">Audit</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {filtered.map((c) => {
            const isFailed = c.bgv.status === 'failed';
            const isHeld = c.accessState === 'held';
            const isRevoked = c.accessState === 'revoked';
            return <tr key={c.id} className={isFailed ? 'bg-rose-50/40 hover:bg-rose-50/70' : 'hover:bg-slate-50/70'}>
              <td className="px-4 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-[9px] font-bold text-emerald-700">{initials(c.name)}</span>
                  <div><b className="block text-[12px] font-semibold text-slate-900">{c.name}</b><small className="block text-[10px] text-slate-500">{c.code}{c.bgv.caseNumber ? ` · ${c.bgv.caseNumber}` : ''}</small></div>
                </div>
              </td>
              <td className="px-4 py-3.5"><Onb2Badge tone={bgvTone(c.bgv.status)}>{bgvLabel(c.bgv.status)}</Onb2Badge>{isHeld ? <span className="ml-1.5"><Onb2Badge tone="amber">On hold</Onb2Badge></span> : null}{isRevoked ? <span className="ml-1.5"><Onb2Badge tone="red">Portal revoked</Onb2Badge></span> : null}</td>
              <td className="px-4 py-3.5 text-slate-600">{RESULT_LABELS[c.bgv.status] || 'Awaiting initiation'}<small className="block text-[10px] text-slate-400">source: {c.bgv.source === 'bgv_request' ? 'BGV case' : c.bgv.source === 'preboarding' ? 'preboarding record' : 'not initiated'}</small></td>
              <td className="px-4 py-3.5 text-slate-600">{c.bgv.updatedAt ? fmtDate(c.bgv.updatedAt) : '—'}</td>
              <td className="px-4 py-3.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Link href={`/preboarding/bgv`} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-blue-50 px-2.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-100"><FiShield className="h-3 w-3" />View case</Link>
                  {isFailed && !isHeld ? <button type="button" disabled={!canAct || busy} onClick={() => openConfirm(c, 'hold')} title={canAct ? 'Place on hold' : 'Only HR Admin can act'} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-[10px] font-bold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40"><FiClock className="h-3 w-3" />Place on hold</button> : null}
                  {isFailed && !isRevoked ? <button type="button" disabled={!canAct || busy} onClick={() => openConfirm(c, 'revoke_portal')} title={canAct ? 'Revoke HRMS portal access' : 'Only HR Admin can act'} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-[10px] font-bold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40"><FiXCircle className="h-3 w-3" />Revoke portal</button> : null}
                  {!isFailed ? <button type="button" disabled title="Hold / revoke is only available when BGV status is Failed" className="inline-flex min-h-8 cursor-not-allowed items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[10px] font-semibold text-slate-400"><FiClock className="h-3 w-3" />Hold / revoke</button> : null}
                  {isHeld && canAct ? <button type="button" disabled={busy} onClick={() => void undoAction(c, 'resume')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-emerald-50 px-2.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"><FiCheckCircle className="h-3 w-3" />Resume</button> : null}
                  {isRevoked && canAct ? <button type="button" disabled={busy} onClick={() => void undoAction(c, 'restore_portal')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-emerald-50 px-2.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"><FiCheckCircle className="h-3 w-3" />Restore access</button> : null}
                </div>
              </td>
              <td className="px-4 py-3.5">
                <button type="button" onClick={() => toggleExpanded(c.id)} className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 hover:text-slate-800">
                  {c.actions.length} entr{c.actions.length === 1 ? 'y' : 'ies'}{expanded.has(c.id) ? <FiChevronUp className="h-3 w-3" /> : <FiChevronDown className="h-3 w-3" />}
                </button>
              </td>
            </tr>;
          })}
        </tbody>
      </table>
      </div> : <Onb2Empty icon={<FiShield className="h-4 w-4" />} title="No BGV cases found" hint="Employees appear here once Preboarding creates their employee account." />}
      {expanded.size && data?.cases.length ? (
        <div className="border-t border-slate-100 bg-slate-50/60 px-4 py-3 sm:px-5">
          {data.cases.filter((c) => expanded.has(c.id)).map((c) => (
            <div key={c.id} className="mb-2 last:mb-0">
              <b className="text-[11px] font-bold text-slate-700">Audit trail — {c.name} ({c.code})</b>
              {c.actions.length ? <ul className="mt-1.5 space-y-1.5">
                {c.actions.map((a) => <li key={a.id} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px]">
                  <span className="font-bold text-slate-800">{ACTION_LABELS[a.action] || a.action}</span>
                  <span className="ml-2 text-slate-500">BGV was <b>{bgvLabel(a.bgvStatusAtAction)}</b> · {fmtDateTime(a.createdAt)} · by <b>{a.actorName || '—'}</b>{a.actorRole ? ` (${a.actorRole})` : ''}</span>
                  <span className="mt-0.5 block text-slate-600">Reason: {a.reason}</span>
                </li>)}
              </ul> : <p className="mt-1 text-[11px] italic text-slate-400">No access actions recorded for this employee yet.</p>}
            </div>
          ))}
        </div>
      ) : null}
    </Onb2Panel>

    <div className="grid gap-3 lg:grid-cols-2">
      <Onb2Note tone="red"><b>Failed case handling.</b> Only after a failed result can HR place an employee on hold or revoke HRMS portal access. The check is enforced server-side — a direct API request with any other status is rejected. The reason is mandatory and stored with actor, timestamp and role.</Onb2Note>
      <Onb2Note tone="blue"><b>Parallel, not a blocker.</b> BGV status is visible on the dashboard and this case list. Routine onboarding proceeds while a check is pending. Revocation uses the existing HRMS login gate — no separate auth system.</Onb2Note>
    </div>

    {confirmFor ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label="Confirm BGV access action">
      <div className="w-full max-w-[520px] overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-rose-100 bg-rose-50 px-5 py-3.5">
          <b className="flex items-center gap-1.5 text-sm text-rose-800"><FiAlertTriangle className="h-4 w-4" />{confirmFor.action === 'hold' ? 'Place employee on hold' : 'Revoke HRMS portal access'}</b>
          <button type="button" onClick={() => setConfirmFor(null)} className="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">Close</button>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs leading-relaxed text-slate-600">
            BGV status for <b>{confirmFor.caseRow.name}</b> ({confirmFor.caseRow.code}) is <b className="text-rose-700">Failed</b>. Confirm the HR action to {confirmFor.action === 'hold' ? 'place the employee on hold — onboarding work pauses' : 'revoke HRMS portal access — the existing login gate blocks further sign-ins'}.
          </p>
          <label className="mt-3 block text-[11px] font-bold text-slate-600">Reason (required — stored in the audit trail)
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="e.g. Adverse finding in employment verification" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-rose-400 focus:ring-2 focus:ring-rose-100" />
          </label>
          <Onb2Note tone="red">HR/admin users and the affected employee are notified. Actor, role, timestamp, reason and the BGV status are recorded in the audit trail.</Onb2Note>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <button type="button" onClick={() => setConfirmFor(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
          <button type="button" onClick={() => void submitAction()} disabled={busy || !reason.trim()} className="rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50">{busy ? 'Recording…' : confirmFor.action === 'hold' ? 'Confirm hold' : 'Confirm revoke'}</button>
        </div>
      </div>
    </div> : null}
  </main>;
}
