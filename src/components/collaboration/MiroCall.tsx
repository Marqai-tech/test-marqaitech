'use client';

/**
 * MiroCall — reusable audio/video/group calling for the HRMS chat and
 * meetings module, powered by NATIVE WebRTC (P2P mesh) with DB-relayed
 * signaling. No external SFU is involved: the deployed HRMS backend itself
 * is the "video meeting server".
 *
 * ARCHITECTURE (Vercel-safe, multi-instance, refresh-proof):
 *   ─ DB-authoritative REST (stateless Vercel functions, Postgres source of truth):
 *       POST   /api/collaboration/chat/calls           initiate (creates the room)
 *       GET    /api/collaboration/chat/calls/incoming  poll ringing calls
 *       GET    /api/collaboration/chat/calls/[id]      poll call status
 *       POST   /api/collaboration/chat/calls/[id]/accept | reject | end
 *       POST   /api/collaboration/chat/calls/[id]/signals   push signaling
 *       GET    /api/collaboration/chat/calls/[id]/signals   pull signaling + roster
 *   ─ The CallSignal table relays SDP offers/answers, ICE candidates, media
 *     state and bye messages. Each client polls with a cursor (~1.2s); the
 *     response also carries the live participant roster and call status, so
 *     one endpoint drives peer creation, renegotiation and hang-ups.
 *   ─ Media NEVER touches a server: getUserMedia → RTCPeerConnection mesh
 *     (perfect-negotiation pattern) directly between participants' browsers.
 *   ─ Socket events (call:incoming / accepted / rejected / ended) remain a
 *     best-effort INSTANT ring layer routed in from the chat page's realtime
 *     connection; polling covers everything when no socket service exists.
 *
 * TEAMS PARITY (this file):
 *   1. GROUP GRID — the MiroTalk room name is DETERMINISTIC and SHARED
 *      (derived from the CallLog id: group-call-<callId> / call-<callId>), so
 *      every invited member joins the EXACT same room; a member stepping out
 *      does NOT tear the meeting down for the others.
 *   2. RINGTONES — Web Audio API synthesized tones (src/lib/call-tones.ts):
 *      outgoing dial/ringback while the caller is ringing out; looping
 *      incoming ringtone on the callee's popup (with an autoplay-policy
 *      unlock on first user interaction). Both stop the instant the call is
 *      accepted / declined / missed / cancelled.
 *   3. REFRESH-SAFE — the active call is persisted in sessionStorage; a page
 *      refresh NEVER hangs up. The old unmount "end call" handler is gone:
 *      only the explicit red End button signals the server. On mount the
 *      saved call is restored and seamlessly re-joined via
 *      POST /calls/[id]/rejoin (fresh signed URL for the SFU, resumed signal
 *      cursor for the mesh).
 *
 * ENGINE NOTES (WebRTC):
 *   - Mesh topology — ideal for 1:1 and small-group HRMS calls (≤ 8 peers).
 *   - Glare-free negotiation: the peer with the lexicographically smaller
 *     userId is "polite" (rolls back on offer collision) per the MDN
 *     perfect-negotiation pattern; renegotiation powers camera upgrades and
 *     screen-share track swaps.
 *   - STUN via Google's public servers; a TURN relay is auto-enabled when
 *     NEXT_PUBLIC_TURN_URL / USERNAME / CREDENTIAL are configured (strict
 *     corporate NATs).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  TbMicrophone,
  TbMicrophoneOff,
  TbPhoneCalling,
  TbPhoneIncoming,
  TbPhoneOff,
  TbRefresh,
  TbScreenShare,
  TbSubtitles,
  TbUserPlus,
  TbUsers,
  TbVideo,
  TbVideoOff,
  TbAlertTriangle,
} from 'react-icons/tb';
import toast from 'react-hot-toast';
import {
  primeCallTones,
  startOutgoingRingback,
  startIncomingRingtone,
  stopCallTones,
} from '@/lib/call-tones';
import { CAPTION_LANGUAGES, type CaptionLanguage } from '@/lib/call-captions';
import { useLiveCaptions } from '@/hooks/useLiveCaptions';
import { AddTeammatesDrawer } from '@/components/collaboration/AddTeammatesDrawer';

/* ─── Types ─── */
export type MiroCallType = 'audio' | 'video';

export type MiroCallStatus = 'idle' | 'calling' | 'ringing' | 'connecting' | 'connected' | 'ended';

/** One renderable participant tile (self included). */
export interface MiroCallTile {
  userId: string;
  name: string;
  avatar: string | null;
  isSelf: boolean;
  /** Remote MediaStream for others; the local stream for self. */
  stream: MediaStream | null;
  micOn: boolean;
  camOn: boolean;
  screenOn: boolean;
  connState: RTCPeerConnectionState | 'new';
}

export interface MiroCallState {
  status: MiroCallStatus;
  callId: string | null;
  roomId: string | null;
  /** Shareable meeting code (native meetings module) — null for chat calls. */
  meetingCode: string | null;
  /** Which engine serves this call: built-in mesh or the self-hosted SFU. */
  provider: 'native_webrtc' | 'mirotalksfu';
  /** MiroTalk mode: THIS participant's signed SFU join URL (iframe src). */
  meetingUrl: string | null;
  callType: MiroCallType;
  /** true when THIS user started the call (vs receiving/joining it) */
  isInitiator: boolean;
  /** true once ANY callee accepted (silences the caller's ringback) */
  peerJoined: boolean;
  /** Name/avatar of the OTHER side — callee name when calling, caller name when receiving */
  peerName: string;
  peerAvatar: string | null;
  peerId: string | null;
  /** epoch ms when the media session actually connected (duration timer) */
  connectedAt: number | null;
  /** Renderable participant tiles — self first. */
  participants: MiroCallTile[];
  micOn: boolean;
  camOn: boolean;
  screenOn: boolean;
}

export interface MiroIncomingEvent {
  callId: string;
  callerId: string;
  callerName: string;
  callerAvatar: string | null;
  callType: 'audio' | 'video';
  roomId: string;
  /** Which engine the caller's POST created (SFU minting is server-side). */
  provider?: 'native_webrtc' | 'mirotalksfu';
  createdAt?: string;
}

/** Live voice caption (Feature: real-time bottom subtitles) — re-exported
 *  from the useLiveCaptions hook for backward-compatible page imports. */
export type { MiroCaption } from '@/hooks/useLiveCaptions';

const IDLE_STATE: MiroCallState = {
  status: 'idle',
  callId: null,
  roomId: null,
  meetingCode: null,
  provider: 'native_webrtc',
  meetingUrl: null,
  callType: 'audio',
  isInitiator: false,
  peerJoined: false,
  peerName: '',
  peerAvatar: null,
  peerId: null,
  connectedAt: null,
  participants: [],
  micOn: false,
  camOn: false,
  screenOn: false,
};

/** Ringing timeout — mirrors RINGING_TTL_MS on the API (Issue 2 spec: ~30s). */
const RING_TIMEOUT_MS = 30_000;
/** Signal poll cadence. */
const POLL_MS = 1_200;
/** SFU room iframe load window — beyond this the video server is deemed
 * unreachable and the overlay surfaces an error + retry (see MiroCallOverlay). */
const SFU_IFRAME_TIMEOUT_MS = 25_000;
/** Micro-batch window for outgoing signaling (ICE storms). */
const FLUSH_MS = 120;
/** Mesh size cap — beyond this an SFU would be required. */
const MAX_PEERS = 8;

function getAuthHeaders(): HeadersInit {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/* ─── Issue 3 — active-call persistence (sessionStorage, per-tab) ───
   sessionStorage survives a page REFRESH but not a new tab — exactly the
   Teams behavior we want: refresh rejoins the live meeting; a fresh tab
   starts clean. */

const ACTIVE_CALL_KEY = 'tb3x_active_call';

interface ActiveCallSnapshot {
  callId: string;
  roomId: string | null;
  callType: MiroCallType;
  provider: 'native_webrtc' | 'mirotalksfu';
  isInitiator: boolean;
  peerName: string;
  peerAvatar: string | null;
  peerId: string | null;
  meetingCode: string | null;
  savedAt: number;
}

function saveActiveCallSnapshot(s: ActiveCallSnapshot): void {
  try {
    sessionStorage.setItem(ACTIVE_CALL_KEY, JSON.stringify(s));
  } catch { /* private mode / quota — best effort */ }
}

function readActiveCallSnapshot(): ActiveCallSnapshot | null {
  try {
    const raw = sessionStorage.getItem(ACTIVE_CALL_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as ActiveCallSnapshot;
    return s && typeof s.callId === 'string' && s.callId ? s : null;
  } catch {
    return null;
  }
}

function clearActiveCallSnapshot(): void {
  try {
    sessionStorage.removeItem(ACTIVE_CALL_KEY);
  } catch { /* ignore */ }
}

function iceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: ['stun:stun.cloudflare.com:3478'] },
  ];
  const turnUrl = process.env.NEXT_PUBLIC_TURN_URL;
  if (turnUrl) {
    servers.push({
      urls: turnUrl,
      username: process.env.NEXT_PUBLIC_TURN_USERNAME || undefined,
      credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL || undefined,
    });
  }
  return servers;
}

/* ══════════════════════════ useMiroCall hook ══════════════════════════ */

export interface UseMiroCallOptions {
  /** Display name shown on the local tile (employee full name). */
  displayName: string;
  /** THIS user's employee id — keys the mesh roster (self-filtering) and
   *  the "polite peer" glare rule; fixes the previously-unassigned myIdRef. */
  myEmployeeId?: string;
  /** Fired when a call reaches a terminal state — page refetches call history. */
  onFinalized?: (info: { callId: string; roomId: string | null; status: string }) => void;
}

interface PeerEntry {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  mediaState: { micOn: boolean; camOn: boolean; screenOn: boolean };
  remoteStream: MediaStream | null;
}

export function useMiroCall(options: UseMiroCallOptions) {
  const [state, setState] = useState<MiroCallState>(IDLE_STATE);
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);

  /* ─── Feature: real-time voice subtitles (CC) — useLiveCaptions hook ──
     Resilient engine (speaker side) + 4s auto-clear display (receiver side).
     The LOCAL speaker's browser recognizes their own mic and relays JSON
     captions; every other participant receives `call:caption` over the
     realtime socket and renders the bottom caption bar. Enabled by default
     and NEVER dies silently (200ms auto-restart watchdog). */
  const captions = useLiveCaptions({ callState: state, senderName: options.displayName });

  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; }, [options]);

  /* ─── Refs (WebRTC engine state, outside React) ─── */
  const myIdRef = useRef<string>('');
  // The authenticated employee id flows in via options (server-derived on
  // the pages); without it the mesh roster cannot tell self from remote.
  useEffect(() => {
    if (options.myEmployeeId) myIdRef.current = options.myEmployeeId;
  }, [options.myEmployeeId]);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const cursorRef = useRef<number>(0);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** MiroTalk calls: light status poll (no mesh signaling for SFU calls). */
  const miroStatusPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringStartRef = useRef<number>(0);
  const outboxRef = useRef<Array<{ toUserId: string | null; kind: string; payload: unknown }>>([]);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaFlagsRef = useRef({ micOn: false, camOn: false, screenOn: false });
  /** Roster metadata (names/avatars) — avoids re-render churn from identical polls. */
  const rosterMetaRef = useRef<Map<string, { name: string; avatar: string | null }>>(new Map());
  const rosterSigRef = useRef('');

  const clearPoll = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);
  const clearRingPoll = useCallback(() => {
    if (ringPollRef.current) { clearInterval(ringPollRef.current); ringPollRef.current = null; }
  }, []);
  const clearMiroStatusPoll = useCallback(() => {
    if (miroStatusPollRef.current) { clearInterval(miroStatusPollRef.current); miroStatusPollRef.current = null; }
  }, []);

  /* ─── Outgoing signaling (micro-batched) ─── */
  const flushOutbox = useCallback((callId: string) => {
    const batch = outboxRef.current;
    outboxRef.current = [];
    if (flushTimerRef.current) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
    if (!batch.length) return;
    void fetch(`/api/collaboration/chat/calls/${callId}/signals`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ signals: batch }),
    }).catch(() => { /* transient — the peer retries / ICE restarts recover */ });
  }, []);

  const sendSignal = useCallback((kind: string, payload: unknown, toUserId: string | null = null) => {
    const callId = stateRef.current.callId;
    if (!callId) return;
    outboxRef.current.push({ toUserId, kind, payload });
    if (outboxRef.current.length >= 20) { flushOutbox(callId); return; }
    if (!flushTimerRef.current) {
      flushTimerRef.current = setTimeout(() => flushOutbox(callId), FLUSH_MS);
    }
  }, [flushOutbox]);

  /* ─── Participant tiles ─── */
  const rebuildTiles = useCallback(() => {
    const flags = mediaFlagsRef.current;
    const selfTile: MiroCallTile = {
      userId: myIdRef.current,
      name: optionsRef.current.displayName || 'Me',
      avatar: null,
      isSelf: true,
      stream: screenStreamRef.current || localStreamRef.current,
      micOn: flags.micOn,
      camOn: flags.camOn,
      screenOn: flags.screenOn,
      connState: 'connected',
    };
    const remotes = [...peersRef.current.entries()].map(([userId, peer]) => {
      // Prefer roster metadata (name/avatar) if the peer is known there.
      const known = rosterMetaRef.current.get(userId);
      return {
        userId,
        name: known?.name || 'Colleague',
        avatar: known?.avatar || null,
        isSelf: false,
        stream: peer.remoteStream,
        micOn: peer.mediaState.micOn,
        camOn: peer.mediaState.camOn,
        screenOn: peer.mediaState.screenOn,
        connState: peer.pc.connectionState,
      } satisfies MiroCallTile;
    });
    setState(prev => ({ ...prev, participants: [selfTile, ...remotes] }));
  }, []);

  /* ─── Local media ─── */
  const acquireLocalStream = useCallback(async (callType: MiroCallType): Promise<boolean> => {
    if (localStreamRef.current && localStreamRef.current.getAudioTracks().length) return true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: callType === 'video'
          ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }
          : false,
      });
      localStreamRef.current = stream;
      mediaFlagsRef.current = {
        micOn: stream.getAudioTracks().every(t => t.enabled),
        camOn: callType === 'video' && stream.getVideoTracks().some(t => t.enabled),
        screenOn: false,
      };
      return true;
    } catch {
      // Video devices can fail independently (no camera / in use) — audio-only fallback.
      if (callType === 'video') {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          localStreamRef.current = audioOnly;
          mediaFlagsRef.current = { micOn: true, camOn: false, screenOn: false };
          toast('Camera unavailable — joining with audio only');
          return true;
        } catch { /* fall through */ }
      }
      toast.error('Microphone / camera access is blocked. Allow permissions and retry.');
      return false;
    }
  }, []);

  /* ─── Peer lifecycle (perfect negotiation) ─── */
  const closePeer = useCallback((userId: string) => {
    const peer = peersRef.current.get(userId);
    if (!peer) return;
    try { peer.pc.close(); } catch { /* already closed */ }
    peersRef.current.delete(userId);
  }, []);

  const ensurePeer = useCallback((userId: string) => {
    if (peersRef.current.has(userId)) return peersRef.current.get(userId)!;
    if (peersRef.current.size >= MAX_PEERS) return null;
    const local = localStreamRef.current;
    const pc = new RTCPeerConnection({ iceServers: iceServers(), iceCandidatePoolSize: 2 });
    const entry: PeerEntry = {
      pc,
      // Glare rule: the SMALLER userId is polite (rolls back on collisions).
      polite: myIdRef.current < userId,
      makingOffer: false,
      ignoreOffer: false,
      mediaState: { micOn: true, camOn: stateRef.current.callType === 'video', screenOn: false },
      remoteStream: null,
    };
    peersRef.current.set(userId, entry);

    // Attach local tracks (audio always; video when present).
    if (local) {
      for (const track of local.getTracks()) {
        try { pc.addTrack(track, local); } catch { /* track ended */ }
      }
    }

    pc.onnegotiationneeded = () => {
      (async () => {
        try {
          entry.makingOffer = true;
          await pc.setLocalDescription();
          if (pc.localDescription) sendSignal('sdp', { type: pc.localDescription.type, sdp: pc.localDescription.sdp }, userId);
        } catch { /* pc closed mid-negotiation */ }
        finally { entry.makingOffer = false; }
      })();
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) sendSignal('ice', candidate.toJSON(), userId);
    };

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (!entry.remoteStream && stream) entry.remoteStream = stream;
      if (entry.remoteStream && stream && stream !== entry.remoteStream) {
        for (const t of stream.getTracks()) {
          if (!entry.remoteStream.getTracks().includes(t)) entry.remoteStream.addTrack(t);
        }
      }
      rebuildTiles();
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        if (stateRef.current.status !== 'connected') {
          setState(prev => ({ ...prev, status: 'connected', connectedAt: prev.connectedAt ?? Date.now() }));
        }
      } else if (pc.connectionState === 'failed') {
        // One ICE restart attempt before giving up on this peer.
        try { pc.restartIce(); } catch { /* unsupported */ }
      }
      rebuildTiles();
    };

    // Tell the new peer our current media state (they missed earlier broadcasts).
    sendSignal('media', { ...mediaFlagsRef.current }, userId);
    rebuildTiles();
    return entry;
  }, [rebuildTiles, sendSignal]);

  /* ─── Incoming signal processing ─── */
  const processSignal = useCallback(async (sig: { from: string; kind: string; payload: unknown }) => {
    if (sig.from === myIdRef.current) return;
    const entry = ensurePeer(sig.from);
    if (!entry) return;
    const { pc } = entry;

    // Defensive: tolerate payloads persisted as JSON strings (older deploys
    // double-encoded them in the Json column).
    let payload = sig.payload;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { /* leave as-is */ }
    }

    if (sig.kind === 'bye') {
      closePeer(sig.from);
      rebuildTiles();
      return;
    }
    if (sig.kind === 'media') {
      const p = payload as { micOn?: boolean; camOn?: boolean; screenOn?: boolean };
      entry.mediaState = {
        micOn: Boolean(p?.micOn),
        camOn: Boolean(p?.camOn),
        screenOn: Boolean(p?.screenOn),
      };
      rebuildTiles();
      return;
    }
    if (sig.kind === 'sdp') {
      const description = payload as RTCSessionDescriptionInit;
      try {
        const offerCollision = description.type === 'offer' && (entry.makingOffer || pc.signalingState !== 'stable');
        entry.ignoreOffer = !entry.polite && offerCollision;
        if (entry.ignoreOffer) return;
        await pc.setRemoteDescription(description);
        if (description.type === 'offer') {
          await pc.setLocalDescription();
          if (pc.localDescription) sendSignal('sdp', { type: pc.localDescription.type, sdp: pc.localDescription.sdp }, sig.from);
        }
      } catch { /* malformed / stale SDP — next negotiation round recovers */ }
      return;
    }
    if (sig.kind === 'ice') {
      try {
        await pc.addIceCandidate(payload as RTCIceCandidateInit);
      } catch {
        // Stray candidate outside negotiation — safe to drop; ICE restart recovers.
      }
    }
  }, [closePeer, ensurePeer, rebuildTiles, sendSignal]);

  /* Roster metadata (names/avatars) kept outside tiles state via rosterMetaRef. */

  /** POST /end (best-effort) — persists the hang-up; never calls onFinalized
   * (resetToIdle owns that, exactly once). */
  const finalizeOnServer = useCallback((callId: string) => {
    void fetch(`/api/collaboration/chat/calls/${callId}/end`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({}),
      keepalive: true,
    }).catch(() => { /* best-effort — the poll loop reconciles server state */ });
  }, []);

  /** Release every media/network resource and drop back to idle. */
  const resetToIdle = useCallback((finalInfo?: { callId: string; status: string }) => {
    clearPoll();
    clearRingPoll();
    clearMiroStatusPoll();
    stopCallTones();
    clearActiveCallSnapshot();
    const callId = finalInfo?.callId || stateRef.current.callId;
    const prevRoom = stateRef.current.roomId;
    const prevStatus = finalInfo?.status || 'ended';

    // Broadcast bye so peers tear down instantly (their poll confirms anyway).
    for (const peerId of [...peersRef.current.keys()]) {
      sendSignal('bye', { reason: prevStatus }, peerId);
    }
    const pendingCallId = callId;
    if (pendingCallId) flushOutbox(pendingCallId);

    for (const userId of [...peersRef.current.keys()]) closePeer(userId);
    localStreamRef.current?.getTracks().forEach(t => t.stop());
    localStreamRef.current = null;
    screenStreamRef.current?.getTracks().forEach(t => t.stop());
    screenStreamRef.current = null;
    screenTrackRef.current = null;
    mediaFlagsRef.current = { micOn: false, camOn: false, screenOn: false };
    rosterMetaRef.current.clear();
    rosterSigRef.current = '';
    cursorRef.current = 0;

    setState(IDLE_STATE);
    if (pendingCallId) {
      optionsRef.current.onFinalized?.({ callId: pendingCallId, roomId: prevRoom, status: prevStatus });
    }
  }, [clearPoll, clearRingPoll, clearMiroStatusPoll, closePeer, flushOutbox, sendSignal]);

  /* ─── MiroTalk SFU calls: light status poll ───
     The SFU room UI (iframe) owns media and controls, so there is no mesh
     signal loop for these calls. This poll only tracks terminal states
     (declined / no-answer / ended) from the authoritative CallLog row. */
  const startMiroStatusPoll = useCallback(() => {
    clearMiroStatusPoll();
    miroStatusPollRef.current = setInterval(async () => {
      const callId = stateRef.current.callId;
      if (!callId || stateRef.current.provider !== 'mirotalksfu' || stateRef.current.status === 'idle') {
        clearMiroStatusPoll();
        return;
      }
      try {
        const res = await fetch(`/api/collaboration/chat/calls/${callId}`, { headers: getAuthHeaders() });
        if (!res.ok) return;
        const data = await res.json() as { call?: { status?: string } };
        const st = data.call?.status;
        if (st === 'answered') {
          // Someone accepted — silence the caller's ringback immediately.
          setState(prev => (prev.peerJoined ? prev : { ...prev, peerJoined: true }));
        } else if (st === 'rejected') {
          toast('Call declined');
          resetToIdle({ callId, status: 'rejected' });
        } else if (st === 'missed') {
          toast('No answer');
          resetToIdle({ callId, status: 'missed' });
        } else if (st === 'completed' || st === 'failed' || st === 'ended') {
          if (stateRef.current.status === 'connected' || stateRef.current.status === 'connecting') toast('Call ended');
          resetToIdle({ callId, status: st });
        }
      } catch { /* transient — next tick retries */ }
    }, 3000);
  }, [clearMiroStatusPoll, resetToIdle]);

  /** Either side — hang up. */
  const endCall = useCallback(() => {
    const current = stateRef.current;
    const callId = current.callId;
    if (!callId) {
      clearPoll();
      clearRingPoll();
      clearMiroStatusPoll();
      stopCallTones();
      clearActiveCallSnapshot();
      setState(IDLE_STATE);
      return;
    }
    resetToIdle({ callId, status: 'ended' });
    finalizeOnServer(callId);
  }, [clearPoll, clearRingPoll, clearMiroStatusPoll, finalizeOnServer, resetToIdle]);

  /* ─── The one poll loop — signals + roster + authoritative status ─── */
  const startPolling = useCallback(() => {
    clearPoll();
    pollRef.current = setInterval(async () => {
      const callId = stateRef.current.callId;
      if (!callId) return;

      // Local ring timeout — caller gave up after the ringing window.
      if (
        stateRef.current.status === 'connecting' &&
        ringStartRef.current &&
        Date.now() - ringStartRef.current > RING_TIMEOUT_MS &&
        peersRef.current.size === 0
      ) {
        toast.error('No answer');
        endCall();
        return;
      }

      try {
        const res = await fetch(`/api/collaboration/chat/calls/${callId}/signals?since=${cursorRef.current}`, {
          headers: getAuthHeaders(),
        });
        if (!res.ok) {
          if (res.status === 403 || res.status === 404) endCall();
          return;
        }
        const data = await res.json() as {
          call: { status: string; callType: string };
          cursor: number;
          signals: Array<{ id: number; from: string; kind: string; payload: unknown }>;
          participants: Array<{ userId: string; joinedAt: string | null; leftAt: string | null; name: string; avatar: string | null }>;
        };

        cursorRef.current = Math.max(cursorRef.current, data.cursor || cursorRef.current);

        /* Authoritative call status → terminal transitions. */
        const st = data.call?.status;
        if (['rejected', 'missed', 'completed', 'failed'].includes(st)) {
          if (st === 'rejected') toast('Call declined');
          else if (st === 'missed') toast('No answer');
          else if (stateRef.current.status === 'connected') toast('Call ended');
          resetToIdle({ callId, status: st });
          return;
        }

        /* Roster sync — create/close peers from joined/left state. */
        const myId = myIdRef.current;
        const active = data.participants.filter(p => p.joinedAt && !p.leftAt && p.userId !== myId);
        const activeIds = new Set(active.map(p => p.userId));
        for (const staleId of [...peersRef.current.keys()]) {
          if (!activeIds.has(staleId)) { closePeer(staleId); }
        }
        for (const p of active) ensurePeer(p.userId);

        /* Issue 2 — the moment ANY remote participant is live in the roster,
           silence the caller's ringback (same signal the socket path gives). */
        if (active.length > 0 && !stateRef.current.peerJoined) {
          setState(prev => (prev.peerJoined ? prev : { ...prev, peerJoined: true }));
        }

        // Roster metadata for tile labels — only re-render when something changed.
        const sig = `${data.call.status}|${data.participants.map(p => `${p.userId}:${p.joinedAt ? 1 : 0}:${p.leftAt ? 1 : 0}:${p.name}`).join(',')}`;
        if (sig !== rosterSigRef.current) {
          rosterSigRef.current = sig;
          rosterMetaRef.current.clear();
          for (const p of data.participants) {
            rosterMetaRef.current.set(p.userId, { name: p.name, avatar: p.avatar });
          }
          rebuildTiles();
        }

        /* Signal processing — sequential to keep negotiation ordered. */
        for (const s of data.signals) {
          await processSignal({ from: s.from, kind: s.kind, payload: s.payload });
        }
      } catch { /* transient network error — next tick retries */ }
    }, POLL_MS);
  }, [clearPoll, closePeer, endCall, ensurePeer, processSignal, rebuildTiles, resetToIdle]);

  /* ─── Actions ─── */

  /** Caller side — create the call via REST, join the room immediately. */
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
    // A click on the call button IS a user gesture — unlock the AudioContext
    // right here so the outgoing ringback is never autoplay-blocked.
    primeCallTones();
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
      // Server-derived identity (employee id) — keys the mesh self-filter.
      if (d.viewerId && !myIdRef.current) myIdRef.current = d.viewerId;
      const call = d.call as {
        id: string;
        callType: MiroCallType;
        provider?: 'native_webrtc' | 'mirotalksfu';
        meetingUrl?: string | null;
      };

      /* ── MiroTalk SFU engine ──
         Media and meeting controls live inside the SFU room UI (iframe) —
         no local stream or mesh signaling on this side. The caller joins
         immediately; the callee's ring runs in parallel and mounts their
         own signed URL on accept. */
      if (call.provider === 'mirotalksfu') {
        if (!call.meetingUrl) {
          toast.error('Video meeting server did not return a join URL');
          finalizeOnServer(call.id);
          resetToIdle({ callId: call.id, status: 'failed' });
          return;
        }
        ringStartRef.current = Date.now();
        setState(prev => ({
          ...prev,
          callId: call.id,
          provider: 'mirotalksfu',
          meetingUrl: call.meetingUrl || null,
          status: 'connecting',
        }));
        // Issue 3 — persist so a refresh rejoins this live meeting.
        saveActiveCallSnapshot({
          callId: call.id,
          roomId: params.roomId,
          callType: params.callType,
          provider: 'mirotalksfu',
          isInitiator: true,
          peerName: params.peerName,
          peerAvatar: params.peerAvatar || null,
          peerId: params.peerId || null,
          meetingCode: null,
          savedAt: Date.now(),
        });
        startMiroStatusPoll();
        return;
      }

      const mediaOk = await acquireLocalStream(params.callType);
      if (!mediaOk) {
        resetToIdle({ callId: call.id, status: 'failed' });
        finalizeOnServer(call.id);
        return;
      }

      ringStartRef.current = Date.now();
      cursorRef.current = 0;
      setState(prev => ({
        ...prev,
        callId: call.id,
        status: 'connecting',
        micOn: mediaFlagsRef.current.micOn,
        camOn: mediaFlagsRef.current.camOn,
        screenOn: false,
      }));
      // Issue 3 — persist so a refresh rejoins this live mesh call.
      saveActiveCallSnapshot({
        callId: call.id,
        roomId: params.roomId,
        callType: params.callType,
        provider: 'native_webrtc',
        isInitiator: true,
        peerName: params.peerName,
        peerAvatar: params.peerAvatar || null,
        peerId: params.peerId || null,
        meetingCode: null,
        savedAt: Date.now(),
      });
      rebuildTiles();
      startPolling();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start the call');
      clearActiveCallSnapshot();
      setState(IDLE_STATE);
    }
  }, [acquireLocalStream, finalizeOnServer, rebuildTiles, resetToIdle, startMiroStatusPoll, startPolling]);

  /** Meetings module — join an existing room (by callId) without ringing. */
  const joinMeeting = useCallback(async (params: {
    callId: string;
    callType: MiroCallType;
    title: string;
    meetingCode?: string | null;
    isInitiator?: boolean;
  }) => {
    if (stateRef.current.status !== 'idle') {
      toast.error('You are already in a call');
      return;
    }
    primeCallTones();
    setState({
      ...IDLE_STATE,
      status: 'connecting',
      callId: params.callId,
      meetingCode: params.meetingCode || null,
      callType: params.callType,
      isInitiator: Boolean(params.isInitiator),
      peerName: params.title,
    });
    const mediaOk = await acquireLocalStream(params.callType);
    if (!mediaOk) {
      resetToIdle({ callId: params.callId, status: 'failed' });
      return;
    }
    try {
      const r = await fetch(`/api/collaboration/chat/calls/${params.callId}/accept`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to join the meeting');
      if (d.viewerId && !myIdRef.current) myIdRef.current = d.viewerId;

      // Defensive: if this call row is ever served by the MiroTalk SFU, mount
      // the meeting instead of starting mesh signaling.
      if (d.call?.provider === 'mirotalksfu' && d.call?.meetingUrl) {
        ringStartRef.current = 0;
        setState(prev => ({
          ...prev,
          provider: 'mirotalksfu',
          meetingUrl: d.call.meetingUrl || null,
          status: 'connecting',
        }));
        // Issue 3 — persist so a refresh rejoins this live meeting.
        saveActiveCallSnapshot({
          callId: params.callId,
          roomId: null,
          callType: params.callType,
          provider: 'mirotalksfu',
          isInitiator: Boolean(params.isInitiator),
          peerName: params.title,
          peerAvatar: null,
          peerId: null,
          meetingCode: params.meetingCode || null,
          savedAt: Date.now(),
        });
        startMiroStatusPoll();
        return;
      }

      ringStartRef.current = 0; // meetings don't time out
      cursorRef.current = 0;
      setState(prev => ({
        ...prev,
        status: 'connecting',
        micOn: mediaFlagsRef.current.micOn,
        camOn: mediaFlagsRef.current.camOn,
      }));
      // Issue 3 — persist so a refresh rejoins this live meeting.
      saveActiveCallSnapshot({
        callId: params.callId,
        roomId: null,
        callType: params.callType,
        provider: 'native_webrtc',
        isInitiator: Boolean(params.isInitiator),
        peerName: params.title,
        peerAvatar: null,
        peerId: null,
        meetingCode: params.meetingCode || null,
        savedAt: Date.now(),
      });
      rebuildTiles();
      startPolling();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to join the meeting');
      resetToIdle({ callId: params.callId, status: 'failed' });
    }
  }, [acquireLocalStream, rebuildTiles, resetToIdle, startMiroStatusPoll, startPolling]);

  /** Callee side — accept a ringing call (media first, then the accept). */
  const acceptCall = useCallback(async () => {
    const current = stateRef.current;
    if (!current.callId || current.isInitiator) return;
    // Accept click = user gesture — make sure audio is unlocked before the
    // ringtone needs to stop (stopCallTones runs on the status transition).
    primeCallTones();
    setState(prev => ({ ...prev, status: 'connecting' }));

    /* ── MiroTalk SFU engine ──
       The SFU room UI (iframe) requests camera/mic itself once mounted; the
       accept response carries THIS user's signed join URL. */
    if (current.provider === 'mirotalksfu') {
      try {
        const r = await fetch(`/api/collaboration/chat/calls/${current.callId}/accept`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({}),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Failed to accept');
        if (d.viewerId && !myIdRef.current) myIdRef.current = d.viewerId;
        const call = d.call as { meetingUrl?: string | null };
        if (!call.meetingUrl) throw new Error('Video meeting server did not return a join URL');
        ringStartRef.current = 0;
        setState(prev => ({
          ...prev,
          provider: 'mirotalksfu',
          meetingUrl: call.meetingUrl || null,
          status: 'connecting',
        }));
        // Issue 3 — persist so a refresh rejoins this live meeting.
        saveActiveCallSnapshot({
          callId: current.callId,
          roomId: current.roomId,
          callType: current.callType,
          provider: 'mirotalksfu',
          isInitiator: false,
          peerName: current.peerName,
          peerAvatar: current.peerAvatar,
          peerId: current.peerId,
          meetingCode: null,
          savedAt: Date.now(),
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to accept the call');
        resetToIdle({ callId: current.callId, status: 'failed' });
      }
      return;
    }

    const mediaOk = await acquireLocalStream(current.callType);
    if (!mediaOk) {
      resetToIdle({ callId: current.callId, status: 'failed' });
      return;
    }
    try {
      const r = await fetch(`/api/collaboration/chat/calls/${current.callId}/accept`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to accept');
      if (d.viewerId && !myIdRef.current) myIdRef.current = d.viewerId;
      ringStartRef.current = 0;
      cursorRef.current = 0;
      setState(prev => ({
        ...prev,
        status: 'connecting',
        micOn: mediaFlagsRef.current.micOn,
        camOn: mediaFlagsRef.current.camOn,
      }));
      // Issue 3 — persist so a refresh rejoins this live mesh call.
      saveActiveCallSnapshot({
        callId: current.callId,
        roomId: current.roomId,
        callType: current.callType,
        provider: 'native_webrtc',
        isInitiator: false,
        peerName: current.peerName,
        peerAvatar: current.peerAvatar,
        peerId: current.peerId,
        meetingCode: null,
        savedAt: Date.now(),
      });
      rebuildTiles();
      startPolling();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to accept the call');
      resetToIdle({ callId: current.callId, status: 'failed' });
    }
  }, [acquireLocalStream, rebuildTiles, resetToIdle, startPolling]);

  /** Callee side — decline a ringing call. */
  const rejectCall = useCallback(async () => {
    const current = stateRef.current;
    if (!current.callId) return;
    try {
      await fetch(`/api/collaboration/chat/calls/${current.callId}/reject`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
      });
    } catch { /* finalize locally regardless */ }
    resetToIdle({ callId: current.callId, status: 'rejected' });
  }, [resetToIdle]);

  /* ─── Media controls ─── */

  const toggleMic = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const track = stream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    mediaFlagsRef.current.micOn = track.enabled;
    setState(prev => ({ ...prev, micOn: track.enabled }));
    sendSignal('media', { ...mediaFlagsRef.current });
    rebuildTiles();
  }, [rebuildTiles, sendSignal]);

  const toggleCamera = useCallback(async () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    let track = stream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') {
      // Audio-call upgrade: acquire a camera for the first time.
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
        track = camStream.getVideoTracks()[0];
        stream.addTrack(track);
        mediaFlagsRef.current.camOn = true;
        // New track on every existing peer → renegotiation handles the rest.
        for (const [, peer] of peersRef.current.entries()) {
          try { peer.pc.addTrack(track, stream); } catch { /* already added */ }
        }
        toast('Camera on');
      } catch {
        toast.error('Camera unavailable');
        return;
      }
    } else {
      track.enabled = !track.enabled;
      mediaFlagsRef.current.camOn = track.enabled;
    }
    setState(prev => ({ ...prev, camOn: mediaFlagsRef.current.camOn }));
    sendSignal('media', { ...mediaFlagsRef.current });
    rebuildTiles();
  }, [rebuildTiles, sendSignal]);

  /** Stop screen sharing and restore the camera track (or no video). */
  const stopScreenShare = useCallback(async () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    screenStreamRef.current?.getTracks().forEach(t => t.stop());
    screenStreamRef.current = null;
    screenTrackRef.current = null;
    mediaFlagsRef.current.screenOn = false;
    const camTrack = stream.getVideoTracks().find(t => t.readyState === 'live') || null;
    for (const [, peer] of peersRef.current.entries()) {
      const sender = peer.pc.getSenders().find(s => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(camTrack).catch(() => null);
    }
    setState(prev => ({ ...prev, screenOn: false }));
    sendSignal('media', { ...mediaFlagsRef.current });
    rebuildTiles();
  }, [rebuildTiles, sendSignal]);

  const toggleScreenShare = useCallback(async () => {
    const stream = localStreamRef.current;
    if (!stream) return;

    if (mediaFlagsRef.current.screenOn) {
      await stopScreenShare();
      return;
    }

    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = screen.getVideoTracks()[0];
      screenStreamRef.current = screen;
      screenTrackRef.current = screenTrack;
      screenTrack.addEventListener('ended', () => {
        // Browser "Stop sharing" button — restore camera automatically.
        if (mediaFlagsRef.current.screenOn) void stopScreenShare();
      });
      let replaced = false;
      for (const [, peer] of peersRef.current.entries()) {
        const sender = peer.pc.getSenders().find(s => s.track?.kind === 'video');
        if (sender) { await sender.replaceTrack(screenTrack).catch(() => null); replaced = true; }
      }
      if (!replaced) {
        // Audio-only call upgrading with a screen — addTrack triggers renegotiation.
        for (const [, peer] of peersRef.current.entries()) {
          try { peer.pc.addTrack(screenTrack, screen); } catch { /* already added */ }
        }
      }
      mediaFlagsRef.current.screenOn = true;
      setState(prev => ({ ...prev, screenOn: true }));
      sendSignal('media', { ...mediaFlagsRef.current });
      rebuildTiles();
    } catch {
      toast('Screen sharing cancelled');
    }
  }, [rebuildTiles, sendSignal, stopScreenShare]);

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
      provider: data.provider === 'mirotalksfu' ? 'mirotalksfu' : 'native_webrtc',
      isInitiator: false,
      peerName: data.callerName || 'Unknown',
      peerAvatar: data.callerAvatar || null,
      peerId: data.callerId,
    });
  }, []);

  const handleSocketAccepted = useCallback((data: { callId: string; acceptedById?: string }) => {
    if (!data?.callId) return;
    const current = stateRef.current;
    if (current.callId !== data.callId) return;
    // Issue 2 — someone accepted: silence the caller's ringback immediately
    // (the poll loops reach the same conclusion from the DB).
    setState(prev => (prev.peerJoined ? prev : { ...prev, peerJoined: true }));
  }, []);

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
    /* Issue 1 — Teams-style group semantics: when a member steps out of a
       GROUP call the server final status stays `answered` (the meeting is
       still live for everyone else), so DO NOT tear the other members'
       meeting down — just inform. Only a truly terminal status (missed /
       completed / failed / rejected) ends it for everybody. */
    if (data.reason === 'answered' && (current.status === 'connected' || current.status === 'connecting')) {
      toast('A participant left the call');
      return;
    }
    if (current.isInitiator && current.status === 'calling') {
      toast('Call declined');
    } else if (current.status === 'connected' || current.status === 'connecting') {
      toast('Call ended');
    }
    resetToIdle({ callId: data.callId, status: data.reason || 'ended' });
  }, [resetToIdle]);

  /* ─── Issue 2 — ringtone lifecycle (driven purely by call state) ───
     OUTGOING: the caller hears the dial/ringback from initiation until
     someone accepts (peerJoined) or the call is declined / times out /
     cancelled — even while the SFU iframe is already loading.
     INCOMING: the callee hears the looping ringtone while the popup shows.
     ANY other state (connecting as callee, connected after pickup, idle…)
     stops all tones immediately. */
  useEffect(() => {
    if (state.status === 'ringing') {
      startIncomingRingtone();
    } else if (
      state.status === 'calling' ||
      (state.isInitiator && !state.peerJoined && (state.status === 'connecting' || state.status === 'connected'))
    ) {
      startOutgoingRingback();
    } else {
      stopCallTones();
    }
  }, [state.status, state.isInitiator, state.peerJoined]);
  useEffect(() => () => stopCallTones(), []);

  /* ─── Issue 3 — refresh resilience: restore + seamlessly REJOIN ───
     On mount, if sessionStorage holds an active call (the page was refreshed
     mid-meeting), restore the overlay instantly and POST /rejoin to pick up
     where we left off — a fresh signed URL for the SFU engine, or the
     resumed signal cursor + media for the mesh engine. The call was NOT
     ended by the refresh; the server never saw a hangup. */
  useEffect(() => {
    const saved = readActiveCallSnapshot();
    if (!saved) return;
    // Restore the overlay immediately (microtask — never a synchronous
    // setState inside the effect body, which would cascade renders).
    queueMicrotask(() => {
      setState({
        ...IDLE_STATE,
        status: 'connecting',
        callId: saved.callId,
        roomId: saved.roomId,
        meetingCode: saved.meetingCode,
        provider: saved.provider,
        callType: saved.callType,
        isInitiator: saved.isInitiator,
        peerName: saved.peerName,
        peerAvatar: saved.peerAvatar,
        peerId: saved.peerId,
      });
    });
    void (async () => {
      try {
        const r = await fetch(`/api/collaboration/chat/calls/${saved.callId}/rejoin`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({}),
        });
        const d = await r.json() as {
          call?: {
            meetingUrl: string | null;
            provider: 'native_webrtc' | 'mirotalksfu';
            callType: MiroCallType;
            status: string;
            signalsCursor?: number;
          };
          viewerId?: string;
          error?: string;
        };
        if (!r.ok || !d?.call) throw new Error(d?.error || 'This call has ended');
        if (d.viewerId && !myIdRef.current) myIdRef.current = d.viewerId;

        if (d.call.provider === 'mirotalksfu') {
          if (!d.call.meetingUrl) throw new Error('Video meeting server did not return a join URL');
          // The initiator refreshing mid-ring (status still `initiated`) is
          // back to ringing out — the server's TTL finalizes it if unanswered.
          if (d.call.status === 'initiated') ringStartRef.current = saved.savedAt;
          setState(prev => ({
            ...prev,
            provider: 'mirotalksfu',
            meetingUrl: d.call?.meetingUrl || null,
            status: 'connecting',
          }));
          startMiroStatusPoll();
          return;
        }

        /* Native mesh engine — re-acquire media, resume signals from NOW. */
        const mediaOk = await acquireLocalStream(saved.callType);
        if (!mediaOk) {
          clearActiveCallSnapshot();
          setState(IDLE_STATE);
          return;
        }
        ringStartRef.current = d.call.status === 'initiated' ? saved.savedAt : 0;
        cursorRef.current = d.call.signalsCursor ?? 0;
        setState(prev => ({
          ...prev,
          status: 'connecting',
          micOn: mediaFlagsRef.current.micOn,
          camOn: mediaFlagsRef.current.camOn,
        }));
        rebuildTiles();
        startPolling();
      } catch {
        // The call ended while we were away — clean up quietly.
        clearActiveCallSnapshot();
        toast('You are no longer in that call');
        setState(IDLE_STATE);
      }
    })();
    // Mount-once restore; every dependency here is a stable useCallback.
  }, [acquireLocalStream, rebuildTiles, startMiroStatusPoll, startPolling]);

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

  /* ─── Unmount safety: release timers + ringtone ONLY. ───
     Issue 3 — deliberately NO hangup on unmount/refresh: leaving the page
     (or reloading it) must not end the meeting for this user or anyone else.
     Only the explicit End button (endCall → finalizeOnServer) signals the
     server. sessionStorage keeps the snapshot so the next mount rejoins. */
  useEffect(() => () => {
    stopCallTones();
    clearPoll();
    clearRingPoll();
    clearMiroStatusPoll();
    for (const [, peer] of peersRef.current.entries()) { try { peer.pc.close(); } catch { /* noop */ } }
    peersRef.current.clear();
    localStreamRef.current?.getTracks().forEach(t => t.stop());
    screenStreamRef.current?.getTracks().forEach(t => t.stop());
  }, [clearPoll, clearRingPoll, clearMiroStatusPoll]);

  /* ─── SFU iframe signal: the room UI finished loading → we're in the meeting.
     BUG FIX (SFU mode crash): the overlay's iframe onLoad used to call a
     setState closure that does not exist in the overlay's scope, crashing
     the React tree the moment the SFU room iframe loaded — i.e. on every
     MiroTalk SFU call. Exposed through the controller so the overlay can
     flip connecting → connected without touching private hook state. */
  const markIframeMeetingJoined = useCallback(() => {
    setState(prev => (prev.status === 'connecting'
      ? { ...prev, status: 'connected', connectedAt: Date.now() }
      : prev));
  }, []);

  return {
    state,
    startCall,
    joinMeeting,
    acceptCall,
    rejectCall,
    endCall,
    toggleMic,
    toggleCamera,
    toggleScreenShare,
    markIframeMeetingJoined,
    handleSocketIncoming,
    handleSocketAccepted,
    handleSocketRejected,
    handleSocketEnded,
    // Voice captions (CC) — resilient live subtitles via useLiveCaptions
    captionsEnabled: captions.captionsEnabled,
    captionsSupported: captions.captionsSupported,
    toggleCaptions: captions.toggleCaptions,
    caption: captions.caption,
    handleCaptionEvent: captions.handleCaptionEvent,
    captionLang: captions.captionLang,
    setCaptionLang: captions.setCaptionLang,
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

function Avatar({ name, avatar, size = 'md' }: { name: string; avatar: string | null; size?: 'md' | 'lg' | 'tile' }) {
  const cls = size === 'lg' ? 'h-24 w-24' : size === 'tile' ? 'h-16 w-16 sm:h-20 sm:w-20' : 'h-10 w-10';
  const src = avatar && (avatar.startsWith('http') || avatar.startsWith('/') || avatar.startsWith('data:')) ? avatar : null;
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element -- same-origin authorized photo endpoint
    return <img src={src} alt={name} className={`${cls} rounded-full object-cover shadow-2xl ring-4 ring-white/10`} />;
  }
  const initials = name.split(/\s+/).map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?';
  return (
    <div className={`${cls} flex items-center justify-center rounded-full bg-gradient-to-br from-[#6366F1] to-[#5B3FD4] shadow-2xl ring-4 ring-white/10`}>
      <span className={size === 'lg' ? 'text-2xl font-bold text-white' : 'text-sm font-bold text-white'}>{initials}</span>
    </div>
  );
}

/** One participant tile — video when available, avatar + audio meter otherwise.
 *
 * Variants:
 *   default  — equal-grid tile (object-cover)
 *   stage    — full-stage presentation tile (object-contain, name bar kept)
 *   compact  — camera-rail box (denser name plate)
 */
function MediaTile({ tile, mirrored, stage, compact }: { tile: MiroCallTile; mirrored?: boolean; stage?: boolean; compact?: boolean }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasVideo = Boolean(
    tile.stream &&
    (tile.screenOn || (tile.camOn && tile.stream.getVideoTracks().some(t => t.enabled && t.readyState === 'live'))),
  );

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== tile.stream) el.srcObject = tile.stream;
    void el.play().catch(() => { /* autoplay guard — resumes on gesture */ });
  }, [tile.stream, hasVideo]);

  return (
    <div className={`group relative flex h-full w-full items-center justify-center overflow-hidden ${stage ? 'bg-[#0B0F19]' : 'rounded-2xl bg-[#221D31] ring-1 ring-white/10'} ${compact ? 'rounded-[10px]' : ''}`}>
      {/* The element carries audio too — kept mounted (opacity-guarded) even for audio-only tiles. */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={tile.isSelf}
        className={`h-full w-full transition-opacity ${stage ? 'object-contain' : 'object-cover'} ${hasVideo ? 'opacity-100' : 'pointer-events-none absolute opacity-0'} ${mirrored && !tile.screenOn ? 'scale-x-[-1]' : ''}`}
        aria-label={`${tile.name} ${tile.screenOn ? 'screen share' : 'video'}`}
      />
      {!hasVideo && (
        <div className={`flex flex-col items-center ${compact ? 'gap-1 p-2' : 'gap-3 p-4'}`}>
          <Avatar name={tile.name} avatar={tile.avatar} size={compact ? 'md' : 'tile'} />
          {!compact && <span className="text-sm font-medium text-white/90">{tile.name}</span>}
        </div>
      )}
      {/* Name + status badges */}
      <div className={`absolute bottom-1.5 left-1.5 flex items-center gap-1.5 rounded-lg bg-black/55 px-2 py-1 backdrop-blur ${compact ? 'max-w-[95%]' : ''}`}>
        <span className={`truncate font-medium text-white ${compact ? 'max-w-[9.5rem] text-[10px]' : 'max-w-[10rem] text-xs'}`}>{tile.name}{tile.isSelf ? ' (You)' : ''}</span>
        {!tile.micOn && <TbMicrophoneOff className={`${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} text-red-400`} aria-label="muted" />}
        {tile.screenOn && <TbScreenShare className={`${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} text-emerald-400`} aria-label="sharing screen" />}
      </div>
      {(tile.connState === 'connecting' || tile.connState === 'new') && !tile.isSelf && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/40">
          <span className="h-6 w-6 animate-spin rounded-full border-2 border-white/20 border-t-white/70" aria-hidden="true" />
        </div>
      )}
      {tile.connState === 'failed' && !tile.isSelf && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/60">
          <span className="text-xs text-red-300">Reconnecting…</span>
        </div>
      )}
    </div>
  );
}

function ControlButton({
  onClick, active, danger, title, aria, children,
}: {
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  title: string;
  aria: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={aria}
      className={`flex h-12 w-12 items-center justify-center rounded-full shadow-lg transition-all hover:scale-105 sm:h-13 sm:w-13 ${
        danger
          ? 'bg-red-500 text-white hover:bg-red-600'
          : active
            ? 'bg-[#5B3FD4] text-white hover:bg-[#4C35B8]'
            : 'bg-white/10 text-white hover:bg-white/20'
      }`}
    >
      {children}
    </button>
  );
}

/** Caption language selector — compact dark dropdown beside the CC button.
 *  Switching restarts the recognizer live (useLiveCaptions → setLang). */
function CaptionLanguageSelect({
  value, onChange,
}: {
  value: CaptionLanguage;
  onChange: (lang: CaptionLanguage) => void;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as CaptionLanguage)}
      title="Caption language"
      aria-label="Caption language"
      className="h-12 cursor-pointer rounded-full border-0 bg-white/10 px-3 text-sm font-medium text-white shadow-lg outline-none transition-all hover:bg-white/20 focus:ring-2 focus:ring-[#5B3FD4]"
    >
      {CAPTION_LANGUAGES.map((l) => (
        <option key={l.value} value={l.value} className="bg-[#1C1826] text-white">
          {l.label}
        </option>
      ))}
    </select>
  );
}

/**
 * Full-screen call overlay — incoming ring, waiting room, and the live mesh
 * grid with mic / camera / screen-share / captions / hang-up controls.
 *
 * FEATURE — presentation stage mode: while ANY participant (local OR remote)
 * shares a screen, that tile becomes the full-stage view and every camera
 * tile collapses into a compact rail pinned to the LEFT corner — the remote
 * receiver sees the presenter's screen edge-to-edge exactly like the local
 * sharer does. The equal grid returns automatically when the share ends.
 */
export function MiroCallOverlay({ controller }: { controller: MiroCallController }) {
  const { state } = controller;
  // Issue 3 — "Add Teammates" slide-over on the ACTIVE call screen.
  const [showAddTeammates, setShowAddTeammates] = useState(false);

  /* MiroTalk SFU engine mode — the meeting UI lives inside the SFU's iframe.
   * (Derived here so the iframe watchdog effect below can depend on it.) */
  const miroMode = state.provider === 'mirotalksfu' && Boolean(state.meetingUrl);
  const isConnecting = state.status === 'connecting';

  /* SFU iframe watchdog — "If SFU connection fails, display a meaningful
   * error and retry option" (Meetings engine policy): when the SFU room page
   * has not finished loading within the window below, the video server is
   * unreachable (dead DNS, wrong MIROTALK_URL, TLS failure…). Instead of
   * spinning on "Connecting…" forever, show an error card with Retry / Leave.
   * Failure is keyed to the current attempt (<meetingUrl>#<attempt>) so a
   * retry (or a fresh meeting) cleanly re-arms the watchdog without reset
   * effects; a successful load flips the status to connected via
   * markIframeMeetingJoined() and clears the failure key. */
  const [iframeAttempt, setIframeAttempt] = useState(0);
  const [iframeFailedKey, setIframeFailedKey] = useState<string | null>(null);
  const iframeAttemptKey = `${state.meetingUrl}#${iframeAttempt}`;
  const iframeFailed = miroMode && isConnecting && iframeFailedKey === iframeAttemptKey;
  useEffect(() => {
    if (!miroMode || !isConnecting) return;
    const t = setTimeout(
      () => setIframeFailedKey(`${state.meetingUrl}#${iframeAttempt}`),
      SFU_IFRAME_TIMEOUT_MS,
    );
    return () => clearTimeout(t);
  }, [miroMode, isConnecting, iframeAttempt, state.meetingUrl]);

  const activeRemoteCount = useMemo(
    () => state.participants.filter(p => !p.isSelf).length,
    [state.participants],
  );

  /** The active presenter — local or REMOTE (any tile with a live screen). */
  const presenterTile = useMemo(
    () => state.participants.find(t => t.screenOn && t.stream) || null,
    [state.participants],
  );
  const railTiles = useMemo(
    () => state.participants.filter(t => t !== presenterTile),
    [state.participants, presenterTile],
  );

  if (state.status === 'idle') return null;

  const isIncoming = state.status === 'ringing' && !state.isInitiator;
  const isRingingOut = state.status === 'calling' && state.isInitiator;
  const meetingActive = state.status === 'connected';

  const statusLine = isIncoming
    ? `Incoming ${state.callType} call`
    : isRingingOut
      ? 'Ringing…'
      : isConnecting
        ? activeRemoteCount > 0
          ? 'Connecting…'
          : 'Waiting for others to join…'
        : meetingActive
          ? `${state.callType === 'video' ? 'Video' : 'Audio'} call · ${activeRemoteCount + 1} participant${activeRemoteCount > 0 ? 's' : ''}`
          : '';

  /* MiroTalk SFU mode — the meeting UI (tiles, mic/camera/share controls,
     chat, reactions) lives inside the SFU's own interface, rendered in a
     permission-granted iframe instead of the local mesh grid. */
  const showGrid = !miroMode && (isConnecting || meetingActive) && state.participants.length > 0;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-[#16131F]" role="dialog" aria-label={`${state.callType} call with ${state.peerName}`}>
      {/* Top chrome — who + status + duration + end */}
      <div className="z-30 flex items-center justify-between bg-[#1C1826] px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={state.peerName || state.participants[0]?.name || 'Call'} avatar={state.peerAvatar} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white sm:text-base">
              {state.peerName}
              {state.meetingCode ? <span className="ml-2 hidden rounded-md bg-white/10 px-2 py-0.5 text-xs font-normal text-white/70 sm:inline">#{state.meetingCode}</span> : null}
            </p>
            <p className="text-xs text-white/70">{statusLine}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {activeRemoteCount > 0 && (
            <span className="hidden items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1 text-xs text-white/80 sm:flex">
              <TbUsers className="h-3.5 w-3.5" />
              {activeRemoteCount + 1}
            </span>
          )}
          <DurationBadge connectedAt={state.connectedAt} />
          {/* CC toggle lives in the top chrome for SFU calls (the SFU's own
              toolbar owns the bottom of the screen there). */}
          {miroMode && (isConnecting || meetingActive) && controller.captionsSupported && (
            <>
              <button
                type="button"
                onClick={controller.toggleCaptions}
                title={controller.captionsEnabled ? 'Hide live subtitles' : 'Show live subtitles'}
                aria-label={controller.captionsEnabled ? 'Hide live subtitles' : 'Show live subtitles'}
                aria-pressed={controller.captionsEnabled}
                className={`flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold transition-all ${
                  controller.captionsEnabled
                    ? 'bg-[#5B3FD4] text-white shadow-lg hover:bg-[#4C35B8]'
                    : 'bg-white/10 text-white hover:bg-white/20'
                }`}
              >
                <TbSubtitles className="h-5 w-5" />
                <span className="hidden md:inline">CC</span>
              </button>
              {controller.captionsEnabled && (
                <CaptionLanguageSelect value={controller.captionLang} onChange={controller.setCaptionLang} />
              )}
            </>
          )}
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

      {/* MiroTalk SFU meeting area — the SFU's own full meeting UI
          (participant tiles, mic/camera/screen-share, chat, reactions)
          renders inside the permission-granted iframe. */}
      {miroMode && (isConnecting || meetingActive) && (
        <div className="relative flex-1 overflow-hidden">
          <iframe
            key={iframeAttempt}
            src={state.meetingUrl || ''}
            title={`MiroTalk meeting with ${state.peerName}`}
            className="h-full w-full"
            style={{ width: '100%', height: '100%', border: 0 }}
            allow="camera; microphone; display-capture; fullscreen; clipboard-read; clipboard-write; autoplay"
            onLoad={() => {
              // The SFU room UI finishing its load is our best "joined" signal.
              setIframeFailedKey(null);
              controller.markIframeMeetingJoined();
            }}
          />
          {isConnecting && !iframeFailed && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[#16131F]">
              <span className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-[#5B3FD4]" aria-hidden="true" />
              <p className="text-sm text-white/70">Connecting to the meeting server…</p>
            </div>
          )}
          {isConnecting && iframeFailed && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-[#16131F] px-6 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500/15">
                <TbAlertTriangle className="h-7 w-7 text-red-400" aria-hidden="true" />
              </span>
              <div>
                <p className="text-base font-semibold text-white">Couldn&apos;t reach the video meeting server</p>
                <p className="mt-1 max-w-md text-sm leading-relaxed text-white/70">
                  The MiroTalk SFU at this meeting&apos;s address did not respond in time. It may be
                  down, restarting, or the server URL may be misconfigured. Nothing was sent over a
                  peer-to-peer fallback — retry once it is back.
                </p>
              </div>
              <div className="mt-1 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setIframeAttempt(a => a + 1)}
                  className="flex items-center gap-2 rounded-xl bg-[#5B3FD4] px-5 py-2.5 text-sm font-semibold text-white shadow-lg transition-all hover:bg-[#4C35B8]"
                >
                  <TbRefresh className="h-4 w-4" aria-hidden="true" /> Retry
                </button>
                <button
                  type="button"
                  onClick={() => controller.endCall()}
                  className="flex items-center gap-2 rounded-xl bg-red-500 px-5 py-2.5 text-sm font-semibold text-white shadow-lg transition-all hover:bg-red-600"
                >
                  <TbPhoneOff className="h-4 w-4" aria-hidden="true" /> Leave
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Live call area — presentation stage OR equal participant grid.

          FEATURE (Issue 1): while ANY participant (local or REMOTE) shares a
          screen, the shared display fills the entire stage (object-fit:
          contain — nothing cropped) and every camera tile docks into a
          compact rail pinned to the LEFT corner overlaying the share. The
          equal grid returns automatically when the share track ends. */}
      {showGrid && presenterTile ? (
        <div className="presentation-stage relative flex min-h-0 flex-1" role="region" aria-label="Presentation mode">
          {/* STAGE — the shared screen, edge to edge */}
          <div className="absolute inset-0 bg-[#0B0F19]">
            <div className="h-full w-full">
              <MediaTile key={presenterTile.userId} tile={presenterTile} stage />
            </div>
          </div>
          {/* PiP CAMERA RAIL — left-corner vertical stack, scrollable */}
          {railTiles.length > 0 && (
            <div
              className="pointer-events-auto absolute left-4 top-4 z-10 flex max-h-[75vh] flex-col gap-2.5 overflow-y-auto"
              aria-label="Participant camera rail"
            >
              {railTiles.map(tile => (
                <div
                  key={tile.userId}
                  className="h-[110px] w-[180px] shrink-0 overflow-hidden rounded-[10px] shadow-[0_4px_16px_rgba(0,0,0,0.5)] ring-1 ring-white/10"
                >
                  <MediaTile tile={tile} mirrored={tile.isSelf} compact />
                </div>
              ))}
            </div>
          )}
        </div>
      ) : showGrid ? (
        <div className="flex-1 overflow-y-auto p-3 sm:p-5">
          <div className={`mx-auto grid h-full max-w-6xl gap-3 sm:gap-4 ${
            state.participants.length === 1
              ? 'grid-cols-1'
              : 'auto-rows-fr grid-cols-1 sm:grid-cols-2'
          }`} style={{ minHeight: '100%' }}>
            {state.participants.map(tile => (
              <MediaTile key={tile.userId} tile={tile} mirrored={tile.isSelf} />
            ))}
            {isConnecting && activeRemoteCount === 0 && (
              <div className="flex flex-col items-center justify-center gap-4 rounded-2xl bg-[#221D31] ring-1 ring-white/10">
                <span className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-[#5B3FD4]" aria-hidden="true" />
                <p className="text-sm text-white/70">
                  Waiting for {state.peerName || 'participants'} to join…
                </p>
                <p className="text-xs text-white/40">They will hear the incoming call ring</p>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* Live voice captions — high-contrast, readable subtitle pill pinned
          above the controls (spec: bottom 85px, z-index 9999, dark translucent
          background, crisp white text, max 2 lines). Rendered for BOTH engines
          (mesh grid or SFU iframe); shows `Speaker Name: <text>` updating live
          word-by-word and auto-clears 4s after the speaker's final fragment. */}
      {meetingActive && controller.caption && controller.caption.text && (
        <div
          className="pointer-events-none fixed bottom-[85px] left-1/2 z-[9999] max-w-[min(88vw,720px)] -translate-x-1/2 rounded-xl bg-[rgba(10,15,28,0.88)] px-[20px] py-2.5 text-center text-[16px] font-medium leading-snug tracking-[0.01em] text-white shadow-[0_8px_32px_rgba(0,0,0,0.45)] backdrop-blur-md"
          role="status"
          aria-live="polite"
        >
          <span className="line-clamp-2">
            <strong className="font-bold text-white">{controller.caption.senderName}:</strong>{' '}
            <span className={controller.caption.isFinal ? 'text-white' : 'text-white/85 italic'}>{controller.caption.text}</span>
          </span>
        </div>
      )}

      {/* Issue 3 — "Add Teammates" floating action button: pinned to the
          top-right of the ACTIVE call screen (16px below the chrome, 20px
          from the right, z-index 40) so it stays visible ABOVE the MiroTalk
          iframe and the mesh grid alike. */}
      {(isConnecting || meetingActive) && state.callId && (
        <button
          type="button"
          onClick={() => setShowAddTeammates(true)}
          className="absolute right-[20px] top-[76px] z-40 flex h-11 items-center gap-2 rounded-full bg-[#5B3FD4] px-4 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(91,63,212,0.45)] ring-1 ring-white/20 transition-all hover:scale-[1.03] hover:bg-[#4C35B8]"
          title="Add teammates to this call"
          aria-label="Add teammates to this call"
        >
          <TbUserPlus className="h-5 w-5" />
          <span className="hidden sm:inline">Add Teammates</span>
        </button>
      )}

      {/* Issue 3 — slide-over employee inviter: searchable list with live
          presence dots; "Ring / Add" dispatches the backend call dispatcher
          with the CURRENT active roomId/callType (in-app modal + Windows Web
          Push carrying the invitee's own zero-login callToken). Keyed by the
          call id so every call opens a fresh drawer. */}
      {state.callId && (
        <AddTeammatesDrawer
          key={state.callId}
          open={showAddTeammates}
          onClose={() => setShowAddTeammates(false)}
          callId={state.callId}
          callType={state.callType}
          participantIds={state.participants.map(p => p.userId)}
        />
      )}

      {/* Incoming call center card */}
      {isIncoming && (
        <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
          <div className="relative">
            <span className="absolute inset-0 animate-ping rounded-full bg-[#5B3FD4]/40" aria-hidden="true" />
            <Avatar name={state.peerName} avatar={state.peerAvatar} size="lg" />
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
          <Avatar name={state.peerName} avatar={state.peerAvatar} size="lg" />
          <div>
            <p className="text-2xl font-bold text-white">{state.peerName}</p>
            <p className="mt-1 flex items-center justify-center gap-2 text-sm text-white/70">
              <TbPhoneCalling className="h-4 w-4 animate-pulse" />
              Calling…
            </p>
          </div>
        </div>
      )}

      {/* Controls — mic / camera / screen / CC / end (visible from connecting onward) */}
      {(isConnecting || meetingActive) && (
        <div className="z-30 flex items-center justify-center gap-3 bg-[#1C1826] px-4 py-4 sm:gap-4">
          <ControlButton
            onClick={() => controller.toggleMic()}
            active={state.micOn}
            title={state.micOn ? 'Mute microphone' : 'Unmute microphone'}
            aria={state.micOn ? 'Mute microphone' : 'Unmute microphone'}
          >
            {state.micOn ? <TbMicrophone className="h-5 w-5" /> : <TbMicrophoneOff className="h-5 w-5 text-red-400" />}
          </ControlButton>
          <ControlButton
            onClick={() => void controller.toggleCamera()}
            active={state.camOn}
            title={state.camOn ? 'Turn camera off' : 'Turn camera on'}
            aria={state.camOn ? 'Turn camera off' : 'Turn camera on'}
          >
            {state.camOn ? <TbVideo className="h-5 w-5" /> : <TbVideoOff className="h-5 w-5 text-red-400" />}
          </ControlButton>
          <ControlButton
            onClick={() => void controller.toggleScreenShare()}
            active={state.screenOn}
            title={state.screenOn ? 'Stop screen sharing' : 'Share your screen'}
            aria={state.screenOn ? 'Stop screen sharing' : 'Share your screen'}
          >
            <TbScreenShare className={`h-5 w-5 ${state.screenOn ? 'text-emerald-300' : ''}`} />
          </ControlButton>
          {controller.captionsSupported && (
            <ControlButton
              onClick={controller.toggleCaptions}
              active={controller.captionsEnabled}
              title={controller.captionsEnabled ? 'Hide live subtitles' : 'Show live subtitles'}
              aria={controller.captionsEnabled ? 'Hide live subtitles' : 'Show live subtitles'}
            >
              <TbSubtitles className={`h-5 w-5 ${controller.captionsEnabled ? 'text-white' : 'text-white/70'}`} />
            </ControlButton>
          )}
          {controller.captionsSupported && controller.captionsEnabled && (
            <CaptionLanguageSelect value={controller.captionLang} onChange={controller.setCaptionLang} />
          )}
          <ControlButton
            onClick={() => controller.endCall()}
            danger
            title="End call"
            aria="End call"
          >
            <TbPhoneOff className="h-5 w-5" />
          </ControlButton>
        </div>
      )}
    </div>
  );
}
