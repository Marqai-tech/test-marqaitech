'use client';

/**
 * /meetings/room/[roomName] — Teams-style deep link into a LIVE call.
 *
 * Opened from:
 *   - the Web Push "Accept Call" action with the recipient's OWN 3-minute
 *     callToken  → /meetings/room/<room>?callToken=…&callType=…
 *     (zero-login fast path — Issue 1)
 *   - the Web Push "Accept Call" action (classic) → ?autoJoin=true
 *   - the Web Push "Decline" action      → /meetings/room/<room>?decline=1
 *   - in-app links / rejoin flows.
 *
 * Behavior on mount:
 *   callToken  → POST /api/meetings/fast-join { callToken }: verifies the
 *                signed 3-minute token, joins the LIVE MiroTalk meeting and
 *                restores the HRMS session — NO login redirect, and the
 *                iframe mounts directly with zero blocking overlay.
 *   decline=1  → POST /api/collaboration/chat/calls/[id]/reject, show a
 *                confirmation and try to close the launcher tab.
 *   otherwise  → resolve the call from the room name (`group-call-<callId>` /
 *                `call-<callId>`) or the ?callId= param, then silently
 *                re-enter the meeting:
 *                  1. POST /calls/[id]/rejoin  (initiator mid-ring, or an
 *                     already-joined participant — the refresh path)
 *                  2. POST /calls/[id]/accept  (callee answering, or joining
 *                     an answered group call)
 *                and mount the authenticated MiroTalk iframe full-height.
 * The system push notification for this call is dismissed automatically.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { TbPhoneOff, TbPhoneIncoming, TbUserPlus } from 'react-icons/tb';
import { getAuthHeaders, getToken, setToken } from '@/lib/token-storage';
import { useAuthStore } from '@/store/authStore';
import { AddTeammatesDrawer } from '@/components/collaboration/AddTeammatesDrawer';

type Phase = 'idle' | 'connecting' | 'declined' | 'in-meeting' | 'ended' | 'error' | 'open-chat';

function callIdFromRoom(roomName: string | undefined): string | null {
  if (!roomName) return null;
  const m = roomName.match(/^(?:group-call|call)-([A-Za-z0-9_-]{10,})$/);
  return m ? m[1] : null;
}

interface CallResponse {
  call?: { id: string; status: string; callType: 'audio' | 'video'; meetingUrl: string };
  error?: string;
}

interface FastJoinResponse {
  call?: {
    id: string;
    status: string;
    callType: 'audio' | 'video';
    provider: string;
    roomId: string | null;
    roomName: string;
    meetingUrl: string | null;
  };
  authToken?: string | null;
  employee?: { id: string; name: string };
  error?: string;
}

export default function MeetingRoomPage() {
  const router = useRouter();
  const params = useParams<{ roomName: string }>();
  const search = useSearchParams();
  const roomName = params?.roomName ? decodeURIComponent(params.roomName) : '';
  const callIdParam = search?.get('callId') || '';
  const autoJoin = search?.get('autoJoin') === 'true';
  const isDecline = search?.get('decline') === '1';
  // Zero-login fast path (Issue 1): the push notification embeds the
  // recipient's OWN 3-minute callToken. When present, the page NEVER
  // redirects to /login — it fast-joins the live meeting directly.
  const callTokenParam = search?.get('callToken') || '';
  const callTypeParam = search?.get('callType') === 'audio' ? 'audio' as const : search?.get('callType') === 'video' ? 'video' as const : null;

  const callId = callIdParam || callIdFromRoom(roomName) || '';

  const [phase, setPhase] = useState<Phase>(isDecline ? 'declined' : (autoJoin || callTokenParam) ? 'connecting' : 'idle');
  const [error, setError] = useState('');
  const [meetingUrl, setMeetingUrl] = useState<string | null>(null);
  const [callType, setCallType] = useState<'audio' | 'video'>(callTypeParam || 'video');
  const resolvedCallId = useRef<string>(callId);
  // Render-safe mirror of resolvedCallId — refs must not be read in JSX.
  const [activeCallId, setActiveCallId] = useState<string>(callId);
  const enteredRef = useRef(false);
  // Issue 3 — "Add Teammates" slide-over on the active call screen.
  const [showAddTeammates, setShowAddTeammates] = useState(false);

  /** Dismiss the OS notification(s) for this call — we are handling it now. */
  const dismissNotifications = useCallback(async () => {
    try {
      if (!('serviceWorker' in navigator)) return;
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) return;
      const list = await reg.getNotifications({ tag: 'incoming-call' });
      for (const n of list) {
        if (!n.data?.callId || n.data.callId === resolvedCallId.current) n.close();
      }
    } catch { /* non-fatal */ }
  }, []);

  /** Reject the call (Decline action landing). */
  const declineCall = useCallback(async () => {
    if (!callId) return;
    try {
      await fetch(`/api/collaboration/chat/calls/${callId}/reject`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
      });
    } catch { /* the caller will see a missed/declined state server-side */ }
    void dismissNotifications();
    setPhase('declined');
    // Close the launcher tab if we opened it from the notification.
    setTimeout(() => {
      try { window.close(); } catch { /* not closable — the buttons stay */ }
    }, 1200);
  }, [callId, dismissNotifications]);

  /** Enter the meeting: rejoin (refresh/initiator) → accept (callee). */
  const enterCall = useCallback(async () => {
    if (!callId) {
      setError('This call link is not valid anymore.');
      setPhase('error');
      return;
    }
    setPhase('connecting');
    setError('');
    try {
      const attempts: Array<'rejoin' | 'accept'> = ['rejoin', 'accept'];
      let lastError = 'This call has ended';
      for (const action of attempts) {
        const r = await fetch(`/api/collaboration/chat/calls/${callId}/${action}`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({}),
        });
        const d = (await r.json().catch(() => ({}))) as CallResponse;
        if (r.ok && d.call?.meetingUrl) {
          resolvedCallId.current = callId;
          setActiveCallId(callId);
          setCallType(d.call.callType === 'video' ? 'video' : 'audio');
          setMeetingUrl(d.call.meetingUrl);
          setPhase('in-meeting');
          void dismissNotifications();
          return;
        }
        // Native WebRTC calls (no SFU configured) run inside the chat — the
        // mesh roster keys off CallLog membership, there is no separate room
        // URL. The accept DID work (status flipped); guide the user back.
        if (r.ok && d.call) {
          resolvedCallId.current = callId;
          setActiveCallId(callId);
          void dismissNotifications();
          setPhase('open-chat');
          return;
        }
        lastError = d.error || lastError;
        // 401 → session expired; no point trying the second endpoint.
        if (r.status === 401) break;
      }
      void dismissNotifications();
      setError(lastError);
      setPhase('error');
    } catch {
      setError('Could not reach the call service. Check your connection and try again.');
      setPhase('error');
    }
  }, [callId, dismissNotifications]);

  /**
   * ZERO-LOGIN FAST PATH (Issue 1) — join straight from the Windows
   * notification. The 3-minute callToken is the only credential needed:
   * fast-join verifies it, joins the live meeting and returns a freshly
   * minted HRMS session token which we install per-tab (so the user stays
   * logged in). The iframe mounts the moment the join URL arrives — no
   * login redirect, and no blocking overlay once it loads.
   */
  const fastJoinWithToken = useCallback(async (token: string) => {
    setPhase('connecting');
    setError('');
    try {
      const r = await fetch('/api/meetings/fast-join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callToken: token }),
      });
      const d = (await r.json().catch(() => ({}))) as FastJoinResponse;
      if (!r.ok || !d.call) {
        // Token expired / call ended — degrade to the classic flows: an
        // existing session re-enters through rejoin/accept; otherwise the
        // login park (the URL stays parked for after sign-in).
        if (getToken()) { void enterCall(); return; }
        try {
          localStorage.setItem('tb3x_auth_redirect', window.location.pathname + window.location.search);
        } catch { /* ignore */ }
        setError(d.error || 'This call link has expired.');
        setPhase('error');
        setTimeout(() => { try { router.replace('/login'); } catch { /* ignore */ } }, 2500);
        return;
      }
      // Restore the HRMS session FIRST so every subsequent call (end call,
      // Add Teammates drawer, chat, …) is authenticated in this tab.
      if (d.authToken) {
        setToken(d.authToken);
        void useAuthStore.getState().fetchUser();
      }
      resolvedCallId.current = d.call.id;
      setActiveCallId(d.call.id);
      setCallType(d.call.callType === 'video' ? 'video' : 'audio');
      if (d.call.meetingUrl) {
        setMeetingUrl(d.call.meetingUrl);
        setPhase('in-meeting');
      } else {
        // Native mesh call (no SFU) — accepted server-side; the mesh lives
        // inside the chat. Guide the user there (existing open-chat phase).
        setPhase('open-chat');
      }
      void dismissNotifications();
    } catch {
      if (getToken()) { void enterCall(); return; }
      setError('Could not reach the call service. Check your connection and try again.');
      setPhase('error');
    }
  }, [dismissNotifications, enterCall, router]);

  /* Mount flow: decline → reject; autoJoin → enter immediately; otherwise
     wait for the Join button. The SW can also NAVIGATE this window when the
     user clicks a fresh notification while this tab is already open.
     (Deferred via setTimeout — the flows setState, which must not run
     synchronously inside the effect body.) */
  useEffect(() => {
    if (enteredRef.current) return;
    enteredRef.current = true;
    const t = setTimeout(() => {
      // ISSUE 1 — callToken present: bypass the login guard entirely and
      // fast-join the live meeting (session is restored server-side).
      if (callTokenParam) {
        void fastJoinWithToken(callTokenParam);
        return;
      }
      // Fresh tab from the push "Accept" action: the per-tab token is not set
      // yet. Park the intended URL (localStorage survives the tab hop) and
      // bounce to login — after sign-in the login page honors the parked
      // deep-link instead of the role home.
      if (!getToken()) {
        try {
          localStorage.setItem('tb3x_auth_redirect', window.location.pathname + window.location.search);
        } catch { /* ignore */ }
        router.replace('/login');
        return;
      }
      if (isDecline) void declineCall();
      else if (autoJoin) void enterCall();
    }, 0);
    return () => clearTimeout(t);
  }, [isDecline, autoJoin, callTokenParam, declineCall, enterCall, fastJoinWithToken, router]);

  /* SW-driven navigation (notification clicked while this window is open). */
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string; callId?: string };
      if (data?.type === 'navigate-to-call' && data.url) {
        resolvedCallId.current = data.callId || resolvedCallId.current;
        router.replace(data.url);
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [router]);

  /** EXPLICIT end (red button) — the only path that signals the server. */
  const endCall = useCallback(async () => {
    const id = resolvedCallId.current;
    setPhase('ended');
    if (id) {
      await fetch(`/api/collaboration/chat/calls/${id}/end`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
        keepalive: true,
      }).catch(() => null);
    }
  }, []);

  const statusLine =
    phase === 'idle' ? 'Ready to join'
      : phase === 'connecting' ? 'Joining the meeting…'
        : phase === 'error' ? 'Call unavailable'
          : phase === 'declined' ? 'Call declined'
            : phase === 'ended' ? 'You left the call'
              : phase === 'open-chat' ? 'Call accepted'
                : `${callType === 'video' ? 'Video' : 'Audio'} call — ${roomName}`;

  return (
    <div className="flex h-[calc(100vh-64px)] min-h-0 w-full flex-col bg-[#16131F]">
      {/* Top chrome */}
      <div className="z-30 flex items-center justify-between gap-3 border-b border-white/10 bg-[#1C1826] px-4 py-2.5 sm:px-6">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white sm:text-base">
            {roomName.startsWith('group-call-') ? 'Group call' : 'Call'}
          </p>
          <p className="truncate text-xs text-white/70">{statusLine}</p>
        </div>
        {phase === 'in-meeting' && (
          <button
            type="button"
            onClick={() => void endCall()}
            className="flex h-10 shrink-0 items-center gap-2 rounded-xl bg-red-500 px-4 text-sm font-semibold text-white shadow-lg transition-all hover:bg-red-600"
            title="End call"
            aria-label="End call"
          >
            <TbPhoneOff className="h-5 w-5" />
            <span className="hidden sm:inline">Leave</span>
          </button>
        )}
      </div>

      {/* Body */}
      <div className="relative min-h-0 flex-1">
        {phase === 'in-meeting' && meetingUrl && (
          <>
            <iframe
              src={meetingUrl}
              title="MiroTalk SFU meeting"
              className="h-full w-full"
              style={{ width: '100%', height: '100%', border: 0 }}
              allow="camera; microphone; display-capture; fullscreen; clipboard-read; clipboard-write; autoplay"
            />
            {/* Issue 3 — "Add Teammates" floating action button: pinned to
                the top-right of the ACTIVE call screen (top 16px / right
                20px, above the MiroTalk iframe) so participants can ring
                more colleagues into this live meeting with one click. */}
            <button
              type="button"
              onClick={() => setShowAddTeammates(true)}
              className="absolute right-[20px] top-[16px] z-40 flex h-11 items-center gap-2 rounded-full bg-[#5B3FD4] px-4 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(91,63,212,0.45)] ring-1 ring-white/20 transition-all hover:scale-[1.03] hover:bg-[#4C35B8]"
              title="Add teammates to this call"
              aria-label="Add teammates to this call"
            >
              <TbUserPlus className="h-5 w-5" />
              <span className="hidden sm:inline">Add Teammates</span>
            </button>
          </>
        )}

        {phase === 'connecting' && (
          <div className="flex h-full flex-col items-center justify-center gap-4">
            <span className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-[#5B3FD4]" aria-hidden="true" />
            <p className="text-sm text-white/70">Re-entering the meeting…</p>
          </div>
        )}

        {phase === 'declined' && (
          <div className="flex h-full flex-col items-center justify-center gap-5 px-6 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-500/15">
              <TbPhoneOff className="h-8 w-8 text-red-400" aria-hidden="true" />
            </div>
            <p className="text-lg font-semibold text-white">Call declined</p>
            <p className="max-w-sm text-sm text-white/60">You can close this window, or go back to your conversations.</p>
            <button
              type="button"
              onClick={() => router.push('/collaboration/chat')}
              className="rounded-xl bg-white/10 px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-white/20"
            >
              Back to chat
            </button>
          </div>
        )}

        {phase === 'ended' && (
          <div className="flex h-full flex-col items-center justify-center gap-5 px-6 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-white/10">
              <TbPhoneOff className="h-8 w-8 text-white/70" aria-hidden="true" />
            </div>
            <p className="text-lg font-semibold text-white">You left the call</p>
            <button
              type="button"
              onClick={() => router.push('/collaboration/chat')}
              className="rounded-xl bg-[#5B3FD4] px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[#4C35B8]"
            >
              Back to chat
            </button>
          </div>
        )}

        {phase === 'open-chat' && (
          <div className="flex h-full flex-col items-center justify-center gap-5 px-6 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-green-500/15">
              <TbPhoneIncoming className="h-8 w-8 text-green-400" aria-hidden="true" />
            </div>
            <p className="text-lg font-semibold text-white">You joined the call</p>
            <p className="max-w-sm text-sm text-white/60">
              This call runs peer-to-peer inside the HRMS chat. Open the
              conversation to see the participants and media controls.
            </p>
            <button
              type="button"
              onClick={() => router.push('/collaboration/chat')}
              className="rounded-xl bg-[#5B3FD4] px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[#4C35B8]"
            >
              Open the call in chat
            </button>
          </div>
        )}

        {phase === 'error' && (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500/15">
              <TbPhoneIncoming className="h-7 w-7 text-red-400" aria-hidden="true" />
            </div>
            <p className="max-w-sm text-sm text-white/80">{error || 'This call is no longer available.'}</p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => { enteredRef.current = false; void enterCall(); }}
                className="rounded-xl bg-[#5B3FD4] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#4C35B8]"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={() => router.push('/collaboration/chat')}
                className="rounded-xl bg-white/10 px-5 py-2.5 text-sm font-semibold text-white hover:bg-white/20"
              >
                Back to chat
              </button>
            </div>
          </div>
        )}

        {/* Manual lobby (link without autoJoin) — one tap to join */}
        {phase === 'idle' && (
          <div className="flex h-full flex-col items-center justify-center gap-6 px-6 text-center">
            <div className="relative">
              <span className="absolute inset-0 animate-ping rounded-full bg-[#5B3FD4]/40" aria-hidden="true" />
              <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[#6366F1] to-[#5B3FD4] shadow-2xl">
                <TbPhoneIncoming className="h-9 w-9 text-white" aria-hidden="true" />
              </div>
            </div>
            <div>
              <p className="text-lg font-bold text-white">You have been invited to a call</p>
              <p className="mt-1 text-sm text-white/60">Camera and microphone are requested inside the meeting room.</p>
            </div>
            <button
              type="button"
              onClick={() => void enterCall()}
              className="rounded-xl bg-[#5B3FD4] px-6 py-3 text-sm font-semibold text-white shadow-lg transition-all hover:scale-[1.02] hover:bg-[#4C35B8]"
            >
              Join call
            </button>
          </div>
        )}
      </div>

      {/* Issue 3 — slide-over employee inviter for this LIVE call. Keyed by
          the active call id so every new call starts a fresh drawer. */}
      {phase === 'in-meeting' && activeCallId && (
        <AddTeammatesDrawer
          key={activeCallId}
          open={showAddTeammates}
          onClose={() => setShowAddTeammates(false)}
          callId={activeCallId}
          callType={callType}
        />
      )}
    </div>
  );
}
