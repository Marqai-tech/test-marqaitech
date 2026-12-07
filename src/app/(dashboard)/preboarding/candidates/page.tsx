'use client';

/**
 * PB-02 — CANDIDATE QUEUE.
 *
 * One row per linked application / preboarding record (rows come straight from
 * the unified API — preboarding rows and not-yet-started offer rows both
 * appear; the API already excludes offer rows that duplicate a preboarding
 * candidate, so nothing is deduped here). Supports a ?stage= prefilter from
 * the Overview cards, text search, status chips and a department filter.
 */
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  FiSearch, FiRefreshCw, FiArrowRight, FiExternalLink,
} from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, getAuthHeaders, fmtDate, stepOfRow, Avatar,
  DocOverallPill, BgvPill, Pill,
} from '@/components/preboarding/pb-ui';

type Row = PbRow & {
  provisional?: boolean;
  joiningGatePassed?: boolean;
  consentRecorded?: boolean;
  recruiter?: string | null;
  hrAssignedTo?: string | null;
};

type StageFilter =
  | 'all' | 'to_start' | 'awaiting' | 'review' | 'bgv' | 'decision'
  | 'provisional' | 'ready' | 'hired' | 'cancelled' | 'did_not_join';

const STAGE_CHIPS: Array<{ key: StageFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'to_start', label: 'To Start' },
  { key: 'awaiting', label: 'Awaiting Candidate' },
  { key: 'review', label: 'HR Review' },
  { key: 'bgv', label: 'BGV' },
  { key: 'decision', label: 'Decision Needed' },
  { key: 'provisional', label: 'Provisional' },
  { key: 'ready', label: 'Ready to Join' },
  { key: 'hired', label: 'Hired' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'did_not_join', label: 'Did Not Join' },
];

/** Overview card ?stage= values → queue chip keys. */
const PARAM_TO_CHIP: Record<string, StageFilter> = {
  to_invite: 'to_start',
  awaiting_candidate: 'awaiting',
  pending_review: 'review',
  bgv_to_initiate: 'bgv',
  bgv_in_progress: 'bgv',
  bgv_decision_needed: 'decision',
  provisional: 'provisional',
  ready_to_join: 'ready',
  hired: 'hired',
  cancelled: 'cancelled',
  did_not_join: 'did_not_join',
};

function matchesChip(r: Row, chip: StageFilter): boolean {
  const s = stepOfRow(r);
  switch (chip) {
    case 'all': return true;
    case 'to_start': return s === 'to_invite';
    case 'awaiting': return s === 'awaiting_candidate';
    case 'review': return s === 'pending_review';
    case 'bgv':
      return s === 'bgv_to_initiate' || (r.bgvInitiated && !r.bgvPassed && !r.bgvFailed);
    case 'decision': return r.bgvFailed;
    case 'provisional': return Boolean(r.provisional) && !r.hired;
    case 'ready': return !r.hired && !r.cancelled && !r.didNotJoin
      && (Boolean(r.joiningGatePassed) || r.stage === 'ready_to_join');
    case 'hired': return r.hired;
    case 'cancelled': return r.cancelled;
    case 'did_not_join': return r.didNotJoin;
    default: return true;
  }
}

/** Client-side mirror of the API's next-action logic. */
function nextActionOf(r: Row): string {
  if (r.cancelled) return 'Preboarding cancelled';
  if (r.didNotJoin) return 'Marked Did Not Join';
  if (r.hired) return r.fullAccess ? 'Joined — full access active' : 'Joined — promote access';
  if (r.provisional) {
    if (r.bgvFailed) return 'Record BGV decision';
    if (r.bgvPassed) return r.joiningGatePassed ? 'Confirm joining & promote' : 'Await joining date';
    return 'Monitor BGV';
  }
  if (r.employeeId) return 'Employee created — verify setup';
  const s = stepOfRow(r);
  if (s === 'employee_to_create') return 'Employee setup & access';
  if (s === 'bgv_to_initiate') {
    if (!r.consentRecorded) return 'Record BGV consent';
    if (!r.profileSubmitted) return 'Profile submission pending';
    return 'Initiate BGV';
  }
  if (s === 'pending_review') return `Review documents (${r.docsApproved}/${r.docsTotal} approved)`;
  if (s === 'awaiting_candidate') return r.invitationSent ? 'Waiting for candidate uploads' : 'Waiting for candidate';
  if (s === 'to_invite') return 'Start preboarding';
  return r.stageLabel || '—';
}

function QueueInner() {
  const router = useRouter();
  const params = useSearchParams();
  const stageParam = params.get('stage');

  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  /** Explicit chip clicks override the ?stage= prefilter (derived default). */
  const [chipOverride, setChipOverride] = useState<StageFilter | null>(null);
  const chip: StageFilter = chipOverride ?? ((stageParam && PARAM_TO_CHIP[stageParam]) || 'all');
  const [dept, setDept] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/preboarding/brd/unified', { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load');
      setData(json);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load candidates';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [load]);

  const rows = useMemo(() => (data?.rows || []) as Row[], [data]);

  const filtered = useMemo(() => {
    let out = rows.filter(r => matchesChip(r, chip));
    if (dept) out = out.filter(r => r.departmentId === dept);
    const s = search.trim().toLowerCase();
    if (s) {
      out = out.filter(r => [r.candidateName, r.candidateEmail, r.jobTitle, r.preboardingId, r.employeeCode]
        .some(v => String(v || '').toLowerCase().includes(s)));
    }
    return out;
  }, [rows, chip, dept, search]);

  const chipCount = (key: StageFilter) => rows.filter(r => matchesChip(r, key)).length;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-600 to-indigo-500 px-5 py-4 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight">Candidate Queue</h1>
            <p className="mt-0.5 text-sm text-indigo-100">
              Every linked application &amp; preboarding record — click a row for the 360° profile
            </p>
          </div>
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
            <FiRefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {STAGE_CHIPS.map(c => (
          <button key={c.key} onClick={() => setChipOverride(c.key)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition
              ${chip === c.key ? 'bg-indigo-600 text-white shadow-sm' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}>
            {c.label}
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${chip === c.key ? 'bg-white/25' : 'bg-slate-100'}`}>{chipCount(c.key)}</span>
          </button>
        ))}
        <select value={dept} onChange={e => setDept(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-400 focus:outline-none">
          <option value="">All departments</option>
          {(data?.meta.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <div className="relative ml-auto">
          <FiSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search candidate, email, job, PRE-ID…"
            className="w-64 rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100" />
        </div>
      </div>

      {/* Error banner */}
      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="min-w-full divide-y divide-slate-100 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Candidate</th>
              <th className="px-4 py-3">Job / Department</th>
              <th className="px-4 py-3">Offer</th>
              <th className="px-4 py-3">Preboarding State</th>
              <th className="px-4 py-3">Docs</th>
              <th className="px-4 py-3">BGV</th>
              <th className="px-4 py-3">Employee / Access</th>
              <th className="px-4 py-3">Owner</th>
              <th className="px-4 py-3">Next Action</th>
              <th className="px-4 py-3">Updated</th>
              <th className="px-4 py-3 text-right">Profile</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && !rows.length ? (
              Array.from({ length: 6 }).map((_, i) => (
                <tr key={`sk-${i}`} className="animate-pulse">
                  <td className="px-4 py-3"><div className="h-4 w-40 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-28 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-20 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-24 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-16 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-20 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-24 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-20 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-32 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-16 rounded bg-slate-100" /></td>
                  <td className="px-4 py-3"><div className="h-4 w-16 rounded bg-slate-100" /></td>
                </tr>
              ))
            ) : error && !rows.length ? (
              <tr><td colSpan={11} className="px-4 py-10 text-center text-sm text-slate-400">Could not load candidates — retry above.</td></tr>
            ) : !filtered.length ? (
              <tr>
                <td colSpan={11} className="px-4 py-10 text-center">
                  <p className="text-sm font-medium text-slate-600">No candidates match</p>
                  <p className="mt-1 text-xs text-slate-400">
                    {rows.length ? 'Try a different status chip, department or search text.' : 'Start preboarding from an accepted offer to see candidates here.'}
                  </p>
                </td>
              </tr>
            ) : filtered.map(r => {
              const owner = r.hrAssignedTo || r.recruiter || null;
              return (
                <tr key={r.key} onClick={() => router.push(`/preboarding/candidates/${r.id}`)}
                  className="cursor-pointer hover:bg-indigo-50/40">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={r.candidateName} />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-800">
                          {r.candidateName}
                          {r.preboardingId && <span className="ml-1.5 text-[10px] font-normal text-slate-400">{r.preboardingId}</span>}
                        </div>
                        <div className="truncate text-xs text-slate-400">{r.candidateEmail}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-slate-700">{r.jobTitle || '—'}</div>
                    <div className="text-xs text-slate-400">{r.department || '—'}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-xs text-slate-600">{r.respondedAt ? 'Accepted' : r.offerDate ? 'Sent' : '—'}</div>
                    <div className="text-[11px] text-slate-400">{fmtDate(r.respondedAt || r.offerDate)}</div>
                  </td>
                  <td className="px-4 py-3"><Pill tone={r.stage}>{r.stageLabel || r.stage}</Pill></td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col items-start gap-1">
                      <span className={`text-xs font-semibold ${r.docsTotal > 0 && r.docsApproved === r.docsTotal ? 'text-emerald-600' : 'text-slate-500'}`}>
                        {r.docsApproved}/{r.docsTotal} approved
                      </span>
                      <DocOverallPill r={r} />
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col items-start gap-1">
                      <BgvPill r={r} />
                      {r.bgvCaseNumber && <span className="text-[11px] text-slate-400">{r.bgvCaseNumber}</span>}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {r.hired || r.provisional ? (
                      <div>
                        <div className="text-xs font-bold text-indigo-700">{r.employeeCode || 'Employee'}</div>
                        <div className="text-[11px] text-slate-400">{r.accessLabel || 'Onboarding only'}</div>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-300">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{owner || <span className="text-slate-300">—</span>}</td>
                  <td className="px-4 py-3 text-xs font-medium text-slate-700">{nextActionOf(r)}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{fmtDate(r.createdAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <Link
                      href={`/preboarding/candidates/${r.id}`}
                      onClick={e => e.stopPropagation()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                      <FiExternalLink className="h-3 w-3" /> Open profile
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!loading && filtered.length > 0 && (
          <div className="border-t border-slate-100 px-4 py-2 text-right text-[11px] text-slate-400">
            {filtered.length} candidate{filtered.length === 1 ? '' : 's'} · rows update as filters change
            <FiArrowRight className="ml-1 inline h-3 w-3" />
          </div>
        )}
      </div>
    </div>
  );
}

export default function CandidateQueuePage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-slate-400">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-500" /> Loading queue…
      </div>
    }>
      <QueueInner />
    </Suspense>
  );
}
