'use client';

/**
 * EmployeeAvatar — the canonical employee avatar with the LIVE presence dot
 * (Feature: "Immediately Show Online (Green) When Any Employee Opens the
 * Application").
 *
 *   <EmployeeAvatar userId={emp.id} name={emp.name} photo={emp.avatar} />
 *
 * The green/red status dot reads DIRECTLY from the global presenceStore
 * (zustand) — never stale local component props:
 *
 *   - Seeded within ~200ms of opening the app (PresenceBridge seeds SELF and
 *     applies the GET /api/presence/online snapshot on mount).
 *   - Kept live by the realtime service's `presence:init` / `presence:update`
 *     socket events (legacy `online:list` / `user:online` / `user:offline`
 *     aliases supported).
 *   - Flips to red instantly on disconnect or the browser `offline` event.
 *
 * Dot colors (spec): online #22c55e, offline #ef4444 — with a crisp white
 * ring so the dot stays visible on any background.
 */

import { useState } from 'react';
import { usePresenceStore } from '@/store/presenceStore';

const AVATAR_GRADIENTS = [
  'from-[#6366F1] to-[#5B3FD4]',
  'from-[#8B5CF6] to-[#6366F1]',
  'from-[#10B981] to-[#3B82F6]',
  'from-[#F59E0B] to-[#EF4444]',
  'from-[#EC4899] to-[#8B5CF6]',
];

function pickGrad(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = ((h * 31) + seed.charCodeAt(i)) % 997;
  return AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length];
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  return parts.map((w) => w[0] || '').join('').toUpperCase() || '?';
}

/** Resolve the <img src> for an authorized employee photo (viewer token). */
function photoSrc(photo: string | null | undefined): string | null {
  const value = (photo || '').trim();
  if (!value) return null;
  if (value.startsWith('data:') || /^https?:\/\//i.test(value) || value.includes('token=')) return value;
  // Authorized server path — append the viewer's per-tab JWT at render time.
  let token = '';
  try {
    token = window.localStorage.getItem('tb_token') || '';
  } catch { /* ignore */ }
  if (!token) return null;
  const sep = value.includes('?') ? '&' : '?';
  return `${value}${sep}token=${encodeURIComponent(token)}`;
}

export interface EmployeeAvatarProps {
  /** Employee id — keys BOTH the presence store and the authorized photo. */
  userId: string | null | undefined;
  /** Display name — drives the initials fallback + tooltips. */
  name?: string | null;
  /** Server photo reference (authorized path / external URL / data URL). */
  photo?: string | null;
  /** Outer size classes, e.g. "h-10 w-10" (default). */
  sizeClass?: string;
  /** Dot diameter class — default h-3 w-3. */
  dotSizeClass?: string;
  /** Hide the presence dot entirely (rare — e.g. decorative uses). */
  hidePresence?: boolean;
}

export default function EmployeeAvatar({
  userId,
  name,
  photo,
  sizeClass = 'h-10 w-10',
  dotSizeClass = 'h-3 w-3',
  hidePresence = false,
}: EmployeeAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  // ISSUE-1 FIX — the presence lookup normalizes the id EXACTLY like the
  // backend (`String(userId)`), and reads ALWAYS from the global store —
  // so yourself AND every other employee's dot flips from the same
  // WebSocket-driven Set<string>, whether callers pass `employee.id`,
  // `user_id` or `employee_id` (they all resolve to the same employee id).
  // Subscribe PER-EMPLOYEE so only affected dots re-render on a flip.
  const normalizedUserId = userId != null ? String(userId) : '';
  const isOnline = usePresenceStore((s) => (normalizedUserId ? Boolean(s.online[normalizedUserId]) : false));

  const displayName = (name || '').trim() || '?';
  const initials = initialsOf(displayName);
  const src = photoSrc(photo);
  const showPhoto = Boolean(src) && !imgFailed;

  return (
    <span className="relative inline-block shrink-0 leading-none">
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element -- same-origin authorized photo endpoint
        <img
          src={src as string}
          alt={displayName}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className={`${sizeClass} rounded-full object-cover ring-1 ring-black/5`}
        />
      ) : (
        <span
          className={`${sizeClass} flex items-center justify-center rounded-full bg-gradient-to-br ${pickGrad(normalizedUserId || displayName)} ring-1 ring-black/5`}
          aria-hidden="true"
        >
          <span className="text-[42%] font-bold text-white">{initials}</span>
        </span>
      )}
      {!hidePresence && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 ${dotSizeClass} rounded-full border-2 border-white transition-colors duration-150 ${isOnline ? 'bg-[#22C55E]' : 'bg-[#EF4444]'}`}
          title={`${displayName} — ${isOnline ? 'Online' : 'Offline'}`}
          role="img"
          aria-label={`${displayName} is ${isOnline ? 'online' : 'offline'}`}
        />
      )}
    </span>
  );
}
