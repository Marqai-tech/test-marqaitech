'use client';

/**
 * useLiveCaptions — the resilient live voice subtitle engine (Feature:
 * "Fix Live Voice Subtitles So They Never Stop or Miss Speech").
 *
 * SPEAKER SIDE (recognition):
 *   Wraps src/lib/call-captions.ts — the Web Speech API broadcaster with the
 *   AUTO-RESTART WATCHDOG: `recognition.onend` respawns the engine (200ms
 *   backoff, try/catch-guarded) while the call is active, CC is enabled and
 *   the mic is unmuted; transient `no-speech` / `aborted` / `network` errors
 *   are ignored instead of crashing the caption engine. Recognition starts
 *   the moment the call connects and stops on hang-up / CC toggle / mute.
 *
 * RECEIVER SIDE (render):
 *   `call:caption` socket broadcasts (relayed by the speaker's page through
 *   POST /api/collaboration/chat/captions) arrive via handleCaptionEvent().
 *   The latest line is held on screen — updating word-by-word while the
 *   speaker talks — and auto-clears 4 seconds after a FINAL fragment.
 *
 * LANGUAGE SELECTOR:
 *   captionLang / setCaptionLang switch the recognizer live (en-US default,
 *   en-IN / en-GB / hi-IN); the choice persists per browser.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  captionBroadcaster,
  captionsSupported,
  getStoredCaptionLang,
  setStoredCaptionLang,
  type CaptionLanguage,
} from '@/lib/call-captions';

/** Live voice caption — one subtitle line shown above the call controls. */
export interface MiroCaption {
  callId: string;
  senderId: string;
  senderName: string;
  text: string;
  isFinal: boolean;
  at: number;
}

/** How long a FINAL caption stays on screen before the line clears (spec: 4s). */
const CAPTION_FINAL_TTL_MS = 4_000;

/** Minimal slice of the call state the engine keys off. */
export interface LiveCaptionsCallState {
  status: 'idle' | 'calling' | 'ringing' | 'connecting' | 'connected' | 'ended';
  callId: string | null;
  roomId: string | null;
  provider: 'native_webrtc' | 'mirotalksfu';
  micOn: boolean;
}

export interface UseLiveCaptionsOptions {
  callState: LiveCaptionsCallState;
  /** THIS speaker's display name (attached to every outgoing fragment). */
  senderName: string;
}

export interface LiveCaptionsController {
  captionsEnabled: boolean;
  captionsSupported: boolean;
  toggleCaptions: () => void;
  /** Latest received caption line (null = nothing on screen). */
  caption: MiroCaption | null;
  /** Feed a `call:caption` socket broadcast in (receiver side). */
  handleCaptionEvent: (data: MiroCaption) => void;
  /** Current recognizer language + live selector (persists per browser). */
  captionLang: CaptionLanguage;
  setCaptionLang: (lang: CaptionLanguage) => void;
}

export function useLiveCaptions(options: UseLiveCaptionsOptions): LiveCaptionsController {
  const { callState, senderName } = options;

  /* ─── CC toggle (default ON — captions should never be missed) ─── */
  const [captionsEnabled, setCaptionsEnabled] = useState(true);
  const toggleCaptions = useCallback(() => {
    setCaptionsEnabled(prev => !prev);
  }, []);

  /* ─── Language selector (persisted) ───
     Lazy initializer reads the stored choice (SSR-guarded) — the value only
     renders inside the call overlay, which is client-only, so there is no
     hydration-mismatch surface. */
  const [captionLang, setCaptionLangState] = useState<CaptionLanguage>(() =>
    (typeof window !== 'undefined' ? getStoredCaptionLang() : 'en-US'));
  const setCaptionLang = useCallback((lang: CaptionLanguage) => {
    setCaptionLangState(lang);
    setStoredCaptionLang(lang);
    captionBroadcaster.setLang(lang);
  }, []);

  /* ─── On-screen caption line + the 4s final-fragment auto-clear ─── */
  const [caption, setCaption] = useState<MiroCaption | null>(null);
  const captionClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearCaptionTimer = useCallback(() => {
    if (captionClearTimerRef.current) {
      clearTimeout(captionClearTimerRef.current);
      captionClearTimerRef.current = null;
    }
  }, []);

  /** Receiver side — a `call:caption` broadcast arrived over the socket. */
  const handleCaptionEvent = useCallback((data: MiroCaption) => {
    if (!data?.callId || !data.text) return;
    setCaption({ ...data });
    clearCaptionTimer();
    if (data.isFinal) {
      captionClearTimerRef.current = setTimeout(() => {
        setCaption(null);
        captionClearTimerRef.current = null;
      }, CAPTION_FINAL_TTL_MS);
    }
  }, [clearCaptionTimer]);

  /* ─── SPEAKER-side engine lifecycle ───
     Runs the recognizer ONLY while the call is connected, CC is on, and the
     mic is open (mute-state changes restart/stop it instantly — muted
     speakers must not broadcast, and unmuting must not miss a word). */
  const { status, callId, roomId, provider, micOn } = callState;
  const senderNameRef = useRef(senderName);
  useEffect(() => { senderNameRef.current = senderName; }, [senderName]);

  useEffect(() => {
    const engineActive = status === 'connected' && captionsEnabled && Boolean(callId) && (provider === 'mirotalksfu' || micOn);
    if (engineActive) {
      captionBroadcaster.start({
        callId: callId as string,
        roomId,
        senderName: senderNameRef.current,
        // Mesh engine knows the in-app mic state; the SFU runs its own mic
        // inside the iframe (unknown here) so its captions always broadcast.
        isMicMuted: () => provider === 'native_webrtc' && !micOn,
      });
    } else {
      captionBroadcaster.stop();
    }
    // The singleton keeps running across re-renders; unmount cleanup below.
  }, [status, callId, roomId, provider, micOn, captionsEnabled]);

  /* Unmount — release the recognizer + any pending clear timer. */
  useEffect(() => () => {
    captionBroadcaster.stop();
    clearCaptionTimer();
  }, [clearCaptionTimer]);

  return {
    captionsEnabled,
    captionsSupported: captionsSupported(),
    toggleCaptions,
    caption,
    handleCaptionEvent,
    captionLang,
    setCaptionLang,
  };
}
