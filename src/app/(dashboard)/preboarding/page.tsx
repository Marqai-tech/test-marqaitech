'use client';

/**
 * PB-01 — PREBOARDING OVERVIEW.
 *
 * Seven pipeline metric cards (each deep-links into the Candidate Queue with a
 * stage prefilter), a "Needs attention" list (rows waiting on HR right now,
 * each opening the candidate 360 profile), quick actions to every
 * preboarding screen, and a company/department filter that re-computes the
 * card counts client-side from the unified rows.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  FiSend, FiClock, FiFileText, FiShield, FiAlertTriangle, FiLock, FiUserCheck,
  FiArrowRight, FiRefreshCw, FiUserPlus, FiMail, FiActivity, FiCheckSquare,
  FiUsers, FiSearch,
} from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, getAuthHeaders, stepOfRow, Avatar, DocOverallPill,
} from '@/components/preboarding/pb-ui';

/** Unified rows carry a few fields the shared type does not declare yet. */
type Row = PbRow & {
  provisional?: boolean;
  joiningGatePassed?: boolean;
  consentRecorded?: boolean;
  accessTier?: 'full_employee' | 'onboarding_only' | 'restricted' | null;
};

interface NeedsActionItem {
  id: string;
  preboardingId: string | null;
  candidateName: string;
  candidateEmail: string;
  tab: string;
  action: string;
  detail: string;
}

const STAGE_OF_CARD: Record<string, string> = {
  toStart: 'to_invite',
  awaitingCandidate: 'awaiting_candidate',
  hrReview: 'pending_review',
  bgvInProgress: 'bgv_in_progress',
  hrDecision: 'bgv_decision_needed',
  provisionalAccess: 'provisional',
  readyToJoin: 'ready_to_join',
};

const CARD_META: Record<string, { label: string; hint: string; icon: React.ComponentType<{ className?: string }>; tone: string }> = {
  toStart: { label: 'To Start', hint: 'Offer accepted — preboarding not started yet', icon: FiSend, tone: 'text-amber-600 bg-amber-50' },
  awaitingCandidate: { label: 'Awaiting Candidate', hint: 'Started — waiting for documents & profile', icon: FiClock, tone: 'text-blue-600 bg-blue-50' },
  hrReview: { label: 'HR Review', hint: 'Submitted — documents & profile need review', icon: FiFileText, tone: 'text-violet-600 bg-violet-50' },
  bgvInProgress: { label: 'BGV In Progress', hint: 'Background verification running at the vendor', icon: FiShield, tone: 'text-indigo-600 bg-indigo-50' },
  hrDecision: { label: 'HR Decision', hint: 'BGV failed — HR must record the disposition', icon: FiAlertTriangle, tone: 'text-rose-600 bg-rose-50' },
  provisionalAccess: { label: 'Provisional Access', hint: 'Employee created — onboarding-only access', icon: FiLock, tone: 'text-teal-600 bg-teal-50' },
  readyToJoin: { label: 'Ready to Join', hint: 'All gates met — confirm joining / promote access', icon: FiUserCheck, tone: 'text-emerald-600 bg-emerald-50' },
};

const QUICK_ACTIONS = [
  { label: 'Start preboarding', href: '/preboarding/invitation', icon: FiMail, hint: 'Invite an offer-accepted candidate to the portal' },
  { label: 'Review documents', href: '/preboarding/documents', icon: FiFileText, hint: 'Approve / reject uploaded documents' },
  { label: 'Background checks', href: '/preboarding/bgv', icon: FiShield, hint: 'Initiate and track BGV cases' },
  { label: 'Employee setup', href: '/preboarding/employee', icon: FiUserPlus, hint: 'Create the employee & link the login' },
  { label: 'Tasks & readiness', href: '/preboarding/tasks', icon: FiCheckSquare, hint: 'Onboarding checklist per candidate' },
  { label: 'Activity & audit', href: '/preboarding/activity', icon: FiActivity, hint: 'Append-only audit trail' },
];

export default function PreboardingOverviewPage() {
  const router = useRouter();
  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [company, setCompany] = useState('');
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
      const msg = e instanceof Error ? e.message : 'Failed to load preboarding data';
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

  const companies = useMemo(
    () => Array.from(new Set(rows.map(r => r.company).filter((c): c is string => Boolean(c)))).sort(),
    [rows],
  );
  const departments = useMemo(
    () => (data?.meta.departments || []).slice(),
    [data],
  );

  /** Client-side company/department filter — every count below updates with it. */
  const filtered = useMemo(() => rows.filter(r => {
    if (company && r.company !== company) return false;
    if (dept && r.departmentId !== dept) return false;
    return true;
  }), [rows, company, dept]);

  /** Mirrors the server-side formulas in /api/preboarding/brd/unified. */
  const liveCounts = useMemo(() => {
    const active = filtered.filter(r => !r.cancelled && !r.didNotJoin);
    const c = { toStart: 0, awaitingCandidate: 0, hrReview: 0, bgvInProgress: 0, hrDecision: 0, provisionalAccess: 0, readyToJoin: 0 };
    for (const r of active) {
      const s = stepOfRow(r);
      if (s === 'to_invite') c.toStart += 1;
      else if (s === 'awaiting_candidate') c.awaitingCandidate += 1;
      else if (s === 'pending_review') c.hrReview += 1;
      if (r.bgvInitiated && !r.bgvPassed && !r.bgvFailed) c.bgvInProgress += 1;
      if (r.bgvFailed) c.hrDecision += 1;
      if (r.provisional && !r.hired) c.provisionalAccess += 1;
      const gate = Boolean(r.joiningGatePassed) || r.stage === 'ready_to_join';
      if ((r.provisional || r.hired) && gate && !r.hired) c.readyToJoin += 1;
      if (!r.employeeId && r.stage === 'ready_to_join') c.readyToJoin += 1;
    }
    return c;
  }, [filtered]);

  /** Needs-action rows filtered by the same company/department selection. */
  const needsAction = useMemo(() => {
    const list = (data?.needsAction || []) as NeedsActionItem[];
    if (!company && !dept) return list;
    const rowById = new Map(rows.map(r => [r.id, r]));
    return list.filter(n => {
      const r = rowById.get(n.id);
      if (!r) return true;
      if (company && r.company !== company) return false;
      if (dept && r.departmentId !== dept) return false;
      return true;
    });
  }, [data, rows, company, dept]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-600 to-indigo-500 px-5 py-5 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Preboarding Overview</h1>
            <p className="mt-1 text-sm text-indigo-100">
              Offer accepted → Start Preboarding → Document Review → Background Checks → Employee Setup & Access
            </p>
          </div>
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
            <FiRefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Filters — company / department (client-side, counts update) */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-sm">
        <FiSearch className="h-3.5 w-3.5 text-slate-400" />
        <span className="text-xs font-semibold text-slate-500">Filter:</span>
        <select value={company} onChange={e => setCompany(e.target.value)}
          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-400 focus:outline-none">
          <option value="">All companies</option>
          {companies.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={dept} onChange={e => setDept(e.target.value)}
          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-400 focus:outline-none">
          <option value="">All departments</option>
          {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <span className="ml-auto text-xs text-slate-400">
          {filtered.length} of {rows.length} candidates in view
        </span>
      </div>

      {/* Error banner */}
      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      )}

      {/* Metric cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
        {Object.entries(CARD_META).map(([key, meta]) => (
          <button key={key} disabled={loading && !rows.length}
            onClick={() => router.push(`/preboarding/candidates?stage=${STAGE_OF_CARD[key]}`)}
            className="group rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-indigo-300 hover:shadow disabled:opacity-60"
            title={meta.hint}>
            <div className={`mb-2 inline-flex rounded-lg p-2 ${meta.tone}`}>
              <meta.icon className="h-4 w-4" />
            </div>
            <div className="text-2xl font-bold text-slate-800">{loading && !rows.length ? '…' : liveCounts[key as keyof typeof liveCounts]}</div>
            <div className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-slate-600">
              {meta.label}
              <FiArrowRight className="h-3 w-3 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-indigo-400" />
            </div>
          </button>
        ))}
      </div>

      {/* Needs attention */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-700">Needs attention</h2>
          <span className="text-xs text-slate-400">Candidates waiting on HR right now</span>
        </div>
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {loading && !rows.length ? (
            <div className="flex items-center justify-center gap-2 p-8 text-sm text-slate-400">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-500" /> Loading…
            </div>
          ) : !needsAction.length ? (
            <div className="p-8 text-center">
              <FiUserCheck className="mx-auto mb-2 h-6 w-6 text-indigo-300" />
              <p className="text-sm font-medium text-slate-600">Nothing waiting on HR</p>
              <p className="mt-1 text-xs text-slate-400">
                {rows.length ? 'Every candidate in view is either with the candidate or completed.' : 'No candidates in view for the selected filters.'}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {needsAction.map((n, i) => (
                <li key={`${n.id}-${i}`} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <Avatar name={n.candidateName} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold text-slate-800">{n.candidateName}</span>
                      {n.preboardingId && <span className="text-xs font-normal text-slate-400">{n.preboardingId}</span>}
                      <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-indigo-700 ring-1 ring-indigo-200">
                        {n.action}
                      </span>
                    </div>
                    <div className="truncate text-xs text-slate-500">{n.detail} · {n.candidateEmail}</div>
                  </div>
                  <button onClick={() => router.push(`/preboarding/candidates/${n.id}`)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                    Open profile <FiArrowRight className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Quick actions */}
      <div>
        <h2 className="mb-2 text-sm font-semibold text-slate-700">Quick actions</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {QUICK_ACTIONS.map(a => (
            <Link key={a.href} href={a.href}
              className="group rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:border-indigo-300 hover:shadow"
              title={a.hint}>
              <a.icon className="mb-2 h-4 w-4 text-indigo-500" />
              <div className="text-xs font-semibold text-slate-700 group-hover:text-indigo-600">{a.label}</div>
              <div className="mt-0.5 line-clamp-2 text-[11px] leading-tight text-slate-400">{a.hint}</div>
            </Link>
          ))}
        </div>
      </div>

      {/* In-view snapshot (reflects the company/department filter) */}
      <div>
        <h2 className="mb-2 text-sm font-semibold text-slate-700">In view now</h2>
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {loading && !rows.length ? (
            <div className="p-6 text-center text-sm text-slate-400">Loading…</div>
          ) : !filtered.length ? (
            <div className="p-8 text-center">
              <FiUsers className="mx-auto mb-2 h-6 w-6 text-slate-300" />
              <p className="text-sm font-medium text-slate-600">No candidates match</p>
              <p className="mt-1 text-xs text-slate-400">Try clearing the company or department filter.</p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {filtered.slice(0, 8).map(r => (
                <li key={r.key}>
                  <Link href={`/preboarding/candidates/${r.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-indigo-50/40">
                    <Avatar name={r.candidateName} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-slate-800">
                        {r.candidateName}
                        {r.preboardingId && <span className="ml-2 text-xs font-normal text-slate-400">{r.preboardingId}</span>}
                      </div>
                      <div className="truncate text-xs text-slate-400">{r.jobTitle || r.candidateEmail}</div>
                    </div>
                    <span className="hidden text-xs text-slate-500 sm:inline">{r.docsApproved}/{r.docsTotal} docs</span>
                    <DocOverallPill r={r} />
                    <FiArrowRight className="h-3.5 w-3.5 text-slate-300" />
                  </Link>
                </li>
              ))}
              {filtered.length > 8 && (
                <li className="px-4 py-2 text-center">
                  <Link href="/preboarding/candidates" className="text-xs font-semibold text-indigo-600 hover:text-indigo-700">
                    View all {filtered.length} candidates in the queue →
                  </Link>
                </li>
              )}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
