/**
 * teams-chat — client types + pure helpers (Task 3-c).
 *
 * Mirrors the REST contract in agent-ctx/teams-chat-contract.md
 * (Task 3-a implements the routes; this module is the single client-side
 * source of truth for their DTO shapes). Also hosts the small pure helpers
 * the page and sub-components share: authorized file/image URL builders,
 * optimistic-message merging and conversation sorting.
 *
 * Everything here must stay isomorphic-safe EXCEPT the *Token helpers which
 * read localStorage (browser only — they are only ever called from client
 * components).
 */

/* ─── DTOs (server contract) ─── */

export interface ConversationMemberDTO {
  id: string;
  userId: string; // Employee.id
  role: 'admin' | 'member';
  lastReadAt: string | null;
  joinedAt: string;
  employee: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    avatar: string | null;
    photoVersion: string;
    status: string;
  } | null;
}

export interface ConversationLastMessageDTO {
  id: string;
  body: string;
  senderId: string;
  createdAt: string;
  messageType: string;
  fileUrl: string | null;
  fileName: string | null;
  isDeleted: boolean;
}

export interface ConversationDTO {
  id: string;
  type: 'direct' | 'group';
  name: string | null; // null for direct — resolved via members[].employee
  avatarUrl: string | null;
  createdBy: string;
  lastMessageAt: string | null;
  createdAt: string;
  members: ConversationMemberDTO[];
  lastMessage: ConversationLastMessageDTO | null;
  unreadCount: number;
  myLastReadAt: string | null;
}

/** Client-side extensions carried by optimistic rows only. */
export interface MessageDTOLocalFlags {
  /** Present while the POST is in flight / failed (id === clientId until replaced). */
  clientId?: string;
  /** True while the POST is in flight. */
  pending?: boolean;
  /** True when the POST failed — red failed state + retry affordance. */
  failed?: boolean;
}

export type MessageDTOType = 'text' | 'file' | 'image' | 'call_log';

export interface MessageDTO extends MessageDTOLocalFlags {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  messageType: MessageDTOType;
  fileUrl: string | null;
  fileName: string | null;
  /** Issue 1 — @-mentions: Employee.id strings tagged by the sender. */
  mentions?: string[];
  replyToMessageId: string | null;
  parentMessage: {
    id: string;
    content: string;
    senderId: string;
    senderName: string;
    messageType: string;
    fileName: string | null;
  } | null;
  status: 'sent' | 'delivered' | 'seen';
  isDeleted: boolean;
  createdAt: string;
  sender: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    avatar: string | null;
    photoVersion: string;
  } | null;
}

/** GET /api/chat/employees — lightweight directory for the sidebar. */
export interface EmployeeDirectoryEntry {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatar: string | null;
  photoVersion: string;
  status: string;
  jobTitle?: string | null;
  /** Issue 1 — mention popover shows "department · role" under the name. */
  department?: string | null;
}

/* ─── Authorized URL builders ─── */

/** Viewer JWT for query-token endpoints (files). Browser only. */
function viewerToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem('tb_token') || '';
  } catch {
    return '';
  }
}

function appendQuery(url: string, params: string[]): string {
  if (params.length === 0) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${params.join('&')}`;
}

/** Image message src — appends the viewer token + optional cache-busting version. */
export function withFileToken(fileUrl: string | null | undefined, version?: string | null): string {
  const url = (fileUrl || '').trim();
  if (!url) return '';
  if (/^data:/i.test(url) || /^https?:\/\//i.test(url)) return url;
  const params: string[] = [];
  const token = viewerToken();
  if (token) params.push(`token=${encodeURIComponent(token)}`);
  const v = (version || '').trim();
  if (v) params.push(`v=${encodeURIComponent(v)}`);
  return appendQuery(url, params);
}

/** File download anchor src — token + forced attachment disposition. */
export function fileDownloadSrc(fileUrl: string | null | undefined): string {
  const url = (fileUrl || '').trim();
  if (!url) return '';
  if (/^data:/i.test(url)) return url;
  const params: string[] = [];
  const token = viewerToken();
  if (token) params.push(`token=${encodeURIComponent(token)}`);
  params.push('download=1');
  return appendQuery(url, params);
}

/* ─── Merging / sorting ─── */

function isLocalRow(m: MessageDTO): boolean {
  return m.pending === true || m.failed === true;
}

/**
 * Merge message lists (existing + incoming), deduping across BOTH identity
 * axes: server `id` and the optimistic `clientId`. A server row always wins
 * over a local pending/failed row sharing the same clientId, so the
 * optimistic bubble is replaced by its persisted twin exactly once.
 * Result is ordered oldest → newest.
 */
export function mergeMessages(existing: MessageDTO[], incoming: MessageDTO[]): MessageDTO[] {
  type Slot = { key: string; msg: MessageDTO };
  const slots = new Map<string, Slot>();

  const put = (msg: MessageDTO) => {
    const keys = [msg.clientId ? `cid:${msg.clientId}` : null, `id:${msg.id}`].filter(
      (k): k is string => Boolean(k),
    );
    // Locate an existing slot this message belongs to.
    let target: Slot | null = null;
    for (const k of keys) {
      const hit = slots.get(k);
      if (hit) {
        target = hit;
        break;
      }
    }
    if (!target) {
      const slot: Slot = { key: keys[0], msg };
      for (const k of keys) slots.set(k, slot);
      return;
    }
    // Prefer the persisted (non-local) row over a pending/failed twin.
    const replaceSlot = (updated: Slot) => {
      for (const [k, slot] of slots) if (slot === target) slots.set(k, updated);
      for (const k of keys) slots.set(k, updated);
    };
    if (isLocalRow(target.msg) && !isLocalRow(msg)) {
      replaceSlot({ key: target.key, msg });
    } else if (!isLocalRow(target.msg) && !isLocalRow(msg) && target.msg.id !== msg.id) {
      // Same clientId but distinct server ids (defensive) — keep the first.
      return;
    } else {
      replaceSlot({ key: target.key, msg });
    }
  };

  for (const m of existing) put(m);
  for (const m of incoming) put(m);

  // Collapse aliased slots, sort by createdAt (tiebreak on id for stability).
  const seen = new Set<string>();
  const out: MessageDTO[] = [];
  const rows = Array.from(new Set(Array.from(slots.values()).map((s) => s.msg)));
  rows.sort((a, b) => {
    const at = new Date(a.createdAt).getTime();
    const bt = new Date(b.createdAt).getTime();
    if (at !== bt) return at - bt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  for (const m of rows) {
    const identity = m.clientId || m.id;
    if (seen.has(m.id) || seen.has(identity)) continue;
    seen.add(m.id);
    seen.add(identity);
    out.push(m);
  }
  return out;
}

/** Inbox order — most recent activity first, never-messaged rooms last (newest first). */
export function sortConversations(list: ConversationDTO[]): ConversationDTO[] {
  return [...list].sort((a, b) => {
    const at = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : null;
    const bt = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : null;
    if (at !== null && bt !== null) return bt - at;
    if (at !== null) return -1;
    if (bt !== null) return 1;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}
