"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search, Send, Paperclip, Phone, Video, MoreVertical,
  Edit3, Trash2, Check, X, Plug, Info, Smile, Users, User,
  ArrowLeft, Image as ImageIcon, FileText, Download,
} from "lucide-react";
import { Avatar } from "./Avatar";
import { AttachmentCard, AttachmentLightbox } from "./AttachmentView";
import { CallModal } from "./CallModal";
import { ProfileModal } from "./ProfileModal";
import { GroupCreateModal } from "./GroupCreateModal";
import {
  type Attachment, type ChatMessage, type EmployeeLite, type Room,
  parseAttachments, fullName, isOnline, formatTime, formatLastSeen, dateLabel,
} from "./types";

const PURPLE = "#40189D";
const PURPLE_DARK = "#321175";
const GREEN = "#22C55E";
const TEXT_DARK = "#222222";
const TEXT_GRAY = "#888888";

type ChatTab = "all" | "direct" | "group";

interface PendingAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  dataUrl: string;
}

export function ChatPage() {
  const [employees, setEmployees] = useState<EmployeeLite[]>([]);
  const [me, setMe] = useState<string | null>(null);
  const [meAvatar, setMeAvatar] = useState<string | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  const [profileEmployee, setProfileEmployee] = useState<EmployeeLite | null>(null);
  const [callEmployee, setCallEmployee] = useState<EmployeeLite | null>(null);
  const [meetStatus, setMeetStatus] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; msg: string } | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [mobileView, setMobileView] = useState<"list" | "chat">("list");
  const [tab, setTab] = useState<ChatTab>("all");
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const showToast = (kind: "ok" | "err", msg: string) => {
    setToast({ kind, msg });
    setTimeout(() => setToast(null), 3500);
  };

  // ---- bootstrap ----
  useEffect(() => {
    (async () => {
      try { await fetch("/api/chat/seed", { method: "POST" }); } catch { /* */ }
      const er = await fetch("/api/chat/employees");
      const ed = await er.json();
      setEmployees(ed.employees || []);
      const saved = typeof window !== "undefined" ? localStorage.getItem("chat_me") : null;
      const initial = saved && ed.employees?.some((e: EmployeeLite) => e.id === saved) ? saved : ed.employees?.[0]?.id;
      if (initial) {
        setMe(initial);
        const meEmp = ed.employees?.find((e: EmployeeLite) => e.id === initial);
        setMeAvatar(meEmp?.avatar ?? null);
      }
      const params = new URLSearchParams(window.location.search);
      if (params.get("meet_connected")) showToast("ok", "Google account connected. Real Google Meet links enabled.");
      if (params.get("meet_error")) showToast("err", decodeURIComponent(params.get("meet_error")!));
      if (params.get("meet_connected") || params.get("meet_error")) window.history.replaceState({}, "", "/");
    })();
    fetch("/api/chat/meet/status").then((r) => r.json()).then(setMeetStatus).catch(() => {});
  }, []);

  const meEmployee = useMemo(() => employees.find((e) => e.id === me) ?? null, [employees, me]);

  // ---- presence heartbeat ----
  useEffect(() => {
    if (!me) return;
    const ping = () => fetch("/api/chat/presence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ employeeId: me }) });
    ping();
    const t = setInterval(ping, 20000);
    return () => clearInterval(t);
  }, [me]);

  // ---- fetch rooms ----
  const fetchRooms = useCallback(async () => {
    if (!me) return;
    try {
      const r = await fetch(`/api/chat/rooms?employeeId=${encodeURIComponent(me)}`, { cache: "no-store" });
      const d = await r.json();
      if (d.rooms) setRooms(d.rooms);
    } catch { /* */ }
  }, [me]);

  useEffect(() => {
    fetchRooms();
    const t = setInterval(fetchRooms, 4000);
    return () => clearInterval(t);
  }, [fetchRooms]);

  // ---- fetch messages ----
  const fetchMessages = useCallback(async () => {
    if (!selectedRoomId || !me) return;
    try {
      const r = await fetch(`/api/chat/rooms/${selectedRoomId}/messages?employeeId=${encodeURIComponent(me)}`, { cache: "no-store" });
      const d = await r.json();
      if (d.messages) setMessages(d.messages);
    } catch { /* */ }
  }, [selectedRoomId, me]);

  useEffect(() => {
    if (!selectedRoomId) return;
    setLoadingMessages(true);
    setMessages([]);
    fetchMessages().finally(() => setLoadingMessages(false));
    const t = setInterval(fetchMessages, 2500);
    return () => clearInterval(t);
  }, [fetchMessages, selectedRoomId]);

  // when messages arrive, clear the unread badge for the open room locally
  useEffect(() => {
    if (!selectedRoomId) return;
    setRooms((rs) => rs.map((r) => (r.id === selectedRoomId ? { ...r, unreadCount: 0 } : r)));
  }, [selectedRoomId, messages.length]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, selectedRoomId]);

  const selectedRoom = useMemo(() => rooms.find((r) => r.id === selectedRoomId) ?? null, [rooms, selectedRoomId]);
  const other = useMemo<EmployeeLite | null>(() => {
    if (!selectedRoom) return null;
    if (selectedRoom.type === "group") return null;
    return selectedRoom.others[0] ?? selectedRoom.members.find((m) => m.id !== me) ?? null;
  }, [selectedRoom, me]);

  const chatTitle = useMemo(() => {
    if (!selectedRoom) return "";
    if (selectedRoom.type === "group") return selectedRoom.name ?? "Group";
    return other ? fullName(other) : "Direct chat";
  }, [selectedRoom, other]);

  // ---- filter + search ----
  const filteredRooms = useMemo(() => {
    let list = rooms;
    if (tab === "direct") list = rooms.filter((r) => r.type === "direct");
    else if (tab === "group") list = rooms.filter((r) => r.type === "group");
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((r) => {
        const name = r.type === "group" ? r.name ?? "" : r.others.map((o) => fullName(o)).join(" ");
        return name.toLowerCase().includes(q);
      });
    }
    return [...list].sort((a, b) => {
      const at = a.lastMessage?.createdAt ?? a.id;
      const bt = b.lastMessage?.createdAt ?? b.id;
      return new Date(bt).getTime() - new Date(at).getTime();
    });
  }, [rooms, search, tab]);

  const totalUnread = useMemo(() => rooms.reduce((s, r) => s + (r.unreadCount || 0), 0), [rooms]);

  // ---- composer ----
  const autosize = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 120) + "px";
  };
  useEffect(autosize, [draft]);

  const sendMessage = async () => {
    if (!selectedRoomId || !me) return;
    const text = draft.trim();
    if (editingId) {
      if (!text) return;
      try {
        const r = await fetch(`/api/chat/rooms/${selectedRoomId}/messages/${editingId}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ senderId: me, body: text }),
        });
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || "Edit failed"); }
        setEditingId(null); setDraft("");
        await fetchMessages(); await fetchRooms();
      } catch (e) { showToast("err", e instanceof Error ? e.message : "Edit failed"); }
      return;
    }
    if (!text && pending.length === 0) return;
    const attachments = pending.map((p) => ({ id: p.id, name: p.name, type: p.type, size: p.size, dataUrl: p.dataUrl }));
    setDraft(""); setPending([]);
    try {
      const r = await fetch(`/api/chat/rooms/${selectedRoomId}/messages`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ senderId: me, body: text || null, attachments }),
      });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || "Send failed"); }
      await fetchMessages(); await fetchRooms();
    } catch (e) {
      showToast("err", e instanceof Error ? e.message : "Send failed");
      setDraft(text); setPending(attachments);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  };
  const cancelEdit = () => { setEditingId(null); setDraft(""); };

  const deleteMessage = async (m: ChatMessage) => {
    if (!selectedRoomId || !me) return;
    try {
      const r = await fetch(`/api/chat/rooms/${selectedRoomId}/messages/${m.id}?senderId=${encodeURIComponent(me)}`, { method: "DELETE" });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || "Delete failed"); }
      await fetchMessages(); await fetchRooms();
    } catch (e) { showToast("err", e instanceof Error ? e.message : "Delete failed"); }
  };
  const startEdit = (m: ChatMessage) => {
    setEditingId(m.id); setDraft(m.body ?? "");
    setTimeout(() => { textareaRef.current?.focus(); autosize(); }, 0);
  };

  const addFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    for (const f of arr) {
      if (f.size > 1_500_000) { showToast("err", `${f.name} is too large (max ~1MB).`); continue; }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(f);
      });
      setPending((p) => [...p, { id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name: f.name, type: f.type || "application/octet-stream", size: f.size, dataUrl }]);
    }
  };

  // ---- calls ----
  const startAudioCall = () => {
    if (!other) { showToast("err", "Audio call is available in direct chats."); return; }
    setCallEmployee(other);
  };
  const createMeet = async () => {
    if (!selectedRoomId || !me) return;
    try {
      const r = await fetch(`/api/chat/rooms/${selectedRoomId}/meet`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ senderId: me }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not create meeting");
      await fetchMessages(); await fetchRooms();
      showToast("ok", d.method === "google" ? "Google Meet link created and shared." : "Meeting link created.");
    } catch (e) { showToast("err", e instanceof Error ? e.message : "Could not create meeting"); }
  };
  const connectGoogle = async () => {
    try {
      const r = await fetch("/api/chat/meet/connect");
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Google OAuth not configured");
      window.location.href = d.url;
    } catch (e) { showToast("err", e instanceof Error ? e.message : "Could not start Google connect"); }
  };

  const uploadMyPhoto = async (dataUrl: string) => {
    if (!me) return;
    const r = await fetch(`/api/chat/employees/${me}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ avatar: dataUrl }) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || "Upload failed"); }
    setMeAvatar(dataUrl);
    setEmployees((es) => es.map((e) => (e.id === me ? { ...e, avatar: dataUrl } : e)));
    if (profileEmployee?.id === me) setProfileEmployee((p) => (p ? { ...p, avatar: dataUrl } : p));
    await fetchRooms();
    showToast("ok", "Profile photo updated.");
  };

  const createGroup = async (name: string, memberIds: string[]) => {
    if (!me) return;
    const r = await fetch("/api/chat/rooms", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ creatorId: me, name, memberIds }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || "Could not create group"); }
    const d = await r.json();
    await fetchRooms();
    setShowGroupModal(false);
    if (d.room?.id) { setSelectedRoomId(d.room.id); setMobileView("chat"); }
    showToast("ok", `Group "${name}" created.`);
  };

  const lastMessagePreview = (r: Room) => {
    if (!r.lastMessage) return "No messages yet";
    if (r.lastMessage.isDeleted) return "This message was deleted";
    const atts = parseAttachments(r.lastMessage.attachments);
    if (atts.some((a) => a.type === "meeting")) return "Video meeting invite";
    if (atts.length > 0) return `${atts.length} attachment(s)`;
    return r.lastMessage.body || "";
  };
  const lastMessageTime = (r: Room) => {
    if (!r.lastMessage) return "";
    const diff = Date.now() - new Date(r.lastMessage.createdAt).getTime();
    if (diff < 60_000) return "now";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
    return new Date(r.lastMessage.createdAt).toLocaleDateString([], { month: "short", day: "numeric" });
  };

  // ---- message date separators ----
  const messagesWithSeparators = useMemo(() => {
    const out: ({ type: "sep"; label: string; key: string } | { type: "msg"; msg: ChatMessage; key: string })[] = [];
    let lastLabel = "";
    for (const m of messages) {
      const label = dateLabel(m.createdAt);
      if (label !== lastLabel) { out.push({ type: "sep", label, key: `sep-${label}-${m.id}` }); lastLabel = label; }
      out.push({ type: "msg", msg: m, key: m.id });
    }
    return out;
  }, [messages]);

  const mediaFiles = useMemo(() => {
    const items: { type: "image" | "file"; name: string; dataUrl?: string; url?: string; size?: number }[] = [];
    for (const m of messages) {
      if (m.isDeleted) continue;
      for (const a of parseAttachments(m.attachments)) {
        if (a.type === "meeting") continue;
        items.push({ type: a.type.startsWith("image/") ? "image" : "file", name: a.name, dataUrl: a.dataUrl, url: a.url, size: a.size });
      }
    }
    return items;
  }, [messages]);

  const selectRoom = (id: string) => { setSelectedRoomId(id); setMobileView("chat"); };

  const TabButton = ({ value, label, icon, count }: { value: ChatTab; label: string; icon: React.ReactNode; count?: number }) => (
    <button
      onClick={() => setTab(value)}
      className={`relative flex flex-1 items-center justify-center gap-1.5 py-2.5 text-xs font-semibold transition ${tab === value ? "text-[#40189D]" : "text-gray-400 hover:text-gray-600"}`}
    >
      {icon}
      <span>{label}</span>
      {count !== undefined && count > 0 && (
        <span className="ml-0.5 rounded-full bg-[#40189D] px-1.5 text-[10px] font-bold text-white">{count}</span>
      )}
      {tab === value && <span className="absolute bottom-0 left-1/2 h-0.5 w-8 -translate-x-1/2 rounded-full bg-[#40189D]" />}
    </button>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#F5F5F5]" style={{ fontFamily: "var(--font-poppins), sans-serif" }}>
      <div className="mx-auto flex w-full max-w-[1280px] overflow-hidden bg-white shadow-sm my-0 sm:my-4 sm:rounded-2xl" style={{ height: "calc(100vh)" , minHeight: 0 }}>
        {/* ===== Conversation list ===== */}
        <aside className={`flex flex-col border-r border-gray-100 ${mobileView === "list" ? "flex" : "hidden"} md:flex`} style={{ width: "100%", maxWidth: 340 }}>
          {/* Header: my identity */}
          <div className="flex items-center gap-3 border-b border-gray-50 p-4">
            <button onClick={() => meEmployee && setProfileEmployee(meEmployee)} className="relative">
              <Avatar name={meEmployee ? fullName(meEmployee) : "Me"} src={meAvatar} size={44} online={me ? true : undefined} />
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold" style={{ color: TEXT_DARK }}>{meEmployee ? fullName(meEmployee) : "Loading…"}</div>
              <div className="truncate text-xs" style={{ color: TEXT_GRAY }}>{meEmployee?.title ?? ""}</div>
            </div>
            <button onClick={() => setShowGroupModal(true)} className="flex h-9 w-9 items-center justify-center rounded-xl text-white" style={{ backgroundColor: PURPLE }} title="New group">
              <Users size={16} />
            </button>
          </div>

          {/* Search */}
          <div className="p-3">
            <div className="flex items-center gap-2 rounded-xl bg-[#E2E3E5] px-3 py-2.5">
              <Search size={16} style={{ color: TEXT_GRAY }} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search conversations..."
                className="w-full bg-transparent text-sm outline-none placeholder:text-gray-400"
                style={{ color: TEXT_DARK }}
              />
            </div>
          </div>

          {/* Tabs: Chats / Direct / Groups */}
          <div className="flex border-b border-gray-100 px-2">
            <TabButton value="all" label="Chats" icon={<MoreVertical size={14} />} count={totalUnread} />
            <TabButton value="direct" label="Direct" icon={<User size={14} />} />
            <TabButton value="group" label="Groups" icon={<Users size={14} />} />
          </div>

          {/* List */}
          <div className="flex-1 overflow-y-auto px-2 pb-4">
            {filteredRooms.length === 0 && (
              <div className="px-3 py-10 text-center text-sm" style={{ color: TEXT_GRAY }}>
                {tab === "group" ? "No groups yet. Tap the group icon above to create one." : "No conversations found."}
              </div>
            )}
            {filteredRooms.map((r) => {
              const isSel = r.id === selectedRoomId;
              const peer = r.type === "group" ? null : r.others[0];
              const title = r.type === "group" ? r.name : peer ? fullName(peer) : "";
              const online = peer ? isOnline(peer.lastSeenAt) : false;
              const unread = r.unreadCount || 0;
              return (
                <button
                  key={r.id}
                  onClick={() => selectRoom(r.id)}
                  className="mb-1 flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition"
                  style={{ backgroundColor: isSel ? "#F3F0FE" : "transparent" }}
                >
                  {r.type === "group" ? (
                    <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white" style={{ backgroundColor: PURPLE }}>
                      {(r.name ?? "G").slice(0, 2).toUpperCase()}
                    </div>
                  ) : (
                    <Avatar name={title} src={peer?.avatar} size={44} online={online} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold" style={{ color: isSel ? PURPLE : TEXT_DARK }}>{title}</span>
                      <span className="flex-shrink-0 text-[10px] font-medium" style={{ color: unread > 0 ? PURPLE : TEXT_GRAY }}>{lastMessageTime(r)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs" style={{ color: TEXT_GRAY }}>{lastMessagePreview(r)}</span>
                      {unread > 0 && (
                        <span className="flex h-5 min-w-5 flex-shrink-0 items-center justify-center rounded-full px-1.5 text-[10px] font-bold text-white" style={{ backgroundColor: PURPLE }}>{unread}</span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* ===== Chat area ===== */}
        <main className={`flex min-w-0 flex-1 flex-col ${mobileView === "chat" ? "flex" : "hidden"} md:flex`}>
          {selectedRoom ? (
            <>
              {/* Header */}
              <header className="flex items-center gap-3 border-b border-gray-100 px-4 py-3">
                <button onClick={() => setMobileView("list")} className="text-gray-400 hover:text-gray-600 md:hidden">
                  <ArrowLeft size={20} />
                </button>
                <button onClick={() => other && setProfileEmployee(other)} className="flex-shrink-0">
                  {selectedRoom.type === "group" ? (
                    <div className="flex h-10 w-10 items-center justify-center rounded-full text-xs font-semibold text-white" style={{ backgroundColor: PURPLE }}>
                      {(selectedRoom.name ?? "G").slice(0, 2).toUpperCase()}
                    </div>
                  ) : (
                    <Avatar name={chatTitle} src={other?.avatar} size={40} online={other ? isOnline(other.lastSeenAt) : undefined} />
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <button onClick={() => other && setProfileEmployee(other)} className="block truncate text-left text-sm font-semibold hover:underline" style={{ color: TEXT_DARK }}>
                    {chatTitle}
                  </button>
                  <div className="truncate text-xs" style={{ color: other && isOnline(other.lastSeenAt) ? GREEN : TEXT_GRAY }}>
                    {selectedRoom.type === "group" ? `${selectedRoom.members.length} members` : other ? (isOnline(other.lastSeenAt) ? "online" : formatLastSeen(other.lastSeenAt)) : ""}
                  </div>
                </div>
                <button onClick={createMeet} className="flex h-9 w-9 items-center justify-center rounded-xl text-white transition hover:opacity-90 md:h-10 md:w-10" style={{ backgroundColor: PURPLE }} title="Google Meet">
                  <Video size={17} />
                </button>
                <button onClick={startAudioCall} className="flex h-9 w-9 items-center justify-center rounded-xl text-white transition hover:opacity-90 md:h-10 md:w-10" style={{ backgroundColor: GREEN }} title="Audio call">
                  <Phone size={17} />
                </button>
                <button onClick={() => setRightPanelOpen((v) => !v)} className="flex h-9 w-9 items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100 md:h-10 md:w-10" title="Details">
                  <Info size={18} />
                </button>
              </header>

              {/* Messages */}
              <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4" style={{ backgroundColor: "#FAFAFA" }}>
                {loadingMessages && messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm" style={{ color: TEXT_GRAY }}>Loading messages…</div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm" style={{ color: TEXT_GRAY }}>No messages yet. Say hello!</div>
                ) : (
                  <div className="mx-auto flex max-w-2xl flex-col gap-2">
                    {messagesWithSeparators.map((item) =>
                      item.type === "sep" ? (
                        <div key={item.key} className="my-2 flex items-center justify-center">
                          <span className="rounded-full bg-gray-200 px-3 py-1 text-[11px] font-medium text-gray-500">{item.label}</span>
                        </div>
                      ) : (
                        <MessageRow key={item.key} m={item.msg} own={item.msg.senderId === me} isGroup={selectedRoom?.type === "group"} onPreview={setLightbox} onEdit={startEdit} onDelete={deleteMessage} />
                      )
                    )}
                  </div>
                )}
              </div>

              {/* Composer */}
              <div className="border-t border-gray-100 p-3">
                {pending.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-2">
                    {pending.map((p) => (
                      <div key={p.id} className="relative flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 py-1 pl-1 pr-6 text-xs">
                        {p.type.startsWith("image/") ? (
                          <img src={p.dataUrl} alt={p.name} className="h-8 w-8 rounded object-cover" />
                        ) : (
                          <span className="flex h-8 w-8 items-center justify-center rounded bg-gray-200 text-gray-500"><Paperclip size={14} /></span>
                        )}
                        <span className="max-w-[120px] truncate">{p.name}</span>
                        <button onClick={() => setPending((arr) => arr.filter((x) => x.id !== p.id))} className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-gray-400 hover:bg-gray-200"><X size={12} /></button>
                      </div>
                    ))}
                  </div>
                )}
                {editingId && (
                  <div className="mb-2 flex items-center gap-2 rounded-lg bg-[#40189D]/5 px-3 py-1.5 text-xs text-[#40189D]">
                    <Edit3 size={12} /> Editing message
                    <button onClick={cancelEdit} className="ml-auto font-medium hover:underline">Cancel</button>
                  </div>
                )}
                <div className="flex items-end gap-0">
                  <button onClick={() => fileInputRef.current?.click()} className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-l-xl text-gray-500 hover:bg-gray-100" style={{ border: "1px solid #eee", borderRight: "none" }} title="Attach file">
                    <Paperclip size={18} />
                  </button>
                  <input ref={fileInputRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
                  <div className="flex flex-1 items-end" style={{ border: "1px solid #eee", borderRight: "none" }}>
                    <textarea
                      ref={textareaRef}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={onKeyDown}
                      rows={1}
                      placeholder="Type your message..."
                      className="max-h-[120px] w-full resize-none bg-transparent px-3 py-3 text-sm outline-none placeholder:text-gray-400"
                      style={{ color: TEXT_DARK }}
                    />
                    <button className="flex h-11 w-11 flex-shrink-0 items-center justify-center text-gray-400 hover:text-gray-600" title="Emoji">
                      <Smile size={18} />
                    </button>
                  </div>
                  <button
                    onClick={sendMessage}
                    className="flex h-11 flex-shrink-0 items-center gap-1.5 rounded-r-xl px-4 text-sm font-semibold text-white transition hover:opacity-90 md:px-5"
                    style={{ backgroundColor: PURPLE }}
                    title="Send"
                  >
                    <Send size={16} />
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center" style={{ color: TEXT_GRAY }}>
              <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-2xl bg-white shadow-sm">
                <Users size={28} style={{ color: PURPLE }} />
              </div>
              <div className="text-base font-medium" style={{ color: TEXT_DARK }}>Select a conversation</div>
              <div className="mt-1 max-w-sm text-sm">Pick a chat on the left, or start a new group with the purple button.</div>
              <div className="mt-6 w-full max-w-md rounded-2xl border border-gray-200 bg-white p-4 text-left">
                <div className="mb-1 flex items-center gap-2 text-sm font-semibold" style={{ color: TEXT_DARK }}>
                  <Plug size={16} style={{ color: PURPLE }} /> Google Meet setup
                </div>
                <div className="text-xs" style={{ color: TEXT_GRAY }}>
                  {meetStatus?.connected ? "Connected — real Google Meet links will be created." : meetStatus?.configured ? "Configured but not connected. Click below to sign in." : "Not configured. Meeting links use a Jitsi fallback. Set Google env vars to enable real Meet."}
                </div>
                {meetStatus?.configured && !meetStatus?.connected && (
                  <button onClick={connectGoogle} className="mt-3 inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-white" style={{ backgroundColor: PURPLE }}>
                    <Plug size={15} /> Connect company Google account
                  </button>
                )}
              </div>
            </div>
          )}
        </main>

        {/* ===== Right panel: members + shared media/files ===== */}
        {selectedRoom && (
          <aside className={`border-l border-gray-100 ${rightPanelOpen ? "block" : "hidden"} lg:block`} style={{ width: 280 }}>
            <div className="flex h-full flex-col">
              <div className="flex items-center justify-between border-b border-gray-50 p-4">
                <span className="text-sm font-semibold" style={{ color: TEXT_DARK }}>
                  {selectedRoom.type === "group" ? "Members" : "Profile"}
                </span>
                <button onClick={() => setRightPanelOpen(false)} className="text-gray-400 hover:text-gray-600 lg:hidden"><X size={18} /></button>
              </div>

              {/* Direct: contact profile. Group: members list. */}
              <div className="border-b border-gray-50 p-4">
                {selectedRoom.type === "group" ? (
                  <div className="space-y-2">
                    {selectedRoom.members.map((m) => (
                      <button key={m.id} onClick={() => setProfileEmployee(m)} className="flex w-full items-center gap-3 rounded-lg p-1.5 text-left hover:bg-gray-50">
                        <Avatar name={fullName(m)} src={m.avatar} size={36} online={isOnline(m.lastSeenAt)} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium" style={{ color: TEXT_DARK }}>{fullName(m)}{m.id === me && " (you)"}</div>
                          <div className="truncate text-xs" style={{ color: TEXT_GRAY }}>{m.title ?? ""}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  other && (
                    <div className="flex flex-col items-center">
                      <button onClick={() => setProfileEmployee(other)}>
                        <Avatar name={fullName(other)} src={other.avatar} size={80} online={isOnline(other.lastSeenAt)} />
                      </button>
                      <button onClick={() => setProfileEmployee(other)} className="mt-3 text-sm font-semibold hover:underline" style={{ color: TEXT_DARK }}>{fullName(other)}</button>
                      <div className="text-xs" style={{ color: TEXT_GRAY }}>{other.title ?? ""}</div>
                    </div>
                  )
                )}
              </div>

              {/* Shared media */}
              <div className="border-b border-gray-50 p-4">
                <div className="mb-2 flex items-center gap-2 text-sm font-semibold" style={{ color: TEXT_DARK }}>
                  <ImageIcon size={15} /> Media
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {mediaFiles.filter((f) => f.type === "image").slice(0, 8).map((f, i) => (
                    <button key={i} onClick={() => f.dataUrl && setLightbox({ id: `m-${i}`, name: f.name, type: "image/png", dataUrl: f.dataUrl })} className="aspect-square overflow-hidden rounded-lg">
                      {f.dataUrl && <img src={f.dataUrl} alt={f.name} className="h-full w-full object-cover" />}
                    </button>
                  ))}
                  {mediaFiles.filter((f) => f.type === "image").length === 0 && (
                    <div className="col-span-4 py-3 text-center text-xs" style={{ color: TEXT_GRAY }}>No media shared</div>
                  )}
                </div>
              </div>

              {/* Shared files */}
              <div className="flex-1 overflow-y-auto p-4">
                <div className="mb-2 flex items-center gap-2 text-sm font-semibold" style={{ color: TEXT_DARK }}>
                  <FileText size={15} /> Files
                </div>
                <div className="space-y-2">
                  {mediaFiles.filter((f) => f.type === "file").map((f, i) => (
                    <div key={i} className="flex items-center gap-3 rounded-lg border border-gray-100 p-2">
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-red-50">
                        <FileText size={16} className="text-red-500" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium" style={{ color: TEXT_DARK }}>{f.name}</div>
                        <div className="text-[10px]" style={{ color: TEXT_GRAY }}>{f.size ? `${(f.size / 1024).toFixed(1)} KB` : ""}</div>
                      </div>
                      <a href={f.dataUrl || f.url} download={f.name} className="text-gray-400 hover:text-gray-700" title="Download">
                        <Download size={14} />
                      </a>
                    </div>
                  ))}
                  {mediaFiles.filter((f) => f.type === "file").length === 0 && (
                    <div className="py-3 text-center text-xs" style={{ color: TEXT_GRAY }}>No files shared</div>
                  )}
                </div>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* ===== Modals ===== */}
      <AttachmentLightbox attachment={lightbox} onClose={() => setLightbox(null)} />
      {profileEmployee && (
        <ProfileModal employee={profileEmployee} isMe={profileEmployee.id === me} onClose={() => setProfileEmployee(null)} onUploadPhoto={uploadMyPhoto} />
      )}
      {callEmployee && <CallModal employee={callEmployee} onClose={() => setCallEmployee(null)} />}
      {showGroupModal && me && (
        <GroupCreateModal employees={employees} meId={me} onClose={() => setShowGroupModal(false)} onCreate={createGroup} />
      )}

      {toast && (
        <div className={`fixed bottom-5 left-1/2 z-[60] -translate-x-1/2 rounded-xl px-4 py-2.5 text-sm font-medium text-white shadow-lg ${toast.kind === "ok" ? "bg-gray-900" : "bg-red-600"}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}

// ---- single message row ----
function MessageRow({
  m, own, isGroup, onPreview, onEdit, onDelete,
}: {
  m: ChatMessage; own: boolean; isGroup: boolean;
  onPreview: (a: Attachment) => void;
  onEdit: (m: ChatMessage) => void;
  onDelete: (m: ChatMessage) => void;
}) {
  const atts = parseAttachments(m.attachments);
  return (
    <div className={`group flex items-end gap-2 ${own ? "justify-end" : "justify-start"}`}>
      {!own && <Avatar name={fullName(m.sender)} src={m.sender.avatar} size={32} />}
      <div className={`flex max-w-[75%] flex-col ${own ? "items-end" : "items-start"}`}>
        {!own && isGroup && (
          <div className="mb-0.5 px-1 text-xs font-medium" style={{ color: TEXT_GRAY }}>{fullName(m.sender)}</div>
        )}
        <div
          className="relative px-4 py-2.5 text-sm"
          style={{
            backgroundColor: own ? "#FFFFFF" : "#40189D",
            color: own ? TEXT_DARK : "#FFFFFF",
            borderRadius: own ? "6px 0 6px 6px" : "0 12px 12px 12px",
            boxShadow: "0 1px 2px rgba(0,0,0,0.06)",
            border: own ? "1px solid #eee" : "none",
          }}
        >
          {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
          {atts.map((a) => (
            <AttachmentCard key={a.id} a={a} onPreview={onPreview} />
          ))}
          {m.isDeleted && <span className="italic opacity-70">This message was deleted</span>}
        </div>
        <div className="mt-0.5 flex items-center gap-1 px-1 text-[10px]" style={{ color: TEXT_GRAY }}>
          {formatTime(m.createdAt)}
          {m.isEdited && <span>· edited</span>}
        </div>
        {own && !m.isDeleted && (
          <div className="hidden gap-1 group-hover:flex">
            <button onClick={() => onEdit(m)} className="rounded p-1 text-gray-400 hover:bg-gray-200 hover:text-gray-700" title="Edit"><Edit3 size={12} /></button>
            <button onClick={() => onDelete(m)} className="rounded p-1 text-gray-400 hover:bg-red-100 hover:text-red-600" title="Delete"><Trash2 size={12} /></button>
          </div>
        )}
      </div>
    </div>
  );
}
