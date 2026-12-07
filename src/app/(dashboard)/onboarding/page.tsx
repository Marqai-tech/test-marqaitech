'use client';

/**
 * TASK 2-d1 (A) — ONBOARDING DASHBOARD (BRD 4.1 + 4.12).
 *
 * HR/Admin/Manager view:
 *   - Clickable metric cards (drill into the filtered employee queue; task-queue
 *     cards route to the dedicated screens).
 *   - Filter bar (department, manager, employee type, work mode, DOJ range,
 *     BGV state, onboarding status) applied to both the employee list and the
 *     embedded task list.
 *   - Needs-action queue (overdue tasks / BGV blockers) with deep links into
 *     the Employee Onboarding Profile 360.
 *   - Existing task CRUD + progress dashboard preserved.
 *
 * Employee view (BRD 4.12): a personal onboarding home — progress, my tasks
 * (start / submit with evidence), training & policies due, manager/buddy,
 * access-state note and HR help.
 */
import { useEffect, useState, useCallback, useMemo, Suspense } from 'react';
import Link from 'next/link';
import {
  FiUserPlus,
  FiPlus,
  FiX,
  FiEdit2,
  FiTrash2,
  FiSearch,
  FiFilter,
  FiCheck,
  FiClock,
  FiUserCheck,
  FiLink,
  FiGrid, FiFileText, FiSettings, FiBarChart2,
  FiAlertTriangle,
  FiChevronRight,
  FiExternalLink,
  FiDollarSign, FiBell, FiShield, FiCheckSquare,
} from 'react-icons/fi';
import {
  ClipboardList, FileCheck2, MonitorSmartphone, GraduationCap, ShieldCheck,
  Send, Loader2,
} from 'lucide-react';
import ModuleDashboardShell, { DashboardTabConfig } from '@/components/ModuleDashboardShell';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import ModuleTips from '@/components/ModuleTips';
import ModuleWorkflow from '@/components/ModuleWorkflow';
/* Task 156-b — shared SmartHR widgets (white StatCards + Panels); the shell
   now renders the SmartHR gradient banner itself. */
import { Panel, StatCard } from '@/components/dashboard/smarthr-widgets';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';

/* ── Types ── */
interface OnboardingTask {
  id: string;
  task: string;
  category: string;
  status: string;
  dueDate: string | null;
  completedDate: string | null;
  notes: string | null;
  employeeId: string;
  assignedBy: string | null;
  ownerRole?: string | null;
  evidenceNote?: string | null;
  trainingModule?: string | null;
  // ─── REQ-ONB-08/09: cascade wiring ───
  preboardingCandidateId?: string | null;
  templateId?: string | null;
  buddyEmployeeId?: string | null;
  employee?: {
    id: string;
    firstName: string;
    lastName: string;
    employeeId: string;
    avatar?: string | null;
  };
}

interface OnboardingTaskTemplate {
  id: string;
  name: string;
  category: string;
}

/** Row shape of GET /api/onboarding/employees (subset used here). */
interface OnboardingEmployeeRow {
  id: string;
  employeeId: string;
  name: string;
  email: string | null;
  department: string | null;
  designation: string | null;
  dateOfJoining: string | null;
  employeeType: string | null;
  workMode: string | null;
  onboardingStatus: string;
  bgvStatus: string | null;
  accessTier: string | null;
  tasksTotal: number;
  tasksCompleted: number;
  tasksOverdue: number;
  closureStatus: string | null;
  templateVersion: string | null;
  buddy: string | null;
  manager: string | null;
}

interface EmployeeCounts {
  total: number; inProgress: number; pending: number; overdue: number; completed: number; bgvPending: number;
}

interface Employee {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
}

/* ── Helpers ── */
function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function formatDate(d: string | null | undefined) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function getStatusBadge(status: string) {
  const map: Record<string, string> = {
    pending: 'thb-badge thb-badge-warning',
    in_progress: 'bg-cyan-50 text-cyan-700 thb-badge',
    completed: 'thb-badge thb-badge-success',
    skipped: 'bg-slate-100 text-slate-600 thb-badge',
    submitted: 'bg-violet-50 text-violet-700 thb-badge',
    blocked: 'bg-rose-50 text-rose-700 thb-badge',
    waived: 'bg-slate-100 text-slate-500 thb-badge',
  };
  const labels: Record<string, string> = {
    pending: 'Pending',
    in_progress: 'In Progress',
    completed: 'Completed',
    skipped: 'Skipped',
    submitted: 'Submitted',
    blocked: 'Blocked',
    waived: 'Waived',
  };
  return { className: map[status] || 'thb-badge thb-badge-info', label: labels[status] || status };
}

function getCategoryBadge(category: string) {
  const map: Record<string, string> = {
    general: 'bg-slate-50 text-slate-700 thb-badge',
    documentation: 'bg-green-50 text-green-700 thb-badge',
    it_setup: 'bg-teal-50 text-teal-700 thb-badge',
    training: 'bg-amber-50 text-amber-700 thb-badge',
    compliance: 'bg-rose-50 text-rose-700 thb-badge',
    hr_docs: 'bg-indigo-50 text-indigo-700 thb-badge',
    introduction: 'bg-cyan-50 text-cyan-700 thb-badge',
    buddy_setup: 'bg-pink-50 text-pink-700 thb-badge',
    payroll_setup: 'bg-emerald-50 text-emerald-700 thb-badge',
    project_allocation: 'bg-violet-50 text-violet-700 thb-badge',
    follow_up: 'bg-sky-50 text-sky-700 thb-badge',
  };
  const labels: Record<string, string> = {
    general: 'General',
    documentation: 'Documentation',
    it_setup: 'IT Setup',
    training: 'Training',
    compliance: 'Compliance',
    hr_docs: 'HR Docs',
    introduction: 'Introduction',
    buddy_setup: 'Buddy Setup',
    payroll_setup: 'Payroll Setup',
    project_allocation: 'Project Allocation',
    follow_up: 'Follow-up',
  };
  return { className: map[category] || 'thb-badge thb-badge-info', label: labels[category] || category };
}

function onboardingStateChip(status: string) {
  const map: Record<string, { label: string; cls: string }> = {
    not_started: { label: 'Not Started', cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' },
    in_progress: { label: 'In Progress', cls: 'bg-cyan-50 text-cyan-700 ring-1 ring-cyan-200' },
    provisional: { label: 'Provisional', cls: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200' },
    completed: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' },
  };
  return map[status] || { label: status, cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' };
}

function bgvChip(status: string | null) {
  const s = String(status || '').toLowerCase();
  if (!status) return { label: 'No BGV link', cls: 'bg-slate-100 text-slate-500 ring-1 ring-slate-200' };
  if (['cleared', 'approved', 'passed', 'completed'].includes(s)) return { label: 'BGV Cleared', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' };
  if (['failed', 'rejected'].includes(s)) return { label: 'BGV Failed', cls: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' };
  return { label: `BGV ${status}`, cls: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200' };
}

function accessChip(tier: string | null) {
  const map: Record<string, { label: string; cls: string }> = {
    full_employee: { label: 'Full Access', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' },
    pending_joining_gate: { label: 'Joining Gate Pending', cls: 'bg-sky-50 text-sky-700 ring-1 ring-sky-200' },
    onboarding_only: { label: 'Onboarding Only', cls: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200' },
  };
  return (tier && map[tier]) || { label: 'Direct Employee', cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' };
}

/** BGV classifier used by the filter dropdown. */
function classifyBgv(status: string | null): string {
  const s = String(status || '').toLowerCase();
  if (!status) return 'none';
  if (['cleared', 'approved', 'passed', 'completed'].includes(s)) return 'cleared';
  if (['failed', 'rejected'].includes(s)) return 'failed';
  return 'in_progress';
}

const onboardingTips = [
  { title: 'Create Task Templates', description: 'Set up onboarding task templates for common roles to speed up new hire setup' },
  { title: 'Assign by Category', description: 'Categorize tasks as General, Documentation, IT Setup, Training, or Compliance for organized tracking' },
  { title: 'Set Due Dates', description: 'Always set due dates for onboarding tasks to ensure timely completion' },
  { title: 'Complete All Before Active', description: 'Ensure all onboarding tasks are completed before moving the employee to Active status' },
  { title: 'Use Notes for Context', description: 'Add notes to tasks to provide instructions or context for the assignee' },
];

const onboardingWorkflowSteps = [
  { step: 1, title: 'Create Employee', description: 'Add the new employee to the system with basic details', route: '/employees' },
  { step: 2, title: 'Setup Onboarding Tasks', description: 'Create onboarding tasks assigned to the new employee', route: '/onboarding' },
  { step: 3, title: 'Complete Documentation', description: 'Complete all documentation-related onboarding tasks' },
  { step: 4, title: 'Complete IT Setup', description: 'Set up email, workstation, and system access' },
  { step: 5, title: 'Complete Training', description: 'Finish all mandatory training tasks' },
  { step: 6, title: 'Complete Compliance', description: 'Verify all compliance and policy acknowledgements' },
  { step: 7, title: 'Mark All Complete', description: 'Ensure all tasks are marked as completed' },
  { step: 8, title: 'Activate Employee', description: 'Move employee status to Active after all tasks are done', route: '/employees' },
];

const initialForm = {
  employeeId: '',
  task: '',
  category: 'general',
  dueDate: '',
  notes: '',
  status: 'pending',
  priority: 'medium',
  kra: '',
  trainingModule: '',
  mentorEmployeeId: '',
};

/* ── Placeholder Tabs ── */

const onboardingTabs: DashboardTabConfig[] = [
  { label: 'Overview', key: 'overview', icon: <FiGrid className="w-4 h-4" /> },
  { label: 'Reports', key: 'reports', icon: <FiFileText className="w-4 h-4" />, isNew: true },
  { label: 'Settings', key: 'settings', icon: <FiSettings className="w-4 h-4" />, isNew: true },
];

function OnboardingReportsPlaceholder() {
  return (
    <div className="flex flex-col items-center py-8">
      <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-green-500 to-emerald-600 flex items-center justify-center shadow-lg mb-4">
        <FiFileText className="w-7 h-7 text-white" />
      </div>
      <h3 className="text-lg font-bold text-thb-text-primary mb-1">Reports &amp; Analytics</h3>
      <p className="text-sm text-thb-text-secondary text-center max-w-md mb-4">
        Onboarding progress reports, completion rates, and analytics
      </p>
      <a href="/onboarding/reports" className="inline-flex items-center gap-2 px-5 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-lg text-sm font-medium transition-colors">
        <FiBarChart2 className="w-4 h-4" /> Go to Reports
      </a>
    </div>
  );
}

function OnboardingSettingsPlaceholder() {
  return (
    <div className="flex flex-col items-center py-8">
      <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-slate-500 to-slate-700 flex items-center justify-center shadow-lg mb-4">
        <FiSettings className="w-7 h-7 text-white" />
      </div>
      <h3 className="text-lg font-bold text-thb-text-primary mb-1">Settings &amp; Configuration</h3>
      <p className="text-sm text-thb-text-secondary text-center max-w-md mb-4">
        Configure onboarding templates, task checklists, and buddy assignments
      </p>
      <a href="/onboarding/settings" className="inline-flex items-center gap-2 px-5 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-lg text-sm font-medium transition-colors">
        <FiSettings className="w-4 h-4" /> Go to Settings
      </a>
    </div>
  );
}

function OnboardingPageContent() {
  const { user } = useAuthStore();
  const isEmployee = user?.role === 'employee';
  return (
    <ModuleDashboardShell
      moduleKey="onboarding"
      moduleLabel="Onboarding"
      title={isEmployee ? 'My Onboarding' : 'Onboarding Dashboard'}
      trail={['Onboarding', isEmployee ? 'My Onboarding' : 'Dashboard']}
      moduleIcon={<FiUserPlus className="w-5 h-5 text-white" />}
      gradientColor="from-emerald-500 to-teal-600"
      tabs={onboardingTabs}
      overviewContent={isEmployee ? <EmployeeOnboardingHome /> : <OnboardingContent />}
    >
      {{
        reports: isEmployee ? (
          <div className="thb-card p-6 text-sm text-thb-text-secondary">Reports are available to HR roles.</div>
        ) : <OnboardingReportsPlaceholder />,
        settings: <OnboardingSettingsPlaceholder />,
      }}
    </ModuleDashboardShell>
  );
}

export default function OnboardingPage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center py-20"><div className="animate-spin w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full" /></div>}>
      <OnboardingPageContent />
    </Suspense>
  );
}

/* ═══════════════════════════ 4.12 EMPLOYEE ONBOARDING HOME ═══════════════════════════ */

interface HomeProfile {
  employee: {
    id: string; employeeId: string; name: string; email: string | null;
    department: string | null; designation: string | null; manager: string | null;
    buddy: string | null; dateOfJoining: string | null; onboardingStatus: string;
  } | null;
  accessTier?: string;
  tasks?: { total: number; completed: number; pending: number; overdue: number; completionPct: number };
  bgv?: { status: string | null } | null;
}

function EmployeeOnboardingHome() {
  const { user } = useAuthStore();
  const [ownId, setOwnId] = useState<string>('');
  const [tasks, setTasks] = useState<OnboardingTask[]>([]);
  const [profile, setProfile] = useState<HomeProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitTask, setSubmitTask] = useState<OnboardingTask | null>(null);
  const [evidence, setEvidence] = useState('');
  const [submitting, setSubmitting] = useState(false);

  /* Resolve own employee id: authStore first, /api/auth/me as fallback. */
  const resolveOwnId = useCallback(async (): Promise<string> => {
    const cached = user?.employee?.id;
    if (cached) return cached;
    const res = await fetch('/api/auth/me', { headers: getAuthHeaders() });
    const json = await res.json();
    const empId = (json?.employee?.id || json?.user?.employee?.id || '') as string;
    if (!empId) throw new Error('No employee record linked to your login');
    return empId;
  }, [user]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const empId = await resolveOwnId();
      setOwnId(empId);
      const [tRes, pRes] = await Promise.allSettled([
        fetch(`/api/onboarding?employeeId=${encodeURIComponent(empId)}&limit=100`, { headers: getAuthHeaders() }),
        fetch(`/api/onboarding/employees/${encodeURIComponent(empId)}`, { headers: getAuthHeaders() }),
      ]);
      if (tRes.status === 'fulfilled') {
        const json = await tRes.value.json();
        if (!tRes.value.ok) throw new Error(json.error || 'Failed to load your onboarding tasks');
        setTasks(Array.isArray(json?.tasks) ? json.tasks : []);
      }
      if (pRes.status === 'fulfilled' && pRes.value.ok) {
        setProfile(await pRes.value.json());
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load your onboarding home';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [resolveOwnId]);

  useEffect(() => { queueMicrotask(() => load()); }, [load]);

  const openTasks = tasks.filter(t => !['completed', 'waived', 'skipped'].includes(t.status));
  const trainingDue = openTasks.filter(t => t.category === 'training');
  const policiesDue = openTasks.filter(t => t.category === 'compliance');
  const hrDocsDue = openTasks.filter(t => t.category === 'hr_docs' || t.category === 'documentation');
  const completionPct = profile?.tasks?.completionPct ?? (
    tasks.length ? Math.round((tasks.filter(t => t.status === 'completed').length / tasks.length) * 100) : 0
  );

  /* Access-state note (BGV driven). */
  const accessNote = useMemo(() => {
    const tier = profile?.accessTier || '';
    const bgv = String(profile?.bgv?.status || user?.employee?.bgvStatus || '').toLowerCase();
    if (tier === 'full_employee' || (!profile && !bgv)) return { text: 'Full access — all modules available.', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
    if (['failed', 'rejected'].includes(bgv)) return { text: 'BGV failed — access is restricted until HR records a decision.', cls: 'bg-rose-50 text-rose-700 border-rose-200' };
    if (tier === 'onboarding_only' || (bgv && !['cleared', 'approved', 'passed', 'completed'].includes(bgv)))
      return { text: 'BGV in progress — limited access (view-only Leave & Attendance).', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
    if (tier === 'pending_joining_gate') return { text: 'BGV cleared — full access unlocks once HR finalizes your joining.', cls: 'bg-sky-50 text-sky-700 border-sky-200' };
    return { text: 'Full access — all modules available.', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  }, [profile, user]);

  const startTask = async (t: OnboardingTask) => {
    try {
      setBusyId(t.id);
      const res = await fetch(`/api/onboarding/${t.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ status: 'in_progress' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to start task');
      toast.success('Task started');
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to start task');
    } finally {
      setBusyId(null);
    }
  };

  const submitTaskWithEvidence = async () => {
    if (!submitTask) return;
    if (!evidence.trim()) { toast.error('Add a short evidence note of what you completed'); return; }
    try {
      setSubmitting(true);
      const res = await fetch(`/api/onboarding/${submitTask.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ status: 'submitted', evidenceNote: evidence.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to submit task');
      toast.success('Submitted for HR/manager approval');
      setSubmitTask(null);
      setEvidence('');
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to submit task');
    } finally {
      setSubmitting(false);
    }
  };

  const TaskRow = ({ t }: { t: OnboardingTask }) => {
    const badge = getStatusBadge(t.status);
    const cat = getCategoryBadge(t.category);
    const overdue = t.dueDate && new Date(t.dueDate).getTime() < Date.now() && !['completed', 'waived', 'skipped'].includes(t.status);
    const actionable = ['pending', 'in_progress', 'blocked'].includes(t.status);
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-thb-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-thb-text-primary truncate">{t.task}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className={cat.className}>{cat.label}</span>
            <span className={badge.className}>{badge.label}</span>
            <span className={`inline-flex items-center gap-1 text-[11px] ${overdue ? 'text-rose-600 font-semibold' : 'text-thb-text-muted'}`}>
              <FiClock className="w-3 h-3" /> Due {formatDate(t.dueDate)}
            </span>
          </div>
        </div>
        {actionable && (
          <div className="flex items-center gap-2">
            {t.status === 'pending' && (
              <button onClick={() => startTask(t)} disabled={busyId === t.id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50">
                {busyId === t.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FiCheck className="w-3.5 h-3.5" />} Start
              </button>
            )}
            <button onClick={() => { setSubmitTask(t); setEvidence(t.evidenceNote || ''); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
              <Send className="w-3.5 h-3.5" /> Submit
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header / welcome */}
      <div className="thb-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-thb-text-primary">Welcome, {user?.name || 'there'}</h2>
            <p className="text-sm text-thb-text-secondary mt-0.5">
              Your onboarding tasks, training and policy acknowledgements in one place.
              {profile?.employee?.dateOfJoining ? ` Joining date: ${formatDate(profile.employee.dateOfJoining)}.` : ''}
            </p>
          </div>
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg border border-thb-border px-3 py-2 text-xs font-semibold text-thb-text-secondary hover:bg-slate-50">
            <FiFilter className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
        {accessNote && (
          <div className={`mt-4 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${accessNote.cls}`}>
            <FiAlertTriangle className="w-4 h-4 flex-shrink-0" /> {accessNote.text}
          </div>
        )}
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      )}

      {/* Progress */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label="Onboarding Progress" value={`${completionPct}%`} sub={`${profile?.tasks?.completed ?? tasks.filter(t => t.status === 'completed').length} of ${profile?.tasks?.total ?? tasks.length} tasks done`} icon={<FiBarChart2 className="w-5 h-5" />} bg="bg-[#10B981]/10 text-[#10B981]" ring="ring-[#10B981]/20" />
        <StatCard label="Open Tasks" value={openTasks.length} sub={`${profile?.tasks?.overdue ?? 0} overdue`} icon={<ClipboardList className="w-5 h-5" />} bg="bg-[#3A57C4]/10 text-[#3A57C4]" ring="ring-[#3A57C4]/20" />
        <StatCard label="Training Due" value={trainingDue.length} sub="Modules awaiting completion" icon={<GraduationCap className="w-5 h-5" />} bg="bg-[#FF9B44]/15 text-[#FF9B44]" ring="ring-[#FF9B44]/20" />
        <StatCard label="Policies Due" value={policiesDue.length} sub="Acknowledgements pending" icon={<ShieldCheck className="w-5 h-5" />} bg="bg-rose-50 text-rose-600" ring="ring-rose-200" />
      </div>

      {/* My tasks */}
      <Panel title="My Tasks" icon={<ClipboardList className="w-4 h-4" />} accent="text-[#3A57C4]">
        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-14 animate-pulse rounded-lg bg-slate-100" />)}
          </div>
        ) : tasks.length === 0 ? (
          <div className="py-10 text-center">
            <FiUserPlus className="w-10 h-10 text-thb-text-muted mx-auto mb-3" />
            <p className="text-sm font-medium text-thb-text-secondary">No onboarding tasks assigned yet</p>
            <p className="text-xs text-thb-text-muted mt-1">Tasks appear here once HR assigns your onboarding checklist.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {openTasks.length === 0 ? (
              <p className="py-6 text-center text-sm font-medium text-emerald-600">All tasks completed — onboarding done.</p>
            ) : openTasks.map(t => <TaskRow key={t.id} t={t} />)}
            {tasks.filter(t => ['completed', 'waived', 'skipped'].includes(t.status)).length > 0 && (
              <details className="mt-2 rounded-lg border border-thb-border px-4 py-2">
                <summary className="cursor-pointer text-xs font-semibold text-thb-text-secondary">
                  Show completed ({tasks.filter(t => ['completed', 'waived', 'skipped'].includes(t.status)).length})
                </summary>
                <div className="mt-2 space-y-2">
                  {tasks.filter(t => ['completed', 'waived', 'skipped'].includes(t.status)).map(t => <TaskRow key={t.id} t={t} />)}
                </div>
              </details>
            )}
          </div>
        )}
      </Panel>

      {/* Quick queues + help */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Panel title="Training Due" icon={<GraduationCap className="w-4 h-4" />} accent="text-[#FF9B44]">
          {trainingDue.length === 0 ? (
            <p className="text-sm text-thb-text-muted">No training tasks pending.</p>
          ) : (
            <div className="space-y-2">
              {trainingDue.slice(0, 5).map(t => (
                <div key={t.id} className="flex items-center justify-between gap-2 rounded-lg border border-thb-border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-thb-text-primary">{t.trainingModule || t.task}</p>
                    <p className="text-[11px] text-thb-text-muted">Due {formatDate(t.dueDate)}</p>
                  </div>
                  <Link href="/onboarding/training" className="inline-flex items-center gap-1 text-xs font-semibold text-[#3A57C4] hover:underline">Open <FiExternalLink className="w-3 h-3" /></Link>
                </div>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Policies & Documents Due" icon={<FileCheck2 className="w-4 h-4" />} accent="text-rose-500">
          {policiesDue.length === 0 && hrDocsDue.length === 0 ? (
            <p className="text-sm text-thb-text-muted">No policy acknowledgements or HR documents pending.</p>
          ) : (
            <div className="space-y-2">
              {[...policiesDue, ...hrDocsDue].slice(0, 6).map(t => (
                <div key={t.id} className="flex items-center justify-between gap-2 rounded-lg border border-thb-border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-thb-text-primary">{t.task}</p>
                    <p className="text-[11px] text-thb-text-muted">{getCategoryBadge(t.category).label} · Due {formatDate(t.dueDate)}</p>
                  </div>
                  <Link href={`/onboarding/employees/${ownId}?tab=documents`} className="inline-flex items-center gap-1 text-xs font-semibold text-[#3A57C4] hover:underline">Open <FiExternalLink className="w-3 h-3" /></Link>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Panel title="Manager & Buddy" icon={<FiUserCheck className="w-4 h-4" />} accent="text-emerald-500">
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-thb-text-secondary">Reporting Manager</span>
              <span className="font-semibold text-thb-text-primary">{profile?.employee?.manager || 'To be assigned'}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-thb-text-secondary">Onboarding Buddy</span>
              <span className="font-semibold text-thb-text-primary">{profile?.employee?.buddy || 'To be assigned'}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-thb-text-secondary">Department</span>
              <span className="font-semibold text-thb-text-primary">{profile?.employee?.department || '—'}</span>
            </div>
          </div>
        </Panel>
        <Panel title="HR Help & Contact" icon={<FiLink className="w-4 h-4" />} accent="text-violet-500">
          <p className="text-sm text-thb-text-secondary">
            For onboarding help, reach out to your HR team directly or raise a query from the Helpdesk.
            Access issues (login, tools, equipment) go to IT via the asset queue.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href={`/onboarding/employees/${ownId}`} className="inline-flex items-center gap-1.5 rounded-lg border border-thb-border px-3 py-1.5 text-xs font-semibold text-thb-text-secondary hover:bg-slate-50">
              My onboarding profile <FiChevronRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </Panel>
      </div>

      {/* Submit evidence dialog */}
      <Dialog open={!!submitTask} onOpenChange={o => { if (!o) setSubmitTask(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Submit &quot;{submitTask?.task}&quot;</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-thb-text-secondary">Add a short evidence note describing what you completed. HR or your manager will review and approve.</p>
          <textarea value={evidence} onChange={e => setEvidence(e.target.value)} rows={4}
            placeholder="e.g. Signed NDA uploaded; read the security policy deck"
            className="w-full rounded-lg border border-thb-border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20" />
          <DialogFooter>
            <button onClick={() => setSubmitTask(null)} className="rounded-lg border border-thb-border px-4 py-2 text-sm font-medium text-thb-text-secondary hover:bg-slate-50">Cancel</button>
            <button onClick={submitTaskWithEvidence} disabled={submitting}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Submit
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ═══════════════════════════ 4.1 HR DASHBOARD ═══════════════════════════ */

type QueueKey = 'all' | 'in_progress' | 'not_started' | 'overdue' | 'completed';

function OnboardingContent() {
  const { user } = useAuthStore();
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(user?.role || '');
  const isManagerial = isAdmin || user?.role === 'manager' || ['hr_admin', 'company_hr_admin', 'hrhead'].includes(user?.role || '');

  const [tasks, setTasks] = useState<OnboardingTask[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [empRows, setEmpRows] = useState<OnboardingEmployeeRow[]>([]);
  const [empCounts, setEmpCounts] = useState<EmployeeCounts>({ total: 0, inProgress: 0, pending: 0, overdue: 0, completed: 0, bgvPending: 0 });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  /* Employee filter bar state */
  const [fDept, setFDept] = useState('');
  const [fManager, setFManager] = useState('');
  const [fWorkMode, setFWorkMode] = useState('');
  const [fEmpType, setFEmpType] = useState('');
  const [fDojFrom, setFDojFrom] = useState('');
  const [fDojTo, setFDojTo] = useState('');
  const [fBgv, setFBgv] = useState('');
  const [fObStatus, setFObStatus] = useState('');
  const [queue, setQueue] = useState<QueueKey>('all');

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(initialForm);
  const [submitting, setSubmitting] = useState(false);

  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [completingId, setCompletingId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<OnboardingTaskTemplate[]>([]);

  /* Fetch data */
  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      const headers = getAuthHeaders();

      const [tasksRes, empRes, tplRes, obEmpRes] = await Promise.allSettled([
        fetch('/api/onboarding?limit=300', { headers }),
        fetch('/api/employees?limit=500', { headers }),
        fetch('/api/onboarding/templates?isActive=true', { headers }),
        fetch('/api/onboarding/employees?limit=300', { headers }),
      ]);

      if (tasksRes.status === 'fulfilled' && tasksRes.value.ok) {
        const data = await tasksRes.value.json();
        setTasks(Array.isArray(data?.tasks) ? data.tasks : []);
      } else {
        setTasks([]);
      }

      if (empRes.status === 'fulfilled' && empRes.value.ok) {
        const data = await empRes.value.json();
        setEmployees(Array.isArray(data?.employees) ? data.employees : []);
      } else {
        setEmployees([]);
      }

      if (tplRes.status === 'fulfilled' && tplRes.value.ok) {
        const data = await tplRes.value.json();
        setTemplates(Array.isArray(data?.templates) ? data.templates : []);
      } else {
        setTemplates([]);
      }

      if (obEmpRes.status === 'fulfilled' && obEmpRes.value.ok) {
        const data = await obEmpRes.value.json();
        const rows: OnboardingEmployeeRow[] = Array.isArray(data?.rows) ? data.rows : (Array.isArray(data?.employees) ? data.employees : []);
        setEmpRows(rows);
        if (data?.counts) setEmpCounts({ ...{ total: 0, inProgress: 0, pending: 0, overdue: 0, completed: 0, bgvPending: 0 }, ...data.counts });
      } else {
        setEmpRows([]);
      }
    } catch (err) {
      console.error(err);
      toast.error('Failed to load onboarding data');
      setTasks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { queueMicrotask(() => fetchData()); }, [fetchData]);

  /* Onboarding progress dashboard (per-employee completion) */
  const [progress, setProgress] = useState<{ summary: { newHires: number; avgCompletion: number; overdueTasks: number; fullyComplete: number }; rows: Array<{ employeeId: string; name: string; code: string; total: number; completed: number; overdue: number; completionPct: number; nextDue: { task: string; dueDate: string | null } | null; onboardingCompleted?: boolean; onboardingCompletedAt?: string | null }> }>({ summary: { newHires: 0, avgCompletion: 0, overdueTasks: 0, fullyComplete: 0 }, rows: [] });
  const fetchProgress = useCallback(async () => {
    try {
      const res = await fetch('/api/onboarding/progress', { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        setProgress({ summary: data.summary, rows: data.rows || [] });
      }
    } catch { /* non-critical */ }
  }, []);
  useEffect(() => { queueMicrotask(() => fetchProgress()); }, [fetchProgress]);

  /* ── Derived employee filters ── */
  const deptOptions = useMemo(
    () => Array.from(new Set(empRows.map(r => r.department).filter(Boolean) as string[])).sort(),
    [empRows],
  );
  const managerOptions = useMemo(
    () => Array.from(new Set(empRows.map(r => r.manager).filter(Boolean) as string[])).sort(),
    [empRows],
  );
  const workModeOptions = useMemo(
    () => Array.from(new Set(empRows.map(r => r.workMode).filter(Boolean) as string[])).sort(),
    [empRows],
  );
  const empTypeOptions = useMemo(
    () => Array.from(new Set(empRows.map(r => r.employeeType).filter(Boolean) as string[])).sort(),
    [empRows],
  );

  const filteredEmpRows = useMemo(() => {
    let out = empRows;
    if (fDept) out = out.filter(r => r.department === fDept);
    if (fManager) out = out.filter(r => r.manager === fManager);
    if (fWorkMode) out = out.filter(r => r.workMode === fWorkMode);
    if (fEmpType) out = out.filter(r => r.employeeType === fEmpType);
    if (fBgv) out = out.filter(r => classifyBgv(r.bgvStatus) === fBgv);
    if (fObStatus) out = out.filter(r => r.onboardingStatus === fObStatus);
    if (fDojFrom) out = out.filter(r => r.dateOfJoining && new Date(r.dateOfJoining) >= new Date(fDojFrom));
    if (fDojTo) out = out.filter(r => r.dateOfJoining && new Date(r.dateOfJoining) <= new Date(`${fDojTo}T23:59:59`));
    switch (queue) {
      case 'in_progress': out = out.filter(r => ['in_progress', 'provisional'].includes(r.onboardingStatus)); break;
      case 'not_started': out = out.filter(r => r.onboardingStatus === 'not_started'); break;
      case 'overdue': out = out.filter(r => r.tasksOverdue > 0); break;
      case 'completed': out = out.filter(r => r.onboardingStatus === 'completed'); break;
      default: break;
    }
    return out;
  }, [empRows, fDept, fManager, fWorkMode, fEmpType, fBgv, fObStatus, fDojFrom, fDojTo, queue]);

  const filteredEmpIds = useMemo(() => new Set(filteredEmpRows.map(r => r.id)), [filteredEmpRows]);

  /* Task-queue pending counts by category (for the action cards). */
  const catPending = useMemo(() => {
    const open = (t: OnboardingTask) => !['completed', 'waived', 'skipped'].includes(t.status);
    return {
      documents: tasks.filter(t => open(t) && ['hr_docs', 'documentation'].includes(t.category)).length,
      it: tasks.filter(t => open(t) && t.category === 'it_setup').length,
      training: tasks.filter(t => open(t) && t.category === 'training').length,
      policy: tasks.filter(t => open(t) && t.category === 'compliance').length,
    };
  }, [tasks]);

  /* Needs-action queue: overdue tasks or BGV blockers. */
  const needsAction = useMemo(() => {
    return filteredEmpRows
      .map(r => {
        const reasons: string[] = [];
        if (r.tasksOverdue > 0) reasons.push(`${r.tasksOverdue} task${r.tasksOverdue === 1 ? '' : 's'} overdue`);
        if (classifyBgv(r.bgvStatus) === 'failed') reasons.push('BGV failed — decision needed');
        return { row: r, action: reasons.join(' · ') };
      })
      .filter(x => x.action)
      .slice(0, 6);
  }, [filteredEmpRows]);

  /* ── Filtered tasks (search + category/status + employee filters) ── */
  const filteredTasks = tasks.filter(t => {
    const matchSearch = !search ||
      t.task.toLowerCase().includes(search.toLowerCase()) ||
      t.employee?.firstName?.toLowerCase().includes(search.toLowerCase()) ||
      t.employee?.lastName?.toLowerCase().includes(search.toLowerCase()) ||
      t.category.toLowerCase().includes(search.toLowerCase());
    const matchCategory = !filterCategory || t.category === filterCategory;
    const matchStatus = !filterStatus || t.status === filterStatus;
    const matchEmployee = filteredEmpIds.size === 0 ? true : filteredEmpIds.has(t.employeeId)
      || (t.employee ? filteredEmpIds.has(t.employee.id) : false);
    return matchSearch && matchCategory && matchStatus && matchEmployee;
  });

  /* Summary stats */
  const totalTasks = tasks.length;
  const pendingCount = tasks.filter(t => t.status === 'pending').length;
  const inProgressCount = tasks.filter(t => t.status === 'in_progress').length;
  const completedCount = tasks.filter(t => t.status === 'completed').length;

  const activeQueueChip: Record<QueueKey, { label: string; cls: string } | null> = {
    all: null,
    in_progress: { label: 'Filtered: In Progress onboarding', cls: 'bg-cyan-50 text-cyan-700 ring-1 ring-cyan-200' },
    not_started: { label: 'Filtered: Onboarding not started', cls: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200' },
    overdue: { label: 'Filtered: Employees with overdue tasks', cls: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' },
    completed: { label: 'Filtered: Onboarding completed', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' },
  };

  /* Show Add Form */
  const handleShowAddForm = () => {
    setForm(initialForm);
    setEditingId(null);
    setShowForm(true);
    setTimeout(() => {
      document.getElementById('crud-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  };

  /* Show Edit Form */
  const handleShowEditForm = (task: OnboardingTask) => {
    setForm({
      employeeId: task.employeeId,
      task: task.task,
      category: task.category,
      dueDate: task.dueDate ? new Date(task.dueDate).toISOString().split('T')[0] : '',
      notes: task.notes || '',
      status: task.status,
      priority: (task as unknown as Record<string, unknown>).priority as string || 'medium',
      kra: (task as unknown as Record<string, unknown>).kra as string || '',
      trainingModule: (task as unknown as Record<string, unknown>).trainingModule as string || '',
      mentorEmployeeId: (task as unknown as Record<string, unknown>).mentorEmployeeId as string || '',
    });
    setEditingId(task.id);
    setShowForm(true);
    setTimeout(() => {
      document.getElementById('crud-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  };

  /* Cancel Form */
  const handleCancelForm = () => {
    setShowForm(false);
    setEditingId(null);
    setForm(initialForm);
  };

  /* Submit Form */
  const handleSubmit = async () => {
    if (!form.task || !form.category) {
      toast.error('Please fill in required fields: Task, Category');
      return;
    }
    if (!editingId && !form.employeeId) {
      toast.error('Please select an employee');
      return;
    }

    try {
      setSubmitting(true);
      const headers = getAuthHeaders();

      if (editingId) {
        const res = await fetch(`/api/onboarding/${editingId}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            task: form.task,
            category: form.category,
            status: form.status,
            dueDate: form.dueDate || null,
            notes: form.notes || null,
            priority: form.priority,
            kra: form.kra || null,
            trainingModule: form.trainingModule || null,
            mentorEmployeeId: form.mentorEmployeeId || null,
          }),
        });
        if (!res.ok) { const d = await res.json(); throw new Error(d.error || 'Failed'); }
        toast.success('Task updated successfully');
      } else {
        const res = await fetch('/api/onboarding', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            employeeId: form.employeeId,
            task: form.task,
            category: form.category,
            dueDate: form.dueDate || null,
            notes: form.notes || null,
            assignedBy: user?.name,
            priority: form.priority,
            kra: form.kra || null,
            trainingModule: form.trainingModule || null,
            mentorEmployeeId: form.mentorEmployeeId || null,
          }),
        });
        if (!res.ok) { const d = await res.json(); throw new Error(d.error || 'Failed'); }
        toast.success('Task created successfully');
      }

      handleCancelForm();
      fetchData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setSubmitting(false);
    }
  };

  /* Delete Task */
  const handleDelete = async (id: string) => {
    try {
      setDeleting(true);
      const res = await fetch(`/api/onboarding/${id}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || 'Failed'); }
      toast.success('Task deleted successfully');
      setDeleteConfirmId(null);
      fetchData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete task');
    } finally {
      setDeleting(false);
    }
  };

  /* Mark Complete */
  const handleMarkComplete = async (id: string) => {
    try {
      setCompletingId(id);
      const res = await fetch(`/api/onboarding/${id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ status: 'completed' }),
      });
      if (!res.ok) throw new Error('Failed');
      toast.success('Task marked as completed');
      fetchData();
    } catch {
      toast.error('Failed to complete task');
    } finally {
      setCompletingId(null);
    }
  };

  const colCount = 7;
  const resetFilters = () => {
    setFDept(''); setFManager(''); setFWorkMode(''); setFEmpType(''); setFDojFrom(''); setFDojTo(''); setFBgv(''); setFObStatus(''); setQueue('all');
  };
  const hasActiveFilters = Boolean(fDept || fManager || fWorkMode || fEmpType || fDojFrom || fDojTo || fBgv || fObStatus || queue !== 'all');

  return (
    <div className="space-y-6">
      {/* Task 156 — header actions (moved from the old in-content banner; the shell now renders the SmartHR banner) */}
      {isManagerial && (
        <div className="flex items-center justify-between gap-2 flex-wrap -mt-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Link
              href="/onboarding/list"
              className="inline-flex items-center gap-1.5 bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-sm text-xs font-semibold rounded-lg px-3 py-2 transition-colors"
            >
              Employee Onboarding List
            </Link>
            <Link
              href="/onboarding/tasks"
              className="inline-flex items-center gap-1.5 bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-sm text-xs font-semibold rounded-lg px-3 py-2 transition-colors"
            >
              Task Work Queue
            </Link>
            <Link
              href="/onboarding/templates"
              className="inline-flex items-center gap-1.5 bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-sm text-xs font-semibold rounded-lg px-3 py-2 transition-colors"
            >
              Templates
            </Link>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={handleShowAddForm}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-[#FF9B44] to-[#FFC107] text-white text-sm font-semibold shadow-sm hover:opacity-90 transition-all"
            >
              <FiPlus className="w-4 h-4" />
              Add Task
            </button>
          </div>
        </div>
      )}

      {/* Module Tips */}
      <ModuleTips
        moduleKey="onboarding"
        title="Onboarding Tips"
        tips={onboardingTips}
        userRole={user?.role}
      />

      {/* Metric cards — employee funnel (clickable) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <StatCard label="Total Onboarding" value={empCounts.total} sub="Employees in onboarding scope" icon={<FiGrid className="w-5 h-5" />} bg="bg-[#3A57C4]/10 text-[#3A57C4]" ring="ring-[#3A57C4]/20" onClick={() => { resetFilters(); setQueue('all'); }} clickableHint="Show all" />
        <StatCard label="In Progress" value={empCounts.inProgress} sub="Active onboarding journeys" icon={<FiUserCheck className="w-5 h-5" />} bg="bg-[#009EFB]/10 text-[#009EFB]" ring="ring-[#009EFB]/20" onClick={() => { resetFilters(); setQueue('in_progress'); }} clickableHint="Filter list" />
        <StatCard label="Tasks Pending" value={empCounts.pending} sub="Not started yet" icon={<FiClock className="w-5 h-5" />} bg="bg-[#FF9B44]/15 text-[#FF9B44]" ring="ring-[#FF9B44]/20" onClick={() => { resetFilters(); setQueue('not_started'); }} clickableHint="Filter list" />
        <StatCard label="Tasks Overdue" value={empCounts.overdue} sub="Employees with overdue work" icon={<FiAlertTriangle className="w-5 h-5" />} bg="bg-rose-50 text-rose-600" ring="ring-rose-200" onClick={() => { resetFilters(); setQueue('overdue'); }} clickableHint="Filter list" />
        <StatCard label="Onboarding Completed" value={empCounts.completed} sub="Fully closed onboarding" icon={<FiCheck className="w-5 h-5" />} bg="bg-[#10B981]/10 text-[#10B981]" ring="ring-[#10B981]/20" onClick={() => { resetFilters(); setQueue('completed'); }} clickableHint="Filter list" />
      </div>

      {/* Metric cards — task queues (route to dedicated screens) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label="Documents Pending" value={catPending.documents} sub="Joining documents & HR docs" icon={<FileCheck2 className="w-5 h-5" />} bg="bg-indigo-50 text-indigo-600" ring="ring-indigo-200" onClick={() => window.location.assign('/onboarding/joining-documents')} clickableHint="Open documents" />
        <StatCard label="IT Setup Pending" value={catPending.it} sub="Assets, accounts, access" icon={<MonitorSmartphone className="w-5 h-5" />} bg="bg-teal-50 text-teal-600" ring="ring-teal-200" onClick={() => window.location.assign('/onboarding/assets')} clickableHint="Open asset queue" />
        <StatCard label="Training Pending" value={catPending.training} sub="Orientation & modules" icon={<GraduationCap className="w-5 h-5" />} bg="bg-amber-50 text-amber-600" ring="ring-amber-200" onClick={() => window.location.assign('/onboarding/training')} clickableHint="Open training" />
        <StatCard label="Policy Pending" value={catPending.policy} sub="Compliance acknowledgements" icon={<ShieldCheck className="w-5 h-5" />} bg="bg-rose-50 text-rose-600" ring="ring-rose-200" onClick={() => window.location.assign('/onboarding/policies')} clickableHint="Open policies" />
      </div>

      {/* Static module links — always visible, independent of task counts */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-thb-border bg-white px-4 py-3 shadow-sm">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-thb-text-muted">Quick links</span>
        {[
          { href: '/onboarding/joining-documents', label: 'Documents', icon: <FiFileText className="w-3.5 h-3.5" /> },
          { href: '/onboarding/assets', label: 'IT & Assets', icon: <FiSettings className="w-3.5 h-3.5" /> },
          { href: '/onboarding/training', label: 'Training', icon: <GraduationCap className="w-3.5 h-3.5" /> },
          { href: '/onboarding/policies', label: 'Policies', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
          { href: '/onboarding/finance', label: 'Finance', icon: <FiDollarSign className="w-3.5 h-3.5" /> },
          { href: '/onboarding/follow-ups', label: 'Follow-ups', icon: <FiBell className="w-3.5 h-3.5" /> },
          { href: '/onboarding/completion', label: 'Completion', icon: <FiCheckSquare className="w-3.5 h-3.5" /> },
          { href: '/bgv-dashboard', label: 'BGV gate', icon: <FiShield className="w-3.5 h-3.5" /> },
        ].map(l => (
          <Link key={l.href} href={l.href}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700">
            {l.icon} {l.label}
          </Link>
        ))}
      </div>

      {/* Needs-action queue */}
      {needsAction.length > 0 && (
        <Panel
          title="Needs Action"
          icon={<FiAlertTriangle className="w-4 h-4" />}
          accent="text-rose-500"
          action={<span className="text-[10px] px-2 py-1 rounded-full bg-rose-50 text-rose-600 font-medium">{needsAction.length} employee{needsAction.length === 1 ? '' : 's'} blocked or overdue</span>}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {needsAction.map(({ row, action }) => (
              <Link key={row.id} href={`/onboarding/employees/${row.id}`}
                className="group flex items-center justify-between gap-3 rounded-lg border border-rose-100 bg-rose-50/40 px-4 py-3 hover:border-rose-300 hover:bg-rose-50">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-thb-text-primary">{row.name} <span className="font-normal text-thb-text-muted">· {row.employeeId}</span></p>
                  <p className="mt-0.5 text-xs font-medium text-rose-600">{action}</p>
                  <p className="mt-0.5 text-[11px] text-thb-text-muted">Owner: {row.manager || 'HR'} · DOJ {formatDate(row.dateOfJoining)}</p>
                </div>
                <FiChevronRight className="w-4 h-4 flex-shrink-0 text-rose-400 group-hover:text-rose-600" />
              </Link>
            ))}
          </div>
        </Panel>
      )}

      {/* Module Workflow */}
      <ModuleWorkflow
        moduleKey="onboarding"
        title="How to Onboard a New Employee"
        subtitle="Follow this workflow to set up a new hire for success"
        steps={onboardingWorkflowSteps}
        accentColor="emerald"
        userRole={user?.role}
      />

      {/* Employee filter bar */}
      {isManagerial && (
        <Panel
          title="Employee Onboarding"
          icon={<FiUserCheck className="w-4 h-4" />}
          accent="text-emerald-500"
          action={
            <span className="flex items-center gap-2">
              {activeQueueChip[queue] && (
                <button onClick={() => setQueue('all')} className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${activeQueueChip[queue]!.cls}`}>
                  {activeQueueChip[queue]!.label} <FiX className="w-3 h-3" />
                </button>
              )}
              {hasActiveFilters && (
                <button onClick={resetFilters} className="rounded-lg border border-thb-border px-2.5 py-1 text-[11px] font-semibold text-thb-text-secondary hover:bg-slate-50">Clear filters</button>
              )}
              <Link href="/onboarding/list" className="inline-flex items-center gap-1 text-xs font-semibold text-[#3A57C4] hover:underline">Full list <FiExternalLink className="w-3 h-3" /></Link>
            </span>
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            <select value={fDept} onChange={e => setFDept(e.target.value)} className="rounded-lg border border-thb-border px-2.5 py-1.5 text-xs bg-white" title="Department">
              <option value="">All departments</option>
              {deptOptions.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
            <select value={fManager} onChange={e => setFManager(e.target.value)} className="rounded-lg border border-thb-border px-2.5 py-1.5 text-xs bg-white" title="Manager">
              <option value="">All managers</option>
              {managerOptions.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
            <select value={fEmpType} onChange={e => setFEmpType(e.target.value)} className="rounded-lg border border-thb-border px-2.5 py-1.5 text-xs bg-white" title="Employee type">
              <option value="">All types</option>
              {empTypeOptions.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <select value={fWorkMode} onChange={e => setFWorkMode(e.target.value)} className="rounded-lg border border-thb-border px-2.5 py-1.5 text-xs bg-white" title="Work mode">
              <option value="">All work modes</option>
              {workModeOptions.map(w => <option key={w} value={w}>{w}</option>)}
            </select>
            <select value={fBgv} onChange={e => setFBgv(e.target.value)} className="rounded-lg border border-thb-border px-2.5 py-1.5 text-xs bg-white" title="BGV state">
              <option value="">All BGV states</option>
              <option value="none">No BGV link</option>
              <option value="in_progress">BGV in progress</option>
              <option value="cleared">BGV cleared</option>
              <option value="failed">BGV failed</option>
            </select>
            <select value={fObStatus} onChange={e => setFObStatus(e.target.value)} className="rounded-lg border border-thb-border px-2.5 py-1.5 text-xs bg-white" title="Onboarding status">
              <option value="">All onboarding states</option>
              <option value="not_started">Not Started</option>
              <option value="in_progress">In Progress</option>
              <option value="provisional">Provisional</option>
              <option value="completed">Completed</option>
            </select>
            <span className="inline-flex items-center gap-1 text-[11px] text-thb-text-muted">DOJ</span>
            <input type="date" value={fDojFrom} onChange={e => setFDojFrom(e.target.value)} className="rounded-lg border border-thb-border px-2 py-1.5 text-xs" title="Joining from" />
            <span className="text-[11px] text-thb-text-muted">to</span>
            <input type="date" value={fDojTo} onChange={e => setFDojTo(e.target.value)} className="rounded-lg border border-thb-border px-2 py-1.5 text-xs" title="Joining to" />
          </div>

          {/* Employee mini-table */}
          <div className="mt-4 overflow-x-auto rounded-lg border border-thb-border">
            <table className="w-full">
              <thead>
                <tr className="border-b border-thb-border bg-slate-50/50">
                  <th className="text-left px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider">Employee</th>
                  <th className="text-left px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider">Department</th>
                  <th className="text-left px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider">DOJ</th>
                  <th className="text-left px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider">Manager</th>
                  <th className="text-left px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider">Tasks</th>
                  <th className="text-left px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider">State</th>
                  <th className="text-left px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider">BGV</th>
                  <th className="text-right px-3 py-2 text-[11px] font-semibold text-thb-text-secondary uppercase tracking-wider">Profile</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 4 }).map((_, i) => (
                    <tr key={i} className="border-b border-thb-border/50 animate-pulse">
                      <td className="px-3 py-2.5"><div className="h-3 w-36 bg-slate-200 rounded" /></td>
                      <td className="px-3 py-2.5"><div className="h-3 w-24 bg-slate-200 rounded" /></td>
                      <td className="px-3 py-2.5"><div className="h-3 w-20 bg-slate-200 rounded" /></td>
                      <td className="px-3 py-2.5"><div className="h-3 w-24 bg-slate-200 rounded" /></td>
                      <td className="px-3 py-2.5"><div className="h-3 w-16 bg-slate-200 rounded" /></td>
                      <td className="px-3 py-2.5"><div className="h-4 w-20 bg-slate-200 rounded-full" /></td>
                      <td className="px-3 py-2.5"><div className="h-4 w-20 bg-slate-200 rounded-full" /></td>
                      <td className="px-3 py-2.5"><div className="h-3 w-14 bg-slate-200 rounded ml-auto" /></td>
                    </tr>
                  ))
                ) : filteredEmpRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-3 py-8 text-center">
                      <FiUserPlus className="w-8 h-8 text-thb-text-muted mx-auto mb-2" />
                      <p className="text-sm text-thb-text-secondary font-medium">No onboarding employees match</p>
                      <p className="text-xs text-thb-text-muted mt-1">{empRows.length ? 'Adjust or clear the filters above.' : 'Onboarding employees appear once created from preboarding or Employees.'}</p>
                    </td>
                  </tr>
                ) : (
                  filteredEmpRows.slice(0, 10).map(r => {
                    const st = onboardingStateChip(r.onboardingStatus);
                    const bg = bgvChip(r.bgvStatus);
                    return (
                      <tr key={r.id} className="border-b border-thb-border/50 hover:bg-slate-50/50 transition-colors">
                        <td className="px-3 py-2.5">
                          <p className="text-sm font-medium text-thb-text-primary">{r.name}</p>
                          <p className="text-[11px] text-thb-text-muted">{r.employeeId}{r.designation ? ` · ${r.designation}` : ''}</p>
                        </td>
                        <td className="px-3 py-2.5 text-sm text-thb-text-secondary">{r.department || '—'}</td>
                        <td className="px-3 py-2.5 text-sm text-thb-text-secondary">{formatDate(r.dateOfJoining)}</td>
                        <td className="px-3 py-2.5 text-sm text-thb-text-secondary">{r.manager || '—'}</td>
                        <td className="px-3 py-2.5">
                          <span className="text-xs font-semibold text-thb-text-primary">{r.tasksCompleted}/{r.tasksTotal}</span>
                          {r.tasksOverdue > 0 && <span className="ml-1.5 rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-600">{r.tasksOverdue} overdue</span>}
                        </td>
                        <td className="px-3 py-2.5"><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${st.cls}`}>{st.label}</span></td>
                        <td className="px-3 py-2.5"><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${bg.cls}`}>{bg.label}</span></td>
                        <td className="px-3 py-2.5 text-right">
                          <Link href={`/onboarding/employees/${r.id}`} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700">
                            View <FiExternalLink className="w-3 h-3" />
                          </Link>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            {filteredEmpRows.length > 10 && (
              <div className="border-t border-thb-border px-3 py-2 text-right text-[11px] text-thb-text-muted">
                Showing 10 of {filteredEmpRows.length} — open the full list for search, bulk actions and pagination.
              </div>
            )}
          </div>
        </Panel>
      )}

      {/* Summary Cards — shared SmartHR StatCard (Task 156-b) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard
          label="Total Tasks"
          value={totalTasks}
          sub="All onboarding tasks"
          icon={<FiGrid className="w-5 h-5" />}
          bg="bg-[#3A57C4]/10 text-[#3A57C4]"
          ring="ring-[#3A57C4]/20"
        />
        <StatCard
          label="Pending"
          value={pendingCount}
          sub="Awaiting completion"
          icon={<FiClock className="w-5 h-5" />}
          bg="bg-[#FF9B44]/15 text-[#FF9B44]"
          ring="ring-[#FF9B44]/20"
        />
        <StatCard
          label="In Progress"
          value={inProgressCount}
          sub="Currently being worked on"
          icon={<FiEdit2 className="w-5 h-5" />}
          bg="bg-[#009EFB]/10 text-[#009EFB]"
          ring="ring-[#009EFB]/20"
        />
        <StatCard
          label="Completed"
          value={completedCount}
          sub="Marked as done"
          icon={<FiCheck className="w-5 h-5" />}
          bg="bg-[#10B981]/10 text-[#10B981]"
          ring="ring-[#10B981]/20"
        />
      </div>

      {/* Search & Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-thb-text-muted" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search tasks, employees..."
            className="w-full pl-10 pr-4 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400"
          />
        </div>
        <div className="flex items-center gap-2">
          <FiFilter className="w-4 h-4 text-thb-text-muted" />
          <select value={filterCategory} onChange={e => setFilterCategory(e.target.value)} className="px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400">
            <option value="">All Categories</option>
            <option value="general">General</option>
            <option value="documentation">Documentation</option>
            <option value="it_setup">IT Setup</option>
            <option value="training">Training</option>
            <option value="compliance">Compliance</option>
            <option value="hr_docs">HR Docs</option>
            <option value="introduction">Introduction</option>
            <option value="buddy_setup">Buddy Setup</option>
            <option value="payroll_setup">Payroll Setup</option>
            <option value="project_allocation">Project Allocation</option>
            <option value="follow_up">Follow-up</option>
          </select>
          <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} className="px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400">
            <option value="">All Status</option>
            <option value="pending">Pending</option>
            <option value="in_progress">In Progress</option>
            <option value="submitted">Submitted</option>
            <option value="completed">Completed</option>
            <option value="skipped">Skipped</option>
            <option value="blocked">Blocked</option>
            <option value="waived">Waived</option>
          </select>
          <Link href="/onboarding/tasks" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-thb-border bg-white px-3 py-2.5 text-xs font-semibold text-thb-text-secondary hover:bg-slate-50">
            Open work queue <FiExternalLink className="w-3 h-3" />
          </Link>
        </div>
      </div>

      {/* Embedded CRUD Form */}
      {showForm && (
        <div id="crud-form" className="thb-card border-l-4 border-l-green-500 animate-slide-in-down">
          <div className="p-6">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-lg font-semibold text-thb-text-primary">
                {editingId ? 'Edit Task' : 'Add New Task'}
              </h2>
              <button onClick={handleCancelForm} className="p-2 rounded-lg text-thb-text-muted hover:text-thb-text-primary hover:bg-slate-100 transition-colors">
                <FiX className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">Employee {!editingId && '*'}</label>
                <select
                  value={form.employeeId}
                  onChange={e => setForm(p => ({ ...p, employeeId: e.target.value }))}
                  disabled={!!editingId}
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400 disabled:bg-slate-50 disabled:text-thb-text-muted"
                >
                  <option value="">Select Employee</option>
                  {employees.map(emp => (
                    <option key={emp.id} value={emp.id}>
                      {emp.firstName} {emp.lastName} ({emp.employeeId})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">Task <span className="text-red-500 font-bold">*</span></label>
                <input
                  type="text"
                  value={form.task}
                  onChange={e => setForm(p => ({ ...p, task: e.target.value }))}
                  placeholder="e.g., Complete IT orientation"
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">Category <span className="text-red-500 font-bold">*</span></label>
                <select
                  value={form.category}
                  onChange={e => setForm(p => ({ ...p, category: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400"
                >
                  <option value="general">General</option>
                  <option value="documentation">Documentation</option>
                  <option value="it_setup">IT Setup</option>
                  <option value="training">Training</option>
                  <option value="compliance">Compliance</option>
                  <option value="hr_docs">HR Docs</option>
                  <option value="introduction">Introduction</option>
                  <option value="buddy_setup">Buddy Setup</option>
                  <option value="payroll_setup">Payroll Setup</option>
                  <option value="project_allocation">Project Allocation</option>
                  <option value="follow_up">Follow-up</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">Due Date</label>
                <input
                  type="date"
                  value={form.dueDate}
                  onChange={e => setForm(p => ({ ...p, dueDate: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400"
                />
              </div>
              {editingId && (
                <div>
                  <label className="block text-xs font-medium text-thb-text-secondary mb-1">Status</label>
                  <select
                    value={form.status}
                    onChange={e => setForm(p => ({ ...p, status: e.target.value }))}
                    className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400"
                  >
                    <option value="pending">Pending</option>
                    <option value="in_progress">In Progress</option>
                    <option value="completed">Completed</option>
                    <option value="skipped">Skipped</option>
                    <option value="blocked">Blocked</option>
                    <option value="submitted">Submitted</option>
                    <option value="waived">Waived</option>
                  </select>
                </div>
              )}
              <div className={editingId ? '' : 'sm:col-span-2'}>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">Notes</label>
                <input
                  type="text"
                  value={form.notes}
                  onChange={e => setForm(p => ({ ...p, notes: e.target.value }))}
                  placeholder="Optional notes..."
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400"
                />
              </div>
              {/* ── Role Alignment ── */}
              <div>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">Priority</label>
                <select
                  value={form.priority}
                  onChange={e => setForm(p => ({ ...p, priority: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm bg-white"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">Training Module</label>
                <input
                  type="text"
                  value={form.trainingModule}
                  onChange={e => setForm(p => ({ ...p, trainingModule: e.target.value }))}
                  placeholder="e.g. Security Basics 101"
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">KRA (Key Responsibility Area)</label>
                <input
                  type="text"
                  value={form.kra}
                  onChange={e => setForm(p => ({ ...p, kra: e.target.value }))}
                  placeholder="e.g. Own the release pipeline"
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-green-500/20 focus:border-green-400"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-thb-text-secondary mb-1">Mentor / Check-in Owner</label>
                <select
                  value={form.mentorEmployeeId}
                  onChange={e => setForm(p => ({ ...p, mentorEmployeeId: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm bg-white"
                >
                  <option value="">None</option>
                  {(employees as unknown as Array<Record<string, unknown>>).map(emp => (
                    <option key={String(emp.id)} value={String(emp.id)}>{String(emp.firstName || '')} {String(emp.lastName || '')}{emp.employeeId ? ` (${String(emp.employeeId)})` : ''}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex items-center justify-end gap-3 mt-6 pt-4 border-t border-thb-border">
              <button onClick={handleCancelForm} className="px-4 py-2.5 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-slate-50 transition-colors">Cancel</button>
              <button onClick={handleSubmit} disabled={submitting} className="px-6 py-2.5 rounded-lg bg-green-500 text-white text-sm font-medium hover:bg-green-600 disabled:opacity-50 shadow-sm shadow-green-500/25 transition-colors">
                {submitting ? 'Saving...' : editingId ? 'Update' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Onboarding Progress Dashboard — SmartHR Panel (Task 156-b) */}
      {progress.rows.length > 0 && (
        <Panel
          title="Onboarding Progress"
          icon={<FiBarChart2 className="w-4 h-4" />}
          accent="text-[#10B981]"
          action={
            <span className="text-[10px] px-2 py-1 rounded-full bg-[#10B981]/10 text-[#10B981] font-medium">
              {progress.summary.fullyComplete}/{progress.summary.newHires} fully onboarded
            </span>
          }
        >
          <p className="text-xs text-slate-400 -mt-2 mb-4">
            Real-time completion for every new hire — {progress.summary.avgCompletion}% average, {progress.summary.overdueTasks} overdue task(s)
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {progress.rows.slice(0, 8).map((r) => (
              <div key={r.employeeId} className="rounded-lg border border-thb-border p-3">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <p className="text-xs font-semibold text-thb-text-primary truncate">{r.name} <span className="text-thb-text-muted font-normal">· {r.code}</span></p>
                  <span className={`text-xs font-bold ${r.completionPct === 100 ? 'text-emerald-600' : r.completionPct >= 50 ? 'text-amber-600' : 'text-slate-500'}`}>{r.completionPct}%</span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div className={`h-full rounded-full ${r.completionPct === 100 ? 'bg-emerald-500' : r.completionPct >= 50 ? 'bg-amber-400' : 'bg-teal-400'}`} style={{ width: `${r.completionPct}%` }} />
                </div>
                <p className="text-[10px] text-thb-text-muted mt-1.5">
                  {r.completed}/{r.total} done{r.overdue ? ` · ${r.overdue} overdue` : ''}{r.nextDue ? ` · next: ${r.nextDue.task.slice(0, 40)}${r.nextDue.task.length > 40 ? '…' : ''}` : ''}
                </p>
                {r.onboardingCompleted ? (
                  <p className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5 mt-1.5 w-max" title={r.onboardingCompletedAt ? `All tasks completed ${new Date(r.onboardingCompletedAt).toLocaleDateString('en-IN')}` : 'All tasks completed'}>
                    Onboarding completed{r.onboardingCompletedAt ? ` · ${new Date(r.onboardingCompletedAt).toLocaleDateString('en-IN')}` : ''}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        </Panel>
      )}

      {/* Tasks Table — SmartHR Panel (Task 156-b) */}
      <Panel
        title="Onboarding Tasks"
        icon={<FiFileText className="w-4 h-4" />}
        accent="text-[#3A57C4]"
      >
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-thb-border bg-slate-50/50">
                <th className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider">Employee</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider">Task</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider">Category</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider">Due Date</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider">Status</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider">Notes</th>
                {isAdmin && (
                  <th className="text-right px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider">Actions</th>
                )}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b border-thb-border/50 animate-pulse">
                    <td className="px-4 py-3"><div className="h-3 w-24 bg-slate-200 rounded" /></td>
                    <td className="px-4 py-3"><div className="h-3 w-32 bg-slate-200 rounded" /></td>
                    <td className="px-4 py-3"><div className="h-5 w-16 bg-slate-200 rounded-full" /></td>
                    <td className="px-4 py-3"><div className="h-3 w-20 bg-slate-200 rounded" /></td>
                    <td className="px-4 py-3"><div className="h-5 w-16 bg-slate-200 rounded-full" /></td>
                    <td className="px-4 py-3"><div className="h-3 w-20 bg-slate-200 rounded" /></td>
                    {isAdmin && <td className="px-4 py-3"><div className="h-3 w-16 bg-slate-200 rounded ml-auto" /></td>}
                  </tr>
                ))
              ) : filteredTasks.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-4 py-12 text-center">
                    <FiUserPlus className="w-10 h-10 text-thb-text-muted mx-auto mb-3" />
                    <p className="text-thb-text-secondary font-medium">No onboarding tasks found</p>
                    <p className="text-sm text-thb-text-muted mt-1">Create tasks to track new employee onboarding</p>
                  </td>
                </tr>
              ) : (
                filteredTasks.slice(0, 25).map(t => {
                  const statusBadge = getStatusBadge(t.status);
                  const categoryBadge = getCategoryBadge(t.category);
                  return (
                    <tr key={t.id} className="border-b border-thb-border/50 hover:bg-slate-50/50 transition-colors">
                      {deleteConfirmId === t.id ? (
                        <td colSpan={colCount} className="px-4 py-3 bg-red-50">
                          <div className="flex items-center justify-between">
                            <span className="text-sm text-red-700 font-medium">Are you sure you want to delete &quot;{t.task}&quot;?</span>
                            <div className="flex items-center gap-2">
                              <button onClick={() => handleDelete(t.id)} disabled={deleting} className="px-3 py-1.5 bg-red-500 text-white text-xs font-medium rounded-lg hover:bg-red-600 disabled:opacity-50 transition-colors">
                                {deleting ? 'Deleting...' : 'Confirm'}
                              </button>
                              <button onClick={() => setDeleteConfirmId(null)} className="px-3 py-1.5 border border-thb-border text-xs font-medium rounded-lg hover:bg-slate-50 transition-colors">Cancel</button>
                            </div>
                          </div>
                        </td>
                      ) : (
                        <>
                          <td className="px-4 py-3">
                            <p className="text-sm font-medium text-thb-text-primary">
                              {t.employee ? `${t.employee.firstName} ${t.employee.lastName}` : '—'}
                            </p>
                            {t.employee && <p className="text-xs text-thb-text-muted">{t.employee.employeeId}</p>}
                            {t.buddyEmployeeId && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded mt-1">
                                <FiUserCheck className="w-2.5 h-2.5" />
                                Buddy linked
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm text-thb-text-primary">
                            {t.task}
                            {t.templateId && (() => {
                              const tplName = templates.find((tpl) => tpl.id === t.templateId)?.name;
                              return (
                                <span
                                  className="ml-2 inline-flex items-center gap-0.5 text-[9px] font-medium text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded"
                                  title={`Generated from template ${t.templateId}`}
                                >
                                  <FiLink className="w-2.5 h-2.5" />
                                  {tplName ? `from: ${tplName}` : 'template'}
                                </span>
                              );
                            })()}
                            {t.preboardingCandidateId && (
                              <p className="text-[10px] text-thb-text-muted mt-0.5" title="Originating preboarding candidate">
                                preboarding linked
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3"><span className={categoryBadge.className}>{categoryBadge.label}</span></td>
                          <td className="px-4 py-3 text-sm text-thb-text-secondary">{formatDate(t.dueDate)}</td>
                          <td className="px-4 py-3"><span className={statusBadge.className}>{statusBadge.label}</span></td>
                          <td className="px-4 py-3 text-sm text-thb-text-secondary truncate max-w-[150px]">{t.notes || '—'}</td>
                          {isAdmin && (
                            <td className="px-4 py-3">
                              <div className="flex items-center justify-end gap-1">
                                {t.status !== 'completed' && (
                                  <button onClick={() => handleMarkComplete(t.id)} disabled={completingId === t.id} className="p-2 rounded-lg text-thb-text-muted hover:text-emerald-500 hover:bg-emerald-50 transition-colors" title="Mark Complete">
                                    <FiCheck className="w-4 h-4" />
                                  </button>
                                )}
                                <button onClick={() => handleShowEditForm(t)} className="p-2 rounded-lg text-thb-text-muted hover:text-green-500 hover:bg-green-50 transition-colors" title="Edit">
                                  <FiEdit2 className="w-4 h-4" />
                                </button>
                                <button onClick={() => setDeleteConfirmId(t.id)} className="p-2 rounded-lg text-thb-text-muted hover:text-red-500 hover:bg-red-50 transition-colors" title="Delete">
                                  <FiTrash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          )}
                        </>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          {filteredTasks.length > 25 && (
            <div className="border-t border-thb-border px-4 py-2 text-right text-[11px] text-thb-text-muted">
              Showing 25 of {filteredTasks.length} matching tasks — use the Task Work Queue for the full list.
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
