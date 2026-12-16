// Small shared presentational helpers for Onboarding 2.0.

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import type { NewHire } from '@/lib/onboarding2/mockData';

export const inputCls =
  'h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-sm transition-colors placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500';

export function ProgressBar({ value, className }: { value: number; className?: string }) {
  return (
    <div
      role="progressbar"
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className={`h-2 overflow-hidden rounded-full bg-slate-200 ${className ?? ''}`}
    >
      <div className="h-full rounded-full bg-emerald-500 transition-all duration-300" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}

const CHIP_STYLES: Record<string, string> = {
  pending: 'border-slate-200 bg-slate-100 text-slate-600',
  scheduled: 'border-slate-200 bg-slate-100 text-slate-600',
  todo: 'border-slate-200 bg-slate-100 text-slate-600',
  'not-started': 'border-slate-200 bg-slate-100 text-slate-600',
  submitted: 'border-amber-200 bg-amber-50 text-amber-700',
  sent: 'border-amber-200 bg-amber-50 text-amber-700',
  'in-progress': 'border-amber-200 bg-amber-50 text-amber-700',
  verified: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  acknowledged: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  completed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  done: 'border-emerald-200 bg-emerald-50 text-emerald-700',
};

export function Chip({ status }: { status: string }) {
  const cls = CHIP_STYLES[status] ?? CHIP_STYLES.pending;
  const label = status
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return (
    <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${cls}`}>
      {label}
    </span>
  );
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials = name
    .split(' ')
    .map((w) => w.charAt(0))
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-full bg-emerald-100 font-semibold text-emerald-700 ${
        className ?? 'h-9 w-9 text-xs'
      }`}
    >
      {initials || '?'}
    </span>
  );
}

export function StatusBadge({ status }: { status: NewHire['status'] }) {
  const map = {
    draft: { label: 'Draft', cls: 'border-slate-300 bg-slate-50 text-slate-600' },
    launched: { label: 'Launched', cls: 'border-emerald-300 bg-emerald-50 text-emerald-700' },
    completed: { label: 'Completed', cls: 'border-emerald-600 bg-emerald-100 text-emerald-800' },
  } as const;
  const m = map[status];
  return (
    <Badge variant="outline" className={`shrink-0 text-[10px] font-semibold ${m.cls}`}>
      {m.label}
    </Badge>
  );
}

export function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2">{children}</div>;
}

export function scrollbarCls() {
  return '[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300 [&::-webkit-scrollbar-track]:bg-transparent';
}
