'use client';

/**
 * /meetings/join/[code] — in-app join screen for SCHEDULED meetings.
 *
 * Meeting.meetingLink for online/hybrid meetings stores THIS page's relative
 * URL (/meetings/join/mtgm-<meetingId>). It sits OUTSIDE the (admin) route
 * group — invited employees (self-service roles) can open it directly from
 * their invitation email or My Meetings; roleAccess allows /meetings/join/*
 * for them. The page is a thin pre-join card:
 *
 *   1. POST /api/meetings/join { room }  — the SAME route the lobby and
 *      onboarding meetings use; the backend resolves the meeting, checks
 *      cancelled/completed/in-person, authorizes organizer/participant/
 *      meetings-admin and lazily provisions (or reopens) the engine room.
 *      Scheduled meetings run EXCLUSIVELY on the MiroTalk SFU: when the SFU
 *      is not configured for the deployment (MIROTALK_URL missing) the API
 *      answers 503 MEETINGS_SFU_NOT_CONFIGURED and this page shows a clear
 *      admin-facing explanation with a Retry — it never silently falls back
 *      to a peer-to-peer mesh.
 *   2. miro.joinMeeting(…)               — the SAME engine the chat and the
 *      lobby use; for these meetings the SFU join URL is minted per
 *      participant by the accept route (decided server-side, invisible here).
 *   3. MiroCallOverlay                    — the full in-meeting screen
 *      (participant tiles, mic/camera/screen-share, captions, Add Teammates).
 *
 * Refresh-safe: the engine persists an active-call snapshot in sessionStorage
 * and its mount effect re-enters the same room via /rejoin automatically.
 */

import { useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { TbArrowLeft, TbCopy, TbVideo, TbAlertCircle, TbServerOff, TbRefresh } from 'react-icons/tb';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { useMiroCall, MiroCallOverlay } from '@/components/collaboration/MiroCall';

const ROOM_CODE_RE = /^[A-Za-z0-9_-]{3,64}$/;

interface JoinResponse {
  room?: string;
  callId?: string;
  callType?: 'audio' | 'video';
  presenter?: boolean;
  title?: string | null;
  error?: string;
  /** Stable machine-readable error code (e.g. MEETINGS_SFU_NOT_CONFIGURED). */
  code?: string;
}

export default function ScheduledMeetingJoinPage() {
  const params = useParams<{ code: string }>();
  const router = useRouter();
  const code = params?.code ? decodeURIComponent(params.code) : '';

  const user = useAuthStore(s => s.user);
  const myDisplayName =
    user?.name || (user?.employee ? `${user.employee.firstName} ${user.employee.lastName}`.trim() : '') || 'Me';

  const miro = useMiroCall({
    displayName: myDisplayName,
    myEmployeeId: user?.employee?.id || user?.id || '',
  });

  const [joining, setJoining] = useState(false);
  const [error, setError] = useState('');
  /* SFU-not-configured state — rendered as its own actionable banner. */
  const [sfuMissing, setSfuMissing] = useState(false);

  const validCode = useMemo(() => ROOM_CODE_RE.test(code), [code]);
  const inRoom = miro.state.status !== 'idle';

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success('Room code copied');
    } catch {
      toast.error('Could not copy the code');
    }
  };

  const join = async () => {
    setJoining(true);
    setError('');
    setSfuMissing(false);
    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
      const r = await fetch('/api/meetings/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ room: code }),
      });
      const d = (await r.json().catch(() => ({}))) as JoinResponse;
      if (!r.ok) {
        if (r.status === 503 && d.code === 'MEETINGS_SFU_NOT_CONFIGURED') setSfuMissing(true);
        throw new Error(d.error || 'Failed to join the meeting');
      }
      await miro.joinMeeting({
        callId: String(d.callId),
        callType: d.callType === 'audio' ? 'audio' : 'video',
        title: d.title || 'Scheduled meeting',
        meetingCode: d.room || code,
        isInitiator: Boolean(d.presenter),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to join the meeting';
      setError(message);
      toast.error(message);
    } finally {
      setJoining(false);
    }
  };

  /* The engine restored / still holds the live meeting (refresh or rejoin). */
  if (inRoom) {
    return <MiroCallOverlay controller={miro} />;
  }

  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-6 bg-[#F7F8FC] p-4 sm:p-6 lg:p-8">
      <div className="w-full max-w-md rounded-2xl border border-[#EEEFF4] bg-white p-6 shadow-sm sm:p-8">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#5B3FD4]/10">
          <TbVideo className="h-6 w-6 text-[#5B3FD4]" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-lg font-bold text-[#1B1D21]">Join the meeting</h1>
        <p className="mt-1 text-sm text-[#6E7079]">
          You are about to enter this meeting&apos;s video room — the same secure
          engine used by 3Boxes chat calls.
        </p>

        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-[#EEEFF4] bg-[#F7F8FC] px-4 py-3">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6E7079]">Room code</div>
            <div className="truncate font-mono text-sm font-semibold text-[#1B1D21]">{validCode ? code : '—'}</div>
          </div>
          <button
            type="button"
            onClick={() => void copyCode()}
            disabled={!validCode}
            className="flex items-center gap-1.5 rounded-lg border border-[#EEEFF4] bg-white px-3 py-1.5 text-xs font-semibold text-[#1B1D21] transition-colors hover:bg-[#F7F8FC] disabled:opacity-50"
          >
            <TbCopy className="h-3.5 w-3.5" aria-hidden="true" /> Copy
          </button>
        </div>

        {sfuMissing && (
          <div className="mt-4 rounded-xl border border-[#F0DFC0] bg-[#FDF8EE] px-3.5 py-3" role="alert">
            <div className="flex items-start gap-2.5">
              <TbServerOff className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#92400E]">Video server not configured</p>
                <p className="mt-1 text-xs leading-relaxed text-[#92400E]">
                  Meetings run on the MiroTalk SFU video server, and this deployment has no SFU configured
                  (<span className="font-mono">MIROTALK_URL</span> is not set on the server). Meeting rooms are
                  opened only after the SFU is connected — nothing is wrong with this meeting or your invite.
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-[#92400E]/80">
                  Administrator action: set <span className="font-mono">MIROTALK_URL</span> and
                  {' '}<span className="font-mono">MIROTALK_API_KEY</span> in the server environment (Vercel →
                  Settings → Environment Variables) and redeploy. Chat calling keeps working in the meantime.
                </p>
                <button
                  type="button"
                  disabled={joining}
                  onClick={() => void join()}
                  className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-[#E7D5B0] bg-white px-3 py-1.5 text-xs font-semibold text-[#92400E] transition-colors hover:bg-[#FBF3E2] disabled:opacity-60"
                >
                  <TbRefresh className="h-3.5 w-3.5" aria-hidden="true" /> Retry
                </button>
              </div>
            </div>
          </div>
        )}

        {error && !sfuMissing && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-[#F3C7C7] bg-[#FDF2F2] px-3 py-2.5 text-sm text-[#B91C1C]">
            <TbAlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            disabled={!validCode || joining}
            onClick={() => void join()}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#5B3FD4] px-5 py-3 text-sm font-semibold text-white shadow-sm transition-all hover:scale-[1.01] hover:bg-[#4C35B8] disabled:opacity-60"
          >
            {joining ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" /> : <TbVideo className="h-4 w-4" aria-hidden="true" />}
            {joining ? 'Joining…' : 'Join Meeting'}
          </button>
          <button
            type="button"
            onClick={() => router.back()}
            className="flex items-center justify-center gap-2 rounded-xl border border-[#EEEFF4] bg-white px-5 py-3 text-sm font-semibold text-[#1B1D21] transition-colors hover:bg-[#F7F8FC]"
          >
            <TbArrowLeft className="h-4 w-4" aria-hidden="true" /> Back
          </button>
        </div>

        <p className="mt-4 text-center text-xs text-[#98A0B3]">
          Camera and microphone access is requested when you join.
        </p>
      </div>
    </div>
  );
}
