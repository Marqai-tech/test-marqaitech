"use client";

import { useState } from "react";
import { X, Check, Search } from "lucide-react";
import { Avatar } from "./Avatar";
import { fullName, isOnline } from "./types";
import type { EmployeeLite } from "./types";

interface GroupCreateModalProps {
  employees: EmployeeLite[];
  meId: string;
  onClose: () => void;
  onCreate: (name: string, memberIds: string[]) => Promise<void>;
}

export function GroupCreateModal({ employees, meId, onClose, onCreate }: GroupCreateModalProps) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const others = employees.filter((e) => e.id !== meId);
  const filtered = others.filter((e) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return fullName(e).toLowerCase().includes(q);
  });

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCreate = async () => {
    setErr(null);
    if (!name.trim()) { setErr("Please enter a group name."); return; }
    if (selected.size < 1) { setErr("Select at least one other member."); return; }
    setCreating(true);
    try {
      await onCreate(name.trim(), Array.from(selected));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not create group");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold text-gray-900">New Group</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
        </div>

        <label className="mb-1 block text-xs font-medium text-gray-500">Group name</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Engineering Team"
          className="mb-4 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm outline-none focus:border-[#40189D]"
        />

        <label className="mb-1 block text-xs font-medium text-gray-500">Add members ({selected.size} selected)</label>
        <div className="mb-2 flex items-center gap-2 rounded-xl bg-gray-100 px-3 py-2">
          <Search size={15} className="text-gray-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search employees..."
            className="w-full bg-transparent text-sm outline-none"
          />
        </div>

        <div className="max-h-64 overflow-y-auto rounded-xl border border-gray-100">
          {filtered.length === 0 && (
            <div className="px-3 py-6 text-center text-sm text-gray-400">No employees found.</div>
          )}
          {filtered.map((e) => {
            const isSel = selected.has(e.id);
            return (
              <button
                key={e.id}
                onClick={() => toggle(e.id)}
                className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition ${isSel ? "bg-[#40189D]/5" : "hover:bg-gray-50"}`}
              >
                <Avatar name={fullName(e)} src={e.avatar} size={36} online={isOnline(e.lastSeenAt)} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-gray-900">{fullName(e)}</div>
                  <div className="truncate text-xs text-gray-400">{e.title ?? ""}</div>
                </div>
                <div className={`flex h-5 w-5 items-center justify-center rounded-md border ${isSel ? "border-[#40189D] bg-[#40189D] text-white" : "border-gray-300"}`}>
                  {isSel && <Check size={13} />}
                </div>
              </button>
            );
          })}
        </div>

        {err && <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{err}</div>}

        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-xl px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100">Cancel</button>
          <button
            onClick={handleCreate}
            disabled={creating}
            className="rounded-xl bg-[#40189D] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#321175] disabled:opacity-60"
          >
            {creating ? "Creating…" : "Create Group"}
          </button>
        </div>
      </div>
    </div>
  );
}
