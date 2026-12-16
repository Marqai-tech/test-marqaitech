'use client';

// ─────────────────────────────────────────────────────────────────────────────
// Onboarding Dashboard — pixel-faithful implementation of the approved design.
// Sections: hero banner → 8 stat cards → pipeline + department charts →
// progress + overdue → 4 status cards → quick actions.
// ─────────────────────────────────────────────────────────────────────────────

import { Great_Vibes } from 'next/font/google';
import Image from 'next/image';
import {
  ArrowRight, BadgeCheck, BarChart3, Bell, Calendar, Check, ChevronRight, ClipboardCheck,
  ClipboardList, FileCheck, GraduationCap, Laptop, Mail, Monitor, ShieldCheck,
  TriangleAlert, UserRound, Users, Zap,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { cn } from '@/lib/utils';
import { useOnboarding } from '@/lib/onboarding2/store';

const greatVibes = Great_Vibes({ weight: '400', subsets: ['latin'] });

/* ────────────────────────────── design tokens ───────────────────────────── */

const NAVY = '#16324A';
const GREEN = '#10B981';
const BLUE = '#3B82F6';
const ORANGE = '#F59E0B';
const PURPLE = '#A855F7';
const RED = '#DC2626';
const TEAL = '#14B8A6';

/* ──────────────────────────────── data ───────────────────────────────────── */

const STATS = [
  { icon: Users, value: '124', label: 'Total Onboarding', color: GREEN, tint: '#D1FAE5' },
  { icon: ClipboardCheck, value: '48', label: 'Tasks Pending', color: ORANGE, tint: '#FEF3C7' },
  { icon: TriangleAlert, value: '22', label: 'Tasks Overdue', color: '#EF4444', tint: '#FEE2E2' },
  { icon: FileCheck, value: '36', label: 'Documents Pending', color: BLUE, tint: '#DBEAFE' },
  { icon: Laptop, value: '18', label: 'IT Setup Pending', color: PURPLE, tint: '#F3E8FF' },
  { icon: GraduationCap, value: '20', label: 'Training Pending', color: TEAL, tint: '#CCFBF1' },
  { icon: ShieldCheck, value: '14', label: 'Policy Acknowledgement Pending', color: BLUE, tint: '#DBEAFE' },
  { icon: Check, value: '102', label: 'Onboarding Completed', color: GREEN, tint: '#D1FAE5' },
] as const;

const PIPELINE_STEPS = [
  { icon: FileCheck, label: 'Offer Accepted', value: 124, color: GREEN, tint: '#D1FAE5', solid: false },
  { icon: Mail, label: 'Onboarding Initiated', value: 118, color: BLUE, tint: '#DBEAFE', solid: false },
  { icon: UserRound, label: 'Details Pending', value: 56, color: ORANGE, tint: ORANGE, solid: true },
  { icon: BadgeCheck, label: 'Verification', value: 48, color: PURPLE, tint: PURPLE, solid: true },
  { icon: Laptop, label: 'Ready to Join', value: 22, color: GREEN, tint: GREEN, solid: true },
  { icon: Check, label: 'Joined', value: 102, color: '#059669', tint: '#059669', solid: true },
] as const;

// Segmented funnel bar — widths mirror the approved visual proportions.
const SEGMENTS = [
  { w: 17, color: '#00A864' },
  { w: 20, color: '#1878F0' },
  { w: 18, color: '#F09430' },
  { w: 18, color: '#8C64DC' },
  { w: 9, color: '#B4C828' },
  { w: 18, color: '#C8DCC8' },
] as const;

const DEPTS = [
  { label: 'Engineering', value: 52 },
  { label: 'Product', value: 38 },
  { label: 'Sales', value: 34 },
  { label: 'Marketing', value: 28 },
  { label: 'Operations', value: 24 },
] as const;

const OVERDUE_CATEGORIES = [
  { label: 'Document Submission', count: 8 },
  { label: 'Training Completion', count: 7 },
  { label: 'Policy Acknowledgement', count: 7 },
] as const;

const FOLLOWUPS = [
  { label: 'Document Verification', date: 'Dec 12' },
  { label: 'Training Reminder', date: 'Dec 13' },
  { label: 'Policy Confirmation', date: 'Dec 14' },
] as const;

/* ─────────────────────────────── charts ──────────────────────────────────── */

interface Segment {
  pct: number;
  color: string;
}

/** Donut with rounded caps and a small gap between segments (per design). */
function Donut({
  segments,
  size = 128,
  stroke = 16,
  centerTop,
  centerBottom,
  centerClass = 'text-[20px]',
  className,
  children,
}: {
  segments: Segment[];
  size?: number;
  stroke?: number;
  centerTop?: string;
  centerBottom?: string;
  centerClass?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const r = (size - stroke) / 2;
  const C = 2 * Math.PI * r;
  const gap = Math.min(6, (C / segments.reduce((a, s) => a + s.pct, 0)) * 0.35);
  let offset = 0;
  return (
    <div className={cn('relative shrink-0', className)} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={centerTop ? `${centerTop} donut chart` : 'donut chart'}>
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          {segments.map((s, i) => {
            const len = (s.pct / 100) * C - gap;
            const dash = `${Math.max(len, 2)} ${C - Math.max(len, 2)}`;
            const el = (
              <circle
                key={i}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={stroke}
                strokeLinecap="round"
                strokeDasharray={dash}
                strokeDashoffset={-offset}
              />
            );
            offset += (s.pct / 100) * C;
            return el;
          })}
        </g>
      </svg>
      {children ?? (
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={cn('font-bold leading-none text-[#0F2A3D]', centerClass)}>{centerTop}</span>
          {centerBottom && <span className="mt-1 text-[10.5px] leading-none text-slate-400">{centerBottom}</span>}
        </div>
      )}
    </div>
  );
}

/** Department-wise vertical bar chart (green gradient, rounded tops). */
function DeptChart() {
  const max = 60;
  return (
    <div className="flex items-end justify-between gap-5 px-2 pb-1 pt-2">
      {/* y-axis labels */}
      <div className="flex h-[120px] flex-col justify-between pb-[22px] text-[10px] leading-none text-slate-400">
        <span>60</span>
        <span>40</span>
        <span>20</span>
        <span>0</span>
      </div>
      <div className="flex h-[142px] flex-1 items-end justify-between gap-4 border-b border-slate-200 pb-0">
        {DEPTS.map((d) => (
          <div key={d.label} className="flex h-full w-full max-w-[46px] flex-col items-center justify-end">
            <span className="mb-1 text-[13px] font-bold leading-none text-[#0F2A3D]">{d.value}</span>
            <div
              className="w-full rounded-t-[5px] bg-gradient-to-b from-[#42CD8C] to-[#17B77E]"
              style={{ height: `${(d.value / max) * 118}px` }}
              aria-label={`${d.label}: ${d.value} onboardings`}
            />
          </div>
        ))}
      </div>
    </div>
  );
  {/* x-axis labels rendered by caller */}
}

/** Weekly completion trend line chart with area fill. */
function TrendChart() {
  const W = 260;
  const H = 130;
  const pad = { t: 8, b: 10, l: 30, r: 8 };
  const pts = [32, 58, 82, 100];
  const xs = pts.map((_, i) => pad.l + (i * (W - pad.l - pad.r)) / (pts.length - 1));
  const ys = pts.map((v) => pad.t + ((100 - v) / 100) * (H - pad.t - pad.b));
  const path = xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
  const area = `${path} L${xs[xs.length - 1]},${H - pad.b} L${xs[0]},${H - pad.b} Z`;
  const yTicks = [100, 75, 50, 25, 0];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-[130px] w-full" role="img" aria-label="Weekly onboarding progress trend">
      {yTicks.map((t) => {
        const y = pad.t + ((100 - t) / 100) * (H - pad.t - pad.b);
        return (
          <g key={t}>
            <line x1={pad.l - 4} y1={y} x2={W - pad.r} y2={y} stroke="#E2E8F0" strokeWidth="1" />
            <text x={pad.l - 8} y={y + 3} textAnchor="end" fontSize="8.5" fill="#94A3B8">{t}%</text>
          </g>
        );
      })}
      <path d={area} fill="#10B981" opacity="0.12" />
      <path d={path} fill="none" stroke="#10B981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      {xs.map((x, i) => (
        <g key={i}>
          {i === xs.length - 1 && <circle cx={x} cy={ys[i]} r="6.5" fill="#10B981" opacity="0.2" />}
          <circle cx={x} cy={ys[i]} r="4" fill={i === xs.length - 1 ? '#34D399' : '#10B981'} stroke="white" strokeWidth="1.5" />
        </g>
      ))}
      {['Week 1', 'Week 2', 'Week 3', 'Week 4'].map((l, i) => (
        <text key={l} x={xs[i]} y={H - 1} textAnchor="middle" fontSize="9" fill="#475569">{l}</text>
      ))}
    </svg>
  );
}

/* ─────────────────────────── shared card pieces ──────────────────────────── */

function NavyHeader({ icon: Icon, title }: { icon: React.ElementType; title: string }) {
  return (
    <div className="flex h-10 items-center justify-between rounded-t-[14px] px-4" style={{ background: NAVY }}>
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 text-emerald-400" />
        <h3 className="text-[14.5px] font-semibold text-white">{title}</h3>
      </div>
      <ViewDetails className="text-white/85" />
    </div>
  );
}

function ViewDetails({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={() => toast('Detailed view is part of the classic module', { icon: '›' })}
      className={cn('inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium transition-opacity hover:opacity-80', className)}
    >
      View Details <ArrowRight className="h-3.5 w-3.5" />
    </button>
  );
}

/* ─────────────────────────────── sections ────────────────────────────────── */

function Hero() {
  const setView = useOnboarding((s) => s.setView);
  return (
    <section
      aria-label="Onboarding dashboard hero"
      className="relative h-[172px] w-full overflow-hidden rounded-2xl bg-gradient-to-r from-[#CBEFE3] via-[#E0F6ED] to-[#F2FCF8] shadow-sm"
    >
      {/* photo, blended rightward */}
      <div className="absolute inset-y-0 left-0 w-[100px] [mask-image:linear-gradient(to_right,black_30%,transparent_82%)] sm:w-[170px] md:w-[248px]">
        <Image
          src="/onboarding2/hero-woman.png"
          alt="New joiner working on her laptop during onboarding"
          fill
          priority
          sizes="248px"
          className="object-cover object-[50%_18%]"
        />
      </div>
      {/* soft blend of the photo edge into the banner */}
      <div className="pointer-events-none absolute inset-y-0 left-[60px] w-[140px] bg-gradient-to-r from-transparent via-[#DCF2E8]/70 to-transparent sm:left-[110px] sm:w-[140px] md:left-[168px] md:w-[170px]" aria-hidden="true" />

      {/* decorative mint waves, bottom right */}
      <svg viewBox="0 0 420 172" className="pointer-events-none absolute bottom-0 right-0 h-full w-[420px] text-emerald-300/40" aria-hidden="true">
        <path d="M0 172 C 90 120 180 150 240 110 C 300 70 370 95 420 60 L 420 172 Z" fill="currentColor" opacity="0.35" />
        <path d="M60 172 C 150 130 240 155 300 125 C 350 100 400 118 420 100 L 420 172 Z" fill="currentColor" opacity="0.5" />
      </svg>

      {/* faint group icon far right */}
      <Users className="pointer-events-none absolute right-8 top-1/2 hidden h-[110px] w-[110px] -translate-y-1/2 text-emerald-500/[0.16] md:block" aria-hidden="true" strokeWidth={1.4} />

      {/* title block */}
      <button
        type="button"
        onClick={() => setView('home')}
        className="absolute left-[116px] top-1/2 -translate-y-1/2 cursor-default text-left sm:left-[186px] md:left-[264px]"
        aria-label="Onboarding Dashboard"
      >
        <h1 className="text-[19px] font-bold leading-tight tracking-tight text-[#0F2A3D] sm:text-[24px] md:text-[30px]">Onboarding Dashboard</h1>
        <p className="mt-0.5 line-clamp-2 max-w-[220px] text-[11.5px] text-slate-600 sm:max-w-none sm:text-[13px] md:text-[15px]">Track and manage new joiner progress at a glance</p>
        <span className="mt-2.5 block h-1 w-10 rounded-full" style={{ background: GREEN }} />
      </button>

      {/* handwritten welcome */}
      <div className="absolute right-[7%] top-[42px] hidden -rotate-6 md:block">
        <span className={cn(greatVibes.className, 'text-[38px] leading-none text-[#0E9F6E]')}>Welcome Aboard!</span>
        <svg viewBox="0 0 150 14" className="mt-0.5 w-[150px] text-emerald-400" aria-hidden="true">
          <path d="M2 9 C 40 2 80 13 148 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      </div>
    </section>
  );
}

function StatsRow() {
  return (
    <section aria-label="Onboarding statistics" className="grid grid-cols-2 gap-4 sm:grid-cols-4 xl:grid-cols-8">
      {STATS.map((s) => (
        <div
          key={s.label}
          className="flex flex-col items-center rounded-[14px] bg-white px-2 pb-3 pt-3.5 text-center shadow-[0_1px_3px_rgba(15,42,61,0.07)] transition-shadow hover:shadow-[0_4px_12px_rgba(15,42,61,0.12)]"
        >
          <span
            className="flex h-[52px] w-[52px] items-center justify-center rounded-full"
            style={{ background: s.tint }}
            aria-hidden="true"
          >
            <s.icon className="h-6 w-6" style={{ color: s.color }} strokeWidth={2} />
          </span>
          <span className="mt-1.5 text-[24px] font-bold leading-none text-[#0F2A3D]">{s.value}</span>
          <span className="mt-1.5 max-w-[132px] text-[11.5px] leading-[1.25] text-slate-500">{s.label}</span>
        </div>
      ))}
    </section>
  );
}

function PipelineCard() {
  return (
    <section aria-label="Onboarding pipeline" className="overflow-hidden rounded-[14px] bg-white shadow-[0_1px_3px_rgba(15,42,61,0.07)] xl:col-span-3">
      <NavyHeader icon={Users} title="Onboarding Pipeline" />
      <div className="px-4 pb-4 pt-5">
        <ol className="flex items-start justify-between">
          {PIPELINE_STEPS.map((step, i) => (
            <li key={step.label} className="flex items-start">
              {i > 0 && <ArrowRight className="mx-1 mt-3 h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />}
              <div className="flex w-[86px] flex-col items-center text-center">
                <span
                  className="flex h-10 w-10 items-center justify-center rounded-full"
                  style={{ background: step.solid ? step.color : step.tint }}
                  aria-hidden="true"
                >
                  <step.icon className="h-5 w-5" style={{ color: step.solid ? '#FFFFFF' : step.color }} strokeWidth={2} />
                </span>
                <span className="mt-2 text-[11px] leading-[1.2] text-slate-600">{step.label}</span>
                <span className="mt-1 text-[15px] font-bold leading-none text-[#0F2A3D]">{step.value}</span>
              </div>
            </li>
          ))}
        </ol>
        <div className="mt-4 flex h-2.5 w-full overflow-hidden rounded-full" role="img" aria-label="Pipeline stage distribution">
          {SEGMENTS.map((seg, i) => (
            <span key={i} style={{ width: `${seg.w}%`, background: seg.color }} />
          ))}
        </div>
      </div>
    </section>
  );
}

function DeptCard() {
  return (
    <section aria-label="Department-wise onboarding" className="overflow-hidden rounded-[14px] bg-white shadow-[0_1px_3px_rgba(15,42,61,0.07)] xl:col-span-2">
      <NavyHeader icon={Users} title="Department-wise Onboarding" />
      <div className="px-4 pb-4 pt-3">
        <DeptChart />
        <div className="mt-1.5 grid grid-cols-5 px-2 pl-[46px] text-center">
          {DEPTS.map((d) => (
            <span key={d.label} className="text-[11.5px] leading-tight text-slate-600">{d.label}</span>
          ))}
        </div>
      </div>
    </section>
  );
}

function ProgressCard() {
  return (
    <section aria-label="Employee onboarding progress" className="overflow-hidden rounded-[14px] bg-white shadow-[0_1px_3px_rgba(15,42,61,0.07)] xl:col-span-3">
      <NavyHeader icon={BarChart3} title="Employee Onboarding Progress" />
      <div className="flex flex-col items-center gap-4 px-4 pb-4 pt-4 sm:flex-row">
        {/* donut + legend */}
        <div className="flex shrink-0 items-center gap-4">
          <Donut
            segments={[
              { pct: 68, color: GREEN },
              { pct: 24, color: BLUE },
              { pct: 8, color: ORANGE },
            ]}
            size={124}
            stroke={16}
            centerTop="68%"
            centerBottom="Overall Progress"
            centerClass="text-[22px]"
          />
          <ul className="space-y-2.5 text-[12px]">
            {[
              { dot: GREEN, label: 'Completed', pct: '68%' },
              { dot: BLUE, label: 'In Progress', pct: '24%' },
              { dot: ORANGE, label: 'Pending', pct: '8%' },
            ].map((l) => (
              <li key={l.label} className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: l.dot }} aria-hidden="true" />
                <span className="text-slate-600">{l.label}</span>
                <span className="ml-3 font-semibold text-[#0F2A3D]">{l.pct}</span>
              </li>
            ))}
          </ul>
        </div>
        {/* trend */}
        <div className="min-w-0 flex-1 self-stretch pt-1">
          <TrendChart />
        </div>
      </div>
    </section>
  );
}

function OverdueCard() {
  return (
    <section
      aria-label="Overdue tasks"
      className="relative overflow-hidden rounded-[14px] border border-[#F5C8CE] bg-[#FEEEF2] shadow-[0_1px_3px_rgba(220,38,38,0.06)] xl:col-span-2"
    >
      {/* decorative clock */}
      <div className="pointer-events-none absolute -right-7 top-1/2 flex h-[124px] w-[124px] -translate-y-1/2 items-center justify-center rounded-full bg-[#FBD9DC]/50" aria-hidden="true">
        <svg viewBox="0 0 24 24" className="h-14 w-14 text-red-400/40" fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3.5 2" strokeLinecap="round" />
        </svg>
      </div>

      <div className="relative px-4 pb-4 pt-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <TriangleAlert className="h-5 w-5" style={{ color: RED }} aria-hidden="true" />
            <h3 className="text-[16.5px] font-bold" style={{ color: RED }}>Overdue Tasks</h3>
          </div>
          <ViewDetails className="text-[#DC2626]" />
        </div>

        <div className="mt-1.5 flex items-center gap-5">
          {/* big number */}
          <div className="shrink-0 pl-1">
            <p className="text-[52px] font-bold leading-none" style={{ color: RED }}>22</p>
            <p className="mt-1.5 text-[12.5px] font-medium text-slate-700">Tasks Overdue</p>
          </div>
          <span className="h-[86px] w-px shrink-0 bg-[#F5C8CE]" aria-hidden="true" />
          {/* categories (kept clear of the decorative clock on the right) */}
          <div className="min-w-0 flex-1 pr-[76px]">
            <p className="text-[13.5px] font-bold text-[#0F2A3D]">Top Categories</p>
            <ul className="mt-2 space-y-2">
              {OVERDUE_CATEGORIES.map((c) => (
                <li key={c.label} className="flex items-center gap-2 text-[12px]">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: RED }} aria-hidden="true" />
                  <span className="min-w-0 text-slate-700">{c.label}</span>
                  <span className="ml-auto shrink-0 font-bold text-[#0F2A3D]">{c.count}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

function StatusCard({
  title,
  icon: Icon,
  iconColor,
  iconTint,
  donutPct,
  legendA,
  legendB,
  decorative,
}: {
  title: string;
  icon: React.ElementType;
  iconColor: string;
  iconTint: string;
  donutPct: number;
  legendA: string;
  legendB: string;
  decorative: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="rounded-[12px] bg-white p-3.5 shadow-[0_1px_3px_rgba(15,42,61,0.07)]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md" style={{ background: iconTint }}>
            <Icon className="h-3.5 w-3.5" style={{ color: iconColor }} aria-hidden="true" />
          </span>
          <h3 className="text-[12.5px] font-bold leading-tight text-[#0F2A3D]">{title}</h3>
        </div>
        <ViewDetails className="ml-auto shrink-0 text-[#10B981]" />
      </div>
      <div className="mt-3 flex items-center gap-2.5">
        <Donut
          segments={[
            { pct: donutPct, color: GREEN },
            { pct: 100 - donutPct, color: ORANGE },
          ]}
          size={78}
          stroke={10.5}
          centerTop={`${donutPct}%`}
          centerClass="text-[14px]"
        />
        <ul className="min-w-0 flex-1 space-y-2 text-[11px]">
          <li className="flex items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: GREEN }} aria-hidden="true" />
            <span className="min-w-0 mr-1.5 text-slate-600">{legendA}</span>
            <span className="ml-auto shrink-0 font-semibold text-[#0F2A3D]">{donutPct}%</span>
          </li>
          <li className="flex items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: ORANGE }} aria-hidden="true" />
            <span className="min-w-0 mr-1.5 text-slate-600">{legendB}</span>
            <span className="ml-auto shrink-0 font-semibold text-[#0F2A3D]">{100 - donutPct}%</span>
          </li>
        </ul>
        <span className="shrink-0 self-center" aria-hidden="true">{decorative}</span>
      </div>
    </section>
  );
}

function FollowupsCard() {
  return (
    <section aria-label="Upcoming follow-ups" className="rounded-[12px] bg-white p-3.5 shadow-[0_1px_3px_rgba(15,42,61,0.07)]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#DBEAFE]">
            <Calendar className="h-3.5 w-3.5 text-[#3B82F6]" aria-hidden="true" />
          </span>
          <h3 className="text-[12.5px] font-bold leading-tight text-[#0F2A3D]">Upcoming Follow-ups</h3>
        </div>
        <ViewDetails className="ml-auto shrink-0 text-[#10B981]" />
      </div>
      <div className="mt-3 flex items-center gap-3">
        <span className="flex h-[52px] w-[52px] shrink-0 items-center justify-center" aria-hidden="true">
          <Calendar className="h-[52px] w-[52px] text-[#3B82F6]" strokeWidth={1.1} />
        </span>
        <ul className="min-w-0 flex-1 space-y-2.5">
          {FOLLOWUPS.map((f) => (
            <li key={f.label} className="flex items-center gap-2 text-[12px]">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: ORANGE }} aria-hidden="true" />
              <span className="truncate text-slate-700">{f.label}</span>
              <span className="ml-auto shrink-0 text-slate-400">{f.date}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function QuickActions() {
  const startWizard = useOnboarding((s) => s.startWizard);
  const setView = useOnboarding((s) => s.setView);
  const actions = [
    { icon: Users, color: GREEN, label: 'View Employees', onClick: () => setView('home') },
    { icon: ClipboardList, color: GREEN, label: 'Assign Onboarding Tasks', onClick: () => startWizard() },
    { icon: GraduationCap, color: BLUE, label: 'Schedule Training', onClick: () => toast('Training scheduler opens here', { icon: '🎓' }) },
    { icon: Bell, color: GREEN, label: 'Send Reminder', onClick: () => toast('Reminder sent to pending owners', { icon: '🔔' }) },
    { icon: BarChart3, color: GREEN, label: 'Generate Report', onClick: () => toast('Report generation queued', { icon: '📊' }) },
  ] as const;
  return (
    <section
      aria-label="Quick actions"
      className="relative overflow-hidden rounded-[14px] bg-gradient-to-r from-white via-[#EDFAF3] to-[#DDF9EF] px-4 py-3.5 shadow-[0_1px_3px_rgba(15,42,61,0.07)]"
    >
      <svg viewBox="0 0 300 70" className="pointer-events-none absolute bottom-0 right-0 h-full w-[300px] text-emerald-300/40" aria-hidden="true">
        <path d="M0 70 C 60 40 130 58 190 34 C 240 14 280 26 300 18 L 300 70 Z" fill="currentColor" opacity="0.4" />
        <path d="M80 70 C 150 46 220 60 300 40 L 300 70 Z" fill="currentColor" opacity="0.5" />
      </svg>
      <div className="relative flex flex-wrap items-center gap-3">
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#D1FAE5]" aria-hidden="true">
            <Zap className="h-5 w-5 text-[#10B981]" />
          </span>
          <h3 className="text-[16.5px] font-bold text-[#0F2A3D]">Quick Actions</h3>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2.5">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={a.onClick}
              className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-slate-700 shadow-sm transition-all hover:border-emerald-200 hover:shadow-md active:scale-[0.98]"
            >
              <a.icon className="h-4 w-4" style={{ color: a.color }} aria-hidden="true" />
              {a.label}
              <ChevronRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ──────────────────────────────── main ───────────────────────────────────── */

export default function DashboardView() {
  return (
    <div className="w-full bg-[#F1F5F9] pb-1">
      <div className="mx-auto w-full max-w-[1380px] space-y-4 px-3 py-4 lg:px-4">
        <Hero />
        <StatsRow />
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
          <PipelineCard />
          <DeptCard />
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
          <ProgressCard />
          <OverdueCard />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatusCard
            title="Assets Allocation Status"
            icon={Monitor}
            iconColor={BLUE}
            iconTint="#DBEAFE"
            donutPct={75}
            legendA="Allocated"
            legendB="Pending"
            decorative={
              <svg viewBox="0 0 48 48" className="h-10 w-10" fill="none" aria-hidden="true">
                <rect x="8" y="28" width="32" height="14" rx="3" fill="#3B82F6" opacity="0.9" />
                <rect x="8" y="28" width="32" height="5" rx="2.5" fill="#60A5FA" />
                <rect x="14" y="24" width="20" height="4" rx="2" fill="#2563EB" />
                <rect x="6" y="42" width="6" height="3" rx="1.5" fill="#2563EB" />
                <rect x="36" y="42" width="6" height="3" rx="1.5" fill="#2563EB" />
                <rect x="14" y="31" width="7" height="4" rx="1" fill="#BFDBFE" />
              </svg>
            }
          />
          <StatusCard
            title="Policy Acknowledgement Status"
            icon={ShieldCheck}
            iconColor={GREEN}
            iconTint="#D1FAE5"
            donutPct={82}
            legendA="Acknowledged"
            legendB="Pending"
            decorative={
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#D1FAE5]">
                <ShieldCheck className="h-6 w-6 text-[#10B981]" strokeWidth={1.8} />
              </span>
            }
          />
          <StatusCard
            title="Training Completion Status"
            icon={GraduationCap}
            iconColor={BLUE}
            iconTint="#DBEAFE"
            donutPct={79}
            legendA="Completed"
            legendB="Pending"
            decorative={<GraduationCap className="h-10 w-10 text-[#3B82F6]" strokeWidth={1.1} />}
          />
          <FollowupsCard />
        </div>
        <QuickActions />
      </div>
    </div>
  );
}
