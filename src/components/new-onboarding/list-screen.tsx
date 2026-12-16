'use client';

/**
 * NEW ONBOARDING module — Screen: Employee Onboarding list (design image 2).
 * Breadcrumb + date scope, 7 stat cards, the 10-control filter panel,
 * sortable 13-column table with completion bars / status pills, pagination
 * and the full row Actions menu (View Profile, Assign Mentor, Assign Tasks,
 * Assign Buddy, Update Status, Extend Due Date, Send Reminder, View
 * Timeline, Close Onboarding) — every action writes through
 * /api/new-onboarding/actions and refreshes live data.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  FiSearch, FiCalendar, FiChevronDown, FiChevronLeft, FiChevronRight,
  FiEye, FiUserPlus, FiClipboard, FiRefreshCw, FiUsers, FiSend, FiClock, FiXCircle,
  FiHome, FiChevronRight as FiChevRight, FiFilter, FiSettings, FiShield, FiCheckCircle, FiFileText, FiMonitor, FiAlertTriangle,
} from 'react-icons/fi';
import { GraduationCap } from 'lucide-react';
import { ModulePageFrame, TitleIcon } from './shell';
import { StatCard, StatusPill, CompletionBar } from './bits';

type Employee = {
  id: string; onboardingId: string; employeeCode: string; name: string; email: string | null;
  company: string; department: string; designation: string; joiningDate: string;
  reportingManager: string; buddyMentor: string | null; completion: number;
  pendingTasks: number; overdueTasks: number; status: string; statusLabel: string;
  offerStatus: string; documentStatus: string; verificationStatus: string;
};

type ListPayload = {
  employees: Employee[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  stats: {
    totalOnboardings: number; avgOnboardingDays: number | null; tasksPending: number;
    documentsPending: number; itSetupPending: number; trainingPending: number; overdueTasks: number;
  };
  facets: { companies: string[]; departments: string[]; jobTitles: string[]; managers: string[] };
};

type DetailPayload = {
  employee: Employee & {
    pipelineStage: string; assetsAllocated: number; policyAcknowledged: boolean;
    trainingCompleted: number; lastReminderAt: string | null;
  };
  tasks: Array<{ id: string; title: string; category: string; status: string; dueDate: string; completedAt: string | null; overdue: boolean }>;
  timeline: Array<{ id: string; action: string; detail: string | null; actor: string; createdAt: string }>;
};

type ModalState =
  | { type: 'profile'; employee: Employee }
  | { type: 'timeline'; employee: Employee }
  | { type: 'assign'; employee: Employee; kind: 'mentor' | 'buddy' }
  | { type: 'task'; employee: Employee }
  | { type: 'status'; employee: Employee }
  | { type: 'extend'; employee: Employee }
  | { type: 'close'; employee: Employee }
  | null;

const COLUMNS: Array<{ key: string; label: string; className?: string }> = [
  { key: 'onboardingId', label: 'Onboarding ID' },
  { key: 'employeeCode', label: 'Employee ID' },
  { key: 'name', label: 'Employee Name' },
  { key: 'department', label: 'Department' },
  { key: 'designation', label: 'Designation' },
  { key: 'joiningDate', label: 'Date of Joining' },
  { key: 'reportingManager', label: 'Reporting Manager' },
  { key: 'buddyMentor', label: 'Buddy/Mentor' },
  { key: 'completion', label: 'Completion %' },
  { key: 'pendingTasks', label: 'Pending Tasks' },
  { key: 'overdueTasks', label: 'Overdue Tasks' },
  { key: 'status', label: 'Onboarding Status' },
  { key: 'actions', label: 'Actions', className: 'text-right' },
];

const DATE_PRESETS = ['Last 7 Days', 'Last 30 Days', 'Last 90 Days', 'All Time'];

// Default task due date (7 days out) — computed once at module load, not during render.
const DEFAULT_TASK_DUE = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function NewOnboardingList() {
  const router = useRouter();
  const sp = useSearchParams();
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [data, setData] = useState<ListPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(Number(sp.get('page')) || 1);
  const [sortBy, setSortBy] = useState(sp.get('sortBy') || 'onboardingId');
  const [sortDir, setSortDir] = useState(sp.get('sortDir') || 'asc');
  const [datePreset, setDatePreset] = useState<string | null>(null);

  // draft filters (applied on "Apply")
  const [draft, setDraft] = useState({
    q: sp.get('q') || '',
    company: '', department: sp.get('department') || '', jobTitle: '', manager: '',
    dateFrom: '', dateTo: '',
    offerStatus: sp.get('offerStatus') || '', documentStatus: sp.get('documentStatus') || '',
    verificationStatus: sp.get('verificationStatus') || '', completionStatus: sp.get('completionStatus') || '',
  });
  const [applied, setApplied] = useState({ ...draft });

  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [busy, setBusy] = useState(false);

  // close actions menu on outside click
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (applied.q) params.set('q', applied.q);
    if (applied.company) params.set('company', applied.company);
    if (applied.department) params.set('department', applied.department);
    if (applied.jobTitle) params.set('jobTitle', applied.jobTitle);
    if (applied.manager) params.set('manager', applied.manager);
    if (applied.dateFrom) params.set('dateFrom', applied.dateFrom);
    if (applied.dateTo) params.set('dateTo', applied.dateTo);
    if (applied.offerStatus) params.set('offerStatus', applied.offerStatus);
    if (applied.documentStatus) params.set('documentStatus', applied.documentStatus);
    if (applied.verificationStatus) params.set('verificationStatus', applied.verificationStatus);
    if (applied.completionStatus) params.set('completionStatus', applied.completionStatus);
    params.set('page', String(page));
    params.set('sortBy', sortBy);
    params.set('sortDir', sortDir);
    return params.toString();
  }, [applied, page, sortBy, sortDir]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/new-onboarding/employees?${queryString}`, { cache: 'no-store' });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load onboarding list');
      setData(payload);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load onboarding list');
    } finally {
      setLoading(false);
    }
  }, [queryString]);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const applyFilters = () => {
    setApplied({ ...draft });
    setPage(1);
    toast.success('Filters applied');
  };

  const clearFilters = () => {
    const empty = {
      q: '', company: '', department: '', jobTitle: '', manager: '',
      dateFrom: '', dateTo: '', offerStatus: '', documentStatus: '', verificationStatus: '', completionStatus: '',
    };
    setDraft(empty);
    setApplied(empty);
    setDatePreset(null);
    setPage(1);
    toast.success('Filters cleared');
  };

  const setPreset = (preset: string) => {
    setDatePreset(preset);
    if (preset === 'All Time') {
      setDraft(d => ({ ...d, dateFrom: '', dateTo: '' }));
    } else {
      const days = parseInt(preset.replace(/\D/g, ''), 10);
      const from = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      setDraft(d => ({ ...d, dateFrom: from, dateTo: new Date().toISOString().slice(0, 10) }));
    }
    setPage(1);
  };

  const toggleSort = (key: string) => {
    if (key === 'actions') return;
    if (sortBy === key) setSortDir(dir => (dir === 'asc' ? 'desc' : 'asc'));
    else { setSortBy(key); setSortDir('asc'); }
    setPage(1);
  };

  const runAction = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch('/api/new-onboarding/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Action failed');
      toast.success(payload.message || 'Done');
      setModal(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const from = data ? (data.pagination.page - 1) * data.pagination.pageSize + 1 : 0;
  const to = data ? Math.min(data.pagination.page * data.pagination.pageSize, data.pagination.total) : 0;
  const total = data?.pagination.total || 0;

  const statusCounts = useMemo(() => {
    const s = data?.employees.map(e => e.status) || [];
    return {
      inProgress: s.filter(x => x === 'in_progress').length,
      completed: s.filter(x => x === 'completed').length,
    };
  }, [data]);

  return (
    <ModulePageFrame className="space-y-4">
      {/* ── Breadcrumb + date scope ── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[12px] font-medium">
          <FiHome className="h-3.5 w-3.5 text-[#0E9F6E]" />
          <button type="button" onClick={() => router.push('/new-onboarding')} className="text-[#0E9F6E] hover:underline">Home</button>
          <FiChevRight className="h-3 w-3 text-slate-300" />
          <span className="text-[#0E9F6E]">Onboarding</span>
          <FiChevRight className="h-3 w-3 text-slate-300" />
          <span className="font-bold text-[#12293E]">Employee Onboarding</span>
        </nav>
        <div className="relative">
          <FiCalendar className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#0E9F6E]" />
          <select
            value={datePreset || 'Last 30 Days'}
            onChange={e => setPreset(e.target.value)}
            aria-label="Date range scope"
            className="h-8.5 appearance-none rounded-full border border-slate-200 bg-white pl-8.5 pr-7 text-[11.5px] font-semibold text-slate-600 shadow-sm outline-none transition hover:border-[#10B981]/40 focus:border-[#10B981]"
          >
            {DATE_PRESETS.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          <FiChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
        </div>
      </div>

      {/* ── Title ── */}
      <div className="flex items-center gap-3.5">
        <TitleIcon icon="people" />
        <div>
          <h1 className="text-[22px] font-bold tracking-tight text-[#12293E]">Employee Onboarding</h1>
          <p className="mt-0.5 text-[12.5px] font-medium text-slate-500">Track and manage employee onboarding progress</p>
        </div>
      </div>

      {/* ── Stat cards ── */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        <StatCard icon={<FiUsers className="h-5 w-5" />} value={data?.stats.totalOnboardings ?? '—'} label="Total Onboardings" tone="green" />
        <StatCard icon={<FiClock className="h-5 w-5" />} value={data?.stats.avgOnboardingDays != null ? `${data.stats.avgOnboardingDays}d` : '—'} label="Avg. Onboarding Time" tone="blue" />
        <StatCard icon={<FiClipboard className="h-5 w-5" />} value={data?.stats.tasksPending ?? '—'} label="Tasks Pending" tone="green" />
        <StatCard icon={<FiFileText className="h-5 w-5" />} value={data?.stats.documentsPending ?? '—'} label="Documents Pending" tone="purple" />
        <StatCard icon={<FiMonitor className="h-5 w-5" />} value={data?.stats.itSetupPending ?? '—'} label="IT Setup Pending" tone="cyan" />
        <StatCard icon={<GraduationCap className="h-5 w-5" />} value={data?.stats.trainingPending ?? '—'} label="Training Pending" tone="yellow" />
        <StatCard icon={<FiAlertTriangle className="h-5 w-5" />} value={data?.stats.overdueTasks ?? '—'} label="Overdue Tasks" tone="red" />
      </div>

      {/* ── Filter panel ── */}
      <section className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-4 shadow-[0_1px_3px_rgba(15,42,60,0.05)]">
        <div className="grid gap-3 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label className="mb-1 block text-[10px] font-medium text-slate-400">Search</label>
            <div className="relative">
              <FiSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={draft.q}
                onChange={e => setDraft(d => ({ ...d, q: e.target.value }))}
                onKeyDown={e => { if (e.key === 'Enter') applyFilters(); }}
                placeholder="Search by Employee Name, Employee ID, or Department..."
                className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-[12px] text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15"
              />
            </div>
          </div>
          {([
            { key: 'company', label: 'Company', icon: <FiHome className="h-3.5 w-3.5 text-[#0E9F6E]" />, options: data?.facets.companies || [], placeholder: 'All Companies' },
            { key: 'department', label: 'Department', icon: <FiUsers className="h-3.5 w-3.5 text-[#0E9F6E]" />, options: data?.facets.departments || [], placeholder: 'All Departments' },
            { key: 'jobTitle', label: 'Job Title', icon: <FiClipboard className="h-3.5 w-3.5 text-[#0E9F6E]" />, options: data?.facets.jobTitles || [], placeholder: 'All Job Titles' },
            { key: 'manager', label: 'Reporting Manager', icon: <FiUsers className="h-3.5 w-3.5 text-[#0E9F6E]" />, options: data?.facets.managers || [], placeholder: 'All Managers' },
          ] as const).map(f => (
            <div key={f.key}>
              <label className="mb-1 block text-[10px] font-medium text-slate-400">{f.label}</label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">{f.icon}</span>
                <select
                  value={draft[f.key]}
                  onChange={e => setDraft(d => ({ ...d, [f.key]: e.target.value }))}
                  className="h-10 w-full appearance-none rounded-lg border border-slate-200 bg-white pl-9 pr-8 text-[12px] font-semibold text-slate-700 outline-none transition focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15"
                >
                  <option value="">{f.placeholder}</option>
                  {f.options.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              </div>
            </div>
          ))}
        </div>

        <div className="mt-3 grid gap-3 lg:grid-cols-[repeat(5,minmax(0,1fr))_auto]">
          <div>
            <label className="mb-1 block text-[10px] font-medium text-slate-400">Joining Date</label>
            <div className="relative">
              <FiCalendar className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#0E9F6E]" />
              <select
                value={draft.dateFrom ? (datePreset || 'custom') : ''}
                onChange={e => {
                  const v = e.target.value;
                  if (v === '' || v === 'All Time') { setDraft(d => ({ ...d, dateFrom: '', dateTo: '' })); if (v === 'All Time') setDatePreset('All Time'); else setDatePreset(null); }
                  else { setPreset(v); }
                }}
                className="h-10 w-full appearance-none rounded-lg border border-slate-200 bg-white pl-9 pr-8 text-[12px] font-semibold text-slate-700 outline-none transition focus:border-[#10B981]"
              >
                <option value="">Select Date Range</option>
                <option value="Last 7 Days">Last 7 Days</option>
                <option value="Last 30 Days">Last 30 Days</option>
                <option value="Last 90 Days">Last 90 Days</option>
                <option value="All Time">All Time</option>
              </select>
              <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            </div>
          </div>
          {([
            { key: 'offerStatus', label: 'Offer Status', placeholder: 'All Status', icon: <FiSettings className="h-3.5 w-3.5 text-[#0E9F6E]" />, options: ['accepted', 'pending', 'sent'] },
            { key: 'documentStatus', label: 'Document Status', placeholder: 'All Status', icon: <FiFileText className="h-3.5 w-3.5 text-[#0E9F6E]" />, options: ['pending', 'submitted', 'verified'] },
            { key: 'verificationStatus', label: 'Verification Status', placeholder: 'All Status', icon: <FiShield className="h-3.5 w-3.5 text-[#0E9F6E]" />, options: ['pending', 'in_progress', 'verified'] },
            { key: 'completionStatus', label: 'Completion Status', placeholder: 'All Status', icon: <FiCheckCircle className="h-3.5 w-3.5 text-[#0E9F6E]" />, options: ['in_progress', 'awaiting_manager', 'awaiting_integration', 'completed', 'on_hold'] },
          ] as const).map(f => (
            <div key={f.key}>
              <label className="mb-1 block text-[10px] font-medium text-slate-400">{f.label}</label>
              <div className="relative">
                <FiFilter className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#0E9F6E]" />
                <select
                  value={draft[f.key]}
                  onChange={e => setDraft(d => ({ ...d, [f.key]: e.target.value }))}
                  className="h-10 w-full appearance-none rounded-lg border border-slate-200 bg-white pl-9 pr-8 text-[12px] font-semibold text-slate-700 outline-none transition focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15"
                >
                  <option value="">{f.placeholder}</option>
                  {f.options.map(o => <option key={o} value={o}>{o.replace(/_/g, ' ')}</option>)}
                </select>
                <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              </div>
            </div>
          ))}
          <div className="flex items-end justify-end gap-2 lg:col-span-1">
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-[12px] font-semibold text-slate-600 shadow-sm transition hover:bg-slate-50"
            >
              <FiRefreshCw className="h-3.5 w-3.5" />
              Clear Filters
            </button>
            <button
              type="button"
              onClick={applyFilters}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-5 text-[12px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105"
            >
              <FiSearch className="h-3.5 w-3.5" />
              Apply
            </button>
          </div>
        </div>
      </section>

      {/* ── Entries + pagination ── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] font-medium text-slate-500">
          Showing <span className="font-semibold text-[#12293E]">{total ? from : 0} to {to}</span> of <span className="font-semibold text-[#12293E]">{total}</span> entries
        </p>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Previous page"
            disabled={!data || data.pagination.page <= 1}
            onClick={() => setPage(p => Math.max(1, p - 1))}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50 disabled:opacity-40"
          >
            <FiChevronLeft className="h-4 w-4" />
          </button>
          {(() => {
            const totalPages = data?.pagination.totalPages || 1;
            const current = data?.pagination.page || 1;
            const pages: Array<number | string> = [];
            for (let i = 1; i <= Math.min(3, totalPages); i++) pages.push(i);
            if (current > 4) pages.push('…');
            for (let i = Math.max(4, current - 1); i <= Math.min(totalPages - 1, current + 1); i++) pages.push(i);
            if (totalPages - 3 >= 1 && totalPages > 3) pages.push('…');
            if (totalPages > 3) pages.push(totalPages);
            return pages.map((p, i) =>
              p === '…' ? (
                <span key={`e${i}`} className="px-1 text-slate-400">…</span>
              ) : (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPage(p)}
                  className={`h-8 min-w-8 rounded-lg px-2 text-[12px] font-semibold transition ${p === current ? 'bg-gradient-to-r from-[#0E9F6E] to-[#10B981] text-white shadow-md' : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
                >
                  {p}
                </button>
              ),
            );
          })()}
          <button
            type="button"
            aria-label="Next page"
            disabled={!data || data.pagination.page >= data.pagination.totalPages}
            onClick={() => setPage(p => p + 1)}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50 disabled:opacity-40"
          >
            <FiChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* ── Table ── */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
        <div className="overflow-x-auto">
          <table className="w-full table-fixed border-collapse text-left">
            <colgroup>
              <col style={{ width: '7.1%' }} />
              <col style={{ width: '5.9%' }} />
              <col style={{ width: '7.7%' }} />
              <col style={{ width: '6.5%' }} />
              <col style={{ width: '9.4%' }} />
              <col style={{ width: '7.1%' }} />
              <col style={{ width: '7.4%' }} />
              <col style={{ width: '7.4%' }} />
              <col style={{ width: '7.8%' }} />
              <col style={{ width: '6.8%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '11.8%' }} />
              <col style={{ width: '8.1%' }} />
            </colgroup>
            <thead>
              <tr className="bg-slate-50">
                {COLUMNS.map(col => (
                  <th key={col.key} className={`whitespace-nowrap border-b border-slate-200 px-3 py-2.5 text-[10.5px] font-bold uppercase tracking-wide text-slate-500 ${col.className || ''}`}>
                    {col.key === 'actions' ? (
                      <span className="inline-flex items-center gap-1">Actions <FiChevronDown className="h-3 w-3" /></span>
                    ) : (
                      <button type="button" onClick={() => toggleSort(col.key)} className="inline-flex items-center gap-1 transition hover:text-slate-800">
                        {col.label}
                        <span className={`text-[9px] leading-none ${sortBy === col.key ? 'text-[#0E9F6E]' : 'text-slate-300'}`}>⇅</span>
                      </button>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && !data ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-b border-slate-100">
                    {COLUMNS.map(c => <td key={c.key} className="px-3 py-3"><div className="h-3.5 animate-pulse rounded bg-slate-100" /></td>)}
                  </tr>
                ))
              ) : !data || data.employees.length === 0 ? (
                <tr>
                  <td colSpan={COLUMNS.length} className="px-4 py-12 text-center">
                    <FiUsers className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                    <p className="text-[13px] font-semibold text-slate-500">No onboarding records match the filters</p>
                    <button type="button" onClick={clearFilters} className="mt-2 text-[12px] font-semibold text-[#0E9F6E] hover:underline">Clear filters</button>
                  </td>
                </tr>
              ) : (
                data.employees.map(emp => (
                  <tr key={emp.id} className="border-b border-slate-100 transition hover:bg-emerald-50/30">
                    <td className="whitespace-nowrap px-2 py-2 text-[11px] font-semibold text-[#12293E]">{emp.onboardingId}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-[11px] font-normal text-slate-600">{emp.employeeCode}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-2 py-2" title={emp.name}>
                      <span className="text-[11px] text-[#12293E]">{emp.name}</span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-[11px] font-normal text-slate-600">{emp.department}</td>
                    <td className="overflow-hidden text-ellipsis whitespace-nowrap px-2 py-2 text-[11px] font-normal text-slate-600" title={emp.designation}>{emp.designation}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-[11px] font-normal text-slate-600">{fmtDate(emp.joiningDate)}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-[11px] font-normal text-slate-600">{emp.reportingManager}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-[11px] font-normal text-slate-600">{emp.buddyMentor || '—'}</td>
                    <td className="whitespace-nowrap px-2 py-2"><CompletionBar value={emp.completion} /></td>
                    <td className="whitespace-nowrap px-2 py-2 text-center text-[11px] font-semibold text-slate-600">{emp.pendingTasks}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-center text-[11px] font-semibold text-slate-600">
                      <span className={emp.overdueTasks > 0 ? 'text-[#EF4444]' : ''}>{emp.overdueTasks}</span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2"><StatusPill status={emp.status} label={emp.statusLabel} /></td>
                    <td className="relative whitespace-nowrap px-2 py-2 text-right" ref={openMenu === emp.id ? menuRef : null}>
                      <button
                        type="button"
                        onClick={() => setOpenMenu(openMenu === emp.id ? null : emp.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[10.5px] font-semibold text-slate-600 transition hover:border-[#10B981]/40"
                      >
                        Actions <FiChevronDown className={`h-3 w-3 transition ${openMenu === emp.id ? 'rotate-180' : ''}`} />
                      </button>
                      {openMenu === emp.id && (
                        <div className="absolute right-3 z-30 mt-1 w-52 rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl">
                          {[
                            { label: 'View Profile', icon: <FiEye className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setModal({ type: 'profile', employee: emp }) },
                            { label: 'Assign Mentor', icon: <FiUserPlus className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setModal({ type: 'assign', employee: emp, kind: 'mentor' }) },
                            { label: 'Assign Tasks', icon: <FiClipboard className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setModal({ type: 'task', employee: emp }) },
                            { label: 'Assign Buddy', icon: <FiUsers className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setModal({ type: 'assign', employee: emp, kind: 'buddy' }) },
                            { label: 'Update Status', icon: <FiRefreshCw className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setModal({ type: 'status', employee: emp }) },
                            { label: 'Extend Due Date', icon: <FiCalendar className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setModal({ type: 'extend', employee: emp }) },
                            { label: 'Send Reminder', icon: <FiSend className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => void runAction({ action: 'send_reminder', employeeId: emp.id }) },
                            { label: 'View Timeline', icon: <FiClock className="h-3.5 w-3.5 text-[#0E9F6E]" />, fn: () => setModal({ type: 'timeline', employee: emp }) },
                            { label: 'Close Onboarding', icon: <FiXCircle className="h-3.5 w-3.5 text-[#EF4444]" />, danger: true, fn: () => setModal({ type: 'close', employee: emp }) },
                          ].map(item => (
                            <button
                              key={item.label}
                              type="button"
                              onClick={() => { setOpenMenu(null); item.fn(); }}
                              className={`flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[12px] font-semibold transition hover:bg-slate-50 ${item.danger ? 'text-[#EF4444]' : 'text-slate-700'}`}
                            >
                              {item.icon}
                              {item.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Modals ── */}
      {modal && (
        <ListModals
          key={`${modal.type}-${modal.employee.id}`}
          modal={modal}
          busy={busy}
          onClose={() => setModal(null)}
          runAction={runAction}
        />
      )}

      {/* visible counts for screen readers */}
      <span className="sr-only" aria-live="polite">
        {`${statusCounts.inProgress} in progress, ${statusCounts.completed} completed on this page`}
      </span>
    </ModulePageFrame>
  );
}

// ═══════════════ Modals ═══════════════

function ListModals({
  modal, busy, onClose, runAction,
}: {
  modal: NonNullable<ModalState>;
  busy: boolean;
  onClose: () => void;
  runAction: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [detail, setDetail] = useState<DetailPayload | null>(null);
  const [name, setName] = useState(modal.type === 'assign' ? (modal.employee.buddyMentor || '') : '');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskCategory, setTaskCategory] = useState('document');
  const [taskDue, setTaskDue] = useState(DEFAULT_TASK_DUE);
  const [status, setStatus] = useState(modal.type === 'status' ? modal.employee.status : 'in_progress');
  const [days, setDays] = useState(7);

  useEffect(() => {
    if (modal.type === 'profile' || modal.type === 'timeline') {
      let cancelled = false;
      fetch(`/api/new-onboarding/employees/${modal.employee.id}`, { cache: 'no-store' })
        .then(r => r.json())
        .then(p => { if (!cancelled) setDetail(p); })
        .catch(() => toast.error('Could not load record'));
      return () => { cancelled = true; };
    }
  }, [modal]);

  const frame = (title: string, wide = false) => (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[#0B1E2D]/50" onClick={onClose} />
      <div className={`relative max-h-[85vh] w-full overflow-y-auto rounded-2xl bg-white shadow-2xl ${wide ? 'max-w-2xl' : 'max-w-md'}`} role="dialog" aria-modal="true">
        <div className="sticky top-0 flex items-center justify-between border-b border-slate-100 bg-white px-5 py-3.5">
          <h3 className="text-[15px] font-bold text-[#12293E]">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <FiXCircle className="h-4.5 w-4.5" />
          </button>
        </div>
        <div className="px-5 py-4">
          {modal.type === 'profile' && <ProfileBody detail={detail} />}
          {modal.type === 'timeline' && <TimelineBody detail={detail} />}
          {modal.type === 'assign' && (
            <div className="space-y-3.5">
              <p className="text-[12.5px] text-slate-500">
                Assign a {modal.kind === 'mentor' ? 'mentor' : 'buddy'} to <span className="font-semibold text-[#12293E]">{modal.employee.name}</span> ({modal.employee.onboardingId})
              </p>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">Name</label>
                <input
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder={`e.g. ${modal.employee.reportingManager}`}
                  className="h-10 w-full rounded-lg border border-slate-200 px-3 text-[13px] outline-none focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15"
                />
              </div>
              <button
                type="button"
                disabled={busy || !name.trim()}
                onClick={() => void runAction({ action: modal.kind === 'mentor' ? 'assign_mentor' : 'assign_buddy', employeeId: modal.employee.id, name: name.trim() })}
                className="h-10 w-full rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] text-[13px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50"
              >
                {busy ? 'Saving…' : `Assign ${modal.kind === 'mentor' ? 'Mentor' : 'Buddy'}`}
              </button>
            </div>
          )}
          {modal.type === 'task' && (
            <div className="space-y-3.5">
              <p className="text-[12.5px] text-slate-500">
                Assign an onboarding task to <span className="font-semibold text-[#12293E]">{modal.employee.name}</span>
              </p>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">Task title</label>
                <input
                  value={taskTitle}
                  onChange={e => setTaskTitle(e.target.value)}
                  placeholder="e.g. Submit PAN card"
                  className="h-10 w-full rounded-lg border border-slate-200 px-3 text-[13px] outline-none focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/15"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-500">Category</label>
                  <select value={taskCategory} onChange={e => setTaskCategory(e.target.value)} className="h-10 w-full rounded-lg border border-slate-200 px-3 text-[13px] outline-none focus:border-[#10B981]">
                    <option value="document">Document</option>
                    <option value="training">Training</option>
                    <option value="policy">Policy</option>
                    <option value="it_setup">IT Setup</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-500">Due date</label>
                  <input type="date" value={taskDue} onChange={e => setTaskDue(e.target.value)} className="h-10 w-full rounded-lg border border-slate-200 px-3 text-[13px] outline-none focus:border-[#10B981]" />
                </div>
              </div>
              <button
                type="button"
                disabled={busy || !taskTitle.trim()}
                onClick={() => void runAction({ action: 'assign_task', employeeId: modal.employee.id, title: taskTitle.trim(), category: taskCategory, dueDate: new Date(taskDue).toISOString() })}
                className="h-10 w-full rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] text-[13px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50"
              >
                {busy ? 'Assigning…' : 'Assign Task'}
              </button>
            </div>
          )}
          {modal.type === 'status' && (
            <div className="space-y-3.5">
              <p className="text-[12.5px] text-slate-500">
                Update onboarding status for <span className="font-semibold text-[#12293E]">{modal.employee.name}</span>
              </p>
              <div className="space-y-1.5">
                {[
                  ['in_progress', 'In Progress'],
                  ['awaiting_manager', 'Awaiting Manager Action'],
                  ['awaiting_integration', 'Awaiting Integration'],
                  ['completed', 'Completed'],
                  ['on_hold', 'On Hold'],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setStatus(value)}
                    className={`flex w-full items-center justify-between rounded-lg border px-3.5 py-2.5 text-left text-[12.5px] font-semibold transition ${status === value ? 'border-[#10B981] bg-emerald-50 text-[#0E9F6E]' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                  >
                    {label}
                    {status === value && <FiClipboard className="h-4 w-4" />}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction({ action: 'update_status', employeeId: modal.employee.id, status })}
                className="h-10 w-full rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] text-[13px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50"
              >
                {busy ? 'Updating…' : 'Update Status'}
              </button>
            </div>
          )}
          {modal.type === 'extend' && (
            <div className="space-y-3.5">
              <p className="text-[12.5px] text-slate-500">
                Extend due dates for <span className="font-semibold text-[#12293E]">{modal.employee.name}</span> — overdue tasks will move forward by the selected number of days.
              </p>
              <div className="flex items-center gap-2">
                {[3, 7, 14].map(d => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDays(d)}
                    className={`flex-1 rounded-lg border px-3 py-2 text-[12.5px] font-semibold transition ${days === d ? 'border-[#10B981] bg-emerald-50 text-[#0E9F6E]' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                  >
                    {d} days
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={days}
                  onChange={e => setDays(Math.max(1, Math.min(90, Number(e.target.value) || 7)))}
                  className="h-10 w-20 rounded-lg border border-slate-200 px-3 text-[13px] outline-none focus:border-[#10B981]"
                  aria-label="Custom days"
                />
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction({ action: 'extend_due_date', employeeId: modal.employee.id, days })}
                className="h-10 w-full rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] text-[13px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105 disabled:opacity-50"
              >
                {busy ? 'Extending…' : 'Extend Due Date'}
              </button>
            </div>
          )}
          {modal.type === 'close' && (
            <div className="space-y-4">
              <div className="flex items-center gap-3 rounded-xl bg-red-50 p-3.5">
                <FiXCircle className="h-6 w-6 shrink-0 text-[#EF4444]" />
                <p className="text-[12.5px] font-medium text-red-700">
                  Close onboarding for <span className="font-bold">{modal.employee.name}</span>? All pending tasks will be marked complete, completion set to 100% and the record marked Completed. This cannot be undone from this screen.
                </p>
              </div>
              <div className="flex gap-2.5">
                <button type="button" onClick={onClose} className="h-10 flex-1 rounded-lg border border-slate-200 text-[13px] font-semibold text-slate-600 transition hover:bg-slate-50">Cancel</button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAction({ action: 'close_onboarding', employeeId: modal.employee.id })}
                  className="h-10 flex-1 rounded-lg bg-[#EF4444] text-[13px] font-semibold text-white shadow-md shadow-red-500/25 transition hover:brightness-105 disabled:opacity-50"
                >
                  {busy ? 'Closing…' : 'Close Onboarding'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  switch (modal.type) {
    case 'profile': return frame(`Onboarding Profile — ${modal.employee.name}`, true);
    case 'timeline': return frame(`Onboarding Timeline — ${modal.employee.name}`, true);
    case 'assign': return frame(modal.kind === 'mentor' ? 'Assign Mentor' : 'Assign Buddy');
    case 'task': return frame('Assign Onboarding Task');
    case 'status': return frame('Update Onboarding Status');
    case 'extend': return frame('Extend Due Date');
    case 'close': return frame('Close Onboarding');
  }
}

function ProfileBody({ detail }: { detail: DetailPayload | null }) {
  if (!detail) return <div className="space-y-2.5">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-4 animate-pulse rounded bg-slate-100" />)}</div>;
  const e = detail.employee;
  const row = (label: string, value: string | number | null | undefined) => (
    <div className="flex items-start justify-between gap-4 border-b border-slate-50 py-2">
      <span className="text-[11.5px] font-medium text-slate-400">{label}</span>
      <span className="text-right text-[12px] font-semibold text-[#12293E]">{value ?? '—'}</span>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3.5 rounded-xl bg-gradient-to-r from-[#E8FAF1] to-[#D6F5E5] p-4">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[#0E9F6E] to-[#14B8A6] text-[15px] font-bold text-white">
          {e.name.split(' ').map(w => w[0]).slice(0, 2).join('')}
        </div>
        <div>
          <div className="text-[15px] font-bold text-[#12293E]">{e.name}</div>
          <div className="text-[11.5px] font-medium text-slate-500">{e.designation} · {e.department}</div>
        </div>
        <div className="ml-auto"><StatusPill status={e.status} label={e.statusLabel} /></div>
      </div>
      <div className="grid gap-x-6 sm:grid-cols-2">
        {row('Onboarding ID', e.onboardingId)}
        {row('Employee ID', e.employeeCode)}
        {row('Email', e.email)}
        {row('Company', e.company)}
        {row('Date of Joining', fmtDate(e.joiningDate))}
        {row('Reporting Manager', e.reportingManager)}
        {row('Buddy/Mentor', e.buddyMentor)}
        {row('Completion', `${e.completion}%`)}
        {row('Offer Status', e.offerStatus)}
        {row('Document Status', e.documentStatus)}
        {row('Verification Status', e.verificationStatus)}
        {row('Assets Allocated', `${e.assetsAllocated}%`)}
        {row('Policy Acknowledged', e.policyAcknowledged ? 'Yes' : 'No')}
        {row('Training Completed', `${e.trainingCompleted}%`)}
        {row('Last Reminder', e.lastReminderAt ? fmtDate(e.lastReminderAt) : 'Never')}
      </div>
      <div>
        <h4 className="mb-2 text-[12px] font-bold text-[#12293E]">Tasks ({detail.tasks.length})</h4>
        <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
          {detail.tasks.length === 0 && <p className="text-[12px] text-slate-400">No tasks assigned.</p>}
          {detail.tasks.map(t => (
            <div key={t.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-[12px] font-semibold text-[#12293E]">{t.title}</div>
                <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">{t.category.replace('_', ' ')} · due {fmtDate(t.dueDate)}</div>
              </div>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${t.overdue ? 'bg-red-50 text-red-600 ring-red-200' : t.status === 'completed' ? 'bg-emerald-50 text-emerald-600 ring-emerald-200' : 'bg-amber-50 text-amber-600 ring-amber-200'}`}>
                {t.overdue ? 'Overdue' : t.status === 'completed' ? 'Completed' : 'Pending'}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function TimelineBody({ detail }: { detail: DetailPayload | null }) {
  if (!detail) return <div className="space-y-2.5">{Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-4 animate-pulse rounded bg-slate-100" />)}</div>;
  return (
    <div className="relative space-y-0 pl-5">
      {detail.timeline.length === 0 && <p className="text-[12.5px] text-slate-400">No timeline events yet.</p>}
      <div className="absolute bottom-2 left-[7px] top-2 w-px bg-slate-200" />
      {detail.timeline.map(ev => (
        <div key={ev.id} className="relative pb-4">
          <span className="absolute -left-[18px] top-1 h-3 w-3 rounded-full border-2 border-white bg-[#10B981] shadow" />
          <div className="text-[12.5px] font-bold text-[#12293E]">{ev.action}</div>
          {ev.detail && <div className="mt-0.5 text-[11.5px] text-slate-500">{ev.detail}</div>}
          <div className="mt-0.5 text-[10.5px] font-medium text-slate-400">{ev.actor} · {new Date(ev.createdAt).toLocaleString('en-US', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
        </div>
      ))}
    </div>
  );
}
