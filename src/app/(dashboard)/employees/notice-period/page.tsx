'use client';

/**
 * Notice Period Tracker (/employees/notice-period)
 *
 * Lists every resignation application with its live notice-period state so
 * HR / managers can see who is serving notice, who is relieving soon and
 * whose notice was waived. Data comes from GET /api/employees/resignation
 * (raw-SQL `Resignation` table). "Under notice" = approved AND last working
 * date >= today — Employee.status flips to 'resigned' at approval time, not
 * at the LWD (see src/app/api/employees/resignation/[id]/route.ts).
 *
 * BUG_485 upgrades:
 *  - per-row "Clearance & Handover" checklist (exit_checklist JSONB) with
 *    live toggles via PATCH {action:'checklist'} (HR/admin/manager);
 *  - HR/admin actions: notice Buyout and Early release (config-gated via the
 *    buyoutAllowed / earlyReleaseAllowed flags returned by the GET);
 *  - signed "days remaining" with overdue highlighting;
 *  - an "Avg Days Remaining" summary tile.
 */

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  FiClock,
  FiAlertCircle,
  FiCalendar,
  FiEye,
  FiRefreshCw,
  FiUser,
  FiFileText,
  FiChevronDown,
  FiChevronUp,
  FiCheckSquare,
  FiShoppingBag,
  FiLogOut,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { PageBreadcrumbs, Panel, StatCard } from '@/components/dashboard/smarthr-widgets';
import {
  getNoticeStatusInfo,
  isUnderNotice,
  isRelievingThisWeek,
  signedDaysUntil,
  type ResignationRecordLike,
} from '@/lib/notice-period';

const ALLOWED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'manager'];
const HR_ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function fmtDate(d: string | Date | null | undefined) {
  if (!d) return '—';
  const date = new Date(d);
  if (isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' });
}

interface ChecklistItem {
  item: string;
  done: boolean;
}

interface ResignationRow extends ResignationRecordLike {
  id: string;
  employeeId: string;
  exitChecklist: ChecklistItem[];
  buyoutDays: number | null;
  earlyRelease: boolean;
}

interface TrackerConfig {
  buyoutAllowed: boolean;
  earlyReleaseAllowed: boolean;
  withdrawalUntil?: string;
}

export default function NoticePeriodTrackerPage() {
  const router = useRouter();
  const userRole = useAuthStore((s) => s.user?.role) || '';
  const allowed = ALLOWED_ROLES.includes(userRole);
  const isHRAdmin = HR_ADMIN_ROLES.includes(userRole);

  const [records, setRecords] = useState<ResignationRow[]>([]);
  const [config, setConfig] = useState<TrackerConfig>({ buyoutAllowed: false, earlyReleaseAllowed: false });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // BUG_485 — per-row UI state
  const [expandedId, setExpandedId] = useState('');
  const [busyItemId, setBusyItemId] = useState('');
  const [buyoutRowId, setBuyoutRowId] = useState('');
  const [buyoutDaysInput, setBuyoutDaysInput] = useState('');
  const [confirmReleaseId, setConfirmReleaseId] = useState('');

  const fetchRecords = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/employees/resignation?limit=500', { headers: getAuthHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to load resignation records');
      const rows = ((data.resignations || data.data || []) as Array<Record<string, unknown>>).map((r) => ({
        ...(r as unknown as ResignationRow),
        id: String(r.id || ''),
        employeeId: String(r.employeeId || ''),
        exitChecklist: Array.isArray(r.exitChecklist)
          ? (r.exitChecklist as ChecklistItem[]).filter((c) => c && typeof c.item === 'string')
          : [],
        buyoutDays: (r.buyoutDays as number) ?? null,
        earlyRelease: Boolean(r.earlyRelease),
      }));
      setRecords(rows);
      if (data.config && typeof data.config === 'object') {
        setConfig({
          buyoutAllowed: Boolean((data.config as TrackerConfig).buyoutAllowed),
          earlyReleaseAllowed: Boolean((data.config as TrackerConfig).earlyReleaseAllowed),
          withdrawalUntil: (data.config as TrackerConfig).withdrawalUntil,
        });
      }
    } catch (err) {
      console.error('[NoticePeriodTracker] fetch failed:', err);
      setLoadError(err instanceof Error ? err.message : 'Failed to load resignation records');
      toast.error('Failed to load resignation records');
    } finally {
      setLoading(false);
    }
  }, []);

  // queueMicrotask keeps the fetch out of the synchronous effect body
  // (same pattern as the employee detail page fetch effects).
  useEffect(() => {
    queueMicrotask(() => {
      if (allowed) fetchRecords();
      else setLoading(false);
    });
  }, [allowed, fetchRecords]);

  const patchRow = async (id: string, body: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
    try {
      const res = await fetch(`/api/employees/resignation/${id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || data?.error) {
        toast.error(String(data?.error || 'Action failed'));
        return null;
      }
      return data as Record<string, unknown>;
    } catch {
      toast.error('Action failed');
      return null;
    }
  };

  /* ── BUG_485: toggle one clearance checklist item (persist JSONB) ── */
  const toggleChecklistItem = async (row: ResignationRow, item: string, done: boolean) => {
    setBusyItemId(`${row.id}:${item}`);
    const data = await patchRow(row.id, { action: 'checklist', item, done });
    if (data) {
      setRecords((prev) => prev.map((r) => (
        r.id === row.id
          ? { ...r, exitChecklist: Array.isArray(data.exitChecklist) ? (data.exitChecklist as ChecklistItem[]) : r.exitChecklist }
          : r
      )));
    }
    setBusyItemId('');
  };

  /* ── BUG_486: HR/admin — notice buyout ── */
  const applyBuyout = async (row: ResignationRow) => {
    const days = Math.round(Number(buyoutDaysInput));
    if (!Number.isFinite(days) || days <= 0) {
      toast.error('Enter a positive number of days to buy out');
      return;
    }
    setBusyItemId(`${row.id}:buyout`);
    const data = await patchRow(row.id, { action: 'buyout', buyoutDays: days });
    if (data) {
      toast.success(`Buyout applied — LWD moved to ${fmtDate((data.lastWorkingDate as string) || null)}`);
      setBuyoutRowId('');
      setBuyoutDaysInput('');
      await fetchRecords();
    }
    setBusyItemId('');
  };

  /* ── BUG_486: HR/admin — early release ── */
  const applyEarlyRelease = async (row: ResignationRow) => {
    setBusyItemId(`${row.id}:release`);
    const data = await patchRow(row.id, { action: 'early_release' });
    if (data) {
      toast.success(`Early release granted — LWD is ${fmtDate((data.lastWorkingDate as string) || null)}`);
      setConfirmReleaseId('');
      await fetchRecords();
    }
    setBusyItemId('');
  };

  /* ── Summary counts ── */
  const summary = useMemo(() => {
    const now = new Date();
    let underNotice = 0;
    let relievingThisWeek = 0;
    let waived = 0;
    let pending = 0;
    let daysSum = 0;
    let daysCount = 0;
    for (const r of records) {
      const info = getNoticeStatusInfo(r, now);
      if (isUnderNotice(r, now)) {
        underNotice++;
        daysSum += info.daysRemaining;
        daysCount++;
      }
      if (isRelievingThisWeek(r, now)) relievingThisWeek++;
      if (r.isNoticePeriodWaived && !info.rejected) waived++;
      if (info.pending) pending++;
    }
    const avgDaysRemaining = daysCount > 0 ? Math.round(daysSum / daysCount) : null;
    return { underNotice, relievingThisWeek, waived, pending, avgDaysRemaining };
  }, [records]);

  /* ── Sorted rows: under-notice first (by days remaining asc), then waived,
        pending, past-LWD, rejected last ── */
  const sorted = useMemo(() => {
    const now = new Date();
    return records
      .map((r) => ({ row: r, info: getNoticeStatusInfo(r, now) }))
      .sort((a, b) => {
        if (a.info.rank !== b.info.rank) return a.info.rank - b.info.rank;
        if (a.info.daysRemaining !== b.info.daysRemaining) return a.info.daysRemaining - b.info.daysRemaining;
        return (a.row.employeeName || '').localeCompare(b.row.employeeName || '');
      });
  }, [records]);

  if (!allowed) {
    return (
      <div>
        <PageBreadcrumbs title="Notice Period Tracker" trail={['Employees', 'Notice Period Tracker']} />
        <Panel title="Notice Period Tracker" icon={<FiClock className="w-4 h-4" />}>
          <div className="flex flex-col items-center justify-center py-10 text-slate-400">
            <FiAlertCircle className="w-10 h-10 mb-3 opacity-30" />
            <p className="text-sm font-medium text-slate-500">You do not have permission to view the Notice Period Tracker</p>
            <p className="text-xs text-slate-400 mt-1">This page is available to HR, admin and manager roles only</p>
          </div>
        </Panel>
      </div>
    );
  }

  return (
    <div>
      <PageBreadcrumbs
        title="Notice Period Tracker"
        trail={['Employees', 'Notice Period Tracker']}
        right={
          <button
            onClick={fetchRecords}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-800 hover:border-slate-300 shadow-sm transition-all"
            title="Refresh data"
          >
            <FiRefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        }
      />

      <div className="space-y-6">
        {/* ── Summary tiles ── */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <StatCard
            label="Under Notice Period"
            value={summary.underNotice}
            sub="Approved, serving notice"
            icon={<FiClock className="w-5 h-5" />}
            bg="bg-[#3A57C4]/10 text-[#3A57C4]"
            ring="ring-[#3A57C4]/20"
          />
          <StatCard
            label="Relieving This Week"
            value={summary.relievingThisWeek}
            sub="Last working day within 7 days"
            icon={<FiCalendar className="w-5 h-5" />}
            bg="bg-amber-50 text-amber-600"
            ring="ring-amber-100"
          />
          <StatCard
            label="Avg Days Remaining"
            value={summary.avgDaysRemaining === null ? '—' : summary.avgDaysRemaining}
            sub="Across employees under notice"
            icon={<FiUser className="w-5 h-5" />}
            bg="bg-sky-50 text-sky-600"
            ring="ring-sky-100"
          />
          <StatCard
            label="Notice Waived"
            value={summary.waived}
            sub="Notice period waived by HR"
            icon={<FiFileText className="w-5 h-5" />}
            bg="bg-violet-50 text-violet-600"
            ring="ring-violet-100"
          />
          <StatCard
            label="Applied Pending"
            value={summary.pending}
            sub="Awaiting approval"
            icon={<FiUser className="w-5 h-5" />}
            bg="bg-emerald-50 text-emerald-600"
            ring="ring-emerald-100"
          />
        </div>

        {/* ── Tracker table ── */}
        <Panel
          title="Resignation Applications"
          icon={<FiClock className="w-4 h-4" />}
          accent="text-[#FF9B44]"
          action={<span className="text-xs text-slate-500">{sorted.length} record{sorted.length === 1 ? '' : 's'}</span>}
        >
          {loadError ? (
            <div className="flex flex-col items-center justify-center py-8 text-slate-400">
              <FiAlertCircle className="w-8 h-8 mb-2 opacity-40" />
              <p className="text-sm text-slate-500">{loadError}</p>
              <button onClick={fetchRecords} className="mt-3 text-xs font-semibold text-[#3A57C4] hover:text-[#2C43A3] transition-colors">Try again</button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">Employee</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">Department</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">Designation</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">Resignation Date</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">Notice (days)</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">Last Working Date</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">Days Remaining</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap min-w-[140px]">Progress</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">Status</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-700 whitespace-nowrap min-w-[220px]">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr><td colSpan={10} className="text-center py-10 text-slate-400">Loading resignation records...</td></tr>
                  ) : sorted.length === 0 ? (
                    <tr><td colSpan={10} className="text-center py-12">
                      <div className="flex flex-col items-center justify-center text-slate-400">
                        <FiClock className="w-10 h-10 mb-3 opacity-30" />
                        <p className="text-sm font-medium text-slate-500">No resignation applications yet</p>
                        <p className="text-xs text-slate-400 mt-1">Employees who apply for resignation will appear here with their live notice period status</p>
                      </div>
                    </td></tr>
                  ) : sorted.map(({ row, info }) => {
                    const signedDays = signedDaysUntil(row.lastWorkingDate);
                    const overdue = info.approved && signedDays < 0;
                    const expanded = expandedId === row.id;
                    return (
                      <Fragment key={row.id}>
                        <tr className={`hover:bg-slate-50 ${info.rejected ? 'opacity-60' : ''}`}>
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-800">{row.employeeName || 'Unknown'}</p>
                            <p className="text-xs text-slate-400">{row.employeeCode || '—'}</p>
                          </td>
                          <td className="px-4 py-3 text-slate-600">{row.department || '—'}</td>
                          <td className="px-4 py-3 text-slate-600">{row.designation || '—'}</td>
                          <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{fmtDate(row.resignationDate)}</td>
                          <td className="px-4 py-3 text-slate-600">
                            {Number(row.noticePeriodDays) || 0}
                            {row.buyoutDays ? <span className="ml-1 text-[11px] text-amber-600" title="Notice buyout applied">−{row.buyoutDays}d</span> : null}
                            {row.earlyRelease ? <span className="ml-1 text-[11px] text-violet-600">early release</span> : null}
                          </td>
                          <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{fmtDate(row.lastWorkingDate)}</td>
                          <td className="px-4 py-3">
                            {info.approved || info.pending ? (
                              overdue ? (
                                <span className="font-semibold text-rose-600" title="Past the last working date">
                                  Overdue {-signedDays}d
                                </span>
                              ) : (
                                <span className={`font-semibold ${info.approved && info.daysRemaining === 0 ? 'text-rose-600' : 'text-slate-800'}`}>
                                  {info.daysRemaining} day{info.daysRemaining === 1 ? '' : 's'}
                                </span>
                              )
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {Number(row.noticePeriodDays) > 0 && (info.approved || info.pending) ? (
                              <div className="flex items-center gap-2">
                                <div className="flex-1 bg-slate-100 rounded-full h-2 min-w-[80px] overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-gradient-to-r from-[#3A57C4] to-[#6C4FD6] transition-all duration-500"
                                    style={{ width: `${info.progressPct}%` }}
                                  />
                                </div>
                                <span className="text-xs text-slate-500 w-9 text-right flex-shrink-0">{info.progressPct}%</span>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <span className={info.className}>{info.chip}</span>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                onClick={() => setExpandedId(expanded ? '' : row.id)}
                                className={`inline-flex items-center gap-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${expanded ? 'text-slate-700' : 'text-[#3A57C4] hover:text-[#2C43A3]'}`}
                                title="Clearance & handover checklist"
                              >
                                {expanded ? <FiChevronUp className="w-3.5 h-3.5" /> : <FiChevronDown className="w-3.5 h-3.5" />}
                                Clearance {row.exitChecklist.filter((c) => c.done).length}/{row.exitChecklist.length || 5}
                              </button>
                              {isHRAdmin && config.buyoutAllowed && !info.rejected && (
                                <button
                                  onClick={() => { setBuyoutRowId(buyoutRowId === row.id ? '' : row.id); setConfirmReleaseId(''); setBuyoutDaysInput(''); }}
                                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 hover:text-amber-700 transition-colors whitespace-nowrap"
                                  title="Buy out part of the notice period"
                                >
                                  <FiShoppingBag className="w-3.5 h-3.5" />
                                  Buyout
                                </button>
                              )}
                              {isHRAdmin && config.earlyReleaseAllowed && !info.rejected && !row.earlyRelease && (
                                confirmReleaseId === row.id ? (
                                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                                    <button
                                      onClick={() => { void applyEarlyRelease(row); }}
                                      className="text-xs font-semibold text-rose-600 hover:text-rose-700"
                                      disabled={busyItemId === `${row.id}:release`}
                                    >
                                      {busyItemId === `${row.id}:release` ? 'Releasing...' : 'Confirm'}
                                    </button>
                                    <button onClick={() => setConfirmReleaseId('')} className="text-xs text-slate-400 hover:text-slate-600">Cancel</button>
                                  </span>
                                ) : (
                                  <button
                                    onClick={() => { setConfirmReleaseId(row.id); setBuyoutRowId(''); }}
                                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-600 hover:text-violet-700 transition-colors whitespace-nowrap"
                                    title="Release the employee early (LWD = today)"
                                  >
                                    <FiLogOut className="w-3.5 h-3.5" />
                                    Early release
                                  </button>
                                )
                              )}
                              {row.employeeId ? (
                                <button
                                  onClick={() => router.push(`/employees/${row.employeeId}`)}
                                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#3A57C4] hover:text-[#2C43A3] transition-colors whitespace-nowrap"
                                  title="Open employee profile"
                                >
                                  <FiEye className="w-3.5 h-3.5" />
                                  View
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                        {/* ── BUG_485: expandable Clearance & Handover checklist ── */}
                        {expanded && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={10} className="px-4 py-3">
                              <div className="flex items-start gap-2">
                                <FiCheckSquare className="w-4 h-4 mt-0.5 text-slate-400 flex-shrink-0" />
                                <div className="flex-1">
                                  <p className="text-xs font-semibold text-slate-600 mb-2">
                                    Clearance &amp; Handover — {row.employeeName || 'employee'}
                                  </p>
                                  {row.exitChecklist.length === 0 ? (
                                    <p className="text-xs text-slate-400">
                                      No checklist items stored yet — items are seeded when the resignation request is submitted through the current flow.
                                    </p>
                                  ) : (
                                    <div className="flex flex-wrap gap-x-6 gap-y-2">
                                      {row.exitChecklist.map((c) => (
                                        <label key={c.item} className="inline-flex items-center gap-2 cursor-pointer select-none">
                                          <input
                                            type="checkbox"
                                            className="h-4 w-4 rounded border-slate-300 text-[#3A57C4] focus:ring-[#3A57C4]/40"
                                            checked={c.done}
                                            disabled={busyItemId === `${row.id}:${c.item}`}
                                            onChange={(e) => { void toggleChecklistItem(row, c.item, e.target.checked); }}
                                          />
                                          <span className={`text-xs ${c.done ? 'text-slate-500 line-through' : 'text-slate-700'}`}>{c.item}</span>
                                        </label>
                                      ))}
                                    </div>
                                  )}
                                  {/* ── BUG_486: inline buyout input ── */}
                                  {buyoutRowId === row.id && (
                                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
                                      <span className="text-xs font-semibold text-slate-600">Buyout (days):</span>
                                      <input
                                        type="number"
                                        min={1}
                                        value={buyoutDaysInput}
                                        onChange={(e) => setBuyoutDaysInput(e.target.value)}
                                        placeholder="e.g. 10"
                                        className="w-24 rounded-lg border border-slate-300 px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-[#3A57C4]/30"
                                      />
                                      <button
                                        onClick={() => { void applyBuyout(row); }}
                                        className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-50"
                                        disabled={busyItemId === `${row.id}:buyout`}
                                      >
                                        {busyItemId === `${row.id}:buyout` ? 'Applying...' : 'Apply buyout'}
                                      </button>
                                      <button onClick={() => setBuyoutRowId('')} className="text-xs text-slate-400 hover:text-slate-600">Cancel</button>
                                      <span className="text-[11px] text-slate-400">
                                        Shortens the last working date by the bought-out days (config: notice {Number(row.noticePeriodDays) || 0} days).
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
