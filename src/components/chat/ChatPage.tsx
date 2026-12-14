"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search, Send, Paperclip, Phone, Video, MoreVertical,
  Edit3, Trash2, Check, X, Plug, Info, Settings, Smile,
  LayoutGrid, User, FileText, Image as ImageIcon, Download, Eye,
} from "lucide-react";
import { Avatar } from "./Avatar";
import { AttachmentCard, AttachmentLightbox } from "./AttachmentView";
import { CallModal } from "./CallModal";
import { ProfileModal } from "./ProfileModal";
import {
  type Attachment, type ChatMessage, type EmployeeLite, type Room,
  parseAttachments, fullName, isOnline, formatTime, formatLastSeen,
} from "./types";

// Jobie color tokens (extracted from the template DOM)
const PURPLE = "#40189D";
const PURPLE_DARK = "#321175";
const GREEN = "#22C55E";
const BG_PAGE = "#F5F5F5";
const BUBBLE_RECV = "#40189D"; // received (left) = purple
const BUBBLE_SENT = "#FFFFFF"; // sent (right) = white
const SEARCH_BG = "#E2E3E5";
const TEXT_DARK = "#222222";
const TEXT_GRAY = "#888888";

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
    if (!selectedRoomId) return;
    try {
      const r = await fetch(`/api/chat/rooms/${selectedRoomId}/messages`, { cache: "no-store" });
      const d = await r.json();
      if (d.messages) setMessages(d.messages);
    } catch { /* */ }
  }, [selectedRoomId]);

  useEffect(() => {
    if (!selectedRoomId) return;
    setLoadingMessages(true);
    setMessages([]);
    fetchMessages().finally(() => setLoadingMessages(false));
    const t = setInterval(fetchMessages, 2500);
    return () => clearInterval(t);
  }, [fetchMessages, selectedRoomId]);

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

  const filteredRooms = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = rooms;
    if (q) {
      list = rooms.filter((r) => {
        const name = r.type === "group" ? r.name ?? "" : r.others.map((o) => fullName(o)).join(" ");
        return name.toLowerCase().includes(q);
      });
    }
    return [...list].sort((a, b) => {
      const an = a.type === "group" ? a.name ?? "" : a.others[0] ? fullName(a.others[0]) : "";
      const bn = b.type === "group" ? b.name ?? "" : b.others[0] ? fullName(b.others[0]) : "";
      return an.localeCompare(bn);
    });
  }, [rooms, search]);

  // ---- composer auto-resize ----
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
      showToast(d.method === "fallback" ? "ok" : "ok", d.method === "fallback" ? "Meeting link created. Connect Google for real Meet." : "Google Meet link created and shared.");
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
    if (diff < 60_000) return "NOW";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} MIN`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} HR`;
    return new Date(r.lastMessage.createdAt).toLocaleDateString([], { month: "short", day: "numeric" });
  };

  // collect all attachments in the current conversation for the right panel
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

  return (
    <div className="flex h-screen w-full overflow-hidden" style={{ backgroundColor: BG_PAGE, fontFamily: "var(--font-poppins), sans-serif" }}>
      {/* ===== Column 1: Purple navigation sidebar (Jobie deznav) ===== */}
      <nav className="hidden flex-col justify-between p-5 lg:flex" style={{ width: 250, backgroundColor: PURPLE, borderTopRightRadius: 24, borderBottomRightRadius: 24 }}>
        <div>
          {/* Logo */}
          <div className="mb-8 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white font-extrabold italic" style={{ color: PURPLE }}>3</div>
            <span className="text-xl font-extrabold italic text-white">3Boxes</span>
          </div>
          {/* Nav items */}
          <div className="space-y-1">
            <NavItem icon={<LayoutGrid size={18} />} label="Dashboard" />
            <NavItem icon={<User size={18} />} label="Profile" />
            <NavItem icon={<Settings size={18} />} label="Account" />
            <NavItem icon={<FileText size={18} />} label="CMS" />
            <NavItem icon={<LayoutGrid size={18} />} label="Apps" active />
            <div className="ml-4 mt-1 space-y-1 rounded-xl p-2" style={{ backgroundColor: PURPLE_DARK }}>
              <SubNavItem label="Chat" active />
              <SubNavItem label="Profile" />
              <SubNavItem label="Post Details" />
              <SubNavItem label="Edit Profile" />
              <SubNavItem label="Email" />
              <SubNavItem label="Calendar" />
              <SubNavItem label="Shop" />
            </div>
            <NavItem icon={<LayoutGrid size={18} />} label="AiKit" />
            <NavItem icon={<LayoutGrid size={18} />} label="Pages" />
          </div>
        </div>
        {/* Bottom CTA */}
        <button className="flex items-center justify-center gap-2 rounded-full px-4 py-3 text-sm font-bold text-white" style={{ backgroundColor: GREEN }}>
          Docs & Components ↗
        </button>
      </nav>

      {/* ===== Columns 2-4: chat card ===== */}
      <div className="mx-auto flex w-full max-w-[1180px] overflow-hidden bg-white shadow-sm my-4 rounded-2xl" style={{ height: "calc(100vh - 32px)" }}>
        {/* --- Column 2: Contact list --- */}
        <aside className={`flex flex-col border-r border-gray-100 ${mobileView === "list" ? "flex" : "hidden"} md:flex`} style={{ width: 300 }}>
          {/* Header */}
          <div className="flex items-center gap-3 border-b border-gray-50 p-4">
            <button onClick={() => meEmployee && setProfileEmployee(meEmployee)}>
              <Avatar name={meEmployee ? fullName(meEmployee) : "Me"} src={meAvatar} size={44} online={me ? true : undefined} />
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold" style={{ color: TEXT_DARK }}>{meEmployee ? fullName(meEmployee) : "Loading…"}</div>
              <div className="truncate text-xs" style={{ color: TEXT_GRAY }}>{meEmployee?.title ?? ""}</div>
            </div>
            <button className="flex h-9 w-9 items-center justify-center rounded-xl" style={{ backgroundColor: "#EDE7FB", color: PURPLE }} title="Settings">
              <Settings size={16} />
            </button>
          </div>
          {/* Search */}
          <div className="p-3">
            <div className="flex items-center gap-2 rounded-xl px-3 py-2.5" style={{ backgroundColor: SEARCH_BG }}>
              <Search size={16} style={{ color: TEXT_GRAY }} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search..."
                className="w-full bg-transparent text-sm outline-none placeholder:text-gray-400"
                style={{ color: TEXT_DARK }}
              />
            </div>
          </div>
          {/* Contact list */}
          <div className="flex-1 overflow-y-auto px-2 pb-4">
            <div className="px-3 pb-2 pt-1 text-xs font-semibold uppercase tracking-wide" style={{ color: TEXT_GRAY }}>Chat List</div>
            {filteredRooms.length === 0 && (
              <div className="px-3 py-8 text-center text-sm" style={{ color: TEXT_GRAY }}>No conversations found.</div>
            )}
            {filteredRooms.map((r) => {
              const isSel = r.id === selectedRoomId;
              const peer = r.type === "group" ? null : r.others[0];
              const title = r.type === "group" ? r.name : peer ? fullName(peer) : "";
              const online = peer ? isOnline(peer.lastSeenAt) : false;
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
                      <span className="flex-shrink-0 text-[10px] font-medium uppercase" style={{ color: TEXT_GRAY }}>{lastMessageTime(r)}</span>
                    </div>
                    <div className="truncate text-xs" style={{ color: TEXT_GRAY }}>{lastMessagePreview(r)}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* --- Column 3: Chat area --- */}
        <main className={`flex min-w-0 flex-1 flex-col ${mobileView === "chat" ? "flex" : "hidden"} md:flex`}>
          {selectedRoom ? (
            <>
              {/* Chat header */}
              <header className="flex items-center gap-3 border-b border-gray-100 px-5 py-3.5">
                <button onClick={() => setMobileView("list")} className="text-gray-400 hover:text-gray-600 md:hidden">
                  <MoreVertical size={20} />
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
                {/* Call buttons: Google Meet (purple) + Audio (green) */}
                <button
                  onClick={createMeet}
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-white transition hover:opacity-90"
                  style={{ backgroundColor: PURPLE }}
                  title="Create Google Meet meeting"
                >
                  <Video size={18} />
                </button>
                <button
                  onClick={startAudioCall}
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-white transition hover:opacity-90"
                  style={{ backgroundColor: GREEN }}
                  title="Start audio call"
                >
                  <Phone size={18} />
                </button>
                <button onClick={() => other && setProfileEmployee(other)} className="flex h-10 w-10 items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100" title="Profile">
                  <Info size={18} />
                </button>
              </header>

              {/* Messages */}
              <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 py-5" style={{ backgroundColor: "#FAFAFA" }}>
                {loadingMessages && messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm" style={{ color: TEXT_GRAY }}>Loading messages…</div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm" style={{ color: TEXT_GRAY }}>No messages yet. Say hello!</div>
                ) : (
                  <div className="mx-auto flex max-w-2xl flex-col gap-3">
                    {messages.map((m) => {
                      const own = m.senderId === me;
                      const atts = parseAttachments(m.attachments);
                      return (
                        <div key={m.id} className={`group flex items-end gap-2 ${own ? "justify-end" : "justify-start"}`}>
                          {!own && <Avatar name={fullName(m.sender)} src={m.sender.avatar} size={32} />}
                          <div className={`flex max-w-[75%] flex-col ${own ? "items-end" : "items-start"}`}>
                            {!own && selectedRoom?.type === "group" && (
                              <div className="mb-0.5 px-1 text-xs font-medium" style={{ color: TEXT_GRAY }}>{fullName(m.sender)}</div>
                            )}
                            <div
                              className="relative px-4 py-2.5 text-sm"
                              style={{
                                backgroundColor: own ? BUBBLE_SENT : BUBBLE_RECV,
                                color: own ? TEXT_DARK : "#FFFFFF",
                                borderRadius: own ? "6px 0 6px 6px" : "0 12px 12px 12px",
                                boxShadow: "0 1px 2px rgba(0,0,0,0.06)",
                                border: own ? "1px solid #eee" : "none",
                              }}
                            >
                              {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
                              {atts.map((a) => (
                                <AttachmentCard key={a.id} a={a} onPreview={(att) => setLightbox(att)} />
                              ))}
                              {m.isDeleted && <span className="italic opacity-70">This message was deleted</span>}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1 px-1 text-[10px]" style={{ color: TEXT_GRAY }}>
                              {formatTime(m.createdAt)}
                              {m.isEdited && <span>· edited</span>}
                            </div>
                            {own && !m.isDeleted && (
                              <div className="hidden gap-1 group-hover:flex">
                                <button onClick={() => startEdit(m)} className="rounded p-1 text-gray-400 hover:bg-gray-200 hover:text-gray-700" title="Edit"><Edit3 size={12} /></button>
                                <button onClick={() => deleteMessage(m)} className="rounded p-1 text-gray-400 hover:bg-red-100 hover:text-red-600" title="Delete"><Trash2 size={12} /></button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Composer */}
              <div className="border-t border-gray-100 p-4">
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
                <div className="flex items-end gap-0">
                  <button onClick={() => fileInputRef.current?.click()} className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-l-xl text-gray-500 hover:bg-gray-100" style={{ border: "1px solid #eee", borderRight: "none" }} title="Attach file">
                    <Paperclip size={18} />
                  </button>
                  <input ref={fileInputRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
                  <div className="flex flex-1 items-end" style={{ border: "1px solid #eee", borderRight: "none", borderTop: "1px solid #eee" }}>
                    <textarea
                      ref={textareaRef}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={onKeyDown}
                      rows={1}
                      placeholder={editingId ? "Edit your message…" : "Type your message..."}
                      className="max-h-[120px] w-full resize-none bg-transparent px-3 py-3 text-sm outline-none placeholder:text-gray-400"
                      style={{ color: TEXT_DARK }}
                    />
                    <button className="flex h-11 w-11 flex-shrink-0 items-center justify-center text-gray-400 hover:text-gray-600" title="Emoji">
                      <Smile size={18} />
                    </button>
                  </div>
                  {editingId ? (
                    <button onClick={cancelEdit} className="flex h-11 items-center justify-center rounded-r-xl bg-gray-200 px-4 text-sm font-semibold text-gray-700 hover:bg-gray-300" title="Cancel edit">
                      <X size={18} />
                    </button>
                  ) : (
                    <button
                      onClick={sendMessage}
                      className="flex h-11 flex-shrink-0 items-center gap-1.5 rounded-r-xl px-5 text-sm font-semibold text-white transition hover:opacity-90"
                      style={{ backgroundColor: PURPLE }}
                      title="Send"
                    >
                      Send <Send size={16} />
                    </button>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center text-center" style={{ color: TEXT_GRAY }}>
              <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-2xl bg-white shadow-sm">
                <Video size={28} style={{ color: PURPLE }} />
              </div>
              <div className="text-base font-medium" style={{ color: TEXT_DARK }}>Select a conversation</div>
              <div className="mt-1 max-w-sm text-sm">Pick a contact on the left to start chatting.</div>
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

        {/* --- Column 4: Media & Files panel (Jobie right panel) --- */}
        <aside className="hidden flex-col border-l border-gray-100 xl:flex" style={{ width: 280 }}>
          {selectedRoom && other ? (
            <>
              {/* Profile mini-header */}
              <div className="flex flex-col items-center border-b border-gray-50 p-5">
                <button onClick={() => setProfileEmployee(other)}>
                  <Avatar name={fullName(other)} src={other.avatar} size={80} online={isOnline(other.lastSeenAt)} />
                </button>
                <button onClick={() => setProfileEmployee(other)} className="mt-3 text-sm font-semibold hover:underline" style={{ color: TEXT_DARK }}>{fullName(other)}</button>
                <div className="text-xs" style={{ color: TEXT_GRAY }}>{other.title ?? ""}</div>
              </div>
              {/* Media grid */}
              <div className="border-b border-gray-50 p-4">
                <div className="mb-2 text-sm font-semibold" style={{ color: TEXT_DARK }}>Media</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {mediaFiles.filter((f) => f.type === "image").slice(0, 8).map((f, i) => (
                    <button key={i} onClick={() => f.dataUrl && setLightbox({ id: `m-${i}`, name: f.name, type: "image/png", dataUrl: f.dataUrl })} className="aspect-square overflow-hidden rounded-lg">
                      {f.dataUrl && <img src={f.dataUrl} alt={f.name} className="h-full w-full object-cover" />}
                    </button>
                  ))}
                  {mediaFiles.filter((f) => f.type === "image").length === 0 && (
                    <div className="col-span-4 py-4 text-center text-xs" style={{ color: TEXT_GRAY }}>No media shared yet</div>
                  )}
                </div>
              </div>
              {/* Files list */}
              <div className="flex-1 overflow-y-auto p-4">
                <div className="mb-2 text-sm font-semibold" style={{ color: TEXT_DARK }}>Files</div>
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
                    <div className="py-4 text-center text-xs" style={{ color: TEXT_GRAY }}>No files shared yet</div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center p-4 text-center text-xs" style={{ color: TEXT_GRAY }}>
              Select a conversation to see shared media & files
            </div>
          )}
        </aside>
      </div>

      {/* ===== Modals & overlays ===== */}
      <AttachmentLightbox attachment={lightbox} onClose={() => setLightbox(null)} />
      {profileEmployee && (
        <ProfileModal employee={profileEmployee} isMe={profileEmployee.id === me} onClose={() => setProfileEmployee(null)} onUploadPhoto={uploadMyPhoto} />
      )}
      {callEmployee && <CallModal employee={callEmployee} onClose={() => setCallEmployee(null)} />}

      {toast && (
        <div className={`fixed bottom-5 left-1/2 z-[60] -translate-x-1/2 rounded-xl px-4 py-2.5 text-sm font-medium text-white shadow-lg ${toast.kind === "ok" ? "bg-gray-900" : "bg-red-600"}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}

// ---- Jobie sidebar nav items ----
function NavItem({ icon, label, active }: { icon: React.ReactNode; label: string; active?: boolean }) {
  return (
    <button className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${active ? "bg-white/15 text-white" : "text-white/80 hover:bg-white/10"}`}>
      {icon}
      <span className="flex-1 text-left">{label}</span>
      {!active && <span className="text-white/40">›</span>}
    </button>
  );
}

function SubNavItem({ label, active }: { label: string; active?: boolean }) {
  return (
    <button className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${active ? "bg-white/15 font-semibold text-white" : "text-white/80 hover:bg-white/10"}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-white/50" />
      <span>{label}</span>
    </button>
  );
}
