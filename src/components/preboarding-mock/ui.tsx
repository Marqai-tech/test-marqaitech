'use client';

// ─────────────────────────────────────────────────────────────
// PREBOARDING REDESIGN — SHARED UI PRIMITIVES (mock)
// ─────────────────────────────────────────────────────────────

import { ReactNode } from 'react';
import { FiCheck, FiX, FiClock, FiAlertTriangle, FiPaperclip, FiUpload, FiRefreshCw } from 'react-icons/fi';
import type { MockCandidate, StageKey } from './data';

export const cx = (...cls: (string | false | null | undefined)[]) => cls.filter(Boolean).join(' ');

// ── Card ─────────────────────────────────────────────────────

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx('rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04),0_1px_3px_rgba(16,24,40,0.06)]', className)}>
      {children}
    </div>
  );
}

// ── Avatar ───────────────────────────────────────────────────

export function Avatar({ candidate, size = 'md' }: { candidate: MockCandidate; size?: 'sm' | 'md' }) {
  const dims = size === 'sm' ? 'h-7 w-7 text-[10px]' : 'h-9 w-9 text-xs';
  return (
    <div className={cx('flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br font-semibold text-white', candidate.hue, dims)}>
      {candidate.initials}
    </div>
  );
}

export function CandidateCell({ candidate, sub }: { candidate: MockCandidate; sub?: string }) {
  return (
    <div className="flex items-center gap-3">
      <Avatar candidate={candidate} />
      <div className="min-w-0">
        <div className="truncate text-[13.5px] font-semibold text-slate-800">{candidate.name}</div>
        <div className="truncate text-xs text-slate-500">{sub ?? candidate.role}</div>
      </div>
    </div>
  );
}

// ── Status badge ─────────────────────────────────────────────

type Tone = 'slate' | 'indigo' | 'emerald' | 'amber' | 'rose' | 'sky' | 'violet';

const TONES: Record<Tone, string> = {
  slate: 'bg-slate-100 text-slate-600 ring-slate-500/15',
  indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-600/20',
  emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  amber: 'bg-amber-50 text-amber-700 ring-amber-600/25',
  rose: 'bg-rose-50 text-rose-700 ring-rose-600/20',
  sky: 'bg-sky-50 text-sky-700 ring-sky-600/20',
  violet: 'bg-violet-50 text-violet-700 ring-violet-600/20',
};

const DOTS: Record<Tone, string> = {
  slate: 'bg-slate-400',
  indigo: 'bg-indigo-500',
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  sky: 'bg-sky-500',
  violet: 'bg-violet-500',
};

export function Badge({ tone, children, dot = true }: { tone: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium ring-1 ring-inset whitespace-nowrap', TONES[tone])}>
      {dot && <span className={cx('h-1.5 w-1.5 rounded-full', DOTS[tone])} />}
      {children}
    </span>
  );
}

// ── Pipeline stepper (4 steps) ───────────────────────────────

export function StageStepper({ stage, failed }: { stage: StageKey; failed?: boolean }) {
  const order: StageKey[] = ['invitation', 'documents', 'bgv', 'employee', 'done'];
  const idx = order.indexOf(stage);
  return (
    <div className="flex items-center gap-1.5" title={`Current step: ${stage}`}>
      {[0, 1, 2, 3].map((i) => {
        const stepKey = order[i];
        const isFailed = failed && stepKey === 'bgv';
        const done = idx > i || stage === 'done';
        const active = idx === i && stage !== 'done';
        return (
          <div key={i} className="flex items-center gap-1.5">
            {i > 0 && <div className={cx('h-[2px] w-4 rounded-full', done ? 'bg-indigo-500' : active ? 'bg-indigo-300' : 'bg-slate-200')} />}
            <div
              className={cx(
                'flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-bold',
                isFailed
                  ? 'bg-rose-500 text-white ring-4 ring-rose-100'
                  : done
                    ? 'bg-indigo-600 text-white'
                    : active
                      ? 'bg-white text-indigo-600 ring-2 ring-indigo-500'
                      : 'bg-slate-100 text-slate-400 ring-1 ring-slate-200'
              )}
            >
              {isFailed ? <FiX className="h-3 w-3" /> : done ? <FiCheck className="h-3 w-3" /> : i + 1}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Filter chips ─────────────────────────────────────────────

export interface Chip {
  key: string;
  label: string;
  count?: number;
  tone?: Tone;
}

export function FilterChips({ chips, value, onChange }: { chips: Chip[]; value: string; onChange: (k: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips.map((c) => {
        const active = c.key === value;
        return (
          <button
            key={c.key}
            onClick={() => onChange(c.key)}
            className={cx(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all',
              active
                ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm shadow-indigo-600/20'
                : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-600'
            )}
          >
            {c.label}
            <span className={cx('rounded-full px-1.5 text-[10px] font-semibold', active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500')}>
              {c.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ── Table shell ──────────────────────────────────────────────

export function TableShell({ children, minWidth = 900 }: { children: ReactNode; minWidth?: number }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left" style={{ minWidth }}>
        {children}
      </table>
    </div>
  );
}

export function Th({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <th className={cx('border-b border-slate-100 bg-slate-50/70 px-4 py-3 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 first:pl-5 last:pr-5', className)}>
      {children}
    </th>
  );
}

export function Td({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cx('border-b border-slate-50 px-4 py-3 text-[13px] text-slate-600 first:pl-5 last:pr-5', className)}>{children}</td>;
}

export function Tr({ children, onClick, active }: { children: ReactNode; onClick?: () => void; active?: boolean }) {
  return (
    <tr
      onClick={onClick}
      className={cx(
        'transition-colors',
        onClick && 'cursor-pointer',
        active ? 'bg-indigo-50/60' : 'hover:bg-slate-50/80',
        ' [&>td:last-child]:border-b-0'
      )}
    >
      {children}
    </tr>
  );
}

// ── Buttons ──────────────────────────────────────────────────

export function Btn({
  children,
  variant = 'primary',
  size = 'md',
  onClick,
  disabled,
  className,
}: {
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
  size?: 'sm' | 'md';
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const base = 'inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 disabled:cursor-not-allowed disabled:opacity-50';
  const sizes = { sm: 'px-2.5 py-1.5 text-xs', md: 'px-4 py-2.5 text-[13px]' };
  const variants = {
    primary: 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/25 hover:bg-indigo-700 active:scale-[.98]',
    secondary: 'border border-slate-200 bg-white text-slate-700 hover:border-indigo-300 hover:text-indigo-600',
    ghost: 'text-slate-500 hover:bg-slate-100 hover:text-slate-700',
    danger: 'bg-rose-600 text-white shadow-sm shadow-rose-600/25 hover:bg-rose-700',
    success: 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/25 hover:bg-emerald-700',
  };
  return (
    <button onClick={onClick} disabled={disabled} className={cx(base, sizes[size], variants[variant], className)}>
      {children}
    </button>
  );
}

// ── Side panel (right detail drawer) ─────────────────────────

export function SidePanel({ title, subtitle, onClose, children, footer }: { title: string; subtitle?: string; onClose?: () => void; children: ReactNode; footer?: ReactNode }) {
  return (
    <Card className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="min-w-0">
          <div className="text-sm font-bold tracking-tight text-slate-900">{title}</div>
          {subtitle && <div className="mt-0.5 text-xs text-slate-500">{subtitle}</div>}
        </div>
        {onClose && (
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600" aria-label="Close panel">
            <FiX className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-5 pb-5 preboarding-scroll">{children}</div>
      {footer && <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-3.5">{footer}</div>}
    </Card>
  );
}

// ── KPI card ─────────────────────────────────────────────────

export function KpiCard({
  label,
  value,
  sub,
  icon,
  tone = 'indigo',
  onClick,
}: {
  label: string;
  value: string | number;
  sub?: ReactNode;
  icon: ReactNode;
  tone?: Tone;
  onClick?: () => void;
}) {
  const iconTones: Record<Tone, string> = {
    slate: 'bg-slate-100 text-slate-500',
    indigo: 'bg-indigo-50 text-indigo-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
    sky: 'bg-sky-50 text-sky-600',
    violet: 'bg-violet-50 text-violet-600',
  };
  return (
    <Card
      className={cx('group p-4', onClick && 'cursor-pointer transition-all hover:-translate-y-0.5 hover:shadow-md')}
    >
      <div onClick={onClick} className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="text-[11.5px] font-semibold uppercase tracking-wide text-slate-400">{label}</span>
          <span className={cx('flex h-8 w-8 items-center justify-center rounded-xl', iconTones[tone])}>{icon}</span>
        </div>
        <div>
          <div className="text-[26px] font-bold leading-none tracking-tight text-slate-900">{value}</div>
          {sub && <div className="mt-1.5 text-xs text-slate-500">{sub}</div>}
        </div>
      </div>
    </Card>
  );
}

// ── Toggle switch ────────────────────────────────────────────

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium text-slate-800">{label}</div>
        {hint && <div className="mt-0.5 text-xs leading-relaxed text-slate-500">{hint}</div>}
      </div>
      <button
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40',
          checked ? 'bg-indigo-600' : 'bg-slate-200'
        )}
      >
        <span
          className={cx(
            'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200',
            checked ? 'translate-x-[22px]' : 'translate-x-0.5'
          )}
        />
      </button>
    </div>
  );
}

// ── Small bits ───────────────────────────────────────────────

export function ProgressDots({ done, total }: { done: number; total: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="flex gap-1">
        {Array.from({ length: total }).map((_, i) => (
          <span key={i} className={cx('h-1.5 w-4 rounded-full', i < done ? 'bg-indigo-500' : 'bg-slate-200')} />
        ))}
      </div>
      <span className="text-[11px] font-medium text-slate-500">
        {done}/{total}
      </span>
    </div>
  );
}

export function DaysChip({ days }: { days: number | null }) {
  if (days === null) return <span className="text-xs text-slate-400">—</span>;
  const tone = days <= 3 ? 'amber' : days <= 7 ? 'indigo' : 'slate';
  return <Badge tone={tone as Tone}>{days <= 0 ? 'Today' : `in ${days}d`}</Badge>;
}

export const DocStatusIcon = { FiPaperclip, FiUpload, FiClock, FiCheck, FiAlertTriangle };

// ── Screen layout scaffold ───────────────────────────────────

export function ScreenScaffold({
  chips,
  tableCard,
  panel,
}: {
  chips: ReactNode;
  tableCard: ReactNode;
  panel?: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="shrink-0">{chips}</div>
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_400px] xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-h-0">{tableCard}</div>
        {panel && <div className="min-h-0 lg:sticky lg:top-0 lg:self-start">{panel}</div>}
      </div>
    </div>
  );
}

// Custom scrollbar for panel internals
export const SCROLL_STYLE = `
.preboarding-scroll::-webkit-scrollbar { width: 8px; height: 8px; }
.preboarding-scroll::-webkit-scrollbar-track { background: transparent; }
.preboarding-scroll::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 8px; border: 2px solid #fff; }
.preboarding-scroll::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
`;
