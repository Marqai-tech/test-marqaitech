'use client';

/**
 * /meetings — MiroTalk SFU meeting room inside the HRMS layout.
 *
 * Lobby: start an instant meeting (server-generated room) or join an
 * existing room by code. "Join Meeting" calls POST /api/meetings/join,
 * which authenticates the user, resolves name/email/avatar/role, decides
 * presenter (host or HR/Admin), mints the participant join URL server-side
 * and returns it — the URL is then rendered in a full-height iframe.
 *
 * The existing HRMS Meetings records (Onboarding2Meeting UI/routes/table)
 * remain untouched; their meetings can embed this component via
 * <MiroTalkRoom meetingId={...} />.
 */

import { useState } from 'react';
import MiroTalkRoom from '@/components/meetings/MiroTalkRoom';

const ROOM_CODE_RE = /^[A-Za-z0-9_-]{3,64}$/;

export default function MeetingsPage() {
  const [activeRoom, setActiveRoom] = useState<string | null>(null);

  if (activeRoom) {
    return (
      <div className="h-[calc(100vh-64px)] min-h-0 w-full p-0 sm:p-0">
        <MiroTalkRoom
          key={activeRoom}
          room={activeRoom}
          autoJoin
          title="Video meeting"
          onLeave={() => setActiveRoom(null)}
          className="h-full"
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col gap-6 bg-[#F7F8FC] p-4 sm:p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-bold text-[#1B1D21] sm:text-2xl">Meetings</h1>
        <p className="text-sm text-[#6E7079]">
          Secure video meetings on the self-hosted MiroTalk SFU — media never
          leaves your own server.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Instant meeting */}
        <div className="flex flex-col gap-4 rounded-2xl border border-[#EEEFF4] bg-white p-6 shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#5B3FD4]/10">
            <svg viewBox="0 0 24 24" fill="none" className="h-6 w-6 text-[#5B3FD4]" aria-hidden="true">
              <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#1B1D21]">Instant meeting</h2>
            <p className="mt-1 text-sm text-[#6E7079]">
              Start a private meeting room immediately. You are the host; share
              the room code with colleagues to invite them.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveRoom(`instant-${Date.now().toString(36)}`)}
            className="mt-auto w-full rounded-xl bg-[#5B3FD4] px-5 py-3 text-sm font-semibold text-white shadow-sm transition-all hover:scale-[1.01] hover:bg-[#4C35B8]"
          >
            Join Meeting
          </button>
        </div>

        {/* Join by code */}
        <JoinByCodeCard onJoin={(code) => setActiveRoom(code)} />
      </div>

      {/* How it works */}
      <div className="rounded-2xl border border-[#EEEFF4] bg-white p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-[#1B1D21]">How joining works</h3>
        <ol className="mt-3 grid gap-3 text-sm text-[#6E7079] sm:grid-cols-3">
          <li className="rounded-xl bg-[#F7F8FC] p-4">
            <span className="font-semibold text-[#1B1D21]">1. Authenticate</span>
            <p className="mt-1">The backend verifies your HRMS session and resolves your name, email, avatar and role — nothing is trusted from the browser.</p>
          </li>
          <li className="rounded-xl bg-[#F7F8FC] p-4">
            <span className="font-semibold text-[#1B1D21]">2. Mint join link</span>
            <p className="mt-1">The server asks the MiroTalk SFU for a participant URL with a signed 2-hour token. HR/Admin users and meeting hosts join as presenter.</p>
          </li>
          <li className="rounded-xl bg-[#F7F8FC] p-4">
            <span className="font-semibold text-[#1B1D21]">3. Meet</span>
            <p className="mt-1">The meeting opens right here in the HRMS layout — mic, camera, screen share and chat are inside the room toolbar.</p>
          </li>
        </ol>
      </div>
    </div>
  );
}

function JoinByCodeCard({ onJoin }: { onJoin: (code: string) => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  const submit = () => {
    const trimmed = code.trim();
    if (!ROOM_CODE_RE.test(trimmed)) {
      setError('Room codes are 3-64 letters, numbers, dashes or underscores.');
      return;
    }
    setError('');
    onJoin(trimmed);
  };

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-[#EEEFF4] bg-white p-6 shadow-sm">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#22C55E]/10">
        <svg viewBox="0 0 24 24" fill="none" className="h-6 w-6 text-[#22C55E]" aria-hidden="true">
          <path d="M8 11V7a4 4 0 118 0m-4 8v2M6 21h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      <div>
        <h2 className="text-base font-semibold text-[#1B1D21]">Join with a room code</h2>
        <p className="mt-1 text-sm text-[#6E7079]">
          Enter the code a colleague shared with you.
        </p>
      </div>
      <div className="mt-auto flex flex-col gap-2">
        <label htmlFor="meeting-room-code" className="sr-only">Room code</label>
        <input
          id="meeting-room-code"
          value={code}
          onChange={(e) => { setCode(e.target.value); setError(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
          placeholder="e.g. weekly-standup"
          className="w-full rounded-xl border border-[#EEEFF4] bg-[#F7F8FC] px-4 py-3 text-sm text-[#1B1D21] outline-none transition-all focus:border-[#5B3FD4] focus:ring-2 focus:ring-[#5B3FD4]/20"
        />
        {error && <p className="text-xs text-red-500">{error}</p>}
        <button
          type="button"
          onClick={submit}
          className="w-full rounded-xl bg-[#22C55E] px-5 py-3 text-sm font-semibold text-white shadow-sm transition-all hover:scale-[1.01] hover:bg-[#16A34A]"
        >
          Join Meeting
        </button>
      </div>
    </div>
  );
}
