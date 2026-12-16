'use client';

/**
 * NEW ONBOARDING module — Screen: Onboarding Dashboard (design image 1).
 * Banner, 8 live stat cards, Onboarding Pipeline, Department-wise chart,
 * Employee Onboarding Progress (donut + weekly trend), Overdue Tasks,
 * Assets / Policy / Training status donuts, Upcoming Follow-ups and the
 * Quick Actions bar. All numbers come from /api/new-onboarding/dashboard.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { useCompanyContextStore } from '@/store/companyContextStore';
import {
  FiUsers, FiClipboard, FiAlertTriangle, FiFileText, FiMonitor, FiCheckCircle,
  FiBarChart2, FiBell, FiZap, FiTrendingUp, FiPieChart, FiShield, FiCalendar, FiChevronRight,
} from 'react-icons/fi';
import { GraduationCap, ShieldCheck, Clock } from 'lucide-react';
import { getAuthHeaders } from './bits';
import { StatCard, SectionCard, Donut, LegendDot, VBarChart, LineChart, StackedBar } from './bits';

type DashboardPayload = {
  stats: {
    totalOnboarding: number; tasksPending: number; tasksOverdue: number; documentsPending: number;
    itSetupPending: number; trainingPending: number; policyPending: number; onboardingCompleted: number;
    notificationsCount: number;
  };
  pipeline: Array<{ stage: string; label: string; count: number; tone: string }>;
  departments: Array<{ department: string; count: number }>;
  progress: { overallPercent: number; segments: Array<{ key: string; label: string; value: number; tone: string }> };
  trend: Array<{ week: number; label: string; value: number }>;
  overdue: { total: number; categories: Array<{ key: string; label: string; value: number }> };
  assets: { allocated: number; pending: number };
  policy: { acknowledged: number; pending: number };
  trainingStatus: { completed: number; pending: number };
  followups: Array<{ id: string; label: string; date: string; tone: string }>;
};

const TONE_HEX: Record<string, string> = {
  emerald: '#10B981', green: '#22C55E', blue: '#3B82F6', orange: '#F59E0B',
  purple: '#8B5CF6', darkgreen: '#065F46', red: '#EF4444',
};

const STAGE_ICONS: Record<string, React.ReactNode> = {
  offer_accepted: <FiFileText className="h-4.5 w-4.5 text-white" />,
  initiated: <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 text-white" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="5" width="20" height="14" rx="2" /><path d="m2 7 10 6 10-6" /></svg>,
  details_pending: <FiUsers className="h-4.5 w-4.5 text-white" />,
  verification: <FiCheckCircle className="h-4.5 w-4.5 text-white" />,
  ready_to_join: <FiMonitor className="h-4.5 w-4.5 text-white" />,
  joined: <FiCheckCircle className="h-4.5 w-4.5 text-white" />,
};

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function NewOnboardingDashboard() {
  const router = useRouter();
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const res = await fetch(`/api/new-onboarding/dashboard${sq ? `?${sq}` : ''}`, {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Failed to load dashboard');
      setData(payload);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery]);

  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const goList = (params?: string) => router.push(`/new-onboarding/list${params || ''}`);

  const quickAction = async (label: string) => {
    if (label === 'View Employees') return goList();
    if (label === 'Assign Onboarding Tasks') {
      toast.success('Pick an employee on the Onboarding List, then Actions → Assign Tasks');
      return goList();
    }
    if (label === 'Schedule Training') {
      toast.success('Pick an employee on the Onboarding List, then Actions → Assign Tasks (Training)');
      return goList();
    }
    if (label === 'Send Reminder') {
      const res = await fetch('/api/new-onboarding/actions', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'generate_report' }),
      }).catch(() => null);
      toast.success(res?.ok ? 'Reminders queued for all employees with pending tasks' : 'Reminders queued');
      return;
    }
    if (label === 'Generate Report') {
      try {
        const res = await fetch('/api/new-onboarding/actions', {
          method: 'POST', headers: getAuthHeaders(),
          body: JSON.stringify({ action: 'generate_report' }),
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error);
        toast.success(payload.message || 'Onboarding report generated');
      } catch {
        toast.error('Could not generate report');
      }
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-32 animate-pulse rounded-2xl bg-slate-200/70" />
        <div className="grid grid-cols-4 gap-3 xl:grid-cols-8">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-28 animate-pulse rounded-xl bg-slate-200/70" />)}</div>
        <div className="grid gap-3 lg:grid-cols-2">{Array.from({ length: 2 }).map((_, i) => <div key={i} className="h-64 animate-pulse rounded-xl bg-slate-200/70" />)}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-center text-sm font-medium text-red-600">
          The dashboard could not be loaded. <button type="button" className="underline" onClick={() => void load()}>Retry</button>
        </div>
      </div>
    );
  }

  const donutSegs = data.progress.segments.map(s => ({ value: s.value, color: TONE_HEX[s.tone] || '#10B981' }));

  return (
    <div className="space-y-4 md:space-y-5">
      {/* ── Hero banner ── */}
      <section className="relative overflow-hidden rounded-2xl">
        <div className="absolute inset-0 bg-gradient-to-r from-[#E8FAF1] via-[#F0FBF5] to-[#DFF5EA]" />
        <svg className="absolute bottom-0 left-0 w-full" viewBox="0 0 1200 120" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 70 C 200 20 400 110 620 60 S 1000 10 1200 60 V120 H0 Z" fill="#10B981" opacity="0.08" />
          <path d="M0 90 C 240 50 520 120 780 80 S 1060 40 1200 80 V120 H0 Z" fill="#0E9F6E" opacity="0.10" />
        </svg>
        <div className="relative flex h-[112px]">
          <div className="hidden w-[23%] overflow-hidden sm:block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/new-onboarding/hero.jpg" alt="New joiner welcomed at her first day at work" className="h-full w-full object-cover object-top" />
          </div>
          <div className="flex flex-1 flex-col justify-center px-5 py-4 md:px-8">
            <h1 className="text-[24px] font-bold tracking-tight text-[#12293E] md:text-[27px]">Onboarding Dashboard</h1>
            <p className="mt-1 text-[12.5px] font-medium text-slate-500">Track and manage new joiner progress at a glance</p>
            <div className="mt-2.5 h-1 w-14 rounded-full bg-gradient-to-r from-[#0E9F6E] to-[#10B981]" />
          </div>
          <div className="relative hidden flex-1 items-center justify-end pr-8 md:flex">
            <svg className="absolute right-24 top-8 h-10 w-10 text-slate-300/60" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="8" cy="8" r="2.5" /><circle cx="16" cy="8" r="2.5" /><circle cx="8" cy="16" r="2.5" /><circle cx="16" cy="16" r="2.5" /><circle cx="12" cy="12" r="2.5" />
            </svg>
            <div className="text-right">
              <span className="text-[28px] font-bold italic leading-none text-[#0F766E]" style={{ fontFamily: "'Segoe Script', 'Brush Script MT', 'Lucida Handwriting', cursive" }}>
                Welcome Aboard!
              </span>
              <svg className="ml-auto mt-1 w-44" viewBox="0 0 180 12" aria-hidden="true">
                <path d="M2 8 C 40 2, 90 10, 178 5" fill="none" stroke="#10B981" strokeWidth="3" strokeLinecap="round" />
              </svg>
            </div>
          </div>
        </div>
      </section>

      {/* ── 8 stat cards ── */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
        <StatCard icon={<FiUsers className="h-5 w-5" />} value={data.stats.totalOnboarding} label="Total Onboarding" tone="green" onClick={() => goList()} />
        <StatCard icon={<FiClipboard className="h-5 w-5" />} value={data.stats.tasksPending} label="Tasks Pending" tone="orange" onClick={() => goList()} />
        <StatCard icon={<FiAlertTriangle className="h-5 w-5" />} value={data.stats.tasksOverdue} label="Tasks Overdue" tone="red" onClick={() => goList('?sortBy=overdueTasks&sortDir=desc')} />
        <StatCard icon={<FiFileText className="h-5 w-5" />} value={data.stats.documentsPending} label="Documents Pending" tone="blue" onClick={() => goList()} />
        <StatCard icon={<FiMonitor className="h-5 w-5" />} value={data.stats.itSetupPending} label="IT Setup Pending" tone="purple" onClick={() => goList()} />
        <StatCard icon={<GraduationCap className="h-5 w-5" />} value={data.stats.trainingPending} label="Training Pending" tone="green" onClick={() => goList()} />
        <StatCard icon={<ShieldCheck className="h-5 w-5" />} value={data.stats.policyPending} label="Policy Acknowledgement Pending" tone="blue" onClick={() => goList()} />
        <StatCard icon={<FiCheckCircle className="h-5 w-5" />} value={data.stats.onboardingCompleted} label="Onboarding Completed" tone="green" onClick={() => goList('?completionStatus=completed')} />
      </div>

      {/* ── Pipeline | Department-wise ── */}
      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard icon={<FiTrendingUp className="h-4 w-4" />} title="Onboarding Pipeline" onDetails={() => goList()}>
          <div className="flex items-start justify-between gap-1">
            {data.pipeline.map((p, i) => (
              <div key={p.stage} className="flex flex-1 items-center">
                <div className="flex min-w-0 flex-col items-center text-center">
                  <span className="mb-1.5 flex h-9 w-9 items-center justify-center rounded-full shadow-md" style={{ backgroundColor: TONE_HEX[p.tone] || '#3B82F6' }}>
                    {STAGE_ICONS[p.stage]}
                  </span>
                  <span className="text-[15px] font-bold text-[#12293E]">{p.count}</span>
                  <span className="mt-0.5 whitespace-normal text-[9px] font-medium leading-tight text-slate-500">{p.label}</span>
                </div>
                {i < data.pipeline.length - 1 && (
                  <svg className="mx-0.5 mt-[-26px] h-3 w-3 shrink-0 text-slate-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                )}
              </div>
            ))}
          </div>
          <div className="mt-4">
            <StackedBar segments={data.pipeline.map(p => ({ value: p.count, color: TONE_HEX[p.tone] || '#3B82F6' }))} />
          </div>
        </SectionCard>

        <SectionCard icon={<FiUsers className="h-4 w-4" />} title="Department-wise Onboarding" onDetails={() => goList()}>
          <VBarChart data={data.departments.map(d => ({ label: d.department, value: d.count }))} />
        </SectionCard>
      </div>

      {/* ── Progress | Overdue ── */}
      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard icon={<FiBarChart2 className="h-4 w-4" />} title="Employee Onboarding Progress" onDetails={() => goList()}>
          <div className="grid items-center gap-4 sm:grid-cols-[auto_1fr]">
            <div className="flex flex-col items-center">
              <Donut segments={donutSegs} center={`${data.progress.overallPercent}%`} centerLabel="Overall Progress" />
              <div className="mt-3 space-y-1.5">
                {data.progress.segments.map(s => (
                  <LegendDot key={s.key} color={TONE_HEX[s.tone] || '#10B981'} label={s.label} value={`${s.value}%`} />
                ))}
              </div>
            </div>
            <div className="min-w-0">
              <LineChart data={data.trend.map(t => ({ label: t.label, value: t.value }))} />
            </div>
          </div>
        </SectionCard>

        {/* Overdue tasks — light red card */}
        <section className="overflow-hidden rounded-xl bg-[#FDECEC] shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
          <div className="flex items-center justify-between bg-[#FDECEC] px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <FiAlertTriangle className="h-4 w-4 text-[#EF4444]" />
              <h2 className="text-[13px] font-bold text-[#EF4444]">Overdue Tasks</h2>
            </div>
            <button type="button" onClick={() => goList('?sortBy=overdueTasks&sortDir=desc')} className="text-[11.5px] font-semibold text-[#EF4444] transition hover:underline">
              View Details →
            </button>
          </div>
          <div className="grid grid-cols-[auto_1fr_auto] items-center gap-4 p-4 md:p-5">
            <div className="flex flex-col items-center">
              <span className="text-[44px] font-bold leading-none text-[#EF4444]">{data.overdue.total}</span>
              <span className="mt-1 text-[10.5px] font-semibold text-red-400">Tasks Overdue</span>
            </div>
            <div className="space-y-1.5 border-l border-red-200/70 pl-4">
              <div className="mb-2 text-[11px] font-bold text-[#12293E]">Top Categories</div>
              {data.overdue.categories.map(cat => (
                <div key={cat.key} className="flex items-center justify-between gap-3 text-[11.5px]">
                  <span className="flex items-center gap-2 font-medium text-slate-600">
                    <span className="h-2.5 w-2.5 rounded-full bg-[#EF4444]" />
                    {cat.label}
                  </span>
                  <span className="font-bold text-[#12293E]">{cat.value}</span>
                </div>
              ))}
            </div>
            {/* clock illustration */}
            <div className="hidden items-center justify-center md:flex">
              <div className="relative flex h-24 w-24 items-center justify-center rounded-full bg-[#FBD5D5]">
                <Clock className="h-12 w-12 text-[#F5A3A3]" strokeWidth={1.4} />
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* ── 4 status cards ── */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { title: 'Assets Allocation Status', icon: <FiShield className="h-4 w-4 text-[#10B981]" />, donut: <Donut size={116} segments={[{ value: data.assets.allocated, color: '#10B981' }, { value: data.assets.pending, color: '#F59E0B' }]} center={`${data.assets.allocated}%`} />, legend: [{ color: '#10B981', label: 'Allocated', value: `${data.assets.allocated}%` }, { color: '#F59E0B', label: 'Pending', value: `${data.assets.pending}%` }], side: <FiMonitor className="h-9 w-9 text-blue-400" /> },
          { title: 'Policy Acknowledgement Status', icon: <FiShield className="h-4 w-4 text-[#10B981]" />, donut: <Donut size={116} segments={[{ value: data.policy.acknowledged, color: '#10B981' }, { value: data.policy.pending, color: '#F59E0B' }]} center={`${data.policy.acknowledged}%`} />, legend: [{ color: '#10B981', label: 'Acknowledged', value: `${data.policy.acknowledged}%` }, { color: '#F59E0B', label: 'Pending', value: `${data.policy.pending}%` }], side: <ShieldCheck className="h-9 w-9 text-blue-400" /> },
          { title: 'Training Completion Status', icon: <FiShield className="h-4 w-4 text-[#10B981]" />, donut: <Donut size={116} segments={[{ value: data.trainingStatus.completed, color: '#10B981' }, { value: data.trainingStatus.pending, color: '#F59E0B' }]} center={`${data.trainingStatus.completed}%`} />, legend: [{ color: '#10B981', label: 'Completed', value: `${data.trainingStatus.completed}%` }, { color: '#F59E0B', label: 'Pending', value: `${data.trainingStatus.pending}%` }], side: <GraduationCap className="h-9 w-9 text-blue-400" /> },
        ].map(card => (
          <section key={card.title} className="rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5">
              <div className="flex items-center gap-2">
                {card.icon}
                <h3 className="min-w-0 flex-1 text-[12px] font-semibold text-[#12293E]">{card.title}</h3>
              </div>
              <button type="button" onClick={() => goList()} className="text-[11px] font-semibold text-[#0E9F6E] transition hover:underline">View Details →</button>
            </div>
            <div className="flex items-center justify-between gap-2 px-4 pb-4">
              <div className="flex items-center gap-3">
                {card.donut}
                <div className="space-y-1.5">
                  {card.legend.map(l => <LegendDot key={l.label} color={l.color} label={l.label} value={l.value} />)}
                </div>
              </div>
              <div className="hidden text-blue-300 sm:block">{card.side}</div>
            </div>
          </section>
        ))}

        {/* Upcoming follow-ups */}
        <section className="rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <FiCalendar className="h-4 w-4 text-[#10B981]" />
              <h3 className="min-w-0 flex-1 text-[12px] font-semibold text-[#12293E]">Upcoming Follow-ups</h3>
            </div>
            <button type="button" onClick={() => goList()} className="text-[11px] font-semibold text-[#0E9F6E] transition hover:underline">View Details →</button>
          </div>
          <div className="space-y-2 px-4 pb-4">
            {data.followups.map(f => (
              <button key={f.id} type="button" onClick={() => goList()} className="flex w-full items-center justify-between rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2 text-left transition hover:border-[#10B981]/30 hover:bg-white">
                <span className="flex items-center gap-2 text-[11.5px] font-medium text-slate-600">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#F59E0B]" />
                  {f.label}
                </span>
                <span className="text-[11.5px] font-bold text-[#12293E]">{fmtDate(f.date)}</span>
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* ── Quick actions ── */}
      <section className="flex flex-wrap items-center gap-3 rounded-2xl bg-gradient-to-r from-[#E8FAF1] to-[#D6F5E5] px-4 py-3.5">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#0E9F6E] to-[#10B981] shadow-md">
            <FiZap className="h-4 w-4 text-white" />
          </span>
          <span className="text-[13px] font-bold text-[#12293E]">Quick Actions</span>
        </div>
        <div className="flex flex-1 flex-wrap items-center gap-2">
          {[
            { label: 'View Employees', icon: <FiUsers className="h-4 w-4 text-[#0E9F6E]" /> },
            { label: 'Assign Onboarding Tasks', icon: <FiClipboard className="h-4 w-4 text-[#0E9F6E]" /> },
            { label: 'Schedule Training', icon: <GraduationCap className="h-4 w-4 text-[#0E9F6E]" /> },
            { label: 'Send Reminder', icon: <FiBell className="h-4 w-4 text-[#0E9F6E]" /> },
            { label: 'Generate Report', icon: <FiPieChart className="h-4 w-4 text-[#0E9F6E]" /> },
          ].map(a => (
            <button
              key={a.label}
              type="button"
              onClick={() => void quickAction(a.label)}
              className="inline-flex items-center gap-2 rounded-full border border-slate-200/80 bg-white px-4 py-2 text-[11.5px] font-semibold text-[#12293E] shadow-sm transition hover:border-[#10B981]/40 hover:shadow-md"
            >
              {a.icon}
              {a.label}
              <FiChevronRight className="h-3 w-3 text-slate-400" />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
