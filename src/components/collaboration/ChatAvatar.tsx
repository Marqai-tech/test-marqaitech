'use client';

import { useMemo, useState } from 'react';
import { useChatAvatarStore } from '@/store/chatAvatarStore';
import { usePresenceStore } from '@/store/presenceStore';
import { getToken as getStoredToken } from '@/lib/token-storage';

/* ── Gradient + initials fallback (same palette the chat page already uses) ── */
const AVATAR_GRADIENTS = [
  'from-[#6366F1] to-[#5B3FD4]',
  'from-[#8B5CF6] to-[#6366F1]',
  'from-[#3B82F6] to-[#6366F1]',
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
  const ini = parts.map((w) => w[0] || '').join('').toUpperCase();
  return ini || '?';
}

/**
 * Resolve the viewer's per-tab JWT for <img> photo URLs.
 *
 * Uses the canonical token-storage getter (per-tab sessionStorage plus the
 * remember-me real-localStorage backup) so photos keep rendering in fresh
 * tabs and restored sessions; falls back to a raw localStorage probe for
 * module graphs that loaded before the storage shim was installed.
 */
function readToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return getStoredToken() || window.localStorage.getItem('tb_token') || '';
  } catch {
    return '';
  }
}

/**
 * Resolve the <img src> for a chat avatar.
 *
 * Priority:
 *   1. A directly usable value — inline data URL (e.g. optimistic self
 *      preview), external http(s) URL, or a path that already carries a
 *      token (legacy employees-list API / pre-resolved call avatar) → used
 *      as-is.
 *   2. employeeId known and a photo exists → the server-provided authorized
 *      path with the viewer's OWN token appended at render time (server
 *      tenant/company scope params are PRESERVED — dropping them made the
 *      photo endpoint resolve the platform DB on non-test hosts and 404).
 *      A photo URL stays valid even when it arrived through a socket
 *      broadcast from another user, and `v` busts the private cache
 *      whenever the photo changes.
 *   3. A tokenless path without an employeeId → viewer token appended to it.
 *   4. Nothing usable → null (the caller renders the initials fallback).
 */
export function chatAvatarSrc(
  photo: string | null | undefined,
  employeeId?: string | null,
  version?: string | null,
): string | null {
  const value = (photo || '').trim();
  const v = (version || '').trim();
  if (value.startsWith('data:')) return value;
  if (/^https?:\/\//i.test(value)) return value;
  if (value.includes('token=')) return v ? `${value}${value.includes('?') ? '&' : '?'}v=${v}` : value;
  const token = readToken();
  if (!token) return null;
  if (!value) return null;
  // Append the viewer's token to the server-provided path AS-IS, keeping any
  // tenantId/companyId scope params the API baked in (the photo endpoint's
  // tenant resolution needs them outside the test platform).
  const sep = value.includes('?') ? '&' : '?';
  return `${value}${sep}token=${encodeURIComponent(token)}${v ? `&v=${encodeURIComponent(v)}` : ''}`;
}

interface ChatAvatarProps {
  /** Employee (chat member) id — enables the canonical authorized photo URL. */
  employeeId?: string | null;
  /** Payload avatar value — authorized path, external URL, data URL, or null. */
  photo?: string | null;
  /** Server-stamped content signature used for cache-busting. */
  photoVersion?: string | null;
  /** Display name — drives the initials fallback. */
  name: string;
  /** Outer sizing/rounding classes, e.g. "h-9 w-9 rounded-full". */
  className?: string;
  /** Text size for the initials fallback, e.g. "text-xs". */
  initialsClassName?: string;
  /** Gradient seed; defaults to employeeId, falling back to name. */
  seed?: string;
  /** Show the green presence dot. */
  online?: boolean;
  /** Real-time presence dot from the global presence socket (green #22c55e
   *  online / red #ef4444 offline, 2px white ring). When set, the dot is
   *  driven by the presenceStore — no per-site wiring needed. */
  showPresence?: boolean;
  title?: string;
}

/**
 * ChatAvatar — the single place the Collaboration → Chat module renders an
 * employee's profile photo.
 *
 * - Uses the HRMS employee record's own photo (Employee.avatar, with
 *   User.avatar as server-side fallback) — nothing is hardcoded, and no
 *   dummy profiles exist: when the employee has no photo, the initials
 *   gradient tile is rendered instead.
 * - Works in 1:1 and group conversations alike; presence dots, lazy loading
 *   and graceful error fallback are built in.
 */
export function ChatAvatar({
  employeeId,
  photo,
  photoVersion,
  name,
  className = 'h-9 w-9 rounded-full',
  initialsClassName = 'text-xs',
  seed,
  online,
  showPresence,
  title,
}: ChatAvatarProps) {
  // Live version override — updated via socket `avatar:update` broadcasts and
  // local uploads so every mounted instance refetches without a page refresh.
  const liveVersion = useChatAvatarStore((s) => (employeeId ? s.versions[employeeId] : undefined));
  // Real-time presence (Feature: Online/Offline status dots) — per-employee
  // subscription so only the affected dots re-render on a flip.
  const presenceOnline = usePresenceStore((s) => (employeeId ? Boolean(s.online[employeeId]) : false));
  const [failed, setFailed] = useState(false);

  const src = useMemo(
    () => chatAvatarSrc(photo, employeeId, liveVersion ?? photoVersion),
    [photo, employeeId, liveVersion, photoVersion],
  );

  const gradient = pickGrad(seed || employeeId || name || '?');
  const initials = initialsOf(name || '?');
  const showImage = !!src && !failed;

  const tile = showImage ? (
    // eslint-disable-next-line @next/next/no-img-element -- authorized same-origin photo endpoint; next/image cannot express the per-viewer token query
    <img
      src={src as string}
      alt={name ? `${name} profile photo` : 'Employee profile photo'}
      title={title}
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      className={`${className} shrink-0 object-cover`}
    />
  ) : (
    <div
      title={title}
      aria-label={name ? `${name} avatar` : 'Employee avatar'}
      className={`flex shrink-0 items-center justify-center bg-gradient-to-br ${gradient} font-bold text-white ${className} ${initialsClassName}`}
    >
      {initials}
    </div>
  );

  // Dot state: explicit `online` prop wins; otherwise the live presence socket.
  const dotOnline = online !== undefined ? online : showPresence ? presenceOnline : undefined;
  if (dotOnline === undefined) return tile;
  return (
    <span className="relative inline-block shrink-0 leading-none">
      {tile}
      <span
        className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white ${dotOnline ? 'bg-[#22C55E]' : 'bg-[#EF4444]'}`}
        title={dotOnline ? 'Online' : 'Offline'}
        aria-hidden="true"
      />
    </span>
  );
}

export default ChatAvatar;
