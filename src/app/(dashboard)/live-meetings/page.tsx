'use client';

/**
 * /live-meetings — native WebRTC meeting rooms inside the HRMS layout.
 * (Relocated from /meetings when the 3boxes-hrms Meetings management
 * module was migrated in — /meetings now serves the admin Meetings
 * suite. Nothing linked to the old lobby URL; /meetings/room/<room>
 * deep links are unchanged.)
 *
 * Lobby: start an instant meeting (server-generated unique code) or join an
 * existing room by code. Rooms are provisioned on the MiroTalk SFU (the
 * Meetings module engine policy — POST /api/meetings refuses with an
 * actionable error when the SFU is not configured); the in-meeting screen is
 * MiroCallOverlay, which mounts the signed SFU room iframe for every
 * participant.
 *
 * The existing HRMS Meetings records (Onboarding2Meeting UI/routes/table)
 * remain untouched; /api/meetings/join?meetingId=… provisions their rooms.
 */

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { TbCopy, TbPlus, TbVideo } from 'react-icons/tb';
import { useAuthStore } from '@/store/authStore';
import { useMiroCall, MiroCallOverlay } from '@/components/collaboration/MiroCall';

const ROOM_CODE_RE = /^[A-Za-z0-9_-]{3,64}$/;

interface MeetingRoomSummary {
  callId: string;
  code: string;
  callType: 'audio' | 'video';
  hostName: string;
  hostAvatar: string | null;
  createdAt: string;
  activeParticipants: number;
  iAmHost: boolean;
}

function authHeaders(): HeadersInit {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

export default function MeetingsPage() {
  const user = useAuthStore(s => s.user);
  const myDisplayName = user?.name || (user?.employee ? `${user.employee.firstName} ${user.employee.lastName}`.trim() : '') || 'Me';

  const miro = useMiroCall({
    displayName: myDisplayName,
    // Server-derived identity — keys the mesh roster self-filter + glare rule.
    myEmployeeId: user?.employee?.id || user?.id || '',
  });
  const inRoom = miro.state.status !== 'idle';

  const [rooms, setRooms] = useState<MeetingRoomSummary[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [starting, setStarting] = useState(false);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [joiningCode, setJoiningCode] = useState(false);

  const loadRooms = useCallback(async () => {
    try {
      const r = await fetch('/api/meetings', { headers: authHeaders() });
      if (!r.ok) return;
      const d = await r.json();
      setRooms(Array.isArray(d.rooms) ? d.rooms : []);
    } catch { /* transient */ }
    finally { setLoadingRooms(false); }
  }, []);

  useEffect(() => {
    if (inRoom) return;
    // Deferred initial fetch (timeout, not sync) — avoids setState-in-effect.
    const t0 = setTimeout(() => { void loadRooms(); }, 0);
    const t = setInterval(() => { void loadRooms(); }, 15000);
    return () => { clearTimeout(t0); clearInterval(t); };
  }, [inRoom, loadRooms]);

  /* Instant meeting — server generates the unique room code. */
  const startInstantMeeting = async (callType: 'audio' | 'video') => {
    setStarting(true);
    try {
      const r = await fetch('/api/meetings', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ callType }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to create the meeting');
      const room = d.room as { code: string; callId: string; callType: 'audio' | 'video' };
      await miro.joinMeeting({
        callId: room.callId,
        callType: room.callType,
        title: 'Instant meeting',
        meetingCode: room.code,
        isInitiator: true,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create the meeting');
    } finally {
      setStarting(false);
    }
  };

  /* Join by code — resolves the live room server-side, then joins the mesh. */
  const joinByCode = async () => {
    const trimmed = code.trim();
    if (!ROOM_CODE_RE.test(trimmed)) {
      setCodeError('Room codes are 3-64 letters, numbers, dashes or underscores.');
      return;
    }
    setCodeError('');
    setJoiningCode(true);
    try {
      const r = await fetch('/api/meetings/join', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ room: trimmed }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to join the meeting');
      await miro.joinMeeting({
        callId: d.callId,
        callType: d.callType === 'audio' ? 'audio' : 'video',
        title: `Meeting #${d.room}`,
        meetingCode: d.room,
        isInitiator: Boolean(d.presenter),
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to join the meeting');
    } finally {
      setJoiningCode(false);
    }
  };

  const joinRoom = async (room: MeetingRoomSummary) => {
    try {
      const r = await fetch('/api/meetings/join', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ room: room.code }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to join the meeting');
      await miro.joinMeeting({
        callId: d.callId,
        callType: d.callType === 'audio' ? 'audio' : 'video',
        title: `Meeting #${d.room}`,
        meetingCode: d.room,
        isInitiator: Boolean(d.presenter),
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to join the meeting');
    }
  };

  const copyCode = async (c: string) => {
    try {
      await navigator.clipboard.writeText(c);
      toast.success('Room code copied');
    } catch {
      toast.error('Could not copy the code');
    }
  };

  if (inRoom) {
    return <MiroCallOverlay controller={miro} />;
  }

  return (
    <div className="flex min-h-full flex-col gap-6 bg-[#F7F8FC] p-4 sm:p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-bold text-[#1B1D21] sm:text-2xl">Meetings</h1>
        <p className="text-sm text-[#6E7079]">
          Video meetings run on the organization&apos;s MiroTalk SFU meeting
          server — reliable audio and video across networks.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Instant meeting */}
        <div className="flex flex-col gap-4 rounded-2xl border border-[#EEEFF4] bg-white p-6 shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#5B3FD4]/10">
            <TbVideo className="h-6 w-6 text-[#5B3FD4]" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#1B1D21]">Instant meeting</h2>
            <p className="mt-1 text-sm text-[#6E7079]">
              Start a private meeting room immediately. You are the host; share
              the room code with colleagues to invite them.
            </p>
          </div>
          <div className="mt-auto flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              disabled={starting}
              onClick={() => void startInstantMeeting('video')}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#5B3FD4] px-5 py-3 text-sm font-semibold text-white shadow-sm transition-all hover:scale-[1.01] hover:bg-[#4C35B8] disabled:opacity-60"
            >
              {starting ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" /> : <TbPlus className="h-4 w-4" aria-hidden="true" />}
              New video meeting
            </button>
            <button
              type="button"
              disabled={starting}
              onClick={() => void startInstantMeeting('audio')}
              className="rounded-xl border border-[#EEEFF4] bg-white px-5 py-3 text-sm font-semibold text-[#1B1D21] transition-all hover:bg-[#F7F8FC] disabled:opacity-60"
            >
              Audio only
            </button>
          </div>
        </div>

        {/* Join by code */}
        <div className="flex flex-col gap-4 rounded-2xl border border-[#EEEFF4] bg-white p-6 shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#22C55E]/10">
            <svg viewBox="0 0 24 24" fill="none" className="h-6 w-6 text-[#22C55E]" aria-hidden="true">
              <path d="M8 11V7a4 4 0 118 0m-4 8v2M6 21h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#1B1D21]">Join a meeting</h2>
            <p className="mt-1 text-sm text-[#6E7079]">
              Enter the room code a colleague shared with you.
            </p>
          </div>
          <div className="mt-auto flex flex-col gap-2">
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void joinByCode(); }}
              placeholder="e.g. mtg-x7k2p9q4r1ab"
              aria-label="Meeting room code"
              className="w-full rounded-xl border border-[#EEEFF4] bg-[#F7F8FC] px-4 py-3 text-sm text-[#1B1D21] outline-none transition-colors focus:border-[#5B3FD4]"
            />
            {codeError && <p className="text-xs text-red-500">{codeError}</p>}
            <button
              type="button"
              disabled={joiningCode}
              onClick={() => void joinByCode()}
              className="w-full rounded-xl bg-[#22C55E] px-5 py-3 text-sm font-semibold text-white shadow-sm transition-all hover:scale-[1.01] hover:bg-[#16A34A] disabled:opacity-60"
            >
              {joiningCode ? 'Joining…' : 'Join Meeting'}
            </button>
          </div>
        </div>
      </div>

      {/* Live rooms */}
      <div className="rounded-2xl border border-[#EEEFF4] bg-white p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#1B1D21]">Live rooms</h3>
          <span className="text-xs text-[#6E7079]">Created in the last 24h</span>
        </div>
        {loadingRooms ? (
          <div className="mt-4 flex items-center gap-3 text-sm text-[#6E7079]">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#5B3FD4]/30 border-t-[#5B3FD4]" aria-hidden="true" />
            Loading rooms…
          </div>
        ) : rooms.length === 0 ? (
          <p className="mt-4 text-sm text-[#6E7079]">
            No live rooms right now — start an instant meeting above and share its code.
          </p>
        ) : (
          <ul className="mt-4 grid max-h-96 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
            {rooms.map(room => (
              <li key={room.callId} className="flex items-center justify-between gap-3 rounded-xl border border-[#EEEFF4] bg-[#F7F8FC] p-4">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-semibold text-[#1B1D21]">
                    <span className="truncate">#{room.code}</span>
                    <button
                      type="button"
                      onClick={() => void copyCode(room.code)}
                      className="text-[#6E7079] transition-colors hover:text-[#5B3FD4]"
                      title="Copy room code"
                      aria-label={`Copy room code ${room.code}`}
                    >
                      <TbCopy className="h-4 w-4" />
                    </button>
                  </p>
                  <p className="mt-0.5 truncate text-xs text-[#6E7079]">
                    Hosted by {room.hostName} · {room.activeParticipants} in room · {room.callType === 'audio' ? 'Audio' : 'Video'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void joinRoom(room)}
                  className="shrink-0 rounded-lg bg-[#5B3FD4] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#4C35B8]"
                >
                  Join
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* How it works */}
      <div className="rounded-2xl border border-[#EEEFF4] bg-white p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-[#1B1D21]">How joining works</h3>
        <ol className="mt-3 grid gap-3 text-sm text-[#6E7079] sm:grid-cols-3">
          <li className="rounded-xl bg-[#F7F8FC] p-4">
            <span className="font-semibold text-[#1B1D21]">1. Authenticate</span>
            <p className="mt-1">The backend verifies your HRMS session and resolves your name and role — nothing is trusted from the browser.</p>
          </li>
          <li className="rounded-xl bg-[#F7F8FC] p-4">
            <span className="font-semibold text-[#1B1D21]">2. Connect peers</span>
            <p className="mt-1">Signaling runs on the HRMS API (DB-relayed). Browsers exchange SDP/ICE directly — media never touches a server.</p>
          </li>
          <li className="rounded-xl bg-[#F7F8FC] p-4">
            <span className="font-semibold text-[#1B1D21]">3. Meet</span>
            <p className="mt-1">Mic mute, camera, screen share and hang-up live in the in-room toolbar. Encrypted end-to-end by WebRTC (DTLS/SRTP).</p>
          </li>
        </ol>
      </div>
    </div>
  );
}
