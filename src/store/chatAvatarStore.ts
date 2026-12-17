'use client';

import { create } from 'zustand';

/**
 * Global cache-busting registry for chat profile photos.
 *
 * The server stamps every avatar payload with a content signature
 * (photoVersion). When a photo changes — an employee uploads a new picture,
 * or HR approves a pending one — the API layer broadcasts `avatar:update`
 * over the real-time service; every connected chat session records the new
 * version here, and every <ChatAvatar> instance for that employee rebuilds
 * its <img> URL, so the new picture appears instantly across the contact
 * list, message bubbles, group members, search results and notifications —
 * no manual refresh needed.
 */
interface ChatAvatarState {
  /** employeeId → latest known photoVersion */
  versions: Record<string, string>;
  /** Record (or force-bust) the version for one employee. */
  bump: (employeeId: string, version?: string) => void;
}

export const useChatAvatarStore = create<ChatAvatarState>((set) => ({
  versions: {},
  bump: (employeeId, version) =>
    set((state) => {
      if (!employeeId) return state;
      const current = state.versions[employeeId];
      const next = version === undefined ? '' : version;
      if (current === next) return state;
      return { versions: { ...state.versions, [employeeId]: next } };
    }),
}));
