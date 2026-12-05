'use client';

// ─────────────────────────────────────────────────────────────
// PREBOARDING MOCK — SHARED COMPONENTS (rq design system)
// ─────────────────────────────────────────────────────────────

import { ReactNode } from 'react';
import type { MockCandidate, StageKey } from './data';

export const cx = (...cls: (string | false | null | undefined)[]) => cls.filter(Boolean).join(' ');

export type ChipTone = 'ok' | 'warn' | 'bad' | 'info' | 'vio' | 'mut' | 'brand';

export function StatusChip({ tone, children }: { tone: ChipTone; children: ReactNode }) {
  return <span className={`pb-chip pb-c-${tone}`}>{children}</span>;
}

export function Avatar({ c, lg }: { c: MockCandidate; lg?: boolean }) {
  return (
    <span className={`pb-av ${lg ? 'lg' : ''} ${c.hue}`} style={{ background: `linear-gradient(135deg, ${c.grad[0]}, ${c.grad[1]})` }}>
      {c.initials}
    </span>
  );
}

export function Who({ c, sub }: { c: MockCandidate; sub?: string }) {
  return (
    <div className="pb-who">
      <Avatar c={c} />
      <div>
        <b>{c.name}</b>
        <span className="pb-sub">{sub ?? c.role}</span>
      </div>
    </div>
  );
}

export function Btn({
  children,
  variant,
  size,
  onClick,
  disabled,
  title,
}: {
  children: ReactNode;
  variant?: '' | 'pri' | 'ok' | 'bad' | 'badf' | 'warnb';
  size?: '' | 'sm' | 'row';
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button className={cx('pb-btn', variant, size)} onClick={onClick} disabled={disabled} title={title} type="button">
      {children}
    </button>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('pb-card', className)}>{children}</div>;
}

export function CardHead({ title, sub, ml }: { title: string; sub?: string; ml?: ReactNode }) {
  return (
    <div className="pb-chead">
      <div>
        <h3>{title}</h3>
        {sub && <span className="pb-sub">{sub}</span>}
      </div>
      {ml && <div className="ml">{ml}</div>}
    </div>
  );
}

export function Th({ children, right }: { children?: ReactNode; right?: boolean }) {
  return <th style={right ? { textAlign: 'right' } : undefined}>{children}</th>;
}

export function Row({ children, onClick, sel }: { children: ReactNode; onClick?: () => void; sel?: boolean }) {
  return (
    <tr className={cx('pb-row', sel && 'sel')} onClick={onClick}>
      {children}
    </tr>
  );
}

export function ProgressDots({ done, total, cur, rej }: { done: number; total: number; cur?: boolean; rej?: boolean }) {
  return (
    <span className="pb-pdots" title={`${done}/${total} uploaded`}>
      {Array.from({ length: total }).map((_, i) => (
        <span key={i} className={cx('pb-pd', i < done && 'on', cur && i === done && 'cur', rej && i === done && 'rej')} />
      ))}
    </span>
  );
}

// 4-step stepper: invitation → documents → BGV → employee
export function StepDots({ stage, failed }: { stage: StageKey; failed?: boolean }) {
  const order: StageKey[] = ['invitation', 'documents', 'bgv', 'employee', 'done'];
  const idx = order.indexOf(stage);
  return (
    <span className="pb-pdots" title={`Step ${Math.min(idx + 1, 4)} of 4 — ${stage}`}>
      {[0, 1, 2, 3].map((i) => {
        const done = idx > i || stage === 'done';
        const cur = idx === i && stage !== 'done';
        const isFailed = failed && i === 2;
        return <span key={i} className={cx('pb-pd', isFailed ? 'rej' : done ? 'on' : cur ? 'cur' : '')} />;
      })}
    </span>
  );
}

export function FilterChips({ chips, value, onChange }: { chips: { key: string; label: string; count: number }[]; value: string; onChange: (k: string) => void }) {
  return (
    <div className="pb-chiprow">
      {chips.map((c) => (
        <button key={c.key} className={cx('pb-fchip', value === c.key && 'on')} onClick={() => onChange(c.key)} type="button">
          {c.label}
          <span className="n">{c.count}</span>
        </button>
      ))}
    </div>
  );
}

export function MetaCells({ items }: { items: { l: string; v: ReactNode }[] }) {
  return (
    <div className="pb-dmeta">
      {items.map((it, i) => (
        <div key={i} className="pb-dm">
          <div className="l">{it.l}</div>
          <div className="v">{it.v}</div>
        </div>
      ))}
    </div>
  );
}

export function SectionTitle({ n, children }: { n: number | string; children: ReactNode }) {
  return (
    <div className="fs-t">
      <span className="n">{n}</span>
      {children}
    </div>
  );
}

export function Empty({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="pb-empty">
      <span className="ic">{icon}</span>
      <b>{title}</b>
      <span>{text}</span>
    </div>
  );
}
