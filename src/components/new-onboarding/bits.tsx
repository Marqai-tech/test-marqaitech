'use client';

/**
 * NEW ONBOARDING module — shared visual widgets built to match the approved
 * dashboard designs: SVG donuts, vertical bar chart, weekly line chart,
 * stacked pipeline bar, stat cards, dark-header section cards, status pills.
 * Also exports the session-auth fetch headers (same per-tab token storage
 * convention as every other module) and the title icon tile.
 */
import type { ReactNode } from 'react';
import { FiUsers, FiGrid, FiUser, FiCheckSquare, FiFileText } from 'react-icons/fi';

/** Auth headers for the module's API calls (Bearer token from session storage). */
export function getAuthHeaders(): HeadersInit {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/** Small green icon tile used beside page titles. */
export function TitleIcon({ icon }: { icon: 'people' | 'grid' | 'user' | 'check' | 'file' }) {
  const map = { people: FiUsers, grid: FiGrid, user: FiUser, check: FiCheckSquare, file: FiFileText };
  const IconC = map[icon];
  return (
    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#0E9F6E] to-[#10B981] text-white shadow-md shadow-emerald-600/25">
      <IconC className="h-5 w-5" />
    </div>
  );
}

// ─── Stat card (dashboard + list screens) ───
export function StatCard({
  icon, value, label, tone, onClick,
}: {
  icon: ReactNode; value: number | string; label: string;
  tone: 'green' | 'orange' | 'red' | 'blue' | 'purple' | 'cyan' | 'yellow';
  onClick?: () => void;
}) {
  const tones: Record<string, string> = {
    green: 'bg-emerald-50 text-emerald-600',
    orange: 'bg-amber-50 text-amber-500',
    red: 'bg-red-50 text-red-500',
    blue: 'bg-blue-50 text-blue-500',
    purple: 'bg-violet-50 text-violet-500',
    cyan: 'bg-cyan-50 text-cyan-600',
    yellow: 'bg-yellow-50 text-yellow-600',
  };
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center rounded-xl border border-slate-200/80 bg-white px-2 py-3.5 text-center shadow-[0_1px_3px_rgba(15,42,60,0.06)] transition hover:border-[#10B981]/40 hover:shadow-[0_4px_12px_rgba(15,42,60,0.10)]"
    >
      <span className={`mb-2 flex h-10 w-10 items-center justify-center rounded-full ${tones[tone]}`}>
        {icon}
      </span>
      <span className="text-[22px] font-bold leading-none tracking-tight text-[#12293E]">{value}</span>
      <span className="mt-1.5 text-[10.5px] font-medium leading-tight text-slate-600">{label}</span>
    </button>
  );
}

// ─── Section card with dark navy header (charts) ───
export function SectionCard({
  icon, title, onDetails, children, detailsLabel = 'View Details →',
}: {
  icon: ReactNode; title: string; onDetails?: () => void;
  children: ReactNode; detailsLabel?: string;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,42,60,0.06)]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-[#0E2A3A] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="text-[#10B981]">{icon}</span>
          <h2 className="min-w-0 flex-1 text-[13px] font-semibold text-white">{title}</h2>
        </div>
        {onDetails && (
          <button
            type="button"
            onClick={onDetails}
            className="text-[11.5px] font-semibold text-[#6EE7B7] transition hover:underline"
          >
            {detailsLabel}
          </button>
        )}
      </div>
      <div className="p-4 md:p-5">{children}</div>
    </section>
  );
}

// ─── Donut chart ───
export function Donut({
  segments, center, centerLabel, size = 132, thickness = 15,
}: {
  segments: Array<{ value: number; color: string }>;
  center: string; centerLabel?: string; size?: number; thickness?: number;
}) {
  const total = segments.reduce((a, s) => a + s.value, 0) || 1;
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const arcs = segments.reduce<Array<{ len: number; offset: number; color: string }>>((acc, s) => {
    const len = (s.value / total) * c;
    const offset = acc.length ? acc[acc.length - 1].offset + acc[acc.length - 1].len : 0;
    acc.push({ len, offset, color: s.color });
    return acc;
  }, []);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#F1F5F9" strokeWidth={thickness} />
        {arcs.map((a, i) => (
          <circle
            key={i}
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={a.color}
            strokeWidth={thickness}
            strokeDasharray={`${a.len} ${c - a.len}`}
            strokeDashoffset={-a.offset}
            strokeLinecap="butt"
          />
        ))}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[22px] font-bold tracking-tight text-[#12293E]">{center}</span>
        {centerLabel && <span className="mt-0.5 text-[9.5px] font-medium text-slate-500">{centerLabel}</span>}
      </div>
    </div>
  );
}

// ─── Legend dot ───
export function LegendDot({ color, label, value }: { color: string; label: string; value: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[11px]">
      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
      <span className="font-medium text-slate-600">{label}</span>
      <span className="font-semibold text-[#12293E]">{value}</span>
    </div>
  );
}

// ─── Vertical bar chart (department-wise) ───
export function VBarChart({ data, max }: { data: Array<{ label: string; value: number }>; max?: number }) {
  const top = max || Math.max(...data.map(d => d.value), 1);
  const niceMax = Math.ceil(top / 20) * 20 || 20;
  return (
    <div>
      <div className="relative flex items-end gap-3 md:gap-5" style={{ height: 150 }}>
        {[0, 20, 40, 60].map(v => (
          <div key={v} className="absolute left-0 right-0 flex items-center gap-2" style={{ bottom: `${(v / niceMax) * 100}%` }}>
            <span className="w-5 text-right text-[9px] font-medium text-slate-400">{v}</span>
            <span className="h-px flex-1 bg-slate-100" />
          </div>
        ))}
        {data.map(d => (
          <div key={d.label} className="relative z-10 flex flex-1 flex-col items-center justify-end self-stretch">
            <span className="mb-1 text-[11px] font-bold text-[#12293E]">{d.value}</span>
            <div
              className="w-full max-w-[38px] rounded-t-md bg-gradient-to-t from-[#0E9F6E] to-[#6EE7B7]"
              style={{ height: `${Math.max(4, (d.value / niceMax) * 118)}px` }}
              title={`${d.label}: ${d.value}`}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-3 border-t border-slate-100 pt-2 md:gap-5">
        {data.map(d => (
          <span key={d.label} className="flex-1 truncate text-center text-[9.5px] font-medium text-slate-500">{d.label}</span>
        ))}
      </div>
    </div>
  );
}

// ─── Line chart with area fill (weekly progress) ───
export function LineChart({ data }: { data: Array<{ label: string; value: number }> }) {
  const w = 320, h = 130, padX = 26, padTop = 10, padBottom = 22;
  const maxV = 100;
  const stepX = data.length > 1 ? (w - padX * 2) / (data.length - 1) : 0;
  const y = (v: number) => padTop + (1 - v / maxV) * (h - padTop - padBottom);
  const pts = data.map((d, i) => ({ x: padX + i * stepX, y: y(d.value), d }));
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
  const area = `${line} L${pts[pts.length - 1]?.x},${h - padBottom} L${pts[0]?.x},${h - padBottom} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label="Weekly onboarding progress">
      <defs>
        <linearGradient id="noArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#34D399" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#34D399" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {[0, 25, 50, 75, 100].map(v => (
        <g key={v}>
          <line x1={padX - 14} x2={w - 4} y1={y(v)} y2={y(v)} stroke="#F1F5F9" strokeWidth="1" />
          <text x={0} y={y(v) + 3} fontSize="8.5" fill="#94A3B8">{v}%</text>
        </g>
      ))}
      <path d={area} fill="url(#noArea)" />
      <path d={line} fill="none" stroke="#10B981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      {pts.map((p, i) => (
        <g key={i}>
          <circle cx={p.x} cy={p.y} r={i === pts.length - 1 ? 5.5 : 3.5} fill={i === pts.length - 1 ? '#10B981' : 'white'} stroke="#10B981" strokeWidth="2" />
          <text x={p.x} y={h - 6} fontSize="9" fill="#64748B" textAnchor="middle" fontWeight="500">{p.d.label}</text>
        </g>
      ))}
    </svg>
  );
}

// ─── Stacked pipeline bar ───
export function StackedBar({ segments }: { segments: Array<{ value: number; color: string }> }) {
  const total = segments.reduce((a, s) => a + s.value, 0) || 1;
  return (
    <div className="flex h-2.5 w-full overflow-hidden rounded-full" aria-hidden="true">
      {segments.map((s, i) => (
        <div key={i} style={{ width: `${(s.value / total) * 100}%`, backgroundColor: s.color }} title={`${s.value}`} />
      ))}
    </div>
  );
}

// ─── Status pill (list table) ───
const STATUS_STYLES: Record<string, string> = {
  in_progress: 'bg-blue-50 text-blue-600 ring-blue-200',
  awaiting_manager: 'bg-amber-50 text-amber-600 ring-amber-200',
  awaiting_integration: 'bg-orange-50 text-orange-600 ring-orange-200',
  completed: 'bg-emerald-50 text-emerald-600 ring-emerald-200',
  on_hold: 'bg-slate-100 text-slate-500 ring-slate-200',
};

export function StatusPill({ status, label }: { status: string; label: string }) {
  return (
    <span className={`inline-flex max-w-full items-center overflow-hidden rounded-full px-2 py-1 text-[9.5px] font-semibold ring-1 ${STATUS_STYLES[status] || 'bg-slate-100 text-slate-500 ring-slate-200'}`}>
      <span className="truncate">{label}</span>
    </span>
  );
}

// ─── Completion progress bar (list table) ───
export function CompletionBar({ value }: { value: number }) {
  const color = value >= 90 ? 'bg-[#10B981]' : value >= 40 ? 'bg-[#F59E0B]' : 'bg-[#EF4444]';
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-12 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${value}%` }} />
      </div>
      <span className="text-[11px] font-semibold text-[#12293E]">{value}%</span>
    </div>
  );
}
