'use client';

/**
 * AddTeammatesDrawer — slide-over employee inviter for the LIVE call screen
 * (Issue: "Add Teammates (+ user) button inside the active call").
 *
 * Opened from the "Add Teammates" floating action button on the call screen.
 * Lists HRMS employees with their LIVE presence dots (green online / red
 * offline, straight from the global presenceStore fed by the realtime
 * socket) and a searchable list. "Ring / Add" dispatches the backend call
 * dispatcher with the CURRENT active roomId/callType — the invitee gets an
 * instant in-app incoming-call modal AND a Windows Web Push notification
 * carrying their own zero-login callToken, so they join the ongoing call
 * with ONE click.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TbCheck,
  TbPhoneCalling,
  TbSearch,
  TbUserPlus,
  TbX,
} from 'react-icons/tb';
import toast from 'react-hot-toast';
import { getAuthHeaders } from '@/lib/token-storage';
import { usePresenceStore } from '@/store/presenceStore';
import { PresenceDot } from '@/components/presence/PresenceDot';
import { getEmployeeDisplayName } from '@/lib/display-name';

export interface DrawerEmployee {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  avatar?: string | null;
  photoVersion?: string | null;
}

interface AddTeammatesDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Live CallLog.id — the invite endpoint rings people into THIS call. */
  callId: string;
  callType: 'audio' | 'video';
  /** Employee ids already in the call — shown as "In call", not ringable. */
  participantIds?: string[];
}

function initialsOf(e: DrawerEmployee): string {
  const a = (e.firstName || '').trim().charAt(0);
  const b = (e.lastName || '').trim().charAt(0);
  return `${a}${b}`.toUpperCase() || '?';
}

export function AddTeammatesDrawer({ open, onClose, callId, callType, participantIds }: AddTeammatesDrawerProps) {
  const [search, setSearch] = useState('');
  const [employees, setEmployees] = useState<DrawerEmployee[]>([]);
  const [loading, setLoading] = useState(false);
  const [invitedIds, setInvitedIds] = useState<Set<string>>(new Set());
  const [ringingIds, setRingingIds] = useState<Set<string>>(new Set());
  const reqRef = useRef(0);

  const inCallIds = useMemo(() => new Set(participantIds || []), [participantIds]);
  // Subscribe to the presence map so the green/red dots flip LIVE while the
  // drawer is open (a teammate hopping online re-renders their row).
  const onlineMap = usePresenceStore(s => s.online);

  /* ── Directory search (same endpoint the chat "new chat" modal uses) ── */
  const fetchEmployees = useCallback(async (q: string) => {
    const req = ++reqRef.current;
    setLoading(true);
    try {
      const r = await fetch(`/api/employees?limit=200&excludeInactive=true&search=${encodeURIComponent(q)}`, {
        headers: getAuthHeaders(),
      });
      const d = await r.json();
      if (req !== reqRef.current) return; // a newer request superseded this one
      if (r.ok) {
        setEmployees((d.employees || []) as DrawerEmployee[]);
      } else {
        setEmployees([]);
      }
    } catch {
      if (req === reqRef.current) setEmployees([]);
    } finally {
      if (req === reqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => { void fetchEmployees(search.trim()); }, 250);
    return () => clearTimeout(t);
  }, [open, search, fetchEmployees]);

  // NOTE: transient state (invited / ringing / search) intentionally has NO
  // reset effect — the parents render this drawer with key={callId}, so each
  // call mounts a FRESH drawer instance instead of mutating running state.

  /* ── Ring / Add — backend call dispatcher (in-app modal + Web Push) ── */
  const inviteEmployee = useCallback(async (emp: DrawerEmployee) => {
    if (ringingIds.has(emp.id) || invitedIds.has(emp.id) || inCallIds.has(emp.id)) return;
    setRingingIds(prev => { const next = new Set(prev); next.add(emp.id); return next; });
    try {
      const r = await fetch(`/api/collaboration/chat/calls/${callId}/invite`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ employeeIds: [emp.id] }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not ring this teammate');
      setInvitedIds(prev => { const next = new Set(prev); next.add(emp.id); return next; });
      toast.success(`Ringing ${`${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'teammate'}…`);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Could not ring this teammate');
    } finally {
      setRingingIds(prev => { const next = new Set(prev); next.delete(emp.id); return next; });
    }
  }, [callId, inCallIds, invitedIds, ringingIds]);

  if (!open) return null;

  // ISSUE-4 — canonical display-name helper (safe against emails/ids).
  const nameOf = (e: DrawerEmployee) => getEmployeeDisplayName(e) || 'Teammate';

  return (
    <div className="fixed inset-0 z-[110]" role="dialog" aria-label="Add teammates to this call">
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close teammate drawer"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-black/50 backdrop-blur-[2px]"
      />
      {/* Slide-over panel */}
      <aside
        className="absolute right-0 top-0 flex h-full w-[360px] max-w-[92vw] flex-col border-l border-white/10 bg-[#1C1826] shadow-[0_0_48px_rgba(0,0,0,0.55)]"
        style={{ animation: 'addteammates-slide-in 200ms ease-out' }}
      >
        <style>{`
          @keyframes addteammates-slide-in { from { transform: translateX(24px); opacity: 0.4; } to { transform: translateX(0); opacity: 1; } }
        `}</style>

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-white/10 px-5 pb-4 pt-5">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-base font-semibold text-white">
              <TbUserPlus className="h-5 w-5 text-[#A78BFA]" aria-hidden="true" />
              Add teammates
            </p>
            <p className="mt-1 text-xs text-white/60">
              Ring colleagues into this live {callType === 'video' ? 'video' : 'audio'} call
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-white/70 transition-colors hover:bg-white/10 hover:text-white"
            title="Close"
            aria-label="Close"
          >
            <TbX className="h-5 w-5" />
          </button>
        </div>

        {/* Search */}
        <div className="px-5 pb-3 pt-4">
          <div className="flex items-center gap-2 rounded-xl bg-white/10 px-3 py-2.5 ring-1 ring-white/10 focus-within:ring-[#5B3FD4]">
            <TbSearch className="h-4 w-4 shrink-0 text-white/50" aria-hidden="true" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search employees…"
              className="min-w-0 flex-1 border-0 bg-transparent text-sm text-white placeholder:text-white/40 focus:outline-none"
              aria-label="Search employees"
            />
          </div>
        </div>

        {/* Employee list */}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-white/15 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-1.5">
          {loading && employees.length === 0 ? (
            <div className="flex flex-col gap-2 px-2 py-3">
              {[0, 1, 2, 3, 4].map(i => (
                <div key={i} className="h-12 animate-pulse rounded-xl bg-white/5" />
              ))}
            </div>
          ) : employees.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-white/50">No employees match “{search}”.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {employees.map(emp => {
                const inCall = inCallIds.has(emp.id);
                const invited = invitedIds.has(emp.id);
                const ringing = ringingIds.has(emp.id);
                const online = Boolean(onlineMap[emp.id]);
                return (
                  <li
                    key={emp.id}
                    className="flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-white/5"
                  >
                    <PresenceDot employeeId={emp.id} online={online} title={online ? 'Online' : 'Offline'}>
                      <span className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full bg-[#5B3FD4]/80 text-xs font-bold text-white">
                        {emp.avatar ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={emp.avatar} alt="" className="h-full w-full object-cover" />
                        ) : (
                          initialsOf(emp)
                        )}
                      </span>
                    </PresenceDot>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-white">{nameOf(emp)}</p>
                      <p className="truncate text-xs text-white/50">
                        {online ? 'Online' : 'Offline'}
                        {emp.email ? ` · ${emp.email}` : ''}
                      </p>
                    </div>
                    {inCall ? (
                      <span className="flex shrink-0 items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-white/70">
                        <TbCheck className="h-3.5 w-3.5" /> In call
                      </span>
                    ) : invited ? (
                      <span className="flex shrink-0 items-center gap-1 rounded-lg bg-green-500/15 px-2.5 py-1.5 text-xs font-semibold text-green-300">
                        <TbPhoneCalling className="h-3.5 w-3.5 animate-pulse" /> Ringing…
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void inviteEmployee(emp)}
                        disabled={ringing}
                        className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[#5B3FD4] px-3 py-1.5 text-xs font-semibold text-white shadow transition-all hover:bg-[#4C35B8] disabled:opacity-60"
                        title={`Ring ${nameOf(emp)} into this call`}
                        aria-label={`Ring ${nameOf(emp)} into this call`}
                      >
                        <TbPhoneCalling className="h-3.5 w-3.5" />
                        Ring / Add
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}

export default AddTeammatesDrawer;
