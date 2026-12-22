'use client';

/**
 * NewGroupModal — Teams-style "New Group" dialog (Task 3-c).
 *
 * Name input + searchable checkbox member list + Create button (min 1
 * member). Posts POST /api/chat/conversations/group and hands the created
 * ConversationDTO back to the parent via onCreated.
 *
 * The parent mounts this component ONLY while open, so the inner form state
 * is fresh on every open — no reset effects needed.
 */

import { useMemo, useState } from 'react';
import { TbSearch, TbUsers } from 'react-icons/tb';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { getEmployeeDisplayName } from '@/lib/display-name';
import type { ConversationDTO, EmployeeDirectoryEntry } from './types';

export interface NewGroupModalProps {
  employees: EmployeeDirectoryEntry[];
  /** Employee.id of the viewer (excluded from the selectable list). */
  currentUserId: string;
  onCreated: (conversation: ConversationDTO) => void;
  onClose: () => void;
}

export default function NewGroupModal({ employees, currentUserId, onCreated, onClose }: NewGroupModalProps) {
  const [name, setName] = useState('');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);

  const candidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees
      .filter((e) => String(e.id) !== String(currentUserId))
      .filter((e) => {
        if (!q) return true;
        const full = `${e.firstName} ${e.lastName}`.toLowerCase();
        return full.includes(q) || (e.email || '').toLowerCase().includes(q);
      });
  }, [employees, search, currentUserId]);

  const toggleMember = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const createGroup = async () => {
    const groupName = name.trim();
    if (!groupName) {
      toast.error('Enter a group name');
      return;
    }
    if (selectedIds.size < 1) {
      toast.error('Select at least one member');
      return;
    }
    setCreating(true);
    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
      const r = await fetch('/api/chat/conversations/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ name: groupName, memberIds: Array.from(selectedIds) }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to create group');
      toast.success(`Group "${groupName}" created`);
      onCreated(d.conversation as ConversationDTO);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to create group');
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md rounded-2xl p-0" aria-describedby={undefined}>
        <DialogHeader className="px-6 pt-6">
          <DialogTitle className="flex items-center gap-2 text-lg font-bold text-[#1B1D21]">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#EDE9FB] text-[#5B3FD4]">
              <TbUsers className="h-4 w-4" />
            </span>
            New group
          </DialogTitle>
          <DialogDescription className="text-sm text-[#6E7079]">
            Create a channel and add colleagues. Everyone added sees the conversation instantly.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 px-6">
          <div>
            <label htmlFor="new-group-name" className="mb-1 block text-xs font-semibold text-[#4B4E57]">
              Group name
            </label>
            <Input
              id="new-group-name"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Design guild"
              autoFocus
              className="border-[#DDDDE5] text-sm"
            />
          </div>

          <div>
            <label htmlFor="new-group-search" className="mb-1 block text-xs font-semibold text-[#4B4E57]">
              Members ({selectedIds.size} selected)
            </label>
            <div className="relative">
              <TbSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]" />
              <Input
                id="new-group-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search colleagues..."
                className="border-[#DDDDE5] pl-9 text-sm"
              />
            </div>
            <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-[#EEEFF4] [scrollbar-width:thin]">
              {candidates.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-[#9CA3AF]">No colleagues match “{search}”</p>
              ) : (
                candidates.map((emp) => {
                  const displayName = getEmployeeDisplayName(emp) || emp.email;
                  const checked = selectedIds.has(emp.id);
                  return (
                    <label
                      key={emp.id}
                      className={`flex cursor-pointer items-center gap-3 px-3 py-2 transition-colors ${
                        checked ? 'bg-[#EDE9FB]' : 'hover:bg-[#F5F6FA]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleMember(emp.id)}
                        className="h-4 w-4 accent-[#5B3FD4]"
                        aria-label={`Add ${displayName}`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-[#1B1D21]">{displayName}</span>
                        <span className="block truncate text-xs text-[#8A8A98]">
                          {emp.jobTitle || emp.email}
                        </span>
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2 px-6 pb-6 pt-2">
          <Button type="button" variant="outline" onClick={onClose} className="rounded-lg">
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void createGroup()}
            disabled={creating || selectedIds.size < 1 || !name.trim()}
            className="rounded-lg bg-[#5B3FD4] text-white hover:bg-[#4C35B8]"
          >
            {creating ? 'Creating…' : 'Create group'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
