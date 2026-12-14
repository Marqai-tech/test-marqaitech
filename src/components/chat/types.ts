export interface EmployeeLite {
  id: string;
  firstName: string;
  lastName: string;
  avatar: string | null;
  title?: string | null;
  department?: string | null;
  lastSeenAt?: string | null;
}

export interface Attachment {
  id: string;
  name: string;
  type: string;
  size?: number;
  dataUrl?: string;
  // meeting-type attachments
  url?: string;
  code?: string;
  method?: "google" | "fallback";
}

export interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  sender: EmployeeLite;
  body: string | null;
  attachments: string | null; // JSON string of Attachment[]
  isEdited: boolean;
  isDeleted: boolean;
  createdAt: string;
}

export interface Room {
  id: string;
  type: "direct" | "group";
  name: string | null;
  members: EmployeeLite[];
  others: EmployeeLite[];
  lastMessage: {
    id: string;
    body: string | null;
    attachments: string | null;
    senderId: string;
    createdAt: string;
    isDeleted: boolean;
  } | null;
  unreadCount: number;
}

export function parseAttachments(raw: string | null): Attachment[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as Attachment[]) : [];
  } catch {
    return [];
  }
}

export function fullName(e: { firstName: string; lastName: string }): string {
  return `${e.firstName} ${e.lastName}`.trim();
}

export function initials(e: { firstName: string; lastName: string }): string {
  return `${e.firstName?.[0] ?? ""}${e.lastName?.[0] ?? ""}`.toUpperCase();
}

// Deterministic color from a name, for the initials fallback.
export function avatarColor(name: string): string {
  const palette = [
    "#5B3FD4", "#0EA5E9", "#F59E0B", "#10B981", "#EF4444",
    "#EC4899", "#8B5CF6", "#14B8A6", "#F97316", "#6366F1",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
}

export function isOnline(lastSeenAt?: string | null): boolean {
  if (!lastSeenAt) return false;
  const diff = Date.now() - new Date(lastSeenAt).getTime();
  return diff < 60_000;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatLastSeen(lastSeenAt?: string | null): string {
  if (!lastSeenAt) return "offline";
  const diff = Date.now() - new Date(lastSeenAt).getTime();
  if (diff < 60_000) return "online";
  if (diff < 3_600_000) return `last seen ${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `last seen ${Math.floor(diff / 3_600_000)}h ago`;
  return `last seen ${new Date(lastSeenAt).toLocaleDateString()}`;
}

// Returns "Today" | "Yesterday" | a formatted date, for message date separators.
export function dateLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfDay.getTime()) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
