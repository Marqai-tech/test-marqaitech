'use client';

/**
 * TASK 2-d1 (D) — ONBOARDING TASK WORK QUEUE (BRD 4.5).
 *
 * One task engine with owner-role filters. Owner role is resolved from
 * task.ownerRole when set, otherwise mapped from the category:
 *   hr_docs/compliance/general/documentation → HR
 *   introduction/project_allocation          → Manager
 *   buddy_setup → Buddy, it_setup → IT, payroll_setup → Finance,
 *   training → Trainer. 'Employee' matches explicit ownerRole='employee' only.
 *
 * Row actions (server enforces role rules; 403s surfaced verbatim):
 *   Start (PATCH in_progress) · Submit (PATCH submitted + evidence note) ·
 *   Approve/complete (HR/manager) · Return (PUT pending + notes append) ·
 *   Reassign mentor (PUT mentorEmployeeId) · Waive (HR, reason >= 5) ·
 *   Extend due date (PUT dueDate + reason appended to notes).
 * Bulk: checkbox multi-select + bulk reminder (POST per selected task,
 * client-side dedupe of identical pending reminders).
 * Waived/Skipped tasks are hidden by default with a toggle to include waived.
 */
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import {
  BellRing, CheckCircle2, ChevronLeft, ChevronRight, Clock, Loader2, RefreshCw,
  Search, Send, Undo2, UserCog, X,
} from 'lucide-react';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useAuthStore } from '@/store/authStore';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function fmtDate(d: string | null | undefined) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

interface Task {
  id: string;
  employeeId: string;
  task: string;
  category: string;
  status: string;
  dueDate: string | null;
  completedDate?: string | null;
  notes: string | null;
  priority?: string | null;
  ownerRole?: string | null;
  assignedBy?: string | null;
  evidenceNote?: string | null;
  submittedAt?: string | null;
  waivedReason?: string | null;
  waivedByName?: string | null;
  mentorEmployeeId?: string | null;
  kra?: string | null;
  trainingModule?: string | null;
  employee?: { id?: string; firstName?: string; lastName?: string; employeeId?: string } | null;
}

interface OnboardingRow { id: string; name: string; }
interface PickerEmployee { id: string; employeeId: string; firstName: string; lastName: string; }

const PAGE_SIZE = 25;
const CATEGORY_OWNER: Record<string, string> = {
  hr_docs: 'hr',
  compliance: 'hr',
  general: 'hr',
  documentation: 'hr',
  introduction: 'manager',
  project_allocation: 'manager',
  buddy_setup: 'buddy',
  it_setup: 'it',
  payroll_setup: 'finance',
  training: 'trainer',
  follow_up: 'manager',
};
const REQUIRED_CATEGORIES = new Set(['hr_docs', 'compliance', 'payroll_setup', 'it_setup']);
const DONE_SET = new Set(['completed', 'waived', 'skipped']);
const OPEN_SET = ['pending', 'in_progress', 'submitted', 'blocked'];

const OWNER_ROLES = [
  { key: '', label: 'All owner roles' },
  { key: 'hr', label: 'HR' },
  { key: 'manager', label: 'Manager' },
  { key: 'buddy', label: 'Buddy' },
  { key: 'it', label: 'IT' },
  { key: 'finance', label: 'Finance' },
  { key: 'trainer', label: 'Trainer / L&D' },
  { key: 'employee', label: 'Employee' },
];

function ownerLabel(t: Task): string {
  const role = t.ownerRole || CATEGORY_OWNER[t.category] || null;
  const roleLabel = role ? role.charAt(0).toUpperCase() + role.slice(1) : null;
  return roleLabel ? (t.assignedBy ? `${roleLabel} · ${t.assignedBy}` : roleLabel) : (t.assignedBy || '—');
}
function ownerRoleOf(t: Task): string {
  return t.ownerRole || CATEGORY_OWNER[t.category] || '';
}

function statusChip(status: string) {
  const map: Record<string, { label: string; cls: string }> = {
    pending: { label: 'Pending', cls: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200' },
    in_progress: { label: 'In Progress', cls: 'bg-cyan-50 text-cyan-700 ring-1 ring-cyan-200' },
    submitted: { label: 'Submitted', cls: 'bg-violet-50 text-violet-700 ring-1 ring-violet-200' },
    completed: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' },
    skipped: { label: 'Skipped', cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' },
    blocked: { label: 'Blocked', cls: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' },
    waived: { label: 'Waived', cls: 'bg-slate-100 text-slate-500 ring-1 ring-slate-200' },
  };
  return map[status] || { label: status, cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' };
}

function isOverdue(t: Task): boolean {
  return Boolean(t.dueDate) && new Date(t.dueDate as string).getTime() < Date.now() && !DONE_SET.has(t.status);
}

function QueueInner() {
  const { user } = useAuthStore();
  const isHr = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'].includes(user?.role || '');
  const isManagerial = isHr || user?.role === 'manager';
  const ownEmployeeId = user?.employee?.id || null;
  const canActOn = (t: Task) => isManagerial || (Boolean(ownEmployeeId) && t.employeeId === ownEmployeeId);

  const [tasks, setTasks] = useState<Task[]>([]);
  const [empNames, setEmpNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  /* filters */
  const [search, setSearch] = useState('');
  const [fOwner, setFOwner] = useState('');
  const [fEmployee, setFEmployee] = useState('');
  const [fCategory, setFCategory] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [fDueFrom, setFDueFrom] = useState('');
  const [fDueTo, setFDueTo] = useState('');
  const [includeWaived, setIncludeWaived] = useState(false);
  const [page, setPage] = useState(1);

  /* selection + bulk */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResults, setBulkResults] = useState<Array<{ label: string; ok: boolean; msg: string }> | null>(null);

  /* dialogs */
  const [evidenceTask, setEvidenceTask] = useState<Task | null>(null);
  const [evidence, setEvidence] = useState('');
  const [dialogBusy, setDialogBusy] = useState(false);

  const [returnTask, setReturnTask] = useState<Task | null>(null);
  const [returnReason, setReturnReason] = useState('');

  const [waiveTask, setWaiveTask] = useState<Task | null>(null);
  const [waiveReason, setWaiveReason] = useState('');

  const [extendTask, setExtendTask] = useState<Task | null>(null);
  const [extendDate, setExtendDate] = useState('');
  const [extendReason, setExtendReason] = useState('');

  const [reassignTask, setReassignTask] = useState<Task | null>(null);
  const [pickerList, setPickerList] = useState<PickerEmployee[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerPick, setPickerPick] = useState('');
  const [pickerSearch, setPickerSearch] = useState('');

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const tRes = await fetch('/api/onboarding?limit=300', { headers: getAuthHeaders() });
      const tJson = await tRes.json();
      if (!tRes.ok) throw new Error(tJson.error || 'Failed to load onboarding tasks');
      setTasks((tJson.tasks || []) as Task[]);

      /* Employees list is HR/manager-only — used to label the employee filter. */
      try {
        const eRes = await fetch('/api/onboarding/employees?limit=300', { headers: getAuthHeaders() });
        if (eRes.ok) {
          const eJson = await eRes.json();
          const rows: OnboardingRow[] = eJson.rows || eJson.employees || [];
          const map: Record<string, string> = {};
          rows.forEach(r => { map[r.id] = r.name; });
          setEmpNames(map);
        }
      } catch { /* names are optional */ }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load onboarding tasks';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [load]);

  const empNameOf = (t: Task): string => {
    if (t.employee?.firstName) return `${t.employee.firstName} ${t.employee.lastName || ''}`.trim();
    return empNames[t.employeeId] || t.employeeId;
  };

  const employeeOptions = useMemo(() => {
    const map = new Map<string, string>();
    tasks.forEach(t => map.set(t.employeeId, empNameOf(t)));
    return Array.from(map.entries()).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  }, [tasks, empNames]);

  const categoryOptions = useMemo(() => Array.from(new Set(tasks.map(t => t.category))).sort(), [tasks]);

  const filtered = useMemo(() => {
    let out = tasks;
    /* Waived (and skipped) hidden by default — toggle shows waived again. */
    out = out.filter(t => {
      if (t.status === 'skipped') return false;
      if (t.status === 'waived') return includeWaived;
      return true;
    });
    if (fOwner) out = out.filter(t => ownerRoleOf(t) === fOwner);
    if (fEmployee) out = out.filter(t => t.employeeId === fEmployee);
    if (fCategory) out = out.filter(t => t.category === fCategory);
    if (fStatus === 'overdue') out = out.filter(isOverdue);
    else if (fStatus) out = out.filter(t => t.status === fStatus);
    if (fDueFrom) out = out.filter(t => t.dueDate && new Date(t.dueDate) >= new Date(fDueFrom));
    if (fDueTo) out = out.filter(t => t.dueDate && new Date(t.dueDate) <= new Date(`${fDueTo}T23:59:59`));
    const s = search.trim().toLowerCase();
    if (s) out = out.filter(t => [t.task, t.category, empNameOf(t), t.assignedBy, t.evidenceNote].some(v => String(v || '').toLowerCase().includes(s)));
    return out;
  }, [tasks, includeWaived, fOwner, fEmployee, fCategory, fStatus, fDueFrom, fDueTo, search, empNames]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  useEffect(() => {
    const t = setTimeout(() => setPage(1), 0); // deferred — avoids sync setState in effect
    return () => clearTimeout(t);
  }, [fOwner, fEmployee, fCategory, fStatus, fDueFrom, fDueTo, search, includeWaived]);

  const allPageSelected = pageRows.length > 0 && pageRows.every(t => selected.has(t.id));
  const togglePageSelection = () => {
    const next = new Set(selected);
    if (allPageSelected) pageRows.forEach(t => next.delete(t.id));
    else pageRows.forEach(t => next.add(t.id));
    setSelected(next);
  };

  const resetFilters = () => {
    setSearch(''); setFOwner(''); setFEmployee(''); setFCategory(''); setFStatus(''); setFDueFrom(''); setFDueTo(''); setIncludeWaived(false);
  };
  const hasFilters = Boolean(search || fOwner || fEmployee || fCategory || fStatus || fDueFrom || fDueTo || includeWaived);

  /* ── API actions ── */
  const patchStatus = async (t: Task, body: Record<string, unknown>, msg: string) => {
    try {
      setBusyId(t.id);
      const res = await fetch(`/api/onboarding/${t.id}`, { method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed');
      toast.success(msg);
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusyId(null);
    }
  };

  const putTask = async (taskId: string, body: Record<string, unknown>, msg: string) => {
    try {
      setBusyId(taskId);
      const res = await fetch(`/api/onboarding/${taskId}`, { method: 'PUT', headers: getAuthHeaders(), body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed');
      toast.success(msg);
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusyId(null);
    }
  };

  const submitEvidence = async () => {
    if (!evidenceTask) return;
    if (!evidence.trim()) { toast.error('Add a short evidence note'); return; }
    setDialogBusy(true);
    await patchStatus(evidenceTask, { status: 'submitted', evidenceNote: evidence.trim() }, 'Task submitted for approval');
    setDialogBusy(false);
    setEvidenceTask(null);
    setEvidence('');
  };

  const submitReturn = async () => {
    if (!returnTask) return;
    if (!returnReason.trim()) { toast.error('A return reason is required'); return; }
    setDialogBusy(true);
    const appended = `${returnTask.notes ? `${returnTask.notes} | ` : ''}Returned: ${returnReason.trim()}`;
    await putTask(returnTask.id, { status: 'pending', notes: appended }, 'Task returned to pending');
    setDialogBusy(false);
    setReturnTask(null);
    setReturnReason('');
  };

  const submitWaive = async () => {
    if (!waiveTask) return;
    if (waiveReason.trim().length < 5) { toast.error('A meaningful waiver reason (min 5 characters) is required'); return; }
    setDialogBusy(true);
    await putTask(waiveTask.id, { status: 'waived', waivedReason: waiveReason.trim(), waivedByName: user?.name || 'HR' }, 'Task waived');
    setDialogBusy(false);
    setWaiveTask(null);
    setWaiveReason('');
  };

  const submitExtend = async () => {
    if (!extendTask) return;
    if (!extendDate) { toast.error('Pick the new due date'); return; }
    if (!extendReason.trim()) { toast.error('A reason for the extension is required'); return; }
    setDialogBusy(true);
    const appended = `${extendTask.notes ? `${extendTask.notes} | ` : ''}Due date extended to ${extendDate}: ${extendReason.trim()}`;
    await putTask(extendTask.id, { dueDate: extendDate, notes: appended }, `Due date extended to ${extendDate}`);
    setDialogBusy(false);
    setExtendTask(null);
    setExtendDate('');
    setExtendReason('');
  };

  const openReassign = async (t: Task) => {
    setReassignTask(t);
    setPickerPick(t.mentorEmployeeId || '');
    setPickerSearch('');
    setPickerLoading(true);
    try {
      const res = await fetch('/api/employees?limit=500', { headers: getAuthHeaders() });
      const json = await res.json();
      const list: PickerEmployee[] = Array.isArray(json?.employees) ? json.employees : (Array.isArray(json) ? json : []);
      setPickerList(list.filter(e => e.id !== t.employeeId));
    } catch {
      setPickerList([]);
      toast.error('Could not load the employee picker');
    } finally {
      setPickerLoading(false);
    }
  };

  const submitReassign = async () => {
    if (!reassignTask) return;
    if (!pickerPick) { toast.error('Pick the new mentor / check-in owner'); return; }
    setDialogBusy(true);
    await putTask(reassignTask.id, { mentorEmployeeId: pickerPick }, 'Mentor / check-in owner reassigned');
    setDialogBusy(false);
    setReassignTask(null);
  };

  /* Bulk reminder — client-side dedupe of identical pending reminders. */
  const sendReminderFor = async (t: Task): Promise<{ ok: boolean; msg: string }> => {
    try {
      const reminderTask = `Reminder: ${t.task}`;
      const dup = tasks.some(x => x.employeeId === t.employeeId && x.task === reminderTask && OPEN_SET.includes(x.status));
      if (dup) return { ok: false, msg: 'Skipped — identical pending reminder exists' };
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const res = await fetch('/api/onboarding', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: t.employeeId,
          task: reminderTask,
          category: t.category || 'general',
          dueDate: t.dueDate || tomorrow,
          notes: 'reminder — sent from Task Work Queue',
          priority: 'medium',
          assignedBy: user?.name || 'Task Work Queue',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to send reminder');
      return { ok: true, msg: 'Reminder created' };
    } catch (e: unknown) {
      return { ok: false, msg: e instanceof Error ? e.message : 'Failed' };
    }
  };

  const handleBulkReminder = async () => {
    if (selected.size === 0) return;
    setBulkBusy(true);
    setBulkResults(null);
    const targets = tasks.filter(t => selected.has(t.id));
    const results: Array<{ label: string; ok: boolean; msg: string }> = [];
    for (const t of targets) {
      const r = await sendReminderFor(t);
      results.push({ label: `${empNameOf(t)} — ${t.task.slice(0, 30)}`, ok: r.ok, msg: r.msg });
    }
    setBulkResults(results);
    setBulkBusy(false);
    toast.success(`Bulk reminder finished — ${results.filter(r => r.ok).length}/${results.length} sent`);
    load();
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl bg-gradient-to-r from-[#3A57C4] via-[#4C51D6] to-[#6C4FD6] px-5 py-4 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link href="/onboarding" className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
              Dashboard
            </Link>
            <div>
              <h1 className="text-lg font-bold tracking-tight">Onboarding Task Work Queue</h1>
              <p className="mt-0.5 text-sm text-indigo-100">Every onboarding task with owner-role routing, due-date control and evidence capture</p>
            </div>
          </div>
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Bulk bar */}
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3">
          <span className="text-sm font-semibold text-indigo-900">{selected.size} task{selected.size === 1 ? '' : 's'} selected</span>
          <div className="flex items-center gap-2">
            <button onClick={handleBulkReminder} disabled={bulkBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
              {bulkBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BellRing className="h-3.5 w-3.5" />} Bulk reminder
            </button>
            <button onClick={() => setSelected(new Set())} className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
              <X className="h-3.5 w-3.5" /> Clear selection
            </button>
          </div>
        </div>
      )}

      {bulkResults && (
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-slate-700">Bulk reminder results</p>
            <button onClick={() => setBulkResults(null)} className="text-xs font-semibold text-slate-400 hover:text-slate-600"><X className="h-4 w-4" /></button>
          </div>
          <ul className="mt-2 max-h-44 space-y-1 overflow-y-auto text-xs">
            {bulkResults.map(r => (
              <li key={r.label} className="flex items-center justify-between gap-3 rounded-md bg-slate-50 px-2.5 py-1.5">
                <span className="truncate font-medium text-slate-700">{r.label}</span>
                <span className={r.ok ? 'font-semibold text-emerald-600' : 'font-semibold text-amber-600'}>{r.ok ? 'Sent' : r.msg}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search task, employee, owner, evidence…"
              className="w-64 rounded-lg border border-slate-200 py-2 pl-8 pr-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100" />
          </div>
          <select value={fOwner} onChange={e => setFOwner(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs" title="Owner role">
            {OWNER_ROLES.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
          <select value={fEmployee} onChange={e => setFEmployee(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs" title="Employee">
            <option value="">All employees</option>
            {employeeOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select value={fCategory} onChange={e => setFCategory(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs" title="Category">
            <option value="">All categories</option>
            {categoryOptions.map(c => <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>)}
          </select>
          <select value={fStatus} onChange={e => setFStatus(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs" title="Status">
            <option value="">All statuses</option>
            <option value="overdue">Overdue (any open past due)</option>
            <option value="pending">Pending</option>
            <option value="in_progress">In Progress</option>
            <option value="submitted">Submitted</option>
            <option value="blocked">Blocked</option>
            <option value="completed">Completed</option>
            <option value="waived">Waived</option>
          </select>
          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">Due</span>
          <input type="date" value={fDueFrom} onChange={e => setFDueFrom(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-2 text-xs" title="Due from" />
          <span className="text-[11px] text-slate-500">to</span>
          <input type="date" value={fDueTo} onChange={e => setFDueTo(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-2 text-xs" title="Due to" />
          <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
            <input type="checkbox" checked={includeWaived} onChange={e => setIncludeWaived(e.target.checked)} className="h-3.5 w-3.5 rounded border-slate-300" />
            Include waived
          </label>
          {hasFilters && <button onClick={resetFilters} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Clear</button>}
          <span className="ml-auto text-xs font-medium text-slate-500">{filtered.length} of {tasks.length}</span>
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
          <thead className="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2.5">
                <input type="checkbox" checked={allPageSelected} onChange={togglePageSelection} aria-label="Select page" className="h-4 w-4 rounded border-slate-300" />
              </th>
              <th className="px-3 py-2.5">Task ID</th>
              <th className="px-3 py-2.5">Employee</th>
              <th className="px-3 py-2.5">Task</th>
              <th className="px-3 py-2.5">Category</th>
              <th className="px-3 py-2.5">Owner</th>
              <th className="px-3 py-2.5">Due</th>
              <th className="px-3 py-2.5">Priority</th>
              <th className="px-3 py-2.5">Required</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Evidence</th>
              {(isManagerial || pageRows.some(canActOn)) && <th className="px-3 py-2.5 text-right">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              Array.from({ length: 8 }).map((_, i) => (
                <tr key={`sk-${i}`} className="animate-pulse">
                  <td className="px-3 py-3"><div className="h-4 w-4 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-3 w-16 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-4 w-32 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-4 w-48 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-4 w-20 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-4 w-20 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-3 w-20 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-4 w-14 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-4 w-16 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-4 w-20 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-3 w-24 rounded bg-slate-100" /></td>
                  <td className="px-3 py-3"><div className="h-4 w-24 rounded bg-slate-100" /></td>
                </tr>
              ))
            ) : error && !tasks.length ? (
              <tr><td colSpan={12} className="px-4 py-10 text-center text-sm text-slate-400">Could not load tasks — retry above.</td></tr>
            ) : !filtered.length ? (
              <tr>
                <td colSpan={12} className="px-4 py-10 text-center">
                  <Clock className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                  <p className="text-sm font-medium text-slate-600">No tasks match the current filters</p>
                  <p className="mt-1 text-xs text-slate-400">{tasks.length ? 'Try clearing a filter or enabling “Include waived”.' : 'Create tasks from the dashboard or let templates generate them at joining.'}</p>
                </td>
              </tr>
            ) : pageRows.map(t => {
              const chip = statusChip(t.status);
              const overdue = isOverdue(t);
              const canStart = t.status === 'pending' && canActOn(t);
              const canSubmit = OPEN_SET.includes(t.status) && t.status !== 'submitted' && canActOn(t);
              const canComplete = isManagerial && !DONE_SET.has(t.status) && t.status !== 'blocked';
              const canReturn = isManagerial && ['submitted', 'in_progress', 'blocked'].includes(t.status);
              const canWaive = isHr && !DONE_SET.has(t.status);
              const canExtend = isManagerial && !DONE_SET.has(t.status);
              const required = REQUIRED_CATEGORIES.has(t.category);
              return (
                <tr key={t.id} className={`hover:bg-indigo-50/30 ${overdue ? 'bg-rose-50/20' : ''}`}>
                  <td className="px-3 py-3">
                    <input type="checkbox" checked={selected.has(t.id)}
                      onChange={() => setSelected(prev => { const n = new Set(prev); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); return n; })}
                      aria-label={`Select ${t.task}`} className="h-4 w-4 rounded border-slate-300" />
                  </td>
                  <td className="px-3 py-3 font-mono text-[10px] text-slate-500">{t.id.slice(0, 10)}…</td>
                  <td className="px-3 py-3">
                    <Link href={`/onboarding/employees/${t.employeeId}?tab=checklist`} className="text-xs font-semibold text-slate-700 hover:text-indigo-700 hover:underline">{empNameOf(t)}</Link>
                  </td>
                  <td className="px-3 py-3 max-w-[260px]">
                    <p className="truncate text-sm font-medium text-slate-800" title={t.task}>{t.task}</p>
                    {t.notes && <p className="truncate text-[11px] text-slate-400" title={t.notes}>{t.notes}</p>}
                  </td>
                  <td className="px-3 py-3 text-xs text-slate-600">{t.category.replace(/_/g, ' ')}</td>
                  <td className="px-3 py-3 text-xs text-slate-600">{ownerLabel(t)}</td>
                  <td className={`px-3 py-3 text-xs ${overdue ? 'font-semibold text-rose-600' : 'text-slate-600'}`}>{fmtDate(t.dueDate)}</td>
                  <td className="px-3 py-3 text-xs capitalize text-slate-600">{t.priority || '—'}</td>
                  <td className="px-3 py-3">
                    {required
                      ? <span className="inline-block rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-white">Required</span>
                      : <span className="text-[11px] text-slate-300">—</span>}
                  </td>
                  <td className="px-3 py-3"><span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${chip.cls}`}>{chip.label}</span></td>
                  <td className="px-3 py-3 max-w-[160px]">
                    {t.evidenceNote
                      ? <p className="truncate text-[11px] text-violet-600" title={t.evidenceNote}>{t.evidenceNote}</p>
                      : <span className="text-[11px] text-slate-300">—</span>}
                  </td>
                  {(isManagerial || canActOn(t)) && (
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center justify-end gap-1">
                      {canStart && (
                        <button onClick={() => patchStatus(t, { status: 'in_progress' }, 'Task started')} disabled={busyId === t.id}
                          className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40">Start</button>
                      )}
                      {canSubmit && t.status !== 'submitted' && (
                        <button onClick={() => { setEvidenceTask(t); setEvidence(t.evidenceNote || ''); }} disabled={busyId === t.id}
                          className="rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-40">Submit</button>
                      )}
                      {canComplete && (
                        <button onClick={() => patchStatus(t, { status: 'completed' }, 'Task completed')} disabled={busyId === t.id}
                          className="rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-40">Approve</button>
                      )}
                      {canReturn && (
                        <button onClick={() => { setReturnTask(t); setReturnReason(''); }} disabled={busyId === t.id}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-200 px-2 py-1 text-[11px] font-semibold text-amber-700 hover:bg-amber-50 disabled:opacity-40">
                          <Undo2 className="h-3 w-3" /> Return
                        </button>
                      )}
                      {canExtend && (
                        <button onClick={() => { setExtendTask(t); setExtendDate(t.dueDate ? new Date(t.dueDate).toISOString().slice(0, 10) : ''); setExtendReason(''); }} disabled={busyId === t.id}
                          className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40">Extend</button>
                      )}
                      <button onClick={() => openReassign(t)} disabled={busyId === t.id} title="Reassign mentor / check-in owner"
                        className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-40">
                        <UserCog className="h-3 w-3" />
                      </button>
                      {canWaive && (
                        <button onClick={() => { setWaiveTask(t); setWaiveReason(''); }} disabled={busyId === t.id} title="Waive (HR only)"
                          className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-50 disabled:opacity-40">Waive</button>
                      )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Pagination */}
        {!loading && filtered.length > 0 && (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3">
            <p className="text-xs text-slate-500">Page {page} of {totalPages} — {filtered.length} task{filtered.length === 1 ? '' : 's'}</p>
            <div className="flex items-center gap-1.5">
              <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40">
                <ChevronLeft className="h-3.5 w-3.5" /> Prev
              </button>
              <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page >= totalPages}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40">
                Next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Evidence dialog */}
      <Dialog open={!!evidenceTask} onOpenChange={o => { if (!o) setEvidenceTask(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Submit &quot;{evidenceTask?.task}&quot;</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">Add an evidence note describing what was completed. HR or the manager reviews and approves.</p>
          <textarea value={evidence} onChange={e => setEvidence(e.target.value)} rows={4} placeholder="e.g. Laptop provisioned; email account verified working"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          <DialogFooter>
            <button onClick={() => setEvidenceTask(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={submitEvidence} disabled={dialogBusy}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
              {dialogBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Submit
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Return dialog */}
      <Dialog open={!!returnTask} onOpenChange={o => { if (!o) setReturnTask(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Return &quot;{returnTask?.task}&quot;</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">The task goes back to pending. The reason is appended to the task notes as &quot;Returned: …&quot;.</p>
          <textarea value={returnReason} onChange={e => setReturnReason(e.target.value)} rows={3} placeholder="e.g. Evidence incomplete — attach the signed checklist"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          <DialogFooter>
            <button onClick={() => setReturnTask(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={submitReturn} disabled={dialogBusy}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-5 py-2 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-50">
              {dialogBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />} Return task
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Waive dialog */}
      <Dialog open={!!waiveTask} onOpenChange={o => { if (!o) setWaiveTask(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Waive &quot;{waiveTask?.task}&quot;</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">HR only. A meaningful reason (min 5 characters) is mandatory and recorded with your name for audit.</p>
          <textarea value={waiveReason} onChange={e => setWaiveReason(e.target.value)} rows={3} placeholder="e.g. Employee is a contractor — payroll setup handled by vendor"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          <DialogFooter>
            <button onClick={() => setWaiveTask(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={submitWaive} disabled={dialogBusy}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-700 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
              {dialogBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Waive
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Extend due date dialog */}
      <Dialog open={!!extendTask} onOpenChange={o => { if (!o) setExtendTask(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Extend Due Date</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">The reason is appended to the task notes so the original context is never lost.</p>
          <label className="text-xs font-medium text-slate-500">New due date</label>
          <input type="date" value={extendDate} onChange={e => setExtendDate(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          <label className="text-xs font-medium text-slate-500">Reason (required)</label>
          <textarea value={extendReason} onChange={e => setExtendReason(e.target.value)} rows={3} placeholder="e.g. Vendor BGV delay — pushed one week"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          <DialogFooter>
            <button onClick={() => setExtendTask(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={submitExtend} disabled={dialogBusy}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
              {dialogBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Extend
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reassign dialog */}
      <Dialog open={!!reassignTask} onOpenChange={o => { if (!o) setReassignTask(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reassign Mentor / Check-in Owner</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">
            Pick the new mentor for <span className="font-semibold text-slate-700">&quot;{reassignTask?.task}&quot;</span>.
            To change an onboarding buddy instead, use the profile&apos;s Assign buddy action.
          </p>
          <input value={pickerSearch} onChange={e => setPickerSearch(e.target.value)} placeholder="Search employees…"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-indigo-400 focus:outline-none" />
          <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200">
            {pickerLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Loading employees…</div>
            ) : pickerList.filter(e => `${e.firstName} ${e.lastName} ${e.employeeId}`.toLowerCase().includes(pickerSearch.toLowerCase())).length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-400">No employees found</p>
            ) : (
              pickerList
                .filter(e => `${e.firstName} ${e.lastName} ${e.employeeId}`.toLowerCase().includes(pickerSearch.toLowerCase()))
                .slice(0, 50)
                .map(e => (
                  <button key={e.id} onClick={() => setPickerPick(e.id)}
                    className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-indigo-50 ${pickerPick === e.id ? 'bg-indigo-50 font-semibold text-indigo-800' : 'text-slate-700'}`}>
                    <span>{e.firstName} {e.lastName}</span>
                    <span className="font-mono text-[11px] text-slate-400">{e.employeeId}</span>
                  </button>
                ))
            )}
          </div>
          <DialogFooter>
            <button onClick={() => setReassignTask(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={submitReassign} disabled={dialogBusy || !pickerPick}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
              {dialogBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Reassign
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function OnboardingTaskQueuePage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-slate-400">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-500" /> Loading work queue…
      </div>
    }>
      <QueueInner />
    </Suspense>
  );
}
