'use client';

/**
 * MiroCall — reusable audio/video/group calling for the HRMS chat, powered by
 * the SELF-HOSTED MiroTalk SFU (docker, port 3010) via authenticated,
 * participant-specific join URLs minted server-side.
 *
 * ARCHITECTURE (Vercel-safe, multi-instance) — signaling is unchanged:
 *   ─ DB-authoritative REST:
 *       POST   /api/collaboration/chat/calls           initiate (mints caller URL)
 *       GET    /api/collaboration/chat/calls/incoming  poll ringing calls
 *       GET    /api/collaboration/chat/calls/[id]      poll call status
 *       POST   /api/collaboration/chat/calls/[id]/accept | reject | end
 *   ─ The MiroTalk room name is generated SERVER-SIDE from crypto.randomBytes
 *     and stored on CallLog (credential-free base URL). Every participant's
 *     join URL (with a 2h signed token + presenter flag) is minted only
 *     through those authenticated, membership-checked endpoints — no
 *     client-side room generation, no secrets in the bundle.
 *   ─ Socket events (call:incoming / accepted / rejected / ended) are a
 *     best-effort INSTANT layer routed in from the chat page's existing
 *     realtime connection; polling covers everything when no socket service
 *     is available, so calls still work end to end.
 *
 * ENGINE NOTES (MiroTalk SFU):
 *   - Media flows through the self-hosted SFU (mediasoup; UDP 40000-40100).
 *   - MiroTalk renders its own full in-room toolbar (mic, camera, screen
 *     share, participants, chat, fullscreen) inside the iframe — this
 *     overlay keeps only identity, duration and End call chrome so nothing
 *     collides with the meeting's own controls.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { TbPhoneOff, TbPhoneIncoming, TbPhoneCalling } from 'react-icons/tb';
import toast from 'react-hot-toast';

/* ─── Types ─── */
export type MiroCallType = 'audio' | 'video';

export interface MiroCallState {
  status: 'idle' | 'calling' | 'ringing' | 'connecting' | 'connected' | 'ended';
  callId: string | null;
  roomId: string | null;
  callType: MiroCallType;
  /** true when THIS user started the call (vs receiving it) */
  isInitiator: boolean;
  /** Name/avatar of the OTHER side — callee name when calling, caller name when receiving */
  peerName: string;
  peerAvatar: string | null;
  peerId: string | null;
  /** Authenticated MiroTalk join URL (signed participant token included) — iframe src */
  meetingUrl: string | null;
  /** epoch ms when the meeting iframe actually loaded (duration timer) */
  connectedAt: number | null;
}

export interface MiroIncomingEvent {
  callId: string;
  callerId: string;
  callerName: string;
  callerAvatar: string | null;
  callType: 'audio' | 'video';
  roomId: string;
  meetingUrl?: string;
  createdAt?: string;
}

const IDLE_STATE: MiroCallState = {
  status: 'idle',
  callId: null,
  roomId: null,
  callType: 'audio',
  isInitiator: false,
  peerName: '',
  peerAvatar: null,
  peerId: null,
  meetingUrl: null,
  connectedAt: null,
};

/** Ringing timeout — mirrors RINGING_TTL_MS on the API. */
const RING_TIMEOUT_MS = 45_000;

function getAuthHeaders(): HeadersInit {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/* ══════════════════════════ useMiroCall hook ══════════════════════════ */

export interface UseMiroCallOptions {
  /** Display name shown inside the MiroTalk meeting (employee full name). */
  displayName: string;
  /** Fired when a call reaches a terminal state — page refetches call history. */
  onFinalized?: (info: { callId: string; roomId: string | null; status: string }) => void;
}

export function useMiroCall(options: UseMiroCallOptions) {
  const [state, setState] = useState<MiroCallState>(IDLE_STATE);
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);

  const statusPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; }, [options]);

  /** POST /end (best-effort) — used both for explicit hangs up and teardowns. */
  const finalizeOnServer = useCallback((callId: string) => {
    void fetch(`/api/collaboration/chat/calls/${callId}/end`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({}),
      // keepalive lets the request survive the tab/iframe teardown moment
      keepalive: true,
    }).then(r => r.json()).then((d: { status?: string }) => {
      optionsRef.current.onFinalized?.({
        callId,
        roomId: stateRef.current.roomId,
        status: d.status || 'ended',
      });
    }).catch(() => {
      optionsRef.current.onFinalized?.({ callId, roomId: stateRef.current.roomId, status: 'ended' });
    });
  }, []);

  const clearStatusPoll = useCallback(() => {
    if (statusPollRef.current) { clearInterval(statusPollRef.current); statusPollRef.current = null; }
  }, []);
  const clearRingPoll = useCallback(() => {
    if (ringPollRef.current) { clearInterval(ringPollRef.current); ringPollRef.current = null; }
  }, []);

  /** Reset to idle and release every resource (timers only — the iframe unmounts with the overlay). */
  const resetToIdle = useCallback((finalInfo?: { callId: string; status: string }) => {
    clearStatusPoll();
    clearRingPoll();
    const prevRoom = stateRef.current.roomId;
    const prevCallId = stateRef.current.callId;
    setState(IDLE_STATE);
    if (finalInfo || prevCallId) {
      optionsRef.current.onFinalized?.({
        callId: finalInfo?.callId || prevCallId || '',
        roomId: prevRoom,
        status: finalInfo?.status || 'ended',
      });
    }
  }, [clearStatusPoll, clearRingPoll]);

  /* ─── Mount the MiroTalk meeting (iframe src = minted join URL) ─── */
  const mountMiroTalk = useCallback((joinUrl: string, callType: MiroCallType) => {
    if (!joinUrl) {
      toast.error('Video meeting server did not return a join URL');
      const callId = stateRef.current.callId;
      if (callId) finalizeOnServer(callId);
      setState(IDLE_STATE);
      return;
    }
    setState(prev => ({ ...prev, meetingUrl: joinUrl, callType, status: 'connecting' }));
  }, [finalizeOnServer]);

  /* ─── Actions ─── */

  /** Caller side — create the call via REST, join MiroTalk immediately. */
  const startCall = useCallback(async (params: {
    roomId: string;
    callType: MiroCallType;
    peerName: string;
    peerAvatar?: string | null;
    peerId?: string;
  }) => {
    if (stateRef.current.status !== 'idle') {
      toast.error('You are already in a call');
      return;
    }
    setState({
      ...IDLE_STATE,
      status: 'calling',
      roomId: params.roomId,
      callType: params.callType,
      isInitiator: true,
      peerName: params.peerName,
      peerAvatar: params.peerAvatar || null,
      peerId: params.peerId || null,
    });
    try {
      const r = await fetch('/api/collaboration/chat/calls', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ roomId: params.roomId, callType: params.callType }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to start the call');
      const call = d.call as { id: string; meetingUrl: string; roomName: string; callType: MiroCallType };
      setState(prev => ({
        ...prev,
        callId: call.id,
        // The join URL (room + signed participant token) is minted server-side,
        // unchangeable by the client, and delivered only through this
        // authenticated response.
      }));
      if (!call.meetingUrl) throw new Error('Video meeting server is not reachable');
      // Caller joins the meeting right away — the callee's ring UI runs in
      // parallel; acceptance drops them into the same room with their own URL.
      mountMiroTalk(call.meetingUrl, call.callType);

      // Fallback status poll (works without any socket): watch for answered /
      // rejected / missed while we ring.
      clearStatusPoll();
      const startedAt = Date.now();
      statusPollRef.current = setInterval(async () => {
        const callId = stateRef.current.callId;
        if (!callId) return;
        // Local ring timeout — matches the server's ringing window.
        if (Date.now() - startedAt > RING_TIMEOUT_MS && stateRef.current.status !== 'connected') {
          toast.error('No answer');
          finalizeOnServer(callId);
          resetToIdle({ callId, status: 'missed' });
          return;
        }
        try {
          const res = await fetch(`/api/collaboration/chat/calls/${callId}`, { headers: getAuthHeaders() });
          if (!res.ok) return;
          const data = await res.json();
          const st = data?.call?.status;
          if (st === 'answered' && stateRef.current.status === 'calling') {
            // Callee accepted — their join flow is on their screen now.
            clearStatusPoll();
          } else if (st === 'rejected') {
            toast('Call declined');
            resetToIdle({ callId, status: 'rejected' });
          } else if (st === 'missed' || st === 'completed' || st === 'failed') {
            resetToIdle({ callId, status: st });
          }
        } catch { /* transient network errors — next tick retries */ }
      }, 3000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start the call');
      setState(IDLE_STATE);
    }
  }, [mountMiroTalk, clearStatusPoll, finalizeOnServer, resetToIdle]);

  /** Callee side — accept a ringing call; the server mints THIS user's join URL. */
  const acceptCall = useCallback(async () => {
    const current = stateRef.current;
    if (!current.callId || current.isInitiator) return;
    setState(prev => ({ ...prev, status: 'connecting' }));
    try {
      const r = await fetch(`/api/collaboration/chat/calls/${current.callId}/accept`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to accept');
      const call = d.call as { meetingUrl: string; callType: MiroCallType };
      if (!call.meetingUrl) throw new Error('Video meeting server is not reachable');
      mountMiroTalk(call.meetingUrl, call.callType);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to accept the call');
      resetToIdle({ callId: current.callId, status: 'failed' });
    }
  }, [mountMiroTalk, resetToIdle]);

  /** Callee side — decline a ringing call. */
  const rejectCall = useCallback(async () => {
    const current = stateRef.current;
    if (!current.callId || current.isInitiator) return;
    try {
      await fetch(`/api/collaboration/chat/calls/${current.callId}/reject`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
      });
    } catch { /* finalize locally regardless */ }
    resetToIdle({ callId: current.callId, status: 'rejected' });
  }, [resetToIdle]);

  /** Either side — hang up. */
  const endCall = useCallback(() => {
    const current = stateRef.current;
    const callId = current.callId;
    clearStatusPoll();
    clearRingPoll();
    setState(IDLE_STATE);
    if (callId) finalizeOnServer(callId);
  }, [clearStatusPoll, clearRingPoll, finalizeOnServer]);

  /* ─── Socket-event handlers (routed in from the page's realtime hook) ─── */
  const handleSocketIncoming = useCallback((data: MiroIncomingEvent) => {
    const current = stateRef.current;
    if (current.status !== 'idle') return; // already busy in another call
    if (!data?.callId || data.callerId === undefined) return;
    setState({
      ...IDLE_STATE,
      status: 'ringing',
      callId: data.callId,
      roomId: data.roomId || null,
      callType: data.callType === 'video' ? 'video' : 'audio',
      isInitiator: false,
      peerName: data.callerName || 'Unknown',
      peerAvatar: data.callerAvatar || null,
      peerId: data.callerId,
    });
  }, []);

  const handleSocketAccepted = useCallback((data: { callId: string; acceptedById?: string }) => {
    if (!data?.callId) return;
    const current = stateRef.current;
    if (current.callId !== data.callId || !current.isInitiator) return;
    if (current.status === 'calling') setState(prev => ({ ...prev, status: 'connecting' }));
    clearStatusPoll();
  }, [clearStatusPoll]);

  const handleSocketRejected = useCallback((data: { callId: string }) => {
    if (!data?.callId) return;
    const current = stateRef.current;
    if (current.callId !== data.callId || !current.isInitiator) return;
    toast('Call declined');
    resetToIdle({ callId: data.callId, status: 'rejected' });
  }, [resetToIdle]);

  const handleSocketEnded = useCallback((data: { callId: string; reason?: string }) => {
    if (!data?.callId) return;
    const current = stateRef.current;
    if (current.callId !== data.callId) return;
    if (current.isInitiator && current.status === 'calling') {
      // Callee declined/cancelled before answering.
      toast('Call declined');
    } else if (current.status === 'connected' || current.status === 'connecting') {
      toast('Call ended');
    }
    resetToIdle({ callId: data.callId, status: data.reason || 'ended' });
  }, [resetToIdle]);

  /* ─── Fallback poll for INCOMING calls (no socket required) ───
     Runs only while idle; socket delivery makes it a harmless no-op. */
  useEffect(() => {
    ringPollRef.current = setInterval(async () => {
      if (stateRef.current.status !== 'idle') return;
      try {
        const r = await fetch('/api/collaboration/chat/calls/incoming', { headers: getAuthHeaders() });
        if (!r.ok) return;
        const d = await r.json();
        const incoming = d?.calls?.[0];
        if (incoming) handleSocketIncoming(incoming);
      } catch { /* offline — retry next tick */ }
    }, 7000);
    return () => { if (ringPollRef.current) clearInterval(ringPollRef.current); ringPollRef.current = null; };
  }, [handleSocketIncoming]);

  /* ─── Ring timeout safety net: an incoming call that stays unanswered past
     the server's ringing window auto-dismisses (the /end call finalizes it
     as MISSED in the DB so call history stays truthful even if the caller's
     tab crashed before it could cancel). */
  useEffect(() => {
    if (state.status !== 'ringing') return;
    const t = setTimeout(() => {
      if (stateRef.current.status === 'ringing') {
        toast('Missed call');
        endCall();
      }
    }, RING_TIMEOUT_MS + 3000);
    return () => clearTimeout(t);
  }, [state.status, endCall]);

  /* ─── Unmount safety: hang up + release the meeting ─── */
  useEffect(() => () => {
    const callId = stateRef.current.callId;
    clearStatusPoll();
    clearRingPoll();
    if (callId) {
      void fetch(`/api/collaboration/chat/calls/${callId}/end`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
        keepalive: true,
      }).catch(() => null);
    }
  }, [clearStatusPoll, clearRingPoll]);

  return {
    state,
    startCall,
    acceptCall,
    rejectCall,
    endCall,
    handleSocketIncoming,
    handleSocketAccepted,
    handleSocketRejected,
    handleSocketEnded,
  };
}

export type MiroCallController = ReturnType<typeof useMiroCall>;

/* ══════════════════════════ Overlay UI ══════════════════════════ */

function DurationBadge({ connectedAt }: { connectedAt: number | null }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!connectedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [connectedAt]);
  if (!connectedAt) return null;
  const seconds = now ? Math.max(0, Math.floor((now - connectedAt) / 1000)) : 0;
  const mm = Math.floor(seconds / 60).toString().padStart(2, '0');
  const ss = (seconds % 60).toString().padStart(2, '0');
  return <span className="text-sm font-medium tabular-nums text-white/80">{mm}:{ss}</span>;
}

function PeerAvatar({ name, avatar, peerId }: { name: string; avatar: string | null; peerId: string | null }) {
  const src = avatar && (avatar.startsWith('http') || avatar.startsWith('/') || avatar.startsWith('data:')) ? avatar : null;
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element -- same-origin authorized photo endpoint
    return <img src={src} alt={name} className="h-24 w-24 rounded-full object-cover shadow-2xl ring-4 ring-white/10" />;
  }
  const initials = name.split(/\s+/).map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?';
  return (
    <div className="flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-[#6366F1] to-[#5B3FD4] shadow-2xl ring-4 ring-white/10" data-employee={peerId || ''}>
      <span className="text-2xl font-bold text-white">{initials}</span>
    </div>
  );
}

/**
 * Full-screen call overlay — ringing / connecting / in-meeting chrome.
 * The MiroTalk meeting loads in a full-height iframe below the identity bar;
 * mic / camera / screen-share controls live inside MiroTalk's own toolbar.
 */
export function MiroCallOverlay({ controller }: { controller: MiroCallController }) {
  const { state } = controller;

  if (state.status === 'idle') return null;

  const isIncoming = state.status === 'ringing' && !state.isInitiator;
  const isRingingOut = state.status === 'calling' && state.isInitiator;
  const isConnecting = state.status === 'connecting';
  const meetingActive = state.status === 'connected';

  const statusLine = isIncoming
    ? `Incoming ${state.callType} call`
    : isRingingOut
      ? 'Ringing…'
      : isConnecting
        ? 'Connecting…'
        : meetingActive
          ? (state.callType === 'video' ? 'Video call in progress' : 'Audio call in progress')
          : '';

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-[#16131F]" role="dialog" aria-label={`${state.callType} call with ${state.peerName}`}>
      {/* Top chrome — who + status + duration + end */}
      <div className="z-30 flex items-center justify-between bg-[#1C1826] px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="h-10 w-10 shrink-0 [&>div]:!h-10 [&>div]:!w-10 [&>div]:!ring-0 [&>div>span]:!text-sm [&>img]:!h-10 [&>img]:!w-10 [&>img]:!ring-0">
            <PeerAvatar name={state.peerName} avatar={state.peerAvatar} peerId={state.peerId} />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white sm:text-base">{state.peerName}</p>
            <p className="text-xs text-white/70">{statusLine}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <DurationBadge connectedAt={state.connectedAt} />
          <button
            type="button"
            onClick={() => controller.endCall()}
            className="flex h-10 items-center gap-2 rounded-xl bg-red-500 px-4 text-sm font-semibold text-white shadow-lg transition-all hover:bg-red-600"
            title="End call"
            aria-label="End call"
          >
            <TbPhoneOff className="h-5 w-5" />
            <span className="hidden sm:inline">End</span>
          </button>
        </div>
      </div>

      {/* Meeting area — MiroTalk SFU iframe (own toolbar handles mic/camera/share) */}
      {state.meetingUrl && (isConnecting || meetingActive) && (
        <div className="relative flex-1">
          <iframe
            src={state.meetingUrl}
            title={`MiroTalk meeting with ${state.peerName}`}
            className="h-full w-full"
            style={{ width: '100%', height: '100%', border: 0 }}
            allow="camera; microphone; display-capture; fullscreen; clipboard-read; clipboard-write; autoplay"
            onLoad={() => {
              // Cross-origin iframe — onLoad is our best "joined" signal.
              setState(prev => (prev.status === 'connecting' ? { ...prev, status: 'connected', connectedAt: Date.now() } : prev));
            }}
          />
          {isConnecting && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#16131F]">
              <div className="flex flex-col items-center gap-4">
                <span className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-[#5B3FD4]" aria-hidden="true" />
                <p className="text-sm text-white/70">Connecting to the meeting server…</p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Incoming call center card */}
      {isIncoming && (
        <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
          <div className="relative">
            <span className="absolute inset-0 animate-ping rounded-full bg-[#5B3FD4]/40" aria-hidden="true" />
            <PeerAvatar name={state.peerName} avatar={state.peerAvatar} peerId={state.peerId} />
          </div>
          <div>
            <p className="text-2xl font-bold text-white">{state.peerName}</p>
            <p className="mt-1 flex items-center justify-center gap-2 text-sm text-white/70">
              <TbPhoneIncoming className="h-4 w-4" />
              Incoming {state.callType === 'video' ? 'video' : 'audio'} call
            </p>
          </div>
          <div className="mt-4 flex items-center gap-4">
            <button
              type="button"
              onClick={() => controller.acceptCall()}
              className="flex h-14 w-14 items-center justify-center rounded-full bg-green-500 text-white shadow-lg transition-transform hover:scale-105 hover:bg-green-600"
              title="Accept call"
              aria-label="Accept call"
            >
              <TbPhoneIncoming className="h-6 w-6" />
            </button>
            <button
              type="button"
              onClick={() => controller.rejectCall()}
              className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500 text-white shadow-lg transition-transform hover:scale-105 hover:bg-red-600"
              title="Decline call"
              aria-label="Decline call"
            >
              <TbPhoneOff className="h-6 w-6" />
            </button>
          </div>
        </div>
      )}

      {/* Outgoing ringing center card */}
      {isRingingOut && (
        <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
          <PeerAvatar name={state.peerName} avatar={state.peerAvatar} peerId={state.peerId} />
          <div>
            <p className="text-2xl font-bold text-white">{state.peerName}</p>
            <p className="mt-1 flex items-center justify-center gap-2 text-sm text-white/70">
              <TbPhoneCalling className="h-4 w-4 animate-pulse" />
              Calling…
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
