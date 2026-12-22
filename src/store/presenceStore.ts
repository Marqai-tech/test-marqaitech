'use client';

/**
 * Presence store — real-time employee Online (green) / Offline (red) status.
 *
 * Source of truth: the unified realtime service (mini-services/chat-realtime)
 * keeps an in-memory Map<employeeId, Set<socketId>> — one entry per TAB, so a
 * user stays online until EVERY tab/device drops (internet loss included;
 * the socket heartbeat: pingInterval 10s / pingTimeout 5s detects it fast).
 *
 * The service broadcasts:
 *   - `online:list`   (initial snapshot to every newly connected socket)
 *   - `user:online`   (employeeId)  when a user's FIRST tab connects
 *   - `user:offline`  ({ employeeId, lastSeenAt }) when their LAST tab drops
 *
 * PresenceBridge (mounted once per dashboard tab) feeds this zustand store;
 * every <PresenceDot /> / <ChatAvatar showPresence /> renders from it with
 * no per-page socket wiring needed.
 */
import { create } from 'zustand';

interface PresenceState {
  /** employeeIds currently online (any tab). */
  online: Record<string, true>;
  /** Replace the whole set (initial snapshot). */
  applyList: (employeeIds: string[]) => void;
  setOnline: (employeeId: string) => void;
  setOffline: (employeeId: string) => void;
  isOnline: (employeeId: string | null | undefined) => boolean;
  /** Total count — handy for sidebar badges / debugging. */
  count: () => number;
}

/** ISSUE-1 — the ONE normalization point: every id entering (or leaving)
 *  the store becomes a strict string, so `String(employee.id)` on the
 *  backend, the socket wire and every avatar selector always match — even
 *  when a payload sneaks in a numeric id from a legacy caller. */
function normId(id: unknown): string {
  return typeof id === 'string' ? id : id == null ? '' : String(id);
}

export const usePresenceStore = create<PresenceState>((set, get) => ({
  online: {},
  applyList: (employeeIds) => {
    const next: Record<string, true> = {};
    for (const raw of employeeIds) {
      const id = normId(raw);
      if (id) next[id] = true;
    }
    set({ online: next });
  },
  setOnline: (employeeId) => {
    const id = normId(employeeId);
    if (!id) return;
    set((prev) => (prev.online[id] ? prev : { online: { ...prev.online, [id]: true } }));
  },
  setOffline: (employeeId) => {
    const id = normId(employeeId);
    if (!id) return;
    set((prev) => {
      if (!prev.online[id]) return prev;
      const next = { ...prev.online };
      delete next[id];
      return { online: next };
    });
  },
  isOnline: (employeeId) => Boolean(employeeId && get().online[normId(employeeId)]),
  count: () => Object.keys(get().online).length,
}));

export default usePresenceStore;
