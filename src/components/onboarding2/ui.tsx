'use client';

/**
 * Onboarding 2 — shared presentational pieces (mock-faithful).
 * Kicker + page title, journey stepper, stat cards, status badges,
 * progress bar, panel shell, empty state. All styling via Tailwind,
 * emerald accent matching the mock's clean HRMS look.
 */
import type { ReactNode } from 'react';
import Link from 'next/link';

export const SCREENS = [
  { key: 'dashboard', label: 'Overview', href: '/onboarding-2' },
  { key: 'assets', label: 'Assets & IT', href: '/onboarding-2/assets' },
  { key: 'manager-buddy', label: 'Manager & Buddy', href: '/onboarding-2/manager-buddy' },
  { key: 'policies', label: 'Policies', href: '/onboarding-2/policies' },
  { key: 'bgv', label: 'BGV Cases', href: '/onboarding-2/bgv' },
] as const;

export type ScreenKey = (typeof SCREENS)[number]['key'];

export function Onb2Header({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return <header className="flex flex-wrap items-start justify-between gap-4">
    <div>
      <p className="text-[11px] font-extrabold uppercase tracking-[0.16em] text-emerald-700">New employee journey</p>
      <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 sm:text-[27px]">{title}</h1>
      <p className="mt-1 max-w-3xl text-sm text-slate-500">{description}</p>
    </div>
    {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
  </header>;
}

export function Onb2Journey({ current }: { current: ScreenKey }) {
  return <nav aria-label="Onboarding 2 screens" className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-sm">
    <span className="mr-1.5 text-[10px] font-extrabold uppercase tracking-[0.12em] text-slate-400">Journey</span>
    {SCREENS.map((screen, index) => (
      <span key={screen.key} className="flex items-center gap-1.5">
        {index > 0 ? <span className="text-slate-300">→</span> : null}
        <Link
          href={screen.href}
          aria-current={current === screen.key ? 'page' : undefined}
          className={`rounded-full px-3 py-1.5 text-[11px] font-semibold transition-colors ${current === screen.key ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-700'}`}
        >{screen.label}</Link>
      </span>
    ))}
  </nav>;
}

export function Onb2Stat({ label, value, detail, tone = 'slate' }: { label: string; value: number | string; detail?: string; tone?: 'slate' | 'emerald' | 'amber' | 'rose' | 'blue' }) {
  const toneCls = { slate: 'text-slate-900', emerald: 'text-emerald-700', amber: 'text-amber-700', rose: 'text-rose-700', blue: 'text-blue-700' }[tone];
  return <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
    <span className="text-xs font-medium text-slate-500">{label}</span>
    <p className={`mt-2 text-3xl font-bold tracking-tight ${toneCls}`}>{value}</p>
    {detail ? <p className="mt-1 text-[11px] text-slate-500">{detail}</p> : null}
  </div>;
}

type Tone = 'green' | 'amber' | 'red' | 'blue' | 'neutral';
const TONE_CLS: Record<Tone, string> = {
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-700 ring-amber-200',
  red: 'bg-rose-50 text-rose-700 ring-rose-200',
  blue: 'bg-blue-50 text-blue-700 ring-blue-200',
  neutral: 'bg-slate-100 text-slate-600 ring-slate-200',
};

export function Onb2Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[10px] font-bold ring-1 ring-inset ${TONE_CLS[tone]}`}>{children}</span>;
}

export function bgvTone(status: string): Tone {
  if (status === 'passed') return 'green';
  if (status === 'failed') return 'red';
  if (status === 'in_progress') return 'amber';
  return 'neutral';
}
export function bgvLabel(status: string): string {
  return { passed: 'Passed', failed: 'Failed', in_progress: 'In progress', pending: 'Pending' }[status] || 'Pending';
}

export function Onb2Progress({ percent }: { percent: number }) {
  return <div className="flex items-center gap-2">
    <span className="w-9 text-right text-[11px] font-semibold text-slate-600">{percent}%</span>
    <div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${Math.min(100, percent)}%` }} /></div>
  </div>;
}

export function Onb2Panel({ title, subtitle, headerExtra, children, toolbar }: { title: string; subtitle?: string; headerExtra?: ReactNode; toolbar?: ReactNode; children: ReactNode }) {
  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
      <div>
        <h2 className="text-[15px] font-bold text-slate-900">{title}</h2>
        {subtitle ? <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p> : null}
      </div>
      {headerExtra}
    </div>
    {toolbar ? <div className="flex flex-wrap items-center gap-2.5 border-b border-slate-100 px-4 py-3 sm:px-5">{toolbar}</div> : null}
    {children}
  </section>;
}

export function Onb2Empty({ icon, title, hint }: { icon?: ReactNode; title: string; hint?: string }) {
  return <div className="px-4 py-14 text-center">
    {icon ? <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-400">{icon}</div> : null}
    <p className="text-sm font-semibold text-slate-700">{title}</p>
    {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
  </div>;
}

export function Onb2Note({ tone = 'blue', children }: { tone?: 'blue' | 'green' | 'red'; children: ReactNode }) {
  const cls = { blue: 'border-blue-100 bg-blue-50 text-blue-950', green: 'border-emerald-100 bg-emerald-50 text-emerald-950', red: 'border-rose-100 bg-rose-50 text-rose-950' }[tone];
  return <div className={`rounded-xl border px-4 py-3 text-xs leading-relaxed ${cls}`}>{children}</div>;
}

export function Onb2Spinner({ label = 'Loading…' }: { label?: string }) {
  return <div className="flex items-center justify-center gap-3 px-4 py-16 text-sm text-slate-500">
    <span className="h-5 w-5 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" aria-hidden />
    {label}
  </div>;
}

export function initials(name: string): string {
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase() || '').join('') || '?';
}

export function fmtDate(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtDateTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : `${d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
}
