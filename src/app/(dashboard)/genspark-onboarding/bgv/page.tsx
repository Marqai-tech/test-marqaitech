'use client';

/**
 * ONBOARDING — "Documents & BGV" (REAL data; tab=bgv of the
 * Pre Boarding & Onboarding module).
 *
 * The onboarding side of the BGV workflow:
 *   • Preboarding already verified every joining document and initiated the
 *     BGV case with a vendor (only after ALL documents are approved —
 *     enforced server-side in /api/bgv/initiate).
 *   • HR created the login credentials; the candidate logged into HRMS and
 *     onboarding started. BGV can take months — onboarding continues.
 *   • This screen shows EVERY onboarding candidate and their vendor BGV
 *     result:
 *       – Passed  → nothing to do, the flow continues normally.
 *       – Pending / In progress → waiting on the vendor, never blocks.
 *       – Failed  → HR gets "On hold" and "Revoke credentials" (reason
 *         required, audited, HR Admin only — enforced server-side too).
 *
 * Data: GET  /api/genspark-onboarding/bgv   (list + stats + audit trail)
 *       POST /api/genspark-onboarding/bgv   { employeeId, action, reason }
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  FiShield, FiSearch, FiRefreshCw, FiLoader, FiAlertTriangle, FiClock,
  FiCheckCircle, FiXCircle, FiFileText, FiChevronDown, FiChevronUp,
  FiPauseCircle, FiKey, FiPlayCircle, FiUnlock,
} from 'react-icons/fi';
import { getAuthHeaders } from '@/lib/token-storage';

type Action = { id: string; action: string; reason: string; bgvStatusAtAction: string; actorName: string | null; actorRole: string | null; createdAt: string };
type Case = {
  id: string; code: string; name: string; email: string; department: string | null; title: string | null;
  joiningDate: string | null; onboardingStatus: string | null; accessState: string;
  bgv: { status: string; source: string; caseNumber: string | null; updatedAt: string | null };
  docs: { approved: number; submitted: number; rejected: number; total: number };
  actions: Action[];
};
type Payload = {
  cases: Case[];
  stats: { total: number; pending: number; inProgress: number; passed: number; failed: number };
  viewer: { role: string; canAct: boolean };
};

const BGV_META: Record<string, { label: string; chip: string; note: string }> = {
  pending: { label: 'Pending', chip: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200', note: 'Awaiting BGV initiation / vendor assignment' },
  in_progress: { label: 'In Progress', chip: 'bg-blue-50 text-blue-700 ring-1 ring-blue-200', note: 'Waiting for the vendor BGV result — onboarding continues' },
  passed: { label: 'Passed', chip: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200', note: 'Verification complete — the flow continues normally' },
  failed: { label: 'Failed', chip: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200', note: 'Failed result — HR can place on hold or revoke credentials' },
};

const ACTION_LABELS: Record<string, string> = {
  hold: 'Placed on hold',
  resume: 'Resumed',
  revoke_credentials: 'Login credentials revoked',
  restore_credentials: 'Login credentials restored',
  revoke_portal: 'Portal access revoked',
  restore_portal: 'Portal access restored',
};

const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]).join('').toUpperCase() || 'C';
const fmtDate = (d?: string | null) => d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const fmtDateTime = (d?: string | null) => d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

export default function OnboardingBgvPage() {
  const router = useRouter();
  const search = useSearchParams();
  const focusId = search?.get('id') || '';

  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [confirmFor, setConfirmFor] = useState<{ caseRow: Case; action: 'hold' | 'revoke_credentials' } | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/genspark-onboarding/bgv', { headers: getAuthHeaders() });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not load BGV results');
      setData(payload);
      if (focusId) setExpanded(prev => new Set(prev).add(focusId));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load BGV results');
    } finally {
      setLoading(false);
    }
  }, [focusId]);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const filtered = useMemo(() => (data?.cases || []).filter((c) => {
    const term = query.trim().toLowerCase();
    return (!term || `${c.name} ${c.code} ${c.bgv.caseNumber || ''} ${c.department || ''} ${c.email || ''}`.toLowerCase().includes(term))
      && (statusFilter === 'all' || c.bgv.status === statusFilter);
  }), [data, query, statusFilter]);

  const canAct = Boolean(data?.viewer?.canAct);
  const failedCount = data?.stats.failed || 0;

  const openConfirm = (caseRow: Case, action: 'hold' | 'revoke_credentials') => { setConfirmFor({ caseRow, action }); setReason(''); };

  const submitAction = async () => {
    if (!confirmFor) return;
    if (!reason.trim()) { toast.error('A reason is required for this action'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/genspark-onboarding/bgv', {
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
    } finally {
      setBusy(false);
    }
  };

  const undoAction = async (caseRow: Case, action: 'resume' | 'restore_credentials') => {
    const undoReason = window.prompt('Reason for this action (required):');
    if (!undoReason || !undoReason.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/genspark-onboarding/bgv', {
        method: 'POST', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: caseRow.id, action, reason: undoReason.trim() }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Action failed');
      toast.success(payload.message || 'Action recorded. Audit entry added.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  };

  return <main className="space-y-5 pb-10">
    {/* Header */}
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-[10.5px] font-extrabold uppercase tracking-wider text-emerald-700">Pre Boarding &amp; Onboarding · Onboarding</p>
        <h1 className="text-xl font-extrabold tracking-tight text-slate-900">Documents &amp; BGV</h1>
        <p className="mt-1 text-[12px] text-slate-500">Every onboarding candidate and their vendor BGV result. A failed result gives HR the <b>On hold</b> and <b>Revoke credentials</b> actions; passed candidates continue normally.</p>
      </div>
      <div className="flex items-center gap-2">
        <button onClick={() => void load()} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-600 hover:bg-slate-50">
          <FiRefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
        <button onClick={() => router.push('/genspark-onboarding?tab=pre-bgv')} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-xs font-bold text-white hover:bg-emerald-700">
          <FiShield className="h-3.5 w-3.5" /> Preboarding · Initiate BGV
        </button>
      </div>
    </div>

    {/* Flow explainer */}
    <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 px-4 py-3.5 text-[11.5px] leading-relaxed text-slate-700">
      <p className="font-extrabold text-emerald-800">How this screen works</p>
      <p className="mt-1">In <b>Preboarding</b>, HR verifies every uploaded document; only after all documents are approved can the BGV case be initiated with a vendor (the server enforces the approved-documents gate). HR creates the login credentials, the candidate logs into HRMS and onboarding starts — while the vendor runs the background checks (this can take months). Here in <b>Onboarding</b> we wait for the vendor result: <b>Passed</b> → the flow continues normally, nothing to do; <b>Failed</b> in any scenario → HR places the employee <b>On hold</b> and/or <b>revokes their login credentials</b>.</p>
    </div>

    {/* KPIs */}
    <section aria-label="BGV summary" className="grid grid-cols-2 gap-3 xl:grid-cols-5">
      {[
        { label: 'Onboarding candidates', value: data?.stats.total ?? '—', detail: 'All onboarding employees', tone: 'neutral' },
        { label: 'Pending', value: data?.stats.pending ?? '—', detail: 'Awaiting initiation', tone: 'amber' },
        { label: 'In progress', value: data?.stats.inProgress ?? '—', detail: 'Vendor checks running', tone: 'blue' },
        { label: 'Passed', value: data?.stats.passed ?? '—', detail: 'Flow continues normally', tone: 'emerald' },
        { label: 'Failed', value: data?.stats.failed ?? '—', detail: 'On hold / revoke available', tone: 'rose' },
      ].map(k => (
        <div key={k.label} className={`rounded-xl border px-4 py-3 ${k.tone === 'rose' ? 'border-rose-200 bg-rose-50/60' : k.tone === 'emerald' ? 'border-emerald-200 bg-emerald-50/60' : k.tone === 'amber' ? 'border-amber-200 bg-amber-50/60' : k.tone === 'blue' ? 'border-blue-200 bg-blue-50/60' : 'border-slate-200 bg-white'}`}>
          <p className="text-[9.5px] font-extrabold uppercase tracking-wide text-slate-500">{k.label}</p>
          <p className="mt-0.5 text-2xl font-extrabold text-slate-900">{k.value}</p>
          <p className="text-[10px] text-slate-500">{k.detail}</p>
        </div>
      ))}
    </section>

    {/* Failed-case warning */}
    {failedCount > 0 && (
      <div className="flex flex-wrap items-start gap-3 rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-[11.5px] leading-relaxed text-rose-800">
        <FiAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <p><b>{failedCount} failed BGV case{failedCount === 1 ? '' : 's'}.</b> Only these rows show the On hold / Revoke credentials actions — pending, in-progress and passed cases keep them disabled (enforced on the server too). Every action needs a reason and is recorded in the audit trail.</p>
        {!canAct && <span className="ml-auto shrink-0 font-bold">You are viewing as {data?.viewer?.role} — only HR Admin can act.</span>}
      </div>
    )}

    {/* Table */}
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <div>
          <h2 className="text-[13px] font-extrabold text-slate-900">All candidates · BGV results</h2>
          <p className="text-[10.5px] text-slate-500">Status comes from the live BGV case (vendor request) or the preboarding record.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-[220px] flex-1">
            <FiSearch className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search candidate or BGV case" aria-label="Search BGV cases" className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-xs outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100" />
          </label>
          <select aria-label="Filter by status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="in_progress">In progress</option>
            <option value="passed">Passed</option>
            <option value="failed">Failed</option>
          </select>
          <span className="text-xs text-slate-500">{filtered.length} candidate{filtered.length === 1 ? '' : 's'}</span>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 px-4 py-10 text-slate-400"><FiLoader className="h-4 w-4 animate-spin" /> <span className="text-[12px] font-semibold">Loading BGV results…</span></div>
      ) : filtered.length ? (
        <div className="overflow-x-auto"><table className="w-full min-w-[1020px] text-left text-xs">
          <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Candidate</th>
              <th className="px-4 py-3">Documents</th>
              <th className="px-4 py-3">BGV result</th>
              <th className="px-4 py-3">Source</th>
              <th className="px-4 py-3">Updated</th>
              <th className="px-4 py-3">HR actions</th>
              <th className="px-4 py-3">Audit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map((c) => {
              const meta = BGV_META[c.bgv.status] || BGV_META.pending;
              const isFailed = c.bgv.status === 'failed';
              const isHeld = c.accessState === 'held';
              const isRevoked = c.accessState === 'revoked';
              const allDocsApproved = c.docs.total > 0 && c.docs.approved === c.docs.total;
              return <tr key={c.id} className={isFailed ? 'bg-rose-50/40 hover:bg-rose-50/70' : 'hover:bg-slate-50/70'}>
                <td className="px-4 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-[9px] font-bold text-emerald-700">{initials(c.name)}</span>
                    <div>
                      <b className="block text-[12px] font-semibold text-slate-900">{c.name}</b>
                      <small className="block text-[10px] text-slate-500">{c.code}{c.bgv.caseNumber ? ` · ${c.bgv.caseNumber}` : ''}{c.title ? ` · ${c.title}` : ''}</small>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3.5">
                  {c.docs.total > 0 ? (
                    <div className="min-w-[120px]">
                      <b className={allDocsApproved ? 'text-emerald-700' : 'text-slate-700'}>{c.docs.approved} of {c.docs.total} approved</b>
                      <small className="block text-[10px] text-slate-400">{c.docs.submitted} awaiting review{c.docs.rejected ? ` · ${c.docs.rejected} rejected` : ''}</small>
                    </div>
                  ) : <span className="text-slate-400">—</span>}
                </td>
                <td className="px-4 py-3.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-extrabold ${meta.chip}`}>
                      {c.bgv.status === 'passed' ? <FiCheckCircle className="h-3 w-3" /> : c.bgv.status === 'failed' ? <FiXCircle className="h-3 w-3" /> : c.bgv.status === 'in_progress' ? <FiClock className="h-3 w-3" /> : <FiShield className="h-3 w-3" />}
                      {meta.label}
                    </span>
                    {isHeld && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-extrabold text-amber-700 ring-1 ring-amber-200">On hold</span>}
                    {isRevoked && <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-extrabold text-rose-700 ring-1 ring-rose-200">Credentials revoked</span>}
                  </div>
                  <small className="mt-1 block max-w-[260px] text-[10px] leading-snug text-slate-400">{meta.note}</small>
                </td>
                <td className="px-4 py-3.5 text-slate-600">
                  {c.bgv.source === 'bgv_request' ? 'Vendor BGV case' : c.bgv.source === 'preboarding' ? 'Preboarding record' : 'Not initiated'}
                  {c.onboardingStatus && <small className="block text-[10px] text-slate-400">onboarding: {c.onboardingStatus.replace(/_/g, ' ')}</small>}
                </td>
                <td className="px-4 py-3.5 text-slate-600">{c.bgv.updatedAt ? fmtDate(c.bgv.updatedAt) : '—'}{c.joiningDate && <small className="block text-[10px] text-slate-400">joins {fmtDate(c.joiningDate)}</small>}</td>
                <td className="px-4 py-3.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {c.bgv.status === 'pending' && (
                      <button type="button" onClick={() => router.push('/genspark-onboarding?tab=pre-bgv')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-blue-50 px-2.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-100">
                        <FiShield className="h-3 w-3" /> Initiate in Preboarding
                      </button>
                    )}
                    {isFailed && !isHeld && (
                      <button type="button" disabled={!canAct || busy} onClick={() => openConfirm(c, 'hold')} title={canAct ? 'Place on hold' : 'Only HR Admin can act'} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-[10px] font-bold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40">
                        <FiPauseCircle className="h-3 w-3" /> On hold
                      </button>
                    )}
                    {isFailed && !isRevoked && (
                      <button type="button" disabled={!canAct || busy} onClick={() => openConfirm(c, 'revoke_credentials')} title={canAct ? 'Revoke HRMS login credentials' : 'Only HR Admin can act'} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-[10px] font-bold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40">
                        <FiKey className="h-3 w-3" /> Revoke credentials
                      </button>
                    )}
                    {!isFailed && (
                      <button type="button" disabled title="On hold / Revoke is only available when the BGV result is Failed" className="inline-flex min-h-8 cursor-not-allowed items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[10px] font-semibold text-slate-400">
                        <FiPauseCircle className="h-3 w-3" /> Hold / revoke
                      </button>
                    )}
                    {isHeld && canAct && (
                      <button type="button" disabled={busy} onClick={() => void undoAction(c, 'resume')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-emerald-50 px-2.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50">
                        <FiPlayCircle className="h-3 w-3" /> Resume
                      </button>
                    )}
                    {isRevoked && canAct && (
                      <button type="button" disabled={busy} onClick={() => void undoAction(c, 'restore_credentials')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-emerald-50 px-2.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50">
                        <FiUnlock className="h-3 w-3" /> Restore credentials
                      </button>
                    )}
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
        </table></div>
      ) : (
        <div className="px-4 py-12 text-center">
          <FiFileText className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2 text-[12px] font-bold text-slate-600">No onboarding candidates found</p>
          <p className="mt-1 text-[11px] text-slate-400">Candidates appear here once Preboarding creates their employee account and onboarding starts.</p>
        </div>
      )}

      {expanded.size > 0 && data?.cases.length ? (
        <div className="border-t border-slate-100 bg-slate-50/60 px-4 py-3 sm:px-5">
          {data.cases.filter((c) => expanded.has(c.id)).map((c) => (
            <div key={c.id} className="mb-2 last:mb-0">
              <b className="text-[11px] font-bold text-slate-700">Audit trail — {c.name} ({c.code})</b>
              {c.actions.length ? <ul className="mt-1.5 space-y-1.5">
                {c.actions.map((a) => <li key={a.id} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px]">
                  <span className="font-bold text-slate-800">{ACTION_LABELS[a.action] || a.action}</span>
                  <span className="ml-2 text-slate-500">BGV was <b>{(BGV_META[a.bgvStatusAtAction] || { label: a.bgvStatusAtAction }).label}</b> · {fmtDateTime(a.createdAt)} · by <b>{a.actorName || '—'}</b>{a.actorRole ? ` (${a.actorRole})` : ''}</span>
                  <span className="mt-0.5 block text-slate-600">Reason: {a.reason}</span>
                </li>)}
              </ul> : <p className="mt-1 text-[11px] italic text-slate-400">No access actions recorded for this candidate yet.</p>}
            </div>
          ))}
        </div>
      ) : null}
    </section>

    <div className="grid gap-3 lg:grid-cols-2">
      <div className="rounded-xl border border-rose-200 bg-rose-50/50 px-4 py-3 text-[11.5px] leading-relaxed text-slate-700">
        <b className="text-rose-800">Failed case handling.</b> Only after a failed vendor result can HR place the employee on hold (onboarding pauses) or revoke their HRMS login credentials (the existing login gate blocks sign-ins). The check runs server-side on fresh data — a crafted request with any other status gets 409. The reason is mandatory and stored with actor, timestamp and role.
      </div>
      <div className="rounded-xl border border-blue-200 bg-blue-50/50 px-4 py-3 text-[11.5px] leading-relaxed text-slate-700">
        <b className="text-blue-800">Parallel, not a blocker.</b> A pending or in-progress BGV check never blocks onboarding — the candidate keeps completing their onboarding while the vendor runs the checks. BGV initiation itself is gated in Preboarding: every joining document must be reviewed and approved before a case can be raised with the vendor.
      </div>
    </div>

    {/* Confirm modal */}
    {confirmFor ? (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label="Confirm BGV access action">
        <div className="w-full max-w-[520px] overflow-hidden rounded-xl bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-rose-100 bg-rose-50 px-5 py-3.5">
            <b className="flex items-center gap-1.5 text-sm text-rose-800">
              <FiAlertTriangle className="h-4 w-4" />{confirmFor.action === 'hold' ? 'Place employee on hold' : 'Revoke HRMS login credentials'}
            </b>
            <button type="button" onClick={() => setConfirmFor(null)} className="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">Close</button>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs leading-relaxed text-slate-600">
              The vendor BGV result for <b>{confirmFor.caseRow.name}</b> ({confirmFor.caseRow.code}) is <b className="text-rose-700">Failed</b>. Confirm the HR action to {confirmFor.action === 'hold'
                ? 'place the employee on hold — onboarding work pauses'
                : 'revoke their HRMS login credentials — the existing login gate blocks further sign-ins'}.
            </p>
            <label className="mt-3 block text-[11px] font-bold text-slate-600">Reason (required — stored in the audit trail)
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="e.g. Adverse finding in employment verification" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-normal outline-none focus:border-rose-400 focus:ring-2 focus:ring-rose-100" />
            </label>
            <p className="mt-3 rounded-lg border border-rose-100 bg-rose-50/60 px-3 py-2 text-[10.5px] leading-relaxed text-slate-600">HR/admin users and the affected employee are notified. Actor, role, timestamp, reason and the BGV status are recorded in the audit trail.</p>
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
            <button type="button" onClick={() => setConfirmFor(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
            <button type="button" onClick={() => void submitAction()} disabled={busy || !reason.trim()} className="rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50">{busy ? 'Recording…' : confirmFor.action === 'hold' ? 'Confirm on hold' : 'Confirm revoke'}</button>
          </div>
        </div>
      </div>
    ) : null}
  </main>;
}
