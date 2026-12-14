"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search, Send, Paperclip, Phone, Video, MoreVertical,
  Edit3, Trash2, Check, X, Plug, Info,
} from "lucide-react";
import { Avatar } from "./Avatar";
import { AttachmentCard, AttachmentLightbox } from "./AttachmentView";
import { CallModal } from "./CallModal";
import { ProfileModal } from "./ProfileModal";
import {
  type Attachment, type ChatMessage, type EmployeeLite, type Room,
  parseAttachments, fullName, isOnline, formatTime, formatLastSeen,
} from "./types";

const BRAND = "#5B3FD4";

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
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [meetStatus, setMeetStatus] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; msg: string } | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const showToast = (kind: "ok" | "err", msg: string) => {
    setToast({ kind, msg });
    setTimeout(() => setToast(null), 3500);
  };

  // ---- bootstrap ----
  useEffect(() => {
    (async () => {
      try {
        await fetch("/api/chat/seed", { method: "POST" });
      } catch {
        /* ignore */
      }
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
      // meet connect result params
      const params = new URLSearchParams(window.location.search);
      if (params.get("meet_connected")) showToast("ok", "Google account connected. You can create real Google Meet links now.");
      if (params.get("meet_error")) showToast("err", decodeURIComponent(params.get("meet_error")!));
      if (params.get("meet_connected") || params.get("meet_error")) {
        window.history.replaceState({}, "", "/");
      }
    })();
    fetch("/api/chat/meet/status").then((r) => r.json()).then(setMeetStatus).catch(() => {});
  }, []);

  const meEmployee = useMemo(
    () => employees.find((e) => e.id === me) ?? null,
    [employees, me]
  );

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
    } catch {
      /* ignore */
    }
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
    } catch {
      /* ignore */
    }
  }, [selectedRoomId]);

  useEffect(() => {
    if (!selectedRoomId) return;
    setLoadingMessages(true);
    setMessages([]);
    fetchMessages().finally(() => setLoadingMessages(false));
    const t = setInterval(fetchMessages, 2500);
    return () => clearInterval(t);
  }, [fetchMessages, selectedRoomId]);

  // ---- autoscroll on new messages ----
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, selectedRoomId]);

  const selectedRoom = useMemo(
    () => rooms.find((r) => r.id === selectedRoomId) ?? null,
    [rooms, selectedRoomId]
  );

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

  // ---- alphabetical grouping of rooms ----
  const filteredRooms = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = rooms;
    if (q) {
      list = rooms.filter((r) => {
        const name = r.type === "group" ? r.name ?? "" : r.others.map((o) => fullName(o)).join(" ");
        return name.toLowerCase().includes(q);
      });
    }
    const sorted = [...list].sort((a, b) => {
      const an = a.type === "group" ? a.name ?? "" : a.others[0] ? fullName(a.others[0]) : "";
      const bn = b.type === "group" ? b.name ?? "" : b.others[0] ? fullName(b.others[0]) : "";
      return an.localeCompare(bn);
    });
    return sorted;
  }, [rooms, search]);

  const grouped = useMemo(() => {
    const map = new Map<string, Room[]>();
    for (const r of filteredRooms) {
      const name = r.type === "group" ? r.name ?? "#" : r.others[0] ? fullName(r.others[0]) : "#";
      const letter = (name[0] || "#").toUpperCase();
      if (!map.has(letter)) map.set(letter, []);
      map.get(letter)!.push(r);
    }
    return Array.from(map.entries());
  }, [filteredRooms]);

  // ---- composer auto-resize ----
  const autosize = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 128) + "px";
  };
  useEffect(autosize, [draft]);

  // ---- send / edit ----
  const sendMessage = async () => {
    if (!selectedRoomId || !me) return;
    const text = draft.trim();
    if (editingId) {
      if (!text) return;
      try {
        const r = await fetch(`/api/chat/rooms/${selectedRoomId}/messages/${editingId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ senderId: me, body: text }),
        });
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          throw new Error(d.error || "Edit failed");
        }
        setEditingId(null);
        setDraft("");
        await fetchMessages();
        await fetchRooms();
      } catch (e) {
        showToast("err", e instanceof Error ? e.message : "Edit failed");
      }
      return;
    }
    if (!text && pending.length === 0) return;
    const attachments = pending.map((p) => ({ id: p.id, name: p.name, type: p.type, size: p.size, dataUrl: p.dataUrl }));
    setDraft("");
    setPending([]);
    try {
      const r = await fetch(`/api/chat/rooms/${selectedRoomId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ senderId: me, body: text || null, attachments }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.error || "Send failed");
      }
      await fetchMessages();
      await fetchRooms();
    } catch (e) {
      showToast("err", e instanceof Error ? e.message : "Send failed");
      setDraft(text);
      setPending(attachments);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraft("");
  };

  const deleteMessage = async (m: ChatMessage) => {
    if (!selectedRoomId || !me) return;
    try {
      const r = await fetch(`/api/chat/rooms/${selectedRoomId}/messages/${m.id}?senderId=${encodeURIComponent(me)}`, {
        method: "DELETE",
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.error || "Delete failed");
      }
      await fetchMessages();
      await fetchRooms();
    } catch (e) {
      showToast("err", e instanceof Error ? e.message : "Delete failed");
    }
  };

  const startEdit = (m: ChatMessage) => {
    setEditingId(m.id);
    setDraft(m.body ?? "");
    setTimeout(() => {
      textareaRef.current?.focus();
      autosize();
    }, 0);
  };

  // ---- attachments in composer ----
  const addFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    for (const f of arr) {
      if (f.size > 1_500_000) {
        showToast("err", `${f.name} is too large (max ~1MB).`);
        continue;
      }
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
    if (!other) {
      showToast("err", "Audio call is available in direct chats.");
      return;
    }
    setCallEmployee(other);
  };

  const createMeet = async () => {
    if (!selectedRoomId || !me) return;
    try {
      const r = await fetch(`/api/chat/rooms/${selectedRoomId}/meet`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ senderId: me }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not create meeting");
      await fetchMessages();
      await fetchRooms();
      if (d.method === "fallback") {
        showToast("ok", "Meeting link created. Connect your Google account in Setup to use real Google Meet.");
      } else {
        showToast("ok", "Google Meet link created and shared in chat.");
      }
    } catch (e) {
      showToast("err", e instanceof Error ? e.message : "Could not create meeting");
    }
  };

  const connectGoogle = async () => {
    try {
      const r = await fetch("/api/chat/meet/connect");
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Google OAuth not configured");
      window.location.href = d.url;
    } catch (e) {
      showToast("err", e instanceof Error ? e.message : "Could not start Google connect");
    }
  };

  // ---- profile photo upload (me) ----
  const uploadMyPhoto = async (dataUrl: string) => {
    if (!me) return;
    const r = await fetch(`/api/chat/employees/${me}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ avatar: dataUrl }),
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      throw new Error(d.error || "Upload failed");
    }
    setMeAvatar(dataUrl);
    setEmployees((es) => es.map((e) => (e.id === me ? { ...e, avatar: dataUrl } : e)));
    if (profileEmployee?.id === me) setProfileEmployee((p) => (p ? { ...p, avatar: dataUrl } : p));
    await fetchRooms();
    showToast("ok", "Profile photo updated. It now shows in all chats.");
  };

  const switchIdentity = (id: string) => {
    setMe(id);
    localStorage.setItem("chat_me", id);
    const emp = employees.find((e) => e.id === id);
    setMeAvatar(emp?.avatar ?? null);
    setSelectedRoomId(null);
    setSwitcherOpen(false);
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
    return formatTime(r.lastMessage.createdAt);
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#f3f3f7] text-gray-900">
      {/* ---------- Sidebar: contact list ---------- */}
      <aside className="flex w-full max-w-[340px] flex-col border-r border-gray-200 bg-white md:w-[340px]">
        {/* My identity header */}
        <div className="flex items-center gap-3 border-b border-gray-100 p-4">
          <button onClick={() => meEmployee && setProfileEmployee(meEmployee)} className="relative">
            <Avatar name={meEmployee ? fullName(meEmployee) : "Me"} src={meAvatar} size={44} rounded="rounded-xl" online={me ? true : undefined} />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-gray-900">{meEmployee ? fullName(meEmployee) : "Loading…"}</div>
            <div className="truncate text-xs text-gray-500">{meEmployee?.title ?? ""}</div>
          </div>
          <div className="relative">
            <button
              onClick={() => setSwitcherOpen((v) => !v)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
              title="Switch identity (demo)"
            >
              <MoreVertical size={18} />
            </button>
            {switcherOpen && (
              <div className="absolute right-0 top-9 z-30 w-56 rounded-xl border border-gray-200 bg-white py-1 shadow-lg">
                <div className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">Switch identity (demo)</div>
                {employees.map((e) => (
                  <button
                    key={e.id}
                    onClick={() => switchIdentity(e.id)}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-gray-50 ${e.id === me ? "bg-gray-50" : ""}`}
                  >
                    <Avatar name={fullName(e)} src={e.avatar} size={28} rounded="rounded-lg" />
                    <span className="flex-1 truncate">{fullName(e)}</span>
                    {e.id === me && <Check size={15} style={{ color: BRAND }} />}
                  </button>
                ))}
                <div className="mt-1 border-t border-gray-100 px-3 py-2 text-[11px] text-gray-400">Use this to test both sides of a chat.</div>
              </div>
            )}
          </div>
        </div>

        {/* Search */}
        <div className="p-3">
          <div className="flex items-center gap-2 rounded-xl bg-gray-100 px-3 py-2">
            <Search size={16} className="text-gray-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search people…"
              className="w-full bg-transparent text-sm outline-none placeholder:text-gray-400"
            />
          </div>
        </div>

        {/* Contact list */}
        <div className="flex-1 overflow-y-auto px-2 pb-4">
          {grouped.length === 0 && (
            <div className="px-3 py-8 text-center text-sm text-gray-400">No conversations found.</div>
          )}
          {grouped.map(([letter, rs]) => (
            <div key={letter} className="mb-1">
              <div className="px-3 py-1 text-xs font-semibold text-gray-400">{letter}</div>
              {rs.map((r) => {
                const isSel = r.id === selectedRoomId;
                const peer = r.type === "group" ? null : r.others[0];
                const title = r.type === "group" ? r.name : peer ? fullName(peer) : "";
                const online = peer ? isOnline(peer.lastSeenAt) : false;
                return (
                  <button
                    key={r.id}
                    onClick={() => setSelectedRoomId(r.id)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${isSel ? "bg-[#5B3FD4]/10" : "hover:bg-gray-50"}`}
                  >
                    {r.type === "group" ? (
                      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#5B3FD4] text-white">
                        <span className="text-sm font-semibold">{(r.name ?? "G").slice(0, 2).toUpperCase()}</span>
                      </div>
                    ) : (
                      <Avatar name={title} src={peer?.avatar} size={44} rounded="rounded-xl" online={online} />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`truncate text-sm font-medium ${isSel ? "text-[#5B3FD4]" : "text-gray-900"}`}>{title}</span>
                        <span className="flex-shrink-0 text-[11px] text-gray-400">{lastMessageTime(r)}</span>
                      </div>
                      <div className="truncate text-xs text-gray-500">{lastMessagePreview(r)}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </aside>

      {/* ---------- Chat column ---------- */}
      <main className="flex min-w-0 flex-1 flex-col">
        {selectedRoom ? (
          <>
            {/* Chat header */}
            <header className="flex items-center gap-3 border-b border-gray-200 bg-white px-4 py-3">
              <button onClick={() => other && setProfileEmployee(other)} className="flex-shrink-0">
                {selectedRoom.type === "group" ? (
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#5B3FD4] text-white">
                    <span className="text-xs font-semibold">{(selectedRoom.name ?? "G").slice(0, 2).toUpperCase()}</span>
                  </div>
                ) : (
                  <Avatar
                    name={chatTitle}
                    src={other?.avatar}
                    size={40}
                    rounded="rounded-xl"
                    online={other ? isOnline(other.lastSeenAt) : undefined}
                  />
                )}
              </button>
              <div className="min-w-0 flex-1">
                <button onClick={() => other && setProfileEmployee(other)} className="block truncate text-left text-sm font-semibold text-gray-900 hover:underline">
                  {chatTitle}
                </button>
                <div className="truncate text-xs" style={{ color: other && isOnline(other.lastSeenAt) ? "#22C55E" : "#9ca3af" }}>
                  {selectedRoom.type === "group" ? `${selectedRoom.members.length} members` : other ? formatLastSeen(other.lastSeenAt) : ""}
                </div>
              </div>

              {/* Call controls: exactly two buttons — Google Meet + Audio */}
              <button
                onClick={createMeet}
                className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-white transition hover:opacity-90"
                style={{ backgroundColor: BRAND }}
                title="Create a Google Meet meeting and share the link in chat"
              >
                <Video size={16} />
                <span className="hidden sm:inline">Google Meet</span>
              </button>
              <button
                onClick={startAudioCall}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gray-200 text-gray-700 transition hover:bg-gray-50"
                title="Start a native audio call (WebRTC)"
              >
                <Phone size={16} />
              </button>
              <button
                onClick={() => other && setProfileEmployee(other)}
                className="hidden h-9 w-9 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 md:inline-flex"
                title="View profile"
              >
                <Info size={18} />
              </button>
            </header>

            {/* Messages */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto bg-[#f3f3f7] px-4 py-4">
              {loadingMessages && messages.length === 0 ? (
                <div className="flex h-full items-center justify-center text-sm text-gray-400">Loading messages…</div>
              ) : messages.length === 0 ? (
                <div className="flex h-full items-center justify-center text-sm text-gray-400">No messages yet. Say hello!</div>
              ) : (
                <div className="mx-auto flex max-w-3xl flex-col gap-2">
                  {messages.map((m) => {
                    const own = m.senderId === me;
                    const atts = parseAttachments(m.attachments);
                    return (
                      <div key={m.id} className={`group flex items-end gap-2 ${own ? "flex-row-reverse" : "flex-row"}`}>
                        {!own && <Avatar name={fullName(m.sender)} src={m.sender.avatar} size={28} rounded="rounded-lg" />}
                        <div className={`flex max-w-[78%] flex-col ${own ? "items-end" : "items-start"}`}>
                          {!own && selectedRoom?.type === "group" && (
                            <div className="mb-0.5 px-1 text-xs font-medium text-gray-500">{fullName(m.sender)}</div>
                          )}
                          <div className={`relative rounded-2xl px-3 py-2 text-sm shadow-sm ${own ? "bg-[#5B3FD4] text-white" : "bg-[#E9E9EE] text-gray-900"} ${m.isDeleted ? "italic opacity-70" : ""}`}>
                            {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
                            {atts.map((a) => (
                              <AttachmentCard key={a.id} a={a} onPreview={(att) => setLightbox(att)} />
                            ))}
                            <div className={`mt-0.5 flex items-center gap-1 text-[10px] ${own ? "text-white/70" : "text-gray-500"}`}>
                              {formatTime(m.createdAt)}
                              {m.isEdited && <span>· edited</span>}
                            </div>
                          </div>
                          {/* hover actions for own, non-deleted messages */}
                          {own && !m.isDeleted && (
                            <div className="mt-1 hidden gap-1 group-hover:flex">
                              <button onClick={() => startEdit(m)} className="rounded p-1 text-gray-400 hover:bg-gray-200 hover:text-gray-700" title="Edit"><Edit3 size={13} /></button>
                              <button onClick={() => deleteMessage(m)} className="rounded p-1 text-gray-400 hover:bg-red-100 hover:text-red-600" title="Delete"><Trash2 size={13} /></button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>
              )}
            </div>

            {/* Composer */}
            <div className="border-t border-gray-200 bg-white p-3">
              {pending.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {pending.map((p) => (
                    <div key={p.id} className="relative flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 py-1 pl-1 pr-7 text-xs">
                      {p.type.startsWith("image/") ? (
                         
                        <img src={p.dataUrl} alt={p.name} className="h-8 w-8 rounded object-cover" />
                      ) : (
                        <span className="flex h-8 w-8 items-center justify-center rounded bg-gray-200 text-gray-500"><Paperclip size={14} /></span>
                      )}
                      <span className="max-w-[120px] truncate">{p.name}</span>
                      <button
                        onClick={() => setPending((arr) => arr.filter((x) => x.id !== p.id))}
                        className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-gray-400 hover:bg-gray-200"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-end gap-2">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100"
                  title="Attach file"
                >
                  <Paperclip size={20} />
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <div className="flex flex-1 items-end rounded-2xl border border-gray-200 bg-white px-3 py-1.5 focus-within:border-[#5B3FD4]">
                  <textarea
                    ref={textareaRef}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={onKeyDown}
                    rows={1}
                    placeholder={editingId ? "Edit your message…" : "Type a message… (Enter to send, Shift+Enter for new line)"}
                    className="max-h-32 w-full resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-gray-400"
                  />
                </div>
                {editingId ? (
                  <button onClick={cancelEdit} className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-gray-100 text-gray-600 hover:bg-gray-200" title="Cancel edit">
                    <X size={18} />
                  </button>
                ) : null}
                <button
                  onClick={sendMessage}
                  className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl text-white transition hover:opacity-90"
                  style={{ backgroundColor: BRAND }}
                  title="Send"
                >
                  <Send size={18} />
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex h-full flex-col items-center justify-center text-center text-gray-400">
            <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-2xl bg-white shadow-sm">
              <Video size={28} style={{ color: BRAND }} />
            </div>
            <div className="text-base font-medium text-gray-600">Select a conversation</div>
            <div className="mt-1 max-w-sm text-sm">Pick a contact on the left to start chatting. Your profile photo, calls and file sharing all live here.</div>
            {/* Google connect setup card */}
            <div className="mt-6 w-full max-w-md rounded-2xl border border-gray-200 bg-white p-4 text-left">
              <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-gray-800">
                <Plug size={16} style={{ color: BRAND }} /> Google Meet setup
              </div>
              <div className="text-xs text-gray-500">
                {meetStatus?.connected
                  ? "Connected — real Google Meet links will be created."
                  : meetStatus?.configured
                  ? "Configured but not yet connected. Click below to sign in with the company Google account."
                  : "Not configured. Meeting links use a Jitsi fallback. Set the Google env vars (see report) to enable real Google Meet."}
              </div>
              {meetStatus?.configured && !meetStatus?.connected && (
                <button onClick={connectGoogle} className="mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-white" style={{ backgroundColor: BRAND }}>
                  <Plug size={15} /> Connect company Google account
                </button>
              )}
            </div>
          </div>
        )}
      </main>

      {/* ---------- Modals & overlays ---------- */}
      <AttachmentLightbox attachment={lightbox} onClose={() => setLightbox(null)} />
      {profileEmployee && (
        <ProfileModal
          employee={profileEmployee}
          isMe={profileEmployee.id === me}
          onClose={() => setProfileEmployee(null)}
          onUploadPhoto={uploadMyPhoto}
        />
      )}
      {callEmployee && <CallModal employee={callEmployee} onClose={() => setCallEmployee(null)} />}

      {/* Toast */}
      {toast && (
        <div className={`fixed bottom-5 left-1/2 z-[60] -translate-x-1/2 rounded-xl px-4 py-2.5 text-sm font-medium text-white shadow-lg ${toast.kind === "ok" ? "bg-gray-900" : "bg-red-600"}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}
