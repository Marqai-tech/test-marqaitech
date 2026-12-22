'use client';

/**
 * PresenceDot — the crisp bottom-right status dot for employee avatars
 * (Feature: real-time Online (green) / Offline (red) profile status).
 *
 *   Online:  #22c55e with a 2px solid #ffffff ring
 *   Offline: #ef4444 with a 2px solid #ffffff ring
 *
 * State comes from the global presenceStore (fed by PresenceBridge's socket),
 * so every mounted dot flips in real time — no page refresh, no DB flag lag.
 * Wrap ANY avatar: <PresenceDot employeeId={id}><Avatar … /></PresenceDot>
 */
import type { ReactNode } from 'react';
import { usePresenceStore } from '@/store/presenceStore';

interface PresenceDotProps {
  /** Employee (chat member) id whose status to show. */
  employeeId: string | null | undefined;
  /** Avatar element the dot pins to (must be inline-block/relative). */
  children: ReactNode;
  /** Dot diameter class — default h-3 w-3 (12px). */
  sizeClass?: string;
  /** Force a specific state (chat list already knows it via its own socket). */
  online?: boolean;
  title?: string;
}

export function PresenceDot({ employeeId, children, sizeClass = 'h-3 w-3', online, title }: PresenceDotProps) {
  // ISSUE-1 — same String() normalization as the store/backend keys, so the
  // dot matches the global online Set regardless of the id field the caller
  // passes (employee.id / user_id / employee_id all resolve identically).
  // Subscribe per-employee so only affected dots re-render on a flip.
  const normalizedId = employeeId != null ? String(employeeId) : '';
  const storeOnline = usePresenceStore((s) => (normalizedId ? Boolean(s.online[normalizedId]) : false));
  const isOnline = online === undefined ? storeOnline : online;

  return (
    <span className="relative inline-block shrink-0 leading-none">
      {children}
      <span
        className={`absolute -bottom-0.5 -right-0.5 ${sizeClass} rounded-full border-2 border-white ${isOnline ? 'bg-[#22C55E]' : 'bg-[#EF4444]'}`}
        title={title || (isOnline ? 'Online' : 'Offline')}
        aria-hidden="true"
      />
    </span>
  );
}

export default PresenceDot;
