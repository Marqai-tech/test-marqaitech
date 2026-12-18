'use client';

/**
 * JitsiCall — reusable audio/video/group calling for the HRMS chat, powered by
 * the FREE public Jitsi Meet (meet.jit.si) through its external iframe API.
 * Replaces both the old WebRTC peer hook and the Google Meet integration.
 *
 * ARCHITECTURE (Vercel-safe, multi-instance)
 *   ─ Signaling is DB-authoritative REST:
 *       POST   /api/collaboration/chat/calls           initiate
 *       GET    /api/collaboration/chat/calls/incoming  poll ringing calls
 *       GET    /api/collaboration/chat/calls/[id]      poll call status
 *       POST   /api/collaboration/chat/calls/[id]/accept | reject | end
 *   ─ The Jitsi room name is generated SERVER-SIDE from crypto.randomBytes and
 *     stored on CallLog. Both parties receive the SAME room only through those
 *     authenticated, membership-checked endpoints — no client-side room
 *     generation, no secrets in the bundle.
 *   ─ Socket events (call:incoming / accepted / rejected / ended) are a
 *     best-effort INSTANT layer routed in from the chat page's existing
 *     realtime connection; when no socket service is available (plain Vercel)
 *     polling covers everything, so calls still work end to end.
 *
 * SECURITY NOTES (public meet.jit.si limitations, documented honestly)
 *   - meet.jit.si has no room-level authentication: possession of the room
 *     name grants join access. Mitigation = the name is 192 bits of server
 *     entropy, never rendered in chat UI, never logged client-side, and only
 *     delivered to verified call participants.
 *   - App-level authorization (who may initiate/accept/reject/end) is fully
 *     enforced by the API layer against the JWT.
 *   - Migration path to hard rooms: run self-hosted Jitsi (or JaaS) with
 *     signed JWT tokens — swap JITSI_BASE/APP_ID in the calls API and add the
 *     token field to the JitsiMeetExternalAPI options below. No UI changes
 *     would be required.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  TbPhoneOff, TbMicrophone, TbMicrophoneOff,
  TbVideo, TbVideoOff, TbDeviceDesktopShare,
  TbPhoneIncoming, TbPhoneCalling, TbCheck,
} from 'react-icons/tb';
import toast from 'react-hot-toast';

/* ─── Jitsi endpoints (free public instance) ─── */
const JITSI_DOMAIN = 'meet.jit.si';
const JITSI_SCRIPT = 'https://meet.jit.si/external_api.js';

/* ─── Types ─── */
export type JitsiCallType = 'audio' | 'video';

export interface JitsiCallState {
  status: 'idle' | 'calling' | 'ringing' | 'connecting' | 'connected' | 'ended';
  callId: string | null;
  roomId: string | null;
  callType: JitsiCallType;
  /** true when THIS user started the call (vs receiving it) */
  isInitiator: boolean;
  /** Name/avatar of the OTHER side — callee name when calling, caller name when receiving */
  peerName: string;
  peerAvatar: string | null;
  peerId: string | null;
  isMuted: boolean;
  isVideoOff: boolean;
  isScreenSharing: boolean;
  /** epoch ms when the conference was actually joined (duration timer) */
  connectedAt: number | null;
  /** number of remote participants currently in the Jitsi room */
  remoteParticipants: number;
}

export interface JitsiIncomingEvent {
  callId: string;
  callerId: string;
  callerName: string;
  callerAvatar: string | null;
  callType: 'audio' | 'video';
  roomId: string;
  meetingUrl?: string;
  createdAt?: string;
}

const IDLE_STATE: JitsiCallState = {
  status: 'idle',
  callId: null,
  roomId: null,
  callType: 'audio',
  isInitiator: false,
  peerName: '',
  peerAvatar: null,
  peerId: null,
  isMuted: false,
  isVideoOff: false,
  isScreenSharing: false,
  connectedAt: null,
  remoteParticipants: 0,
};

/** Ringing timeout — mirrors RINGING_TTL_MS on the API. */
const RING_TIMEOUT_MS = 45_000;

interface JitsiApi {
  dispose: () => void;
  executeCommand: (name: string, ...args: unknown[]) => void;
  addListener: (event: string, handler: (payload?: unknown) => void) => void;
  removeListener: (event: string, handler: (payload?: unknown) => void) => void;
  getNumberOfParticipants: () => number;
}

declare global {
  interface Window {
    JitsiMeetExternalAPI?: new (domain: string, options: Record<string, unknown>) => JitsiApi;
  }
}

/** Dynamically load the Jitsi external API script exactly once. */
function loadJitsiScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('SSR'));
  if (window.JitsiMeetExternalAPI) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${JITSI_SCRIPT}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Jitsi Meet')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = JITSI_SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Jitsi Meet. Check your internet connection.'));
    document.head.appendChild(script);
  });
}

function roomNameFromMeetingUrl(meetingUrl: string | null | undefined): string | null {
  if (!meetingUrl) return null;
  try {
    const url = new URL(meetingUrl);
    const seg = url.pathname.replace(/^\/+/, '');
    return seg || null;
  } catch {
    return null;
  }
}

function getAuthHeaders(): HeadersInit {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/* ══════════════════════════ useJitsiCall hook ══════════════════════════ */

export interface UseJitsiCallOptions {
  /** Display name shown inside the Jitsi meeting (employee full name). */
  displayName: string;
  /** Fired when a call reaches a terminal state — page refetches call history. */
  onFinalized?: (info: { callId: string; roomId: string | null; status: string }) => void;
}

export function useJitsiCall(options: UseJitsiCallOptions) {
  const [state, setState] = useState<JitsiCallState>(IDLE_STATE);
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);

  const apiRef = useRef<JitsiApi | null>(null);
  // DOM node of the overlay's meeting area — the overlay registers its own
  // local ref through registerContainer() below; the hook only reads it at
  // CALL time inside mountJitsi (never during render).
  const containerNodeRef = useRef<HTMLDivElement | null>(null);
  const registerContainer = useCallback((node: HTMLDivElement | null) => {
    containerNodeRef.current = node;
  }, []);
  const statusPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; }, [options]);

  /** Tear down the Jitsi iframe. Safe to call multiple times. */
  const disposeJitsi = useCallback(() => {
    const api = apiRef.current;
    apiRef.current = null;
    if (api) {
      try { api.dispose(); } catch { /* already gone */ }
    }
  }, []);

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

  /** Reset to idle and release every resource (meeting + timers). */
  const resetToIdle = useCallback((finalInfo?: { callId: string; status: string }) => {
    clearStatusPoll();
    clearRingPoll();
    disposeJitsi();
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
  }, [clearStatusPoll, clearRingPoll, disposeJitsi]);

  /* ─── Mount the Jitsi conference into the overlay container ─── */
  const mountJitsi = useCallback(async (roomName: string, callType: JitsiCallType) => {
    try {
      await loadJitsiScript();
      const JitsiApi = window.JitsiMeetExternalAPI;
      if (!JitsiApi) throw new Error('Jitsi Meet API unavailable');
      // Wait briefly for the overlay container — the callback-ref assignment
      // can lag one render behind the status change that opened the overlay.
      for (let i = 0; i < 20 && !containerNodeRef.current; i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const parentNode = containerNodeRef.current;
      if (!parentNode) return;

      disposeJitsi();
      const api = new JitsiApi(JITSI_DOMAIN, {
        roomName,
        parentNode,
        width: '100%',
        height: '100%',
        displayName: optionsRef.current.displayName || undefined,
        lang: 'en',
        configOverwrite: {
          // Our own overlay handles accept/end — skip Jitsi's prejoin screen.
          prejoinConfig: { enabled: false },
          // No Jitsi-side invites/links (app enforces who may join).
          disableInviteFunctions: true,
          doNotStoreRoom: true,
          disableDeepLinking: true,
          startWithVideoMuted: callType === 'video' ? false : true,
          // Minimal toolbar — mic/camera/share inside Jitsi stay in sync with
          // our overlay buttons via the status listeners below.
          toolbarButtons: ['microphone', 'camera', 'desktop', 'fullscreen', 'tileview'],
          // Keep the free instance lightweight for 1:1/voice HR calls.
          p2p: { enabled: true },
        },
        interfaceConfigOverwrite: {
          SHOW_JITSI_WATERMARK: false,
          SHOW_WATERMARK_FOR_GUESTS: false,
          SHOW_POWERED_BY: false,
        },
      });
      apiRef.current = api;

      api.addListener('videoConferenceJoined', () => {
        setState(prev => ({ ...prev, status: 'connected', connectedAt: Date.now() }));
        clearStatusPoll();
        clearRingPoll();
      });
      api.addListener('videoConferenceLeft', () => {
        // User left via Jitsi's own UI → finalize everything.
        const callId = stateRef.current.callId;
        disposeJitsi();
        if (callId) finalizeOnServer(callId);
        clearStatusPoll();
        clearRingPoll();
        setState(IDLE_STATE);
      });
      api.addListener('readyToClose', () => {
        disposeJitsi();
      });
      api.addListener('participantJoined', () => {
        setState(prev => ({ ...prev, remoteParticipants: apiRef.current ? apiRef.current.getNumberOfParticipants() - 1 : 0 }));
      });
      api.addListener('participantLeft', () => {
        setState(prev => ({ ...prev, remoteParticipants: apiRef.current ? apiRef.current.getNumberOfParticipants() - 1 : 0 }));
      });
      api.addListener('audioMuteStatusChanged', ((e: { muted: boolean }) => {
        setState(prev => ({ ...prev, isMuted: !!e?.muted }));
      }) as (payload?: unknown) => void);
      api.addListener('videoMuteStatusChanged', ((e: { muted: boolean }) => {
        setState(prev => ({ ...prev, isVideoOff: !!e?.muted }));
      }) as (payload?: unknown) => void);
      api.addListener('screenSharingStatusChanged', ((e: { on: boolean }) => {
        setState(prev => ({ ...prev, isScreenSharing: !!e?.on }));
      }) as (payload?: unknown) => void);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not start the meeting');
      const callId = stateRef.current.callId;
      if (callId) finalizeOnServer(callId);
      setState(IDLE_STATE);
    }
  }, [disposeJitsi, clearStatusPoll, clearRingPoll, finalizeOnServer]);

  /* ─── Actions ─── */

  /** Caller side — create the call via REST, join Jitsi immediately. */
  const startCall = useCallback(async (params: {
    roomId: string;
    callType: JitsiCallType;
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
      const call = d.call as { id: string; meetingUrl: string; roomName: string; callType: JitsiCallType };
      setState(prev => ({
        ...prev,
        callId: call.id,
        // The Jitsi room name comes from the server (unchangeable by client)
        // and is delivered only through this authenticated response.
        roomId: prev.roomId,
      }));
      const roomName = call.roomName || roomNameFromMeetingUrl(call.meetingUrl);
      if (!roomName) throw new Error('Invalid meeting room');
      // Caller joins the meeting right away — the callee's ring UI runs in
      // parallel; acceptance simply drops them into the same room.
      await mountJitsi(roomName, call.callType);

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
          if (st === 'answered' && stateRef.current.status !== 'connected') {
            setState(prev => ({ ...prev, status: 'connected', connectedAt: Date.now() }));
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
  }, [mountJitsi, clearStatusPoll, finalizeOnServer, resetToIdle]);

  /** Callee side — accept a ringing call, join the server-provided room. */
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
      const call = d.call as { meetingUrl: string; callType: JitsiCallType };
      const roomName = roomNameFromMeetingUrl(call.meetingUrl);
      if (!roomName) throw new Error('Invalid meeting room');
      await mountJitsi(roomName, call.callType);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to accept the call');
      resetToIdle({ callId: current.callId, status: 'failed' });
    }
  }, [mountJitsi, resetToIdle]);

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

  /** Either side — hang up (also fires when Jitsi's own Leave is used). */
  const endCall = useCallback(() => {
    const current = stateRef.current;
    const callId = current.callId;
    disposeJitsi();
    clearStatusPoll();
    clearRingPoll();
    setState(IDLE_STATE);
    if (callId) finalizeOnServer(callId);
  }, [disposeJitsi, clearStatusPoll, clearRingPoll, finalizeOnServer]);

  /* ─── In-meeting controls (synced with Jitsi's own toolbar listeners) ─── */
  const toggleMute = useCallback(() => {
    apiRef.current?.executeCommand('toggleAudio');
    setState(prev => ({ ...prev, isMuted: !prev.isMuted }));
  }, []);
  const toggleVideo = useCallback(() => {
    apiRef.current?.executeCommand('toggleVideo');
    setState(prev => ({ ...prev, isVideoOff: !prev.isVideoOff }));
  }, []);
  const toggleScreenShare = useCallback(() => {
    apiRef.current?.executeCommand('toggleShareScreen');
  }, []);

  /* ─── Socket-event handlers (routed in from the page's realtime hook) ─── */
  const handleSocketIncoming = useCallback((data: JitsiIncomingEvent) => {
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
    setState(prev => ({ ...prev, status: 'connected', connectedAt: prev.connectedAt || Date.now() }));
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
    disposeJitsi();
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
  }, [disposeJitsi, clearStatusPoll, clearRingPoll]);

  return {
    state,
    registerContainer,
    startCall,
    acceptCall,
    rejectCall,
    endCall,
    toggleMute,
    toggleVideo,
    toggleScreenShare,
    handleSocketIncoming,
    handleSocketAccepted,
    handleSocketRejected,
    handleSocketEnded,
  };
}

export type JitsiCallController = ReturnType<typeof useJitsiCall>;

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
 * Full-screen call overlay — ringing / calling / in-meeting chrome.
 * The Jitsi meeting iframe mounts inside the node the overlay registers via
 * `controller.registerContainer` (video area); everything around it (identity,
 * duration, controls) is HRMS-styled.
 */
export function JitsiCallOverlay({ controller }: { controller: JitsiCallController }) {
  const { state } = controller;
  // Register this component's meeting-area node with the call hook (the hook
  // mounts the Jitsi iframe into it once a call starts).
  const meetingAreaRef = useRef<HTMLDivElement | null>(null);
  const registerContainer = controller.registerContainer;
  useEffect(() => {
    registerContainer(meetingAreaRef.current);
    return () => registerContainer(null);
    // Re-register whenever the call status changes: the meeting-area div is
    // only committed once a call opens the overlay, and unmounts again when
    // the overlay returns to the ringing (no iframe) view.
  }, [registerContainer, state.status]);

  if (state.status === 'idle') return null;

  const isIncoming = state.status === 'ringing' && !state.isInitiator;
  const isRingingOut = state.status === 'calling' && state.isInitiator;
  const showJitsiArea = state.status !== 'ringing'; // meeting visible once joined/connecting
  const meetingActive = state.status === 'connected';

  const statusLine = isIncoming
    ? `Incoming ${state.callType} call`
    : isRingingOut
      ? 'Ringing…'
      : state.status === 'connecting'
        ? 'Connecting…'
        : meetingActive
          ? (state.callType === 'video' ? 'Video call in progress' : 'Audio call in progress')
          : '';

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-[#16131F]" role="dialog" aria-label={`${state.callType} call with ${state.peerName}`}>
      {/* Jitsi meeting iframe container (behind the chrome) */}
      {showJitsiArea && (
        <div
          ref={meetingAreaRef}
          className={`absolute inset-0 ${meetingActive || state.status === 'connecting' ? '' : 'opacity-0'}`}
          aria-label="Meeting area"
        />
      )}

      {/* Top chrome — who + status + duration */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between bg-gradient-to-b from-black/70 to-transparent px-4 py-3 sm:px-6 sm:py-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="h-10 w-10 shrink-0 [&>div]:!h-10 [&>div]:!w-10 [&>div]:!ring-0 [&>div>span]:!text-sm [&>img]:!h-10 [&>img]:!w-10 [&>img]:!ring-0">
            <PeerAvatar name={state.peerName} avatar={state.peerAvatar} peerId={state.peerId} />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white sm:text-base">{state.peerName}</p>
            <p className="text-xs text-white/70">{statusLine}</p>
          </div>
        </div>
        <div className="flex items-center gap-3 pr-1">
          <DurationBadge connectedAt={state.connectedAt} />
          {meetingActive && state.remoteParticipants > 0 && (
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-white/80">
              {state.remoteParticipants} participant{state.remoteParticipants !== 1 ? 's' : ''}
            </span>
          )}
        </div>
      </div>

      {/* Incoming call center card */}
      {isIncoming && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-6 px-6 text-center">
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
        </div>
      )}

      {/* Outgoing ringing center card */}
      {isRingingOut && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-6 px-6 text-center">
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

      {/* Bottom control bar */}
      <div className="absolute inset-x-0 bottom-0 z-30 flex items-center justify-center gap-3 bg-gradient-to-t from-black/70 to-transparent px-4 pb-6 pt-8 sm:gap-4">
        {/* Accept / Reject — incoming */}
        {isIncoming && (
          <>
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
          </>
        )}

        {/* Mute / Camera / Share / End — active call */}
        {(isRingingOut || state.status === 'connected' || state.status === 'connecting') && (
          <>
            <button
              type="button"
              onClick={() => controller.toggleMute()}
              className={`flex h-14 w-14 items-center justify-center rounded-full shadow-lg transition-all hover:scale-105 ${
                state.isMuted ? 'bg-red-500 hover:bg-red-600' : 'bg-white/15 text-white hover:bg-white/25'
              }`}
              title={state.isMuted ? 'Unmute microphone' : 'Mute microphone'}
              aria-label={state.isMuted ? 'Unmute microphone' : 'Mute microphone'}
            >
              {state.isMuted ? <TbMicrophoneOff className="h-6 w-6" /> : <TbMicrophone className="h-6 w-6" />}
            </button>

            {state.callType === 'video' && (
              <button
                type="button"
                onClick={() => controller.toggleVideo()}
                className={`flex h-14 w-14 items-center justify-center rounded-full shadow-lg transition-all hover:scale-105 ${
                  state.isVideoOff ? 'bg-red-500 hover:bg-red-600' : 'bg-white/15 text-white hover:bg-white/25'
                }`}
                title={state.isVideoOff ? 'Turn on camera' : 'Turn off camera'}
                aria-label={state.isVideoOff ? 'Turn on camera' : 'Turn off camera'}
              >
                {state.isVideoOff ? <TbVideoOff className="h-6 w-6" /> : <TbVideo className="h-6 w-6" />}
              </button>
            )}

            {state.callType === 'video' && (
              <button
                type="button"
                onClick={() => controller.toggleScreenShare()}
                className={`flex h-14 w-14 items-center justify-center rounded-full shadow-lg transition-all hover:scale-105 ${
                  state.isScreenSharing ? 'bg-[#5B3FD4] text-white' : 'bg-white/15 text-white hover:bg-white/25'
                }`}
                title={state.isScreenSharing ? 'Stop sharing screen' : 'Share screen'}
                aria-label={state.isScreenSharing ? 'Stop sharing screen' : 'Share screen'}
              >
                {state.isScreenSharing ? <TbCheck className="h-6 w-6" /> : <TbDeviceDesktopShare className="h-6 w-6" />}
              </button>
            )}

            <button
              type="button"
              onClick={() => controller.endCall()}
              className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500 text-white shadow-lg transition-transform hover:scale-105 hover:bg-red-600"
              title="End call"
              aria-label="End call"
            >
              <TbPhoneOff className="h-6 w-6" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
