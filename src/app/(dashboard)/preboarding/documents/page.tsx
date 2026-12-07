'use client';

/**
 * PB-07 — DOCUMENT REVIEW (queue).
 *
 * Left: every preboarding candidate that has documents, with live progress.
 * Selecting a candidate opens the FULL-PAGE review at
 * /preboarding/documents/[id] (no modal — the review deserves the space).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { FiSearch, FiRefreshCw, FiFileText, FiArrowRight, FiClock, FiCheckCircle, FiAlertTriangle } from 'react-icons/fi';
import {
  PbRow, UnifiedResponse, getAuthHeaders, fmtDate, Avatar, DocOverallPill,
} from '@/components/preboarding/pb-ui';

type Filter = 'all' | 'awaiting_upload' | 'in_review' | 'rejected' | 'approved';

export default function DocumentReviewQueuePage() {
  const router = useRouter();
  const [data, setData] = useState<UnifiedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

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

  // Only preboarding candidates carry documents.
  const rows = useMemo(() => (data?.rows || []).filter(r => r.source === 'preboarding' && r.docsTotal > 0), [data]);

  const filtered = useMemo(() => {
    let out = rows;
    if (filter === 'awaiting_upload') out = out.filter(r => r.docOverall === 'awaiting_upload');
    if (filter === 'in_review') out = out.filter(r => r.docOverall === 'in_review');
    if (filter === 'rejected') out = out.filter(r => r.docOverall === 'rejected' || r.docOverall === 'resubmission');
    if (filter === 'approved') out = out.filter(r => r.docOverall === 'approved');
    const s = search.trim().toLowerCase();
    if (s) out = out.filter(r => [r.candidateName, r.candidateEmail, r.preboardingId, r.jobTitle].some(v => String(v || '').toLowerCase().includes(s)));
    return out;
  }, [rows, filter, search]);

  const counts = {
    all: rows.length,
    awaiting_upload: rows.filter(r => r.docOverall === 'awaiting_upload').length,
    in_review: rows.filter(r => r.docOverall === 'in_review').length,
    rejected: rows.filter(r => r.docOverall === 'rejected' || r.docOverall === 'resubmission').length,
    approved: rows.filter(r => r.docOverall === 'approved').length,
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-600 to-indigo-500 px-5 py-4 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight">Document Review</h1>
            <p className="mt-0.5 text-sm text-indigo-100">
              Verify every uploaded document — approve, or reject with mandatory remarks (candidate re-uploads)
            </p>
          </div>
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
            <FiRefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
        {/* Left: info + flow */}
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-bold text-slate-700">How review works</h2>
            <ol className="mt-2 space-y-2 text-xs text-slate-500">
              <li className="flex gap-2"><FiClock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" /> Candidate uploads documents and submits My Profile in the portal.</li>
              <li className="flex gap-2"><FiFileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" /> You preview each file, then Approve or Reject with mandatory remarks.</li>
              <li className="flex gap-2"><FiAlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" /> Rejected documents notify the candidate to re-upload (new version).</li>
              <li className="flex gap-2"><FiCheckCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" /> When all required documents are approved the candidate becomes BGV-eligible.</li>
            </ol>
            <p className="mt-3 text-[11px] text-slate-400">Approved documents are locked — versions are preserved for audit.</p>
          </div>
          <div className="rounded-xl border border-indigo-100 bg-indigo-50 p-4 text-xs text-indigo-700">
            Candidate-level actions (reminder, return profile for correction) live inside the full review page for the selected candidate.
          </div>
        </div>

        {/* Right: candidate queue */}
        <div className="space-y-3">
          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            {(['all', 'awaiting_upload', 'in_review', 'rejected', 'approved'] as Filter[]).map(key => {
              const labels: Record<Filter, string> = {
                all: 'All', awaiting_upload: 'Awaiting Upload', in_review: 'In Review',
                rejected: 'Re-upload / Rejected', approved: 'All Approved',
              };
              return (
                <button key={key} onClick={() => setFilter(key)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition
                    ${filter === key ? 'bg-indigo-600 text-white shadow-sm' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}>
                  {labels[key]}
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${filter === key ? 'bg-white/25' : 'bg-slate-100'}`}>{counts[key]}</span>
                </button>
              );
            })}
            <div className="relative ml-auto">
              <FiSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, email, PRE-ID…"
                className="w-56 rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100" />
            </div>
          </div>

          {error && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
              <span className="text-sm font-medium text-rose-700">{error}</span>
              <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
            </div>
          )}

          {/* Queue list */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            {loading && !rows.length ? (
              <ul className="divide-y divide-slate-100">
                {Array.from({ length: 5 }).map((_, i) => (
                  <li key={i} className="flex items-center gap-3 px-4 py-4 animate-pulse">
                    <div className="h-8 w-8 rounded-full bg-slate-100" />
                    <div className="flex-1 space-y-1.5"><div className="h-3 w-40 rounded bg-slate-100" /><div className="h-2.5 w-24 rounded bg-slate-100" /></div>
                    <div className="h-4 w-16 rounded bg-slate-100" />
                  </li>
                ))}
              </ul>
            ) : error && !rows.length ? (
              <div className="p-8 text-center text-sm text-slate-400">Could not load the queue — retry above.</div>
            ) : !filtered.length ? (
              <div className="p-8 text-center">
                <FiFileText className="mx-auto mb-2 h-6 w-6 text-slate-300" />
                <p className="text-sm font-medium text-slate-600">No candidates match</p>
                <p className="mt-1 text-xs text-slate-400">
                  {rows.length ? 'Try another status chip or clear the search.' : 'Candidates appear here once they upload their first document.'}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {filtered.map(r => (
                  <li key={r.key}>
                    <button onClick={() => router.push(`/preboarding/documents/${r.id}`)}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-indigo-50/40">
                      <Avatar name={r.candidateName} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-slate-800">
                          {r.candidateName}
                          {r.preboardingId && <span className="ml-1.5 text-[10px] font-normal text-slate-400">{r.preboardingId}</span>}
                        </div>
                        <div className="truncate text-xs text-slate-400">{r.jobTitle || r.candidateEmail} · updated {fmtDate(r.portalSubmittedAt || r.createdAt)}</div>
                      </div>
                      <div className="hidden flex-col items-end gap-1 sm:flex">
                        <span className={`text-xs font-semibold ${r.docsApproved === r.docsTotal ? 'text-emerald-600' : 'text-slate-500'}`}>
                          {r.docsApproved}/{r.docsTotal} approved
                        </span>
                        <DocOverallPill r={r} />
                      </div>
                      <FiArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
