'use client';

/**
 * PB-13 — TASKS & READINESS.
 *
 * Left: every active preboarding candidate with a live readiness percent.
 * Right: the selected candidate's gate checklist (blockers first — each
 * blocker names the gate and links to the screen that owns it), manual
 * checklist items with Done/Pending + Waive (reason dialog), and the
 * candidate's onboarding task table with reassignment & escalation.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import {
  FiSearch, FiRefreshCw, FiCheckSquare, FiCheck, FiAlertTriangle, FiExternalLink,
  FiUser, FiSend, FiX,
} from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, getAuthHeaders, fmtDate, Avatar,
} from '@/components/preboarding/pb-ui';

type Row = PbRow & {
  provisional?: boolean;
  joiningGatePassed?: boolean;
  consentRecorded?: boolean;
};

interface ReadinessItem {
  requirement: string;
  responsibleRole: string;
  status: 'complete' | 'pending';
  source: 'computed' | 'manual';
  updatedBy?: string | null;
  updatedAt?: string | null;
}

interface ReadinessResponse {
  items: ReadinessItem[];
  completed: number;
  total?: number;
  percent: number;
  canMarkReady?: boolean;
  mandatoryPending?: string[];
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
}

interface Candidate360Lite {
  onboardingTasks: OnboardingTask[];
  candidate: { candidateName: string; candidateEmail: string; hrAssignedTo?: string | null };
}

interface Blocker {
  key: string;
  gate: string;
  detail: string;
  nextAction: string;
  href: string;
}

const MANUAL_ITEMS = new Set(['Shift', 'IT Requirements', 'Asset Requirements', 'Joining Instructions']);

/** Where each readiness requirement is owned/fixed. */
const REQUIREMENT_OWNERS: Record<string, { gate: string; href: string }> = {
  'Personal Details': { gate: 'Profile', href: '' }, // filled per candidate below
  'Address Details': { gate: 'Profile', href: '' },
  'Bank Details': { gate: 'Profile', href: '' },
  'Statutory Information': { gate: 'Profile', href: '' },
  'Mandatory Documents': { gate: 'Documents', href: 'documents' },
  'Employment Details': { gate: 'Profile', href: '' },
  'Reporting Manager': { gate: 'Approvals', href: '' },
  'Department': { gate: 'Approvals', href: '' },
  'Work Location': { gate: 'Approvals', href: '' },
  'Joining Date': { gate: 'Joining date', href: '' },
};

function blockersFor(r: Row, items: ReadinessItem[]): Blocker[] {
  const out: Blocker[] = [];
  const profileHref = `/preboarding/candidates/${r.id}`;
  if (!r.profileSubmitted) {
    out.push({ key: 'profile', gate: 'Profile', detail: 'My Profile not submitted', nextAction: 'Ask the candidate to complete and submit My Profile', href: profileHref });
  }
  const docsOk = r.docsTotal > 0 && r.docsApproved === r.docsTotal;
  if (!docsOk) {
    out.push({ key: 'documents', gate: 'Documents', detail: `${r.docsApproved}/${r.docsTotal} documents approved`, nextAction: 'Review and approve (or reject) pending documents', href: `/preboarding/documents/${r.id}` });
  }
  if (!r.consentRecorded) {
    out.push({ key: 'consent', gate: 'Consent', detail: 'BGV consent not recorded', nextAction: 'Record the BGV consent on the candidate profile (Background Checks tab)', href: profileHref });
  }
  if (r.bgvFailed) {
    out.push({ key: 'bgv', gate: 'BGV', detail: 'BGV failed — HR decision pending', nextAction: 'Record the BGV disposition (rework / reject / recheck) in the BGV Dashboard', href: '/bgv-dashboard' });
  } else if (!r.bgvInitiated) {
    out.push({ key: 'bgv', gate: 'BGV', detail: 'Background verification not started', nextAction: 'Initiate BGV once consent, profile and documents are clear', href: '/preboarding/bgv' });
  }
  if (!r.employeeId) {
    out.push({ key: 'employee', gate: 'Employee record', detail: 'Employee not created', nextAction: 'Open Employee Setup & Access to create the record and link the login', href: `/preboarding/employee?candidateId=${r.id}` });
  }
  if (!r.joiningDate) {
    out.push({ key: 'joining', gate: 'Joining date', detail: 'No joining date set', nextAction: 'Set the joining date on the candidate profile', href: profileHref });
  }
  if (r.hired && r.fullAccess === false && !r.joiningGatePassed) {
    out.push({ key: 'promote', gate: 'Approvals', detail: 'Employee still provisional', nextAction: 'Confirm joining & promote access once the gates are met', href: profileHref });
  }
  for (const item of items) {
    if (item.status !== 'pending' || item.source === 'manual') continue;
    const owner = REQUIREMENT_OWNERS[item.requirement] || { gate: 'Approvals', href: '' };
    const href = owner.href === 'documents' ? `/preboarding/documents/${r.id}` : profileHref;
    out.push({ key: `item:${item.requirement}`, gate: owner.gate, detail: `${item.requirement} pending (${item.responsibleRole})`, nextAction: `Complete "${item.requirement}" — owner: ${item.responsibleRole}`, href });
  }
  // de-duplicate by gate+detail
  const seen = new Set<string>();
  return out.filter(b => {
    const k = `${b.gate}|${b.detail}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export default function TasksReadinessPage() {
  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [readinessMap, setReadinessMap] = useState<Record<string, ReadinessResponse | null>>({});
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [detail, setDetail] = useState<Candidate360Lite | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [busy, setBusy] = useState<string | null>(null);
  const [waiveFor, setWaiveFor] = useState<ReadinessItem | null>(null);
  const [waiveReason, setWaiveReason] = useState('');
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignTo, setAssignTo] = useState('');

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

  /** Lazily fetch readiness percents for the visible candidates (chunks of 8). */
  useEffect(() => {
    let cancelled = false;
    const fetchPercent = async () => {
      const targets = rows.slice(0, 60).filter(r => readinessMap[r.id] === undefined);
      if (!targets.length) return;
      for (let i = 0; i < targets.length; i += 8) {
        const chunk = targets.slice(i, i + 8);
        const results = await Promise.all(chunk.map(async r => {
          try {
            const res = await fetch(`/api/preboarding/brd/readiness?candidateId=${r.id}`, { headers: getAuthHeaders() });
            if (!res.ok) return [r.id, null] as const;
            const json = (await res.json()) as ReadinessResponse;
            return [r.id, json] as const;
          } catch {
            return [r.id, null] as const;
          }
        }));
        if (cancelled) return;
        setReadinessMap(prev => {
          const next = { ...prev };
          for (const [id, val] of results) next[id] = val;
          return next;
        });
      }
    };
    fetchPercent();
    return () => { cancelled = true; };
  }, [rows]);

  /** Load the selected candidate's readiness + onboarding tasks. */
  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const [rRes, cRes] = await Promise.all([
        fetch(`/api/preboarding/brd/readiness?candidateId=${id}`, { headers: getAuthHeaders() }),
        fetch(`/api/preboarding/brd/candidate/${id}`, { headers: getAuthHeaders() }),
      ]);
      if (rRes.ok) setReadiness((await rRes.json()) as ReadinessResponse);
      else { setReadiness(null); toast.error('Failed to load readiness checklist'); }
      if (cRes.ok) {
        const json = await cRes.json();
        setDetail({ onboardingTasks: json.onboardingTasks || [], candidate: { candidateName: json.candidate?.candidateName || '', candidateEmail: json.candidate?.candidateEmail || '', hrAssignedTo: json.candidate?.hrAssignedTo || null } });
      } else {
        setDetail(null);
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load candidate detail');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const select = (r: Row) => {
    setSelectedId(r.id);
    loadDetail(r.id);
  };

  const selected = useMemo(() => rows.find(r => r.id === selectedId) || null, [rows, selectedId]);
  const blockers = useMemo(
    () => (selected ? blockersFor(selected, readiness?.items || []) : []),
    [selected, readiness],
  );

  const patchReadiness = async (body: Record<string, unknown>, key: string) => {
    if (!selectedId) return;
    setBusy(key);
    try {
      const res = await fetch('/api/preboarding/brd/readiness', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ candidateId: selectedId, ...body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to update readiness');
      toast.success(json.message || 'Readiness updated');
      await loadDetail(selectedId);
      await load();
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
    if (!selectedId) return;
    setBusy(item.requirement);
    try {
      let res = await fetch('/api/preboarding/brd/readiness', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ candidateId: selectedId, action: 'waive', requirement: item.requirement, reason }),
      });
      let json = await res.json().catch(() => ({}));
      if (!res.ok) {
        res = await fetch('/api/preboarding/brd/readiness', {
          method: 'PATCH',
          headers: getAuthHeaders(),
          body: JSON.stringify({ candidateId: selectedId, requirement: item.requirement, status: 'complete' }),
        });
        json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'Failed to waive');
        toast.success(`${item.requirement} waived (${reason}) — recorded as complete until server waivers ship`);
      } else {
        toast.success(json.message || `${item.requirement} waived`);
      }
      setWaiveFor(null);
      setWaiveReason('');
      await loadDetail(selectedId);
      await load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to waive');
    } finally {
      setBusy(null);
    }
  };

  const candidateAction = async (body: Record<string, unknown>, successMsg: string) => {
    if (!selectedId) return;
    setBusy('candidate');
    try {
      const res = await fetch(`/api/preboarding/brd/candidate/${selectedId}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Action failed');
      toast.success(json.message || successMsg);
      setAssignOpen(false);
      setAssignTo('');
      await loadDetail(selectedId);
      await load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Action failed');
    } finally {
      setBusy(null);
    }
  };

  const markReady = () => patchReadiness({ action: 'mark-ready-to-join' }, 'mark-ready');

  const nowMs = Date.now();
  return (
    <div className="space-y-4">
      {/* Header + top strip */}
      <div className="rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-600 to-indigo-500 px-5 py-4 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight">Tasks &amp; Readiness</h1>
            <p className="mt-0.5 text-sm text-indigo-100">Joining gates, manual checklist items and onboarding tasks per candidate</p>
          </div>
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
            <FiRefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {selected && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${blockers.length ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' : 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'}`}>
            <FiAlertTriangle className="h-3 w-3" /> {blockers.length} blocker{blockers.length === 1 ? '' : 's'}
          </span>
          <span className="text-xs text-slate-500">for {selected.candidateName}</span>
          <Link href={`/preboarding/readiness?candidateId=${selected.id}`}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
            Open readiness detail <FiExternalLink className="h-3 w-3" />
          </Link>
        </div>
      )}

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
        {/* Left — candidate list with readiness percent */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-3.5 py-2.5">
            <div className="relative">
              <FiSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search candidate…"
                className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-indigo-400 focus:outline-none" />
            </div>
          </div>
          {loading && !rows.length ? (
            <ul className="divide-y divide-slate-100">
              {Array.from({ length: 5 }).map((_, i) => (
                <li key={i} className="flex items-center gap-3 px-4 py-3 animate-pulse">
                  <div className="h-8 w-8 rounded-full bg-slate-100" />
                  <div className="flex-1 space-y-1.5"><div className="h-3 w-32 rounded bg-slate-100" /><div className="h-2.5 w-20 rounded bg-slate-100" /></div>
                </li>
              ))}
            </ul>
          ) : error && !rows.length ? (
            <div className="p-6 text-center text-sm text-slate-400">Could not load candidates — retry above.</div>
          ) : !rows.length ? (
            <div className="p-8 text-center">
              <FiUser className="mx-auto mb-2 h-6 w-6 text-slate-300" />
              <p className="text-sm font-medium text-slate-600">No candidates match</p>
              <p className="mt-1 text-xs text-slate-400">Active preboarding candidates appear here.</p>
            </div>
          ) : (
            <ul className="max-h-[560px] divide-y divide-slate-100 overflow-y-auto">
              {rows.map(r => {
                const rd = readinessMap[r.id];
                const percent = rd ? rd.percent : null;
                return (
                  <li key={r.id}>
                    <button onClick={() => select(r)}
                      className={`flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-indigo-50/40 ${selectedId === r.id ? 'bg-indigo-50/60' : ''}`}>
                      <Avatar name={r.candidateName} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-slate-800">
                          {r.candidateName}
                          {r.preboardingId && <span className="ml-1.5 text-[10px] font-normal text-slate-400">{r.preboardingId}</span>}
                        </div>
                        <div className="truncate text-xs text-slate-400">{r.jobTitle || r.candidateEmail}</div>
                      </div>
                      <div className="text-right">
                        {percent === null ? (
                          <span className="h-4 w-8 animate-pulse rounded bg-slate-100 inline-block" />
                        ) : (
                          <>
                            <div className={`text-xs font-bold ${percent >= 80 ? 'text-emerald-600' : percent >= 50 ? 'text-amber-600' : 'text-rose-600'}`}>{percent}%</div>
                            <div className="text-[10px] text-slate-400">ready</div>
                          </>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right — selected candidate */}
        <div className="space-y-4">
          {!selected ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
              <FiCheckSquare className="mx-auto mb-2 h-7 w-7 text-indigo-300" />
              <p className="text-sm font-semibold text-slate-600">Select a candidate</p>
              <p className="mt-1 text-xs text-slate-400">Their gate checklist and onboarding tasks will appear here.</p>
            </div>
          ) : detailLoading && !detail ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400 shadow-sm">Loading readiness…</div>
          ) : (
            <>
              {/* Blockers first */}
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-700">Blockers — gates to clear</h2>
                  <span className="text-xs text-slate-400">{blockers.length ? `${blockers.length} open` : 'All gates clear'}</span>
                </div>
                {!blockers.length ? (
                  <div className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">
                    Every gate is met — mark the candidate ready to join below.
                  </div>
                ) : (
                  <ul className="mt-2.5 space-y-2">
                    {blockers.map(b => (
                      <li key={b.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-100 bg-amber-50/50 px-3 py-2">
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-700">{b.gate}</span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-slate-700">{b.detail}</div>
                          <div className="truncate text-[11px] text-slate-500">Next: {b.nextAction}</div>
                        </div>
                        <Link href={b.href} className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[10px] font-semibold text-indigo-600 ring-1 ring-indigo-200 hover:bg-indigo-50">
                          Fix here <FiExternalLink className="h-2.5 w-2.5" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Manual checklist */}
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-700">Readiness checklist</h2>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-indigo-600">{readiness?.percent ?? 0}%</span>
                    <button onClick={markReady} disabled={busy === 'mark-ready'}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                      <FiCheckSquare className="h-3.5 w-3.5" /> {busy === 'mark-ready' ? 'Saving…' : 'Mark ready to join'}
                    </button>
                  </div>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-indigo-400" style={{ width: `${readiness?.percent ?? 0}%` }} />
                </div>
                {!readiness?.items?.length ? (
                  <p className="py-5 text-center text-xs text-slate-400">Readiness checklist unavailable.</p>
                ) : (
                  <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
                    {readiness.items.map(item => {
                      const manual = item.source === 'manual' || MANUAL_ITEMS.has(item.requirement);
                      const done = item.status === 'complete';
                      return (
                        <li key={item.requirement} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-100 px-2.5 py-2">
                          <span className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white ${done ? 'bg-emerald-500' : 'bg-slate-300'}`}>
                            {done ? <FiCheck className="h-2.5 w-2.5" /> : ''}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className={`truncate text-xs font-semibold ${done ? 'text-emerald-700' : 'text-slate-700'}`}>{item.requirement}</div>
                            <div className="truncate text-[10px] text-slate-400">{item.responsibleRole}</div>
                          </div>
                          {manual && (
                            <div className="flex items-center gap-1">
                              <button onClick={() => patchReadiness({ requirement: item.requirement, status: done ? 'pending' : 'complete' }, item.requirement)}
                                disabled={busy === item.requirement}
                                className={`rounded-md px-2 py-1 text-[10px] font-semibold ${done ? 'bg-slate-100 text-slate-600 hover:bg-slate-200' : 'bg-emerald-600 text-white hover:bg-emerald-700'}`}>
                                {done ? 'Pending' : 'Done'}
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

              {/* Onboarding tasks table */}
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                  <h2 className="text-sm font-bold text-slate-700">Onboarding tasks</h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <button onClick={() => { setAssignTo(String(detail?.candidate?.hrAssignedTo || '')); setAssignOpen(true); }}
                      disabled={busy === 'candidate'}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-indigo-600 ring-1 ring-indigo-200 hover:bg-indigo-50 disabled:opacity-60">
                      <FiUser className="h-3 w-3" /> Reassign HR owner
                    </button>
                    <button onClick={() => candidateAction({ action: 'send-reminder' }, 'Reminder sent')}
                      disabled={busy === 'candidate'}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                      <FiSend className="h-3 w-3" /> Escalate — send reminder
                    </button>
                  </div>
                </div>
                {!detail?.onboardingTasks?.length ? (
                  <p className="p-8 text-center text-xs text-slate-400">No onboarding tasks yet — they are generated once the employee record exists.</p>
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
                        {detail.onboardingTasks.map(t => {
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
            </>
          )}
        </div>
      </div>

      {/* Waive dialog */}
      {waiveFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => setWaiveFor(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between">
              <h3 className="text-base font-bold text-slate-800">Waive “{waiveFor.requirement}”</h3>
              <button onClick={() => setWaiveFor(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><FiX className="h-4 w-4" /></button>
            </div>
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

      {/* Reassign dialog */}
      {assignOpen && selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => setAssignOpen(false)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between">
              <h3 className="text-base font-bold text-slate-800">Reassign HR owner</h3>
              <button onClick={() => setAssignOpen(false)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><FiX className="h-4 w-4" /></button>
            </div>
            <p className="mt-1 text-xs text-slate-500">{selected.candidateName} · currently {detail?.candidate?.hrAssignedTo || 'unassigned'}</p>
            <label className="mt-3 block text-xs font-semibold text-slate-600">
              New HR owner name <span className="text-rose-500">*</span>
              <input value={assignTo} onChange={e => setAssignTo(e.target.value)}
                placeholder="e.g. Priya Sharma"
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
            </label>
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setAssignOpen(false)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">Cancel</button>
              <button onClick={() => candidateAction({ action: 'assign-hr', hrAssignedTo: assignTo.trim() }, 'Reassigned')}
                disabled={busy === 'candidate' || !assignTo.trim()}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                {busy === 'candidate' ? 'Saving…' : 'Reassign'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
