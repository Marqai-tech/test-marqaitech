'use client';

/**
 * PresenceBridge — mounted ONCE per dashboard tab (dashboard layout).
 *
 * Responsibilities (Feature: real-time Online/Offline employee status):
 *   1. Hold a dedicated presence socket to the unified realtime service.
 *      Each tab contributes one socket to the service's
 *      Map<employeeId, Set<socketId>> — multi-tab presence for free.
 *   2. Feed the global presenceStore:
 *        - `online:list`  → initial snapshot of who is already online
 *        - `user:online`  → set green
 *        - `user:offline` → set red (fires only when the LAST tab drops)
 *   3. Mirror the browser's connectivity into the store instantly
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

export default function PresenceBridge() {
  const myEmployeeId = useAuthStore((s) => s.user?.employee?.id || undefined);

  useEffect(() => {
    const socketUrl = resolveSocketUrl();
    if (!socketUrl) return; // plain Vercel deploy without the realtime service
    const token = getToken() || localStorage.getItem('tb_token');
    if (!token) return;

    let socket: Socket | null = io(socketUrl, {
      auth: { token, employeeId: myEmployeeId },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      reconnectionAttempts: Infinity,
    });

    socket.on('connect', () => {
      // Re-connected (initial or after a network blip) — the service pushes
      // the authoritative `online:list` snapshot on every connect; nothing
      // else to do here.
    });

    socket.on('online:list', (employeeIds: string[]) => {
      if (Array.isArray(employeeIds)) usePresenceStore.getState().applyList(employeeIds);
    });

    // Wire format kept backward-compatible: a plain employeeId string.
    socket.on('user:online', (employeeId: string) => {
      if (typeof employeeId === 'string') usePresenceStore.getState().setOnline(employeeId);
    });

    socket.on('user:offline', (data: string | { employeeId: string; lastSeenAt?: string }) => {
      const id = typeof data === 'string' ? data : data?.employeeId;
      if (id) usePresenceStore.getState().setOffline(id);
    });

    /* ─── Instant local connectivity detection ─── */
    const goOffline = () => {
      // The OS-level network dropped: this tab's socket is doomed — drop our
      // own dot immediately and kill the socket so the reconnect is clean.
      if (myEmployeeId) usePresenceStore.getState().setOffline(myEmployeeId);
      try { socket?.disconnect(); } catch { /* noop */ }
    };
    const goOnline = () => {
      // Network back — the service re-lists us via socket 'connect'.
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
