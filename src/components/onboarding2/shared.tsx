'use client'

import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { WIZARD_STEPS, initialsOf } from '@/lib/onboarding2/data'

// ─── Progress ring ──────────────────────────────────────────────────────────

export function ProgressRing({
  value, size = 72, stroke = 8, trackClass = 'text-slate-200', barClass = 'text-emerald-500', label, sublabel,
}: {
  value: number
  size?: number
  stroke?: number
  trackClass?: string
  barClass?: string
  label?: string
  sublabel?: string
}) {
  const v = Math.min(100, Math.max(0, value))
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const off = c - (v / 100) * c
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className={cn('stroke-current', trackClass)} />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round"
          className={cn('stroke-current transition-all duration-500', barClass)}
          strokeDasharray={c} strokeDashoffset={off}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-bold leading-none" style={{ fontSize: size / 4 }}>{label ?? `${v}%`}</span>
        {sublabel && <span className="text-[10px] text-slate-400 mt-0.5">{sublabel}</span>}
      </div>
    </div>
  )
}

// ─── Avatar ─────────────────────────────────────────────────────────────────

export function Avatar({ name, avatarClass, size = 'md' }: { name: string; avatarClass?: string; size?: 'sm' | 'md' | 'lg' }) {
  const sizes = { sm: 'h-7 w-7 text-[10px]', md: 'h-10 w-10 text-xs', lg: 'h-14 w-14 text-base' }
  return (
    <div className={cn('flex shrink-0 items-center justify-center rounded-full font-semibold', sizes[size], avatarClass ?? 'bg-slate-200 text-slate-700')}>
      {initialsOf(name)}
    </div>
  )
}

// ─── Status badge ───────────────────────────────────────────────────────────

const STATUS_STYLES: Record<string, string> = {
  signed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  acknowledged: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  attended: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  done: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  sent: 'bg-amber-50 text-amber-700 border-amber-200',
  scheduled: 'bg-amber-50 text-amber-700 border-amber-200',
  in_progress: 'bg-amber-50 text-amber-700 border-amber-200',
  pending: 'bg-slate-100 text-slate-600 border-slate-200',
  not_started: 'bg-slate-100 text-slate-600 border-slate-200',
  todo: 'bg-slate-100 text-slate-600 border-slate-200',
}

const STATUS_LABELS: Record<string, string> = {
  signed: 'Signed',
  acknowledged: 'Acknowledged',
  attended: 'Attended',
  completed: 'Completed',
  done: 'Done',
  sent: 'Sent · awaiting',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  pending: 'Pending',
  not_started: 'Not started',
  todo: 'To do',
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap', STATUS_STYLES[status] ?? STATUS_STYLES.pending)}>
      {STATUS_LABELS[status] ?? status}
    </span>
  )
}

export function Chip({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600', className)}>
      {children}
    </span>
  )
}

// ─── Journey stepper (9 steps) ──────────────────────────────────────────────

export function JourneyStepper({
  current, onSelect, compact = false,
}: {
  current: number
  onSelect?: (step: number) => void
  compact?: boolean
}) {
  return (
    <div className={cn('flex w-full items-start gap-0 overflow-x-auto pb-1', compact && 'pb-0')} data-testid="journey-stepper">
      {WIZARD_STEPS.map((s, idx) => {
        const done = s.id < current
        const isCurrent = s.id === current
        const reached = done || isCurrent
        return (
          <div key={s.id} className={cn('flex min-w-0 items-center', idx < WIZARD_STEPS.length - 1 && 'flex-1')}>
            <button
              type="button"
              onClick={() => onSelect?.(s.id)}
              disabled={!onSelect}
              className={cn('flex shrink-0 flex-col items-center gap-1.5 rounded-lg px-1.5 py-1', onSelect && 'cursor-pointer hover:bg-slate-50')}
            >
              <span
                className={cn(
                  'flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-bold transition-colors',
                  done && 'border-emerald-500 bg-emerald-500 text-white',
                  isCurrent && 'border-emerald-500 bg-white text-emerald-600 ring-4 ring-emerald-100',
                  !reached && 'border-slate-200 bg-white text-slate-400',
                )}
              >
                {done ? <Check className="h-4 w-4" /> : s.id}
              </span>
              {!compact && (
                <span className={cn('w-20 text-center text-[10px] font-medium leading-tight', isCurrent ? 'text-emerald-700' : done ? 'text-slate-600' : 'text-slate-400')}>
                  {s.label}
                </span>
              )}
            </button>
            {idx < WIZARD_STEPS.length - 1 && (
              <div className={cn('mb-0 h-0.5 min-w-4 flex-1 rounded', done ? 'bg-emerald-400' : 'bg-slate-200', !compact && 'mt-4')} />
            )}
          </div>
        )
      })}
    </div>
  )
}

// ─── Section shell ──────────────────────────────────────────────────────────

export function SectionCard({ title, subtitle, right, children, className }: {
  title: string
  subtitle?: string
  right?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <section className={cn('rounded-xl border border-slate-200 bg-white', className)}>
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
          {subtitle && <p className="text-xs text-slate-400">{subtitle}</p>}
        </div>
        {right}
      </div>
      <div className="p-5">{children}</div>
    </section>
  )
}
