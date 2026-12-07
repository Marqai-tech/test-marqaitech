'use client';

/**
 * TASK 2-d2 (J) — REPORTS & AUDIT (BRD 4.17). REAL DATA, HR ONLY.
 *
 * GET /api/onboarding/reports?department=&from=&to=&bgv=&status= with a
 * filter bar (department select from byDepartment, DOJ date range, BGV,
 * derived status). Summary cards: Completion %, Avg days to complete,
 * Overdue, BGV pending. Sections:
 *   byDepartment table with completion bars (click → /onboarding/list?department=),
 *   byOwnerRole table, overdueTasks table (red overdue days, profile links via
 *   the employee roster name→id map), joiningTrend mini bar list and the
 *   reconciliation panel (employeesWithOpenTasks, employeesCompletedNoClosure,
 *   closuresClosed, closureMismatches).
 *
 * Export CSV is generated client-side from byDepartment + overdueTasks with a
 * masked-fields note (no salary/bank values exist in this payload).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  ArrowLeft, BarChart2, CalendarDays, Download, ExternalLink, Loader2,
  Percent, RefreshCw, ShieldAlert, Timer,
} from 'lucide-react';
import { getAuthHeaders, fmtDate } from '@/components/onboarding/employee-picker';

interface Summary {
  totalOnboarding: number;
  inProgress: number;
  completed: number;
  overdue: number;
  completionRate: number;
  avgDaysToComplete: number | null;
  bgvPending: number;
  assetsPending: number;
  trainingPending: number;
  policyPending: number;
  financePending: number;
}

interface DeptRow { department: string; total: number; completed: number; overdue: number }
interface OwnerRow { ownerRole: string; total: number; completed: number; overdue: number }
interface OverdueTask { id: string; task: string; employeeName: string; dueDate: string | null; daysOverdue: number }
interface Recon { employeesWithOpenTasks: number; employeesCompletedNoClosure: number; closuresClosed: number; closureMismatches?: number }

interface ReportData {
  summary: Summary;
  byDepartment: DeptRow[];
  byOwnerRole: OwnerRow[];
  overdueTasks: OverdueTask[];
  joiningTrend: Array<{ month: string; joined: number }>;
  reconciliation: Recon;
}

const OWNER_LABELS: Record<string, string> = {
  hr: 'HR', manager: 'Manager', buddy: 'Buddy', it: 'IT', finance: 'Finance',
  trainer: 'Trainer / L&D', employee: 'Employee', unassigned: 'Unassigned',
};

function downloadCsv(filename: string, sections: Array<{ title: string; rows: Array<Record<string, string | number>> }>) {
  const lines: string[] = [];
  lines.push(`# 3Boxes HRMS — Onboarding report export — ${new Date().toISOString()}`);
  lines.push('# Note: masked export — this report contains no salary or bank values (aggregates and task names only).');
  for (const section of sections) {
    lines.push('');
    lines.push(`## ${section.title}`);
    if (section.rows.length) {
      const headers = Object.keys(section.rows[0]);
      lines.push(headers.join(','));
      for (const row of section.rows) {
        lines.push(headers.map(h => {
          const v = String(row[h] ?? '');
          return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
        }).join(','));
      }
    } else {
      lines.push('(no rows)');
    }
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function OnboardingReportsPage() {
  const router = useRouter();

  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  /* filters */
  const [fDept, setFDept] = useState('');
  const [fFrom, setFFrom] = useState('');
  const [fTo, setFTo] = useState('');
  const [fBgv, setFBgv] = useState('');
  const [fStatus, setFStatus] = useState('');

  /* name → employee pk id map for overdue-task profile links */
  const [empMap, setEmpMap] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (fDept) params.set('department', fDept);
      if (fFrom) params.set('from', fFrom);
      if (fTo) params.set('to', fTo);
      if (fBgv) params.set('bgv', fBgv);
      if (fStatus) params.set('status', fStatus);
      const res = await fetch(`/api/onboarding/reports?${params.toString()}`, { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load onboarding reports');
      setData(json as ReportData);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load onboarding reports';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [fDept, fFrom, fTo, fBgv, fStatus]);

  useEffect(() => {
    const t = setTimeout(load, 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [load]);

  /* Roster for profile links on overdue tasks (best effort) */
  useEffect(() => {
    const run = async () => {
      try {
        const res = await fetch('/api/onboarding/employees?limit=300', { headers: getAuthHeaders() });
        if (!res.ok) return;
        const json = await res.json();
        const rows = (json.rows || json.employees || []) as Array<{ id: string; name: string }>;
        const map: Record<string, string> = {};
        rows.forEach(r => { if (r.name) map[r.name] = r.id; });
        setEmpMap(map);
      } catch { /* links stay disabled without the roster */ }
    };
    const t = setTimeout(run, 50);
    return () => clearTimeout(t);
  }, []);

  const summary = data?.summary;
  const maxTrend = useMemo(() => Math.max(1, ...(data?.joiningTrend || []).map(t => t.joined)), [data]);
  const hasFilters = Boolean(fDept || fFrom || fTo || fBgv || fStatus);

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(`onboarding-report-${new Date().toISOString().slice(0, 10)}.csv`, [
      {
        title: 'By department',
        rows: data.byDepartment.map(d => ({ Department: d.department, Total: d.total, Completed: d.completed, Overdue: d.overdue })),
      },
      {
        title: 'Overdue tasks (top 20)',
        rows: data.overdueTasks.map(t => ({ Task: t.task, Employee: t.employeeName, Due: t.dueDate ? fmtDate(t.dueDate) : '', DaysOverdue: t.daysOverdue })),
      },
      {
        title: 'Summary',
        rows: [
          { Metric: 'Total onboarding', Value: summary?.totalOnboarding ?? '' },
          { Metric: 'In progress', Value: summary?.inProgress ?? '' },
          { Metric: 'Completed', Value: summary?.completed ?? '' },
          { Metric: 'Overdue employees', Value: summary?.overdue ?? '' },
          { Metric: 'Completion rate (%)', Value: summary?.completionRate ?? '' },
          { Metric: 'Avg days to complete', Value: summary?.avgDaysToComplete ?? '' },
          { Metric: 'BGV pending', Value: summary?.bgvPending ?? '' },
        ],
      },
    ]);
    toast.success('CSV exported (aggregates only — masked by design)');
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl bg-gradient-to-r from-emerald-600 via-emerald-600 to-teal-500 px-5 py-4 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link href="/onboarding" className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
              <ArrowLeft className="h-3.5 w-3.5" /> Dashboard
            </Link>
            <div>
              <h1 className="text-lg font-bold tracking-tight">Reports &amp; Audit</h1>
              <p className="mt-0.5 text-sm text-emerald-100">Onboarding analytics, overdue tasks, joining trend and reconciliation</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={exportCsv} disabled={!data}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25 disabled:opacity-50">
              <Download className="h-3.5 w-3.5" /> Export CSV
            </button>
            <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </div>
      </div>

      {/* Filter bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <select value={fDept} onChange={e => setFDept(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs" title="Department">
            <option value="">All departments</option>
            {(data?.byDepartment || []).map(d => <option key={d.department} value={d.department}>{d.department}</option>)}
          </select>
          <select value={fBgv} onChange={e => setFBgv(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs" title="BGV state">
            <option value="">All BGV</option>
            <option value="none">No BGV link</option>
            <option value="pending">BGV pending</option>
            <option value="in_progress">BGV in progress</option>
            <option value="cleared">BGV cleared</option>
            <option value="failed">BGV failed</option>
          </select>
          <select value={fStatus} onChange={e => setFStatus(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs" title="Onboarding status">
            <option value="">All states</option>
            <option value="not_started">Not started</option>
            <option value="in_progress">In progress</option>
            <option value="provisional">Provisional</option>
            <option value="completed">Completed</option>
          </select>
          <CalendarDays className="h-3.5 w-3.5 text-slate-400" />
          <input type="date" value={fFrom} onChange={e => setFFrom(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-2 text-xs" title="Joined from" />
          <span className="text-[11px] text-slate-500">to</span>
          <input type="date" value={fTo} onChange={e => setFTo(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-2 text-xs" title="Joined to" />
          {hasFilters && (
            <button onClick={() => { setFDept(''); setFFrom(''); setFTo(''); setFBgv(''); setFStatus(''); }}
              className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Clear</button>
          )}
          <span className="ml-auto text-[11px] text-slate-400">Aggregates only — salary/bank values are never included in report payloads</span>
        </div>
      </div>

      {/* Error banner */}
      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      )}

      {/* Summary cards */}
      {loading && !data ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={`sks-${i}`} className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : summary ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { label: 'Completion rate', value: `${summary.completionRate}%`, sub: `${summary.completed}/${summary.totalOnboarding} employees completed`, icon: Percent, cls: 'text-emerald-700' },
            { label: 'Avg days to complete', value: summary.avgDaysToComplete === null ? '—' : `${summary.avgDaysToComplete}d`, sub: 'task creation → completion', icon: Timer, cls: 'text-sky-700' },
            { label: 'Overdue employees', value: String(summary.overdue), sub: `${summary.inProgress} still in progress`, icon: ShieldAlert, cls: 'text-rose-700' },
            { label: 'BGV pending', value: String(summary.bgvPending), sub: `assets ${summary.assetsPending} · training ${summary.trainingPending} · policy ${summary.policyPending} · finance ${summary.financePending}`, icon: BarChart2, cls: 'text-amber-700' },
          ].map(c => (
            <div key={c.label} className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-slate-500">{c.label}</p>
                <c.icon className={`h-4 w-4 ${c.cls}`} />
              </div>
              <p className={`mt-1 text-2xl font-bold ${c.cls}`}>{c.value}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">{c.sub}</p>
            </div>
          ))}
        </div>
      ) : null}

      {/* byDepartment with bars + drill-down */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3">
          <p className="text-sm font-semibold text-slate-700">By department <span className="text-xs font-normal text-slate-400">(click a row to open the filtered employee list)</span></p>
        </div>
        <table className="min-w-full divide-y divide-slate-100 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2.5">Department</th>
              <th className="px-3 py-2.5">Total</th>
              <th className="px-3 py-2.5">Completed</th>
              <th className="px-3 py-2.5">Overdue</th>
              <th className="px-3 py-2.5 w-56">Completion</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && !data ? (
              Array.from({ length: 4 }).map((_, i) => (
                <tr key={`skd-${i}`} className="animate-pulse"><td colSpan={5} className="px-3 py-3"><div className="h-4 w-full rounded bg-slate-100" /></td></tr>
              ))
            ) : !data || !data.byDepartment.length ? (
              <tr><td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-400">No department data for the current filters.</td></tr>
            ) : data.byDepartment.map(d => (
              <tr key={d.department} className="cursor-pointer hover:bg-emerald-50/30" onClick={() => router.push(`/onboarding/list?department=${encodeURIComponent(d.department)}`)}>
                <td className="px-3 py-2.5 font-semibold text-slate-700">{d.department}</td>
                <td className="px-3 py-2.5 text-slate-600">{d.total}</td>
                <td className="px-3 py-2.5 text-emerald-700">{d.completed}</td>
                <td className="px-3 py-2.5 text-rose-600">{d.overdue}</td>
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                      <div className={`h-full rounded-full ${d.total && d.completed === d.total ? 'bg-emerald-500' : 'bg-sky-400'}`} style={{ width: `${d.total ? Math.round((d.completed / d.total) * 100) : 0}%` }} />
                    </div>
                    <span className="w-10 text-right text-xs font-bold text-slate-600">{d.total ? Math.round((d.completed / d.total) * 100) : 0}%</span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* byOwnerRole */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-4 py-3">
            <p className="text-sm font-semibold text-slate-700">By owner role <span className="text-xs font-normal text-slate-400">(task engine)</span></p>
          </div>
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2.5">Owner</th>
                <th className="px-3 py-2.5">Total</th>
                <th className="px-3 py-2.5">Completed</th>
                <th className="px-3 py-2.5">Overdue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !data ? (
                Array.from({ length: 3 }).map((_, i) => (
                  <tr key={`sko-${i}`} className="animate-pulse"><td colSpan={4} className="px-3 py-3"><div className="h-4 w-full rounded bg-slate-100" /></td></tr>
                ))
              ) : !data || !data.byOwnerRole.length ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-400">No task data.</td></tr>
              ) : data.byOwnerRole.map(o => (
                <tr key={o.ownerRole} className="hover:bg-emerald-50/30">
                  <td className="px-3 py-2.5 font-semibold text-slate-700">{OWNER_LABELS[o.ownerRole] || o.ownerRole}</td>
                  <td className="px-3 py-2.5 text-slate-600">{o.total}</td>
                  <td className="px-3 py-2.5 text-emerald-700">{o.completed}</td>
                  <td className="px-3 py-2.5 text-rose-600">{o.overdue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* joiningTrend mini bars */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-sm font-semibold text-slate-700">Joining trend <span className="text-xs font-normal text-slate-400">(last 6 months)</span></p>
          {!data || !data.joiningTrend.length ? (
            <p className="mt-4 text-sm text-slate-400">No joining data.</p>
          ) : (
            <ul className="mt-4 space-y-2">
              {data.joiningTrend.map(t => (
                <li key={t.month} className="flex items-center gap-3">
                  <span className="w-16 font-mono text-xs text-slate-500">{t.month}</span>
                  <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.round((t.joined / maxTrend) * 100)}%` }} />
                  </div>
                  <span className="w-8 text-right text-xs font-bold text-slate-700">{t.joined}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* overdueTasks */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3">
          <p className="text-sm font-semibold text-slate-700">Overdue tasks <span className="text-xs font-normal text-slate-400">(top 20 by age)</span></p>
        </div>
        <table className="min-w-full divide-y divide-slate-100 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2.5">Task</th>
              <th className="px-3 py-2.5">Employee</th>
              <th className="px-3 py-2.5">Due</th>
              <th className="px-3 py-2.5 text-right">Days overdue</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && !data ? (
              Array.from({ length: 4 }).map((_, i) => (
                <tr key={`skt-${i}`} className="animate-pulse"><td colSpan={4} className="px-3 py-3"><div className="h-4 w-full rounded bg-slate-100" /></td></tr>
              ))
            ) : !data || !data.overdueTasks.length ? (
              <tr><td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-400">Nothing overdue — the onboarding queue is clean.</td></tr>
            ) : data.overdueTasks.map(t => {
              const empId = empMap[t.employeeName];
              return (
                <tr key={t.id} className="hover:bg-emerald-50/30">
                  <td className="px-3 py-2.5 font-medium text-slate-700">{t.task}</td>
                  <td className="px-3 py-2.5 text-slate-600">
                    {empId ? (
                      <Link href={`/onboarding/employees/${empId}`} className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline">
                        {t.employeeName} <ExternalLink className="h-3 w-3" />
                      </Link>
                    ) : (
                      t.employeeName
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-slate-500">{fmtDate(t.dueDate)}</td>
                  <td className="px-3 py-2.5 text-right">
                    <span className="inline-block rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200">{t.daysOverdue}d</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Reconciliation */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-sm font-semibold text-slate-700">Reconciliation <span className="text-xs font-normal text-slate-400">(audit hygiene)</span></p>
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { label: 'Employees with open tasks', value: data?.reconciliation.employeesWithOpenTasks, cls: 'text-amber-700' },
            { label: 'Completed but no closure record', value: data?.reconciliation.employeesCompletedNoClosure, cls: 'text-sky-700' },
            { label: 'Closures closed', value: data?.reconciliation.closuresClosed, cls: 'text-emerald-700' },
            { label: 'Closed with open tasks', value: data?.reconciliation.closureMismatches, cls: 'text-rose-700' },
          ].map(c => (
            <div key={c.label} className="rounded-lg bg-slate-50 px-3 py-3 text-center">
              <p className={`text-2xl font-bold ${c.cls}`}>{c.value ?? '—'}</p>
              <p className="mt-0.5 text-[11px] font-medium text-slate-500">{c.label}</p>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[11px] text-slate-400">
          Employees completed but never closed should be reviewed in the <Link href="/onboarding/completion" className="font-semibold text-emerald-700 hover:underline">Completion review</Link>; closed-with-open-tasks mismatches indicate authorized corrections were applied after closure.
        </p>
      </div>

      {/* Loading footer */}
      {loading && data && (
        <p className="flex items-center gap-2 text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Updating report…</p>
      )}
    </div>
  );
}
