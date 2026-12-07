'use client';

/**
 * PB-14 — ACTIVITY & AUDIT.
 *
 * Searchable, append-only timeline of preboarding/onboarding audit events.
 * The server route (/api/preboarding/brd/activity) accepts candidateEmail,
 * an action prefix and a limit — everything else (free-text search over
 * actor/details, event-type select, date range) is filtered client-side.
 * Timeline is grouped by day; CSV export is generated in the browser.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { FiSearch, FiRefreshCw, FiDownload, FiActivity } from 'react-icons/fi';
import { getAuthHeaders, fmtDate } from '@/components/preboarding/pb-ui';

interface ActivityRow {
  id: string;
  action: string;
  module: string | null;
  details: string | null;
  createdAt: string;
  userName?: string | null;
  userEmail?: string | null;
}

function humanize(action: string): string {
  return String(action || '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase());
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
}

function csvEscape(v: string): string {
  return `"${String(v ?? '').replace(/"/g, '""')}"`;
}

export default function ActivityAuditPage() {
  const [logs, setLogs] = useState<ActivityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(200);

  const [search, setSearch] = useState('');
  const [eventType, setEventType] = useState('');
  const [emailFilter, setEmailFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const load = useCallback(async (withLimit: number, email: string) => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ limit: String(withLimit) });
      if (email.trim()) q.set('candidateEmail', email.trim());
      const res = await fetch(`/api/preboarding/brd/activity?${q.toString()}`, { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load activity');
      setLogs((json.activities || json.logs || []) as ActivityRow[]);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load activity';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => load(limit, emailFilter), 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [load, limit, emailFilter]);

  const eventTypes = useMemo(
    () => Array.from(new Set(logs.map(l => l.action).filter(Boolean))).sort(),
    [logs],
  );

  const filtered = useMemo(() => {
    let out = logs;
    if (eventType) out = out.filter(l => l.action === eventType);
    const from = fromDate ? new Date(`${fromDate}T00:00:00`).getTime() : null;
    const to = toDate ? new Date(`${toDate}T23:59:59`).getTime() : null;
    if (from != null && !Number.isNaN(from)) out = out.filter(l => new Date(l.createdAt).getTime() >= from);
    if (to != null && !Number.isNaN(to)) out = out.filter(l => new Date(l.createdAt).getTime() <= to);
    const s = search.trim().toLowerCase();
    if (s) {
      out = out.filter(l => [l.details, l.userName, l.userEmail, l.action, l.module]
        .some(v => String(v || '').toLowerCase().includes(s)));
    }
    return out;
  }, [logs, eventType, fromDate, toDate, search]);

  const byDay = useMemo(() => {
    const map = new Map<string, ActivityRow[]>();
    for (const l of filtered) {
      const k = dayKey(l.createdAt);
      const arr = map.get(k) || [];
      arr.push(l);
      map.set(k, arr);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const exportCsv = () => {
    const header = ['Created At', 'Action', 'Module', 'Actor', 'Actor Email', 'Details'];
    const lines = [header.join(',')];
    for (const l of filtered) {
      lines.push([
        new Date(l.createdAt).toISOString(),
        csvEscape(l.action),
        csvEscape(l.module || ''),
        csvEscape(l.userName || ''),
        csvEscape(l.userEmail || ''),
        csvEscape(l.details || ''),
      ].join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `preboarding-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${filtered.length} events to CSV`);
  };

  const canLoadMore = logs.length >= limit && limit < 500;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-600 to-indigo-500 px-5 py-4 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight">Activity &amp; Audit</h1>
            <p className="mt-0.5 text-sm text-indigo-100">Append-only trail of everything HR and the system did in preboarding</p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={exportCsv} disabled={!filtered.length}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25 disabled:opacity-50">
              <FiDownload className="h-3.5 w-3.5" /> Export CSV
            </button>
            <button onClick={() => load(limit, emailFilter)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
              <FiRefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-sm">
        <div className="relative">
          <FiSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search actor or details…"
            className="w-56 rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-indigo-400 focus:outline-none" />
        </div>
        <select value={eventType} onChange={e => setEventType(e.target.value)}
          className="rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none">
          <option value="">All event types</option>
          {eventTypes.map(a => <option key={a} value={a}>{humanize(a)}</option>)}
        </select>
        <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} title="From date"
          className="rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
        <span className="text-xs text-slate-400">to</span>
        <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} title="To date"
          className="rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
        <input value={emailFilter} onChange={e => setEmailFilter(e.target.value)} placeholder="Candidate email (server filter)"
          className="w-56 rounded-lg border border-slate-200 px-2.5 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
        <span className="ml-auto text-xs text-slate-400">{filtered.length} of {logs.length} events shown</span>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={() => load(limit, emailFilter)} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      )}

      {/* Timeline grouped by day */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        {loading && !logs.length ? (
          <div className="flex min-h-[30vh] items-center justify-center gap-2 text-sm text-slate-400">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-500" /> Loading audit trail…
          </div>
        ) : !filtered.length ? (
          <div className="py-10 text-center">
            <FiActivity className="mx-auto mb-2 h-6 w-6 text-slate-300" />
            <p className="text-sm font-medium text-slate-600">No events match</p>
            <p className="mt-1 text-xs text-slate-400">
              {logs.length ? 'Try clearing the search, event type or date range.' : 'Audit events appear here as preboarding activity happens.'}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {byDay.map(([day, rows]) => (
              <div key={day}>
                <div className="sticky top-0 bg-white pb-1.5 text-xs font-bold uppercase tracking-wide text-indigo-600">{day}</div>
                <ol className="relative space-y-3.5 border-l border-slate-200 pl-5">
                  {rows.map(l => (
                    <li key={l.id} className="relative">
                      <span className="absolute -left-[26px] top-1 h-2.5 w-2.5 rounded-full bg-indigo-400 ring-2 ring-white" />
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="text-xs font-bold text-slate-700">{humanize(l.action)}</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">{l.module || 'preboarding'}</span>
                        <span className="text-[11px] text-slate-400">
                          {new Date(l.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                          {' · '}
                          {l.userName || 'System'}
                          {l.userEmail ? <span className="text-slate-300"> ({String(l.userEmail).slice(0, 24)})</span> : null}
                        </span>
                      </div>
                      {l.details && <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{l.details}</p>}
                    </li>
                  ))}
                </ol>
              </div>
            ))}
            {canLoadMore && (
              <div className="text-center">
                <button onClick={() => setLimit(Math.min(limit + 200, 500))}
                  className="rounded-lg border border-indigo-200 bg-white px-4 py-2 text-xs font-semibold text-indigo-600 hover:bg-indigo-50">
                  Load more (showing latest {logs.length})
                </button>
              </div>
            )}
          </div>
        )}
        <p className="mt-5 text-[11px] text-slate-400">Audit events are append-only — nothing is edited or removed, ever.</p>
      </div>
    </div>
  );
}
