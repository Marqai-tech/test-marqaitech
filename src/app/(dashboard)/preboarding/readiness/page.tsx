'use client';

/**
 * PB-13b — READINESS (candidate-level gate explanation).
 *
 * Pick a candidate from the unified queue, then see every joining gate:
 * state chip, the source record behind it (preboardingId / caseNumber /
 * employeeCode) and the exact next action with a link to the screen that
 * owns it. Overall percent + canMarkReady, with the server 409 message
 * surfaced when marking ready is refused.
 */
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  FiSearch, FiRefreshCw, FiCheckCircle, FiAlertTriangle, FiExternalLink,
  FiCheckSquare, FiArrowLeft,
} from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, getAuthHeaders, fmtDate, Avatar,
} from '@/components/preboarding/pb-ui';

type Row = PbRow & {
  provisional?: boolean;
  joiningGatePassed?: boolean;
  consentRecorded?: boolean;
};

interface Gate {
  key: string;
  label: string;
  state: 'clear' | 'pending' | 'na';
  stateLabel: string;
  source: string;
  nextAction: string;
  href: string;
}

interface Candidate360Lite {
  candidate: {
    id: string; candidateName: string; candidateEmail: string;
    portalSubmittedAt?: string | null; joiningDate?: string | null;
    joinedFinalizedAt?: string | null; backgroundCheckStatus?: string | null;
    bgvConsentAcceptedAt?: string | null;
  };
  employee: { employeeId: string | null; employeeStatus: string | null } | null;
  bgvCase: { caseNumber: string; status: string; vendorName: string | null } | null;
}

const BGV_CLEARED_STATES = new Set(['cleared', 'approved', 'passed', 'completed']);

function ReadinessInner() {
  const router = useRouter();
  const params = useSearchParams();
  const initialCandidateId = params.get('candidateId') || '';

  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>(initialCandidateId);
  const [detail, setDetail] = useState<Candidate360Lite | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [readyState, setReadyState] = useState<{ percent: number; canMarkReady: boolean; mandatoryPending: string[]; readyToJoinAt: string | null } | null>(null);
  const [marking, setMarking] = useState(false);
  const [markError, setMarkError] = useState<string | null>(null);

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

  const rows = useMemo(() => {
    let out = ((data?.rows || []) as Row[]).filter(r => r.source === 'preboarding' && !r.cancelled && !r.didNotJoin);
    const s = search.trim().toLowerCase();
    if (s) out = out.filter(r => [r.candidateName, r.candidateEmail, r.preboardingId].some(v => String(v || '').toLowerCase().includes(s)));
    return out;
  }, [data, search]);

  // Once the unified rows arrive, fall back to the ?candidateId= candidate or
  // the first row — derived state, no effect needed.
  const effectiveSelectedId = selectedId
    || (initialCandidateId && rows.some(r => r.id === initialCandidateId) ? initialCandidateId : '')
    || rows[0]?.id
    || '';

  const row = useMemo(() => rows.find(r => r.id === effectiveSelectedId) || null, [rows, effectiveSelectedId]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setMarkError(null);
    try {
      const [cRes, rRes] = await Promise.all([
        fetch(`/api/preboarding/brd/candidate/${id}`, { headers: getAuthHeaders() }),
        fetch(`/api/preboarding/brd/readiness?candidateId=${id}`, { headers: getAuthHeaders() }),
      ]);
      if (cRes.ok) {
        const json = await cRes.json();
        setDetail({
          candidate: {
            id: json.candidate.id, candidateName: json.candidate.candidateName,
            candidateEmail: json.candidate.candidateEmail,
            portalSubmittedAt: json.candidate.portalSubmittedAt || null,
            joiningDate: json.candidate.joiningDate || null,
            joinedFinalizedAt: json.candidate.joinedFinalizedAt || null,
            backgroundCheckStatus: json.candidate.backgroundCheckStatus || null,
            bgvConsentAcceptedAt: json.candidate.bgvConsentAcceptedAt || null,
          },
          employee: json.employee || null,
          bgvCase: json.bgvCase || null,
        });
      } else {
        setDetail(null);
      }
      if (rRes.ok) {
        const json = await rRes.json();
        setReadyState({
          percent: Number(json.percent || 0),
          canMarkReady: Boolean(json.canMarkReady),
          mandatoryPending: json.mandatoryPending || [],
          readyToJoinAt: json.readyToJoinAt || null,
        });
      } else {
        setReadyState(null);
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load readiness');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!effectiveSelectedId) return;
    const t = setTimeout(() => loadDetail(effectiveSelectedId), 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [effectiveSelectedId, loadDetail]);

  const markReady = async () => {
    if (!effectiveSelectedId) return;
    setMarking(true);
    setMarkError(null);
    try {
      const res = await fetch('/api/preboarding/brd/readiness', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ candidateId: effectiveSelectedId, action: 'mark-ready-to-join' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMarkError(json.error || 'Cannot mark ready to join');
        toast.error(json.error || 'Cannot mark ready to join');
        return;
      }
      toast.success(json.message || 'Candidate marked Ready to Join');
      await loadDetail(effectiveSelectedId);
      await load();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Cannot mark ready to join';
      setMarkError(msg);
      toast.error(msg);
    } finally {
      setMarking(false);
    }
  };

  /** The full gate list with state, source record and owning screen. */
  const gates: Gate[] = useMemo(() => {
    if (!row) return [];
    const profileHref = `/preboarding/candidates/${row.id}`;
    const list: Gate[] = [];
    list.push({
      key: 'offer', label: 'Offer Accepted',
      state: row.source === 'preboarding' || row.respondedAt || row.offerDate ? 'clear' : 'pending',
      stateLabel: row.source === 'preboarding' ? 'Accepted (preboarding started)' : row.respondedAt ? `Accepted ${fmtDate(row.respondedAt)}` : 'Awaiting response',
      source: row.preboardingId || row.offerId || '—',
      nextAction: row.source === 'preboarding' ? 'Nothing — preboarding already started' : 'Start preboarding from the invitation screen',
      href: row.source === 'preboarding' ? profileHref : '/preboarding/invitation',
    });
    list.push({
      key: 'profile', label: 'Profile Submitted',
      state: row.profileSubmitted ? 'clear' : 'pending',
      stateLabel: row.profileSubmitted ? `Submitted ${fmtDate(row.portalSubmittedAt)}` : 'Not submitted',
      source: row.preboardingId || '—',
      nextAction: row.profileSubmitted ? 'Nothing — profile is in' : 'Ask the candidate to complete and submit My Profile',
      href: profileHref,
    });
    list.push({
      key: 'documents', label: 'Required Documents',
      state: row.docsTotal > 0 && row.docsApproved === row.docsTotal ? 'clear' : 'pending',
      stateLabel: `${row.docsApproved}/${row.docsTotal} approved`,
      source: row.preboardingId || '—',
      nextAction: row.docsTotal > 0 && row.docsApproved === row.docsTotal ? 'Nothing — all approved' : 'Review & approve documents (reject needs remarks)',
      href: `/preboarding/documents/${row.id}`,
    });
    list.push({
      key: 'consent', label: 'Consent Recorded',
      state: row.consentRecorded ? 'clear' : 'pending',
      stateLabel: row.consentRecorded ? 'Consent on record' : 'Not recorded',
      source: row.preboardingId || '—',
      nextAction: row.consentRecorded ? 'Nothing — consent recorded' : 'Record BGV consent on the profile (Background Checks tab)',
      href: profileHref,
    });
    const bgvCleared = BGV_CLEARED_STATES.has(String(row.bgvStatus || '').toLowerCase());
    list.push({
      key: 'bgv', label: 'Background Verification',
      state: bgvCleared ? 'clear' : row.bgvInitiated ? 'pending' : (data?.meta.bgvTiming === 'parallel' ? 'na' : 'pending'),
      stateLabel: row.bgvPassed ? 'Passed' : row.bgvFailed ? 'Failed' : row.bgvInitiated ? `In process${row.bgvCaseNumber ? ` (${row.bgvCaseNumber})` : ''}` : 'Not initiated',
      source: row.bgvCaseNumber || row.preboardingId || '—',
      nextAction: row.bgvPassed ? 'Nothing — BGV cleared' : row.bgvFailed ? 'Record the BGV decision in the BGV Dashboard' : row.bgvInitiated ? 'Track the case in the BGV Dashboard' : 'Initiate BGV once consent, profile and documents are clear',
      href: '/bgv-dashboard',
    });
    list.push({
      key: 'employee', label: 'Employee Record',
      state: row.employeeId ? 'clear' : 'pending',
      stateLabel: !row.employeeId ? 'Not created' : row.hired ? `Active (${row.employeeCode})` : `Provisional (${row.employeeCode})`,
      source: row.employeeCode || row.preboardingId || '—',
      nextAction: row.employeeId ? 'Nothing — record linked' : 'Open Employee Setup & Access to create the employee and link the login',
      href: row.employeeId ? profileHref : `/preboarding/employee?candidateId=${row.id}`,
    });
    const jd = row.joiningDate ? new Date(row.joiningDate) : null;
    const arrived = Boolean(jd && !Number.isNaN(jd.getTime()) && jd.setHours(0, 0, 0, 0) <= new Date().setHours(0, 0, 0, 0)) || Boolean(row.joiningGatePassed);
    list.push({
      key: 'joining', label: 'Joining Date',
      state: row.joiningDate ? (arrived ? 'clear' : 'pending') : 'pending',
      stateLabel: !row.joiningDate ? 'Not set' : arrived ? `Arrived (${fmtDate(row.joiningDate)})` : `Scheduled ${fmtDate(row.joiningDate)}`,
      source: row.preboardingId || '—',
      nextAction: row.joiningDate ? (arrived ? 'Confirm joining & promote access' : 'Nothing — the gate clears on the joining date') : 'Set the joining date on the candidate profile',
      href: profileHref,
    });
    list.push({
      key: 'approvals', label: 'Approvals',
      state: readyState?.canMarkReady ? 'clear' : 'pending',
      stateLabel: readyState?.canMarkReady ? 'Ready to mark' : `Pending: ${(readyState?.mandatoryPending || []).length || 'gates above'}`,
      source: row.preboardingId || '—',
      nextAction: readyState?.canMarkReady ? 'Mark ready to join (button below)' : 'Clear the mandatory items listed below',
      href: profileHref,
    });
    return list;
  }, [row, readyState, data]);

  const stateCls = (s: Gate['state']) =>
    s === 'clear' ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
      : s === 'na' ? 'bg-slate-100 text-slate-500 ring-1 ring-slate-200'
        : 'bg-amber-50 text-amber-700 ring-1 ring-amber-200';

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-600 to-indigo-500 px-5 py-4 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight">Readiness</h1>
            <p className="mt-0.5 text-sm text-indigo-100">Every joining gate explained — state, source record and the exact next action</p>
          </div>
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
            <FiRefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Candidate picker */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="relative flex-1 min-w-64">
          <FiSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search a candidate to explain their readiness…"
            className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-indigo-400 focus:outline-none" />
        </div>
        <select value={effectiveSelectedId} onChange={e => setSelectedId(e.target.value)}
          className="rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
          {!rows.some(r => r.id === effectiveSelectedId) && <option value={effectiveSelectedId}>{row ? row.candidateName : 'Select candidate…'}</option>}
          {rows.map(r => <option key={r.id} value={r.id}>{r.candidateName}{r.preboardingId ? ` — ${r.preboardingId}` : ''}</option>)}
        </select>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      )}

      {!loading && !rows.length && !row ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
          <FiCheckSquare className="mx-auto mb-2 h-7 w-7 text-indigo-300" />
          <p className="text-sm font-semibold text-slate-600">No candidates match</p>
          <p className="mt-1 text-xs text-slate-400">Active preboarding candidates appear in the picker above.</p>
        </div>
      ) : row ? (
        <>
          {/* Percent strip */}
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <Avatar name={row.candidateName} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold text-slate-800">{row.candidateName}</div>
              <div className="text-xs text-slate-400">{row.preboardingId || '—'} · {row.jobTitle || row.candidateEmail}</div>
            </div>
            <div className="w-48">
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>Readiness</span><span className="font-bold text-indigo-600">{readyState?.percent ?? 0}%</span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-indigo-400" style={{ width: `${readyState?.percent ?? 0}%` }} />
              </div>
            </div>
            {readyState?.readyToJoinAt && <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">Ready to join since {fmtDate(readyState.readyToJoinAt)}</span>}
            <button onClick={markReady} disabled={marking || readyState?.canMarkReady === false}
              title={readyState?.canMarkReady === false ? `Mandatory items pending: ${(readyState?.mandatoryPending || []).join(', ')}` : 'Set the preboarding stage to Ready to Join'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
              <FiCheckSquare className="h-4 w-4" /> {marking ? 'Saving…' : 'Mark ready to join'}
            </button>
          </div>

          {markError && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-700"><FiAlertTriangle className="h-4 w-4" /> Server refused — 409</div>
              <p className="mt-1 text-xs text-amber-700">{markError}</p>
            </div>
          )}

          {/* Gate checklist */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-sm font-bold text-slate-700">Gate checklist</h2>
              <p className="text-[11px] text-slate-400">Each gate is independent; full access needs all of them clear.</p>
            </div>
            {detailLoading && !detail ? (
              <div className="p-8 text-center text-sm text-slate-400">Loading gates…</div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {gates.map(g => (
                  <li key={g.key} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    {g.state === 'clear' ? <FiCheckCircle className="h-4 w-4 shrink-0 text-emerald-500" /> : <FiAlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-700">{g.label}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${stateCls(g.state)}`}>{g.stateLabel}</span>
                      </div>
                      <div className="truncate text-[11px] text-slate-400">Source: {g.source} · {g.nextAction}</div>
                    </div>
                    <Link href={g.href}
                      className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-indigo-600 ring-1 ring-indigo-200 hover:bg-indigo-50">
                      Open <FiExternalLink className="h-3 w-3" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : (
        <div className="flex min-h-[30vh] items-center justify-center gap-2 text-sm text-slate-400">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-500" /> {loading ? 'Loading…' : 'Pick a candidate above'}
        </div>
      )}

      {/* Back link */}
      <div>
        <button onClick={() => router.push('/preboarding/tasks')}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-700">
          <FiArrowLeft className="h-3.5 w-3.5" /> Back to Tasks &amp; Readiness
        </button>
      </div>
    </div>
  );
}

export default function ReadinessPage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-slate-400">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-500" /> Loading readiness…
      </div>
    }>
      <ReadinessInner />
    </Suspense>
  );
}
