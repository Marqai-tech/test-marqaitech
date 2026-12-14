"use client";

import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, PhoneOff } from "lucide-react";
import { Avatar } from "./Avatar";
import { fullName, isOnline } from "./types";
import type { EmployeeLite } from "./types";

interface CallModalProps {
  employee: EmployeeLite;
  onClose: () => void;
}

export function CallModal({ employee, onClose }: CallModalProps) {
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<"starting" | "active">("starting");
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval>;
    let startTimer: ReturnType<typeof setTimeout>;
    let active = true;

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        setStatus("active");
        startTimer = setTimeout(() => {
          timer = setInterval(() => setSeconds((s) => s + 1), 1000);
        }, 600);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Could not access microphone";
        setError(msg);
      }
    })();

    return () => {
      active = false;
      if (timer) clearInterval(timer);
      if (startTimer) clearTimeout(startTimer);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const toggleMute = () => {
    const stream = streamRef.current;
    if (!stream) return;
    const next = !muted;
    stream.getAudioTracks().forEach((t) => (t.enabled = !next));
    setMuted(next);
  };

  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-gradient-to-b from-[#3a2a9a] to-[#1e1668] p-6 text-white">
      <div className="mb-2 text-sm uppercase tracking-widest text-white/60">Audio call</div>
      <Avatar
        name={fullName(employee)}
        src={employee.avatar}
        size={120}
        rounded="rounded-full"
        online={isOnline(employee.lastSeenAt)}
      />
      <div className="mt-4 text-2xl font-semibold">{fullName(employee)}</div>
      <div className="mt-1 text-sm text-white/70">
        {error ? "Microphone error" : status === "active" ? `${mm}:${ss}` : "Calling…"}
      </div>

      {error && (
        <div className="mt-4 max-w-sm rounded-lg bg-red-500/20 px-4 py-2 text-center text-sm text-red-100">
          {error}. Please allow microphone access in your browser.
        </div>
      )}
      {!error && (
        <div className="mt-2 max-w-sm text-center text-xs text-white/50">
          Native WebRTC audio is active on your device. Connecting the remote peer
          requires the realtime signaling service.
        </div>
      )}

      <div className="mt-8 flex items-center gap-4">
        <button
          type="button"
          onClick={toggleMute}
          disabled={status !== "active"}
          className="flex h-14 w-14 items-center justify-center rounded-full bg-white/15 transition hover:bg-white/25 disabled:opacity-40"
          title={muted ? "Unmute" : "Mute"}
        >
          {muted ? <MicOff size={22} /> : <Mic size={22} />}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500 transition hover:bg-red-600"
          title="End call"
        >
          <PhoneOff size={22} />
        </button>
      </div>
    </div>
  );
}
