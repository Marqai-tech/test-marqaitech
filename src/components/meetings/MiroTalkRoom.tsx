'use client';

/**
 * MiroTalkRoom — responsive MiroTalk SFU video call room for the HRMS layout.
 *
 * When rendered (or "Join Meeting" is clicked), it calls
 * POST /api/meetings/join to resolve the room server-side (auth, meeting
 * status, organizer/participant/admin authorization, engine room
 * provisioning), then mints THIS participant's signed SFU join URL via
 * POST /api/collaboration/chat/calls/[id]/accept (the same authenticated
 * engine flow MiroCall.joinMeeting uses) and renders it in a full-height
 * sandboxed-by-permissions <iframe>.
 *
 * The MiroTalk SFU UI inside the iframe provides the Teams-style meeting
 * experience: participant tiles, mic / camera / screen-share controls, chat,
 * reactions, and layout switcher. The HRMS chrome around it stays minimal.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

interface MiroTalkRoomProps {
  /** MiroTalk room to join. Omit for a server-generated instant meeting. */
  room?: string;
  /** Existing Onboarding2Meeting id → room is derived server-side (mtg-<id>). */
  meetingId?: string;
  /** Optional header title above the iframe. */
  title?: string;
  /** Auto-join on mount instead of waiting for the Join button. */
  autoJoin?: boolean;
  /** Called when the user leaves the room (back to the lobby). */
  onLeave?: () => void;
  /** Extra classes for the outer wrapper. */
  className?: string;
}

type Phase = 'lobby' | 'joining' | 'in-meeting' | 'error';

export function MiroTalkRoom({
  room,
  meetingId,
  title,
  autoJoin = false,
  onLeave,
  className = '',
}: MiroTalkRoomProps) {
  const [phase, setPhase] = useState<Phase>('lobby');
  const [joinUrl, setJoinUrl] = useState<string | null>(null);
  const [presenter, setPresenter] = useState(false);
  const [resolvedRoom, setResolvedRoom] = useState<string>('');
  const [error, setError] = useState<string>('');
  const abortRef = useRef<AbortController | null>(null);

  const join = useCallback(async () => {
    setPhase('joining');
    setError('');
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const token = localStorage.getItem('tb_token');
      const r = await fetch('/api/meetings/join', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          ...(room ? { room } : {}),
          ...(meetingId ? { meetingId } : {}),
        }),
        signal: ac.signal,
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to join the meeting');

      // Second hop — mint THIS participant's signed SFU join URL via the
      // authenticated accept route. /api/meetings/join returns only room
      // metadata (room/callId/presenter…); the signed, participant-specific
      // meetingUrl is minted by accept (same engine flow as
      // MiroCall.joinMeeting).
      const r2 = await fetch(`/api/collaboration/chat/calls/${d.callId}/accept`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({}),
        signal: ac.signal,
      });
      const d2 = await r2.json();
      if (!r2.ok) throw new Error(d2.error || 'Failed to join the meeting');
      const joinUrlFromSfu = (d2.call?.meetingUrl ?? null) as string | null;
      if (!joinUrlFromSfu) {
        throw new Error('This room is not served by the MiroTalk SFU video server.');
      }

      setJoinUrl(joinUrlFromSfu);
      setPresenter(Boolean(d.presenter));
      setResolvedRoom(String(d.room || ''));
      setPhase('in-meeting');
    } catch (err) {
      if (ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to join the meeting');
      setPhase('error');
    }
  }, [room, meetingId]);

  const leave = useCallback(() => {
    setJoinUrl(null);
    setPhase('lobby');
    onLeave?.();
  }, [onLeave]);

  useEffect(() => {
    if (autoJoin) {
      // Deferred — join() sets loading state, which must not run synchronously
      // inside the effect body (cascading render rule).
      const t = setTimeout(() => void join(), 0);
      return () => { clearTimeout(t); abortRef.current?.abort(); };
    }
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- autoJoin is an intentional mount trigger
  }, []);

  return (
    <div className={`flex h-full min-h-0 w-full flex-col ${className}`}>
      {/* HRMS chrome above the meeting */}
      <div className="flex items-center justify-between gap-3 border-b border-[#EEEFF4] bg-white px-4 py-2.5 sm:px-6">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-[#1B1D21] sm:text-base">
            {title || 'Video meeting'}
          </h2>
          {phase === 'in-meeting' && (
            <p className="truncate text-xs text-[#6E7079]">
              Room <span className="font-medium text-[#1B1D21]">{resolvedRoom}</span>
              {presenter ? ' · you are the host' : ''}
            </p>
          )}
        </div>
        {phase === 'in-meeting' && (
          <button
            type="button"
            onClick={leave}
            className="shrink-0 rounded-xl bg-red-500 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:bg-red-600"
          >
            Leave meeting
          </button>
        )}
      </div>

      {/* Room body */}
      <div className="min-h-0 flex-1 bg-[#16131F]">
        {phase === 'in-meeting' && joinUrl && (
          <iframe
            src={joinUrl}
            title="MiroTalk SFU meeting"
            style={{ width: '100%', height: '100%', border: 0 }}
            allow="camera; microphone; display-capture; fullscreen; clipboard-read; clipboard-write; autoplay"
            className="h-full w-full"
          />
        )}

        {phase === 'lobby' && (
          <div className="flex h-full flex-col items-center justify-center gap-6 px-6 text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[#6366F1] to-[#5B3FD4] shadow-2xl">
              <svg viewBox="0 0 24 24" fill="none" className="h-9 w-9 text-white" aria-hidden="true">
                <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div>
              <p className="text-lg font-bold text-white">
                {room ? 'Ready to join the meeting' : 'Start an instant meeting'}
              </p>
              <p className="mt-1 text-sm text-white/60">
                Camera and microphone are requested inside the meeting room.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void join()}
              className="rounded-xl bg-[#5B3FD4] px-6 py-3 text-sm font-semibold text-white shadow-lg transition-all hover:scale-[1.02] hover:bg-[#4C35B8]"
            >
              Join Meeting
            </button>
          </div>
        )}

        {phase === 'joining' && (
          <div className="flex h-full flex-col items-center justify-center gap-4">
            <span className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-[#5B3FD4]" aria-hidden="true" />
            <p className="text-sm text-white/70">Getting your authenticated join link…</p>
          </div>
        )}

        {phase === 'error' && (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500/15">
              <svg viewBox="0 0 24 24" fill="none" className="h-7 w-7 text-red-400" aria-hidden="true">
                <path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <p className="max-w-sm text-sm text-white/80">{error}</p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => void join()}
                className="rounded-xl bg-[#5B3FD4] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#4C35B8]"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={leave}
                className="rounded-xl bg-white/10 px-5 py-2.5 text-sm font-semibold text-white hover:bg-white/20"
              >
                Back
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default MiroTalkRoom;
