'use client';

/**
 * PresenceBridge — mounted ONCE per dashboard tab (dashboard layout).
 *
 * Responsibilities (Feature: "Immediately Show Online (Green) When Any
 * Employee Opens the Application" — green dot within ~200ms):
 *
 *   1. Hold a dedicated presence socket to the unified realtime service.
 *      Each tab contributes one socket to the service's
 *      Map<employeeId, Set<socketId>> — multi-tab presence for free.
 *   2. Feed the global presenceStore from BOTH channels:
 *        - GET /api/presence/online — fired once on mount so the dot colors
 *          are correct even before/without the socket handshake.
 *        - `presence:init`  (canonical) / `online:list` (legacy)
 *          → full snapshot of who is already online — INCLUDING self.
 *        - `presence:update` { userId, status } (canonical) /
 *          `user:online` / `user:offline` (legacy) → live transitions.
 *   3. Seed SELF as online the moment the employee identity is known — the
 *      user IS online (they just opened the app), so their own dot turns
 *      green instantly, <200ms, without waiting for any round trip.
 *   4. Mirror the browser's connectivity into the store instantly
 *      (`window` 'online' / 'offline' events) and drive the socket to
 *      reconnect the moment the network returns.
 *
 * Renders nothing — it is pure infrastructure.
 */

import { useEffect } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useAuthStore } from '@/store/authStore';
import { usePresenceStore } from '@/store/presenceStore';
import { getToken } from '@/lib/token-storage';

function resolveSocketUrl(): string | null {
  const realtimeUrl = process.env.NEXT_PUBLIC_CHAT_REALTIME_URL;
  const isSandbox = typeof window !== 'undefined' && window.location.hostname === 'localhost';
  if (realtimeUrl) return realtimeUrl;
  if (isSandbox) return '/?XTransformPort=3003';
  return null;
}

/** Initial-load snapshot (page load) — canonical GET /api/presence. */
async function fetchPresenceSnapshot(): Promise<string[]> {
  try {
    const token = getToken() || localStorage.getItem('tb_token');
    if (!token) return [];
    const res = await fetch('/api/presence', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { online?: string[] };
    // ISSUE-1 — normalize EVERY id to a string before it enters the store.
    return Array.isArray(data.online) ? data.online.map(String) : [];
  } catch {
    return [];
  }
}

export default function PresenceBridge() {
  const myEmployeeId = useAuthStore((s) => (s.user?.employee?.id != null ? String(s.user.employee.id) : undefined));

  useEffect(() => {
    const socketUrl = resolveSocketUrl();
    const token = getToken() || localStorage.getItem('tb_token');
    if (!token) return;

    /* ─── 200ms green dot: SELF is online the moment the app opens ─── */
    if (myEmployeeId) usePresenceStore.getState().setOnline(myEmployeeId);

    /* ─── Initial-load snapshot (works even without the socket) ─── */
    void fetchPresenceSnapshot().then((online) => {
      if (online.length > 0) {
        usePresenceStore.getState().applyList(online);
        // The snapshot reflects the SERVICE's view — re-assert self in case
        // our own socket had not registered when the snapshot was taken.
        if (myEmployeeId) usePresenceStore.getState().setOnline(myEmployeeId);
      }
    });

    let socket: Socket | null = null;
    if (socketUrl) {
      socket = io(socketUrl, {
        auth: { token, employeeId: myEmployeeId },
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        reconnectionAttempts: Infinity,
      });

      socket.on('connect', () => {
        // Re-connected (initial or after a network blip) — the service pushes
        // the authoritative `presence:init` snapshot on every connect.
        if (myEmployeeId) usePresenceStore.getState().setOnline(myEmployeeId);
      });

      /* ─── Canonical events (ids normalized to strings on arrival) ─── */
      const applySnapshot = (employeeIds: unknown) => {
        if (Array.isArray(employeeIds)) {
          usePresenceStore.getState().applyList(employeeIds.map(String));
          // Self is definitionally online — own socket just connected.
          if (myEmployeeId) usePresenceStore.getState().setOnline(myEmployeeId);
        }
      };

      socket.on('presence:init', applySnapshot);
      // ISSUE-1 — the spec-named sync event (same payload as presence:init).
      socket.on('presence:sync', applySnapshot);

      socket.on('presence:update', (data: { userId?: string; status?: string }) => {
        if (!data || typeof data.userId !== 'string') return;
        const id = String(data.userId);
        if (data.status === 'online') usePresenceStore.getState().setOnline(id);
        else if (data.status === 'offline') usePresenceStore.getState().setOffline(id);
      });

      /* ─── Legacy events (backward-compatible wire format) ─── */
      /* ─── Legacy events (backward-compatible wire format) ─── */
      socket.on('online:list', (employeeIds: string[]) => {
        if (Array.isArray(employeeIds)) usePresenceStore.getState().applyList(employeeIds.map(String));
      });

      socket.on('user:online', (employeeId: string) => {
        if (typeof employeeId === 'string') usePresenceStore.getState().setOnline(String(employeeId));
      });

      socket.on('user:offline', (data: string | { employeeId: string; lastSeenAt?: string }) => {
        const id = typeof data === 'string' ? data : data?.employeeId;
        if (id) usePresenceStore.getState().setOffline(String(id));
      });
    }

    /* ─── Instant local connectivity detection ─── */
    const goOffline = () => {
      // The OS-level network dropped: this tab's socket is doomed — drop our
      // own dot immediately (red, no waiting for the heartbeat timeout) and
      // kill the socket so the reconnect is clean.
      if (myEmployeeId) usePresenceStore.getState().setOffline(myEmployeeId);
      try { socket?.disconnect(); } catch { /* noop */ }
    };
    const goOnline = () => {
      // Network back — self is reachable again and the service re-lists us
      // via socket 'connect' (which re-asserts the full snapshot).
      if (myEmployeeId) usePresenceStore.getState().setOnline(myEmployeeId);
      try { socket?.connect(); } catch { /* noop */ }
    };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);

    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
      try { socket?.disconnect(); } catch { /* noop */ }
      socket = null;
    };
  }, [myEmployeeId]);

  return null;
}
