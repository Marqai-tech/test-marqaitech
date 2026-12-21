/**
 * Call captions — low-latency client-side speech-to-text broadcaster.
 *
 * ARCHITECTURE (per spec — no server ASR):
 *   Each SPEAKER's browser runs the Web Speech API
 *   (`SpeechRecognition` / `webkitSpeechRecognition`, continuous +
 *   interimResults) directly against their microphone and broadcasts only
 *   lightweight JSON captions to the room:
 *
 *     speaker page ──POST /api/collaboration/chat/captions──▶ HRMS API
 *        └─(server) broadcast `call:caption` over the realtime service
 *             └─ every other participant's socket renders the caption bar
 *
 *   Recognition runs ONLY while the call overlay is live and the user has
 *   CC enabled. Interim results are throttled (≥ 1 update / 900 ms) so the
 *   API relay carries at most ~1 request per second per speaker; FINAL
 *   results always go out immediately.
 *
 * AUTOPLAY/PERMISSION NOTES:
 *   - SpeechRecognition reuses the mic permission the call already holds.
 *   - Chrome stops the recognizer after silence; `onend` restarts it while
 *     the session is active (guarded against throw-loops).
 *   - `not-allowed` / `service-not-allowed` errors hard-stop the session.
 */

export interface CaptionBroadcastParams {
  callId: string;
  roomId: string | null;
  /** Display name resolved server-side is preferred, but the sender's own
   *  page includes it so recipients always have a label even if the server
   *  enrichment hiccups. */
  senderName: string;
  /** Returns true when the local mic is muted — muted speakers must not
   *  broadcast captions (mesh engine knows; SFU mode reports false). */
  isMicMuted?: () => boolean;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/** True when this browser can host the speaker-side recognizer. */
export function captionsSupported(): boolean {
  return getRecognitionCtor() !== null;
}

const INTERIM_THROTTLE_MS = 900;
const MAX_TEXT_LEN = 600;

class CaptionBroadcaster {
  private rec: SpeechRecognitionLike | null = null;
  private active = false;
  private params: CaptionBroadcastParams | null = null;
  private lastSentAt = 0;
  private lastText = '';
  private wantRestart = false;

  get running(): boolean {
    return this.active;
  }

  start(params: CaptionBroadcastParams): void {
    if (!captionsSupported() || this.active) return;
    this.params = params;
    this.active = true;
    this.lastText = '';
    this.spawn();
  }

  stop(): void {
    this.active = false;
    this.wantRestart = false;
    try {
      this.rec?.abort();
    } catch { /* already dead */ }
    this.rec = null;
    this.params = null;
    this.lastText = '';
  }

  private spawn(): void {
    const Ctor = getRecognitionCtor();
    if (!Ctor || !this.active) return;
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
      this.rec = rec;

      rec.onresult = (event) => this.onResult(event);
      rec.onerror = (event) => {
        // Hard-stop only on permission-type failures; silence/network hiccups
        // are handled by the onend restart below.
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          this.stop();
        }
      };
      rec.onend = () => {
        // Chrome ends the session after pauses — restart while the user is
        // still in a live call with CC on (small delay avoids throw-loops).
        if (this.active && this.wantRestart) {
          setTimeout(() => this.spawn(), 350);
        }
      };

      this.wantRestart = true;
      rec.start();
    } catch {
      // start() throws when a session is already running — retry shortly.
      setTimeout(() => {
        if (this.active && !this.rec) this.spawn();
      }, 500);
    }
  }

  private onResult(event: {
    resultIndex: number;
    results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
  }): void {
    if (!this.active || !this.params) return;
    // Muted speakers must not broadcast (mesh engine knows its mic state).
    if (this.params.isMicMuted?.()) return;

    let interim = '';
    let final = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const transcript = result[0]?.transcript || '';
      if (result.isFinal) final += transcript;
      else interim += transcript;
    }

    if (final.trim()) {
      // Final result → send immediately, then fold it into the running text.
      this.lastText = '';
      void this.send(final.trim(), true);
      return;
    }

    const text = `${this.lastText} ${interim}`.trim().slice(0, MAX_TEXT_LEN);
    if (!text) return;
    const now = Date.now();
    if (now - this.lastSentAt >= INTERIM_THROTTLE_MS && text !== this.lastText) {
      this.lastSentAt = now;
      this.lastText = text;
      void this.send(text, false);
    }
  }

  private async send(text: string, isFinal: boolean): Promise<void> {
    const p = this.params;
    if (!p || !text) return;
    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
      await fetch('/api/collaboration/chat/captions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          callId: p.callId,
          roomId: p.roomId,
          senderName: p.senderName,
          text: text.slice(0, MAX_TEXT_LEN),
          isFinal,
        }),
        // Captions are ephemeral — never block the tab on a slow network.
        keepalive: false,
      });
    } catch {
      /* a dropped caption is not worth retrying — the next interim carries on */
    }
  }
}

/** Module singleton — one recognizer per page (the local speaker). */
export const captionBroadcaster = new CaptionBroadcaster();
