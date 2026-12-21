/**
 * Call captions — low-latency client-side speech-to-text broadcaster
 * (Feature: live voice subtitles that NEVER stop or miss speech).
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
 *   CC enabled. Interim results are throttled (~600 ms) so the API relay
 *   carries at most ~1.6 requests per second per speaker; FINAL results
 *   always go out immediately.
 *
 * RESILIENT AUTO-RESTART WATCHDOG (root-cause fix — recognition must never
 * die silently):
 *   Chrome ends the recognizer after every pause / `no-speech` timeout and
 *   after network hiccups. The `onend` handler therefore RE-SPAWNS the
 *   engine (200ms backoff, wrapped in try/catch) whenever the session is
 *   still live: call connected + CC enabled + mic unmuted. Transient
 *   errors — `no-speech`, `aborted`, `network` — are logged and ignored;
 *   ONLY permission-type failures (`not-allowed`, `service-not-allowed`,
 *   `audio-capture`) hard-stop the caption engine.
 *
 * LANGUAGE SELECTOR:
 *   `setLang()` switches the recognizer (en-US default, en-IN / en-GB /
 *   hi-IN supported); the choice persists in localStorage per browser.
 *
 * AUTOPLAY/PERMISSION NOTES:
 *   - SpeechRecognition reuses the mic permission the call already holds.
 *   - `start()` throws when a session is already running — guarded.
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
  maxAlternatives?: number;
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

/* ─── Language selector (persisted per browser) ─── */

const LANG_STORAGE_KEY = 'tb3x_caption_lang';

export const CAPTION_LANGUAGES = [
  { value: 'en-US', label: 'English (US)' },
  { value: 'en-IN', label: 'English (India)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'hi-IN', label: 'हिन्दी (Hindi)' },
] as const;

export type CaptionLanguage = (typeof CAPTION_LANGUAGES)[number]['value'];

export function getStoredCaptionLang(): CaptionLanguage {
  if (typeof window === 'undefined') return 'en-US';
  try {
    const stored = localStorage.getItem(LANG_STORAGE_KEY);
    if (stored && CAPTION_LANGUAGES.some(l => l.value === stored)) return stored as CaptionLanguage;
  } catch { /* private mode */ }
  return 'en-US';
}

function storeCaptionLang(lang: CaptionLanguage): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch { /* private mode */ }
}

/** Persist the caption language choice (called by the useLiveCaptions hook). */
export function setStoredCaptionLang(lang: CaptionLanguage): void {
  storeCaptionLang(lang);
}

const INTERIM_THROTTLE_MS = 600;
const MAX_TEXT_LEN = 600;
/** Auto-restart backoff — short enough that speech right after a pause is
 *  captured, long enough to avoid throw-loops. (Spec: 200ms.) */
const RESTART_BACKOFF_MS = 200;

/** Errors that mean the recognizer genuinely cannot run anymore. Everything
 *  else — `no-speech`, `aborted`, `network`, `language-not-supported` — is
 *  TRANSIENT by design: ignored here, and the `onend` watchdog respawns the
 *  engine so captions never stop or miss speech. */
const FATAL_ERRORS = new Set(['not-allowed', 'service-not-allowed', 'audio-capture']);

class CaptionBroadcaster {
  private rec: SpeechRecognitionLike | null = null;
  private active = false;
  private params: CaptionBroadcastParams | null = null;
  private lastSentAt = 0;
  private lastText = '';
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private lang: CaptionLanguage = 'en-US';

  get running(): boolean {
    return this.active;
  }

  get language(): CaptionLanguage {
    return this.lang;
  }

  start(params: CaptionBroadcastParams): void {
    if (!captionsSupported()) return;
    this.lang = getStoredCaptionLang();
    if (this.active) {
      // Already active — refresh params; if the recognizer was suppressed
      // (mic was muted) self-heal by respawning it now.
      this.params = params;
      if (!this.rec && !this.restartTimer) this.spawn();
      return;
    }
    this.params = params;
    this.active = true;
    this.lastText = '';
    this.spawn();
  }

  stop(): void {
    this.active = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    try {
      this.rec?.abort();
    } catch { /* already dead */ }
    this.rec = null;
    this.params = null;
    this.lastText = '';
  }

  /** Switch the recognizer language mid-call (restarts the engine live). */
  setLang(lang: CaptionLanguage): void {
    if (!CAPTION_LANGUAGES.some(l => l.value === lang)) return;
    const changed = lang !== this.lang;
    this.lang = lang;
    storeCaptionLang(lang);
    if (changed && this.active) {
      // Kill the current recognizer; the onend watchdog respawns with the
      // new language immediately.
      try { this.rec?.abort(); } catch { /* already dead */ }
    }
  }

  /**
   * Watchdog nudge — call after mic UNMUTE (or any state change) so a
   * recognizer that was suppressed while muted comes back instantly.
   */
  restartIfNeeded(): void {
    if (!this.active || this.rec || this.restartTimer) return;
    this.spawn();
  }

  private micAllowed(): boolean {
    // SFU mode reports `undefined` (mic lives inside the iframe) → allowed.
    return this.params ? !this.params.isMicMuted?.() : false;
  }

  private scheduleRestart(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.spawn();
    }, RESTART_BACKOFF_MS);
  }

  private spawn(): void {
    const Ctor = getRecognitionCtor();
    if (!Ctor || !this.active) return;
    // Muted speakers do not hold a recognizer — restartIfNeeded() brings it
    // back the moment they unmute (spec: isCallActive && isMicUnmuted && CC).
    if (!this.micAllowed()) {
      this.rec = null;
      return;
    }
    if (this.rec) return; // a live session is already running
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = this.lang;
      this.rec = rec;

      rec.onresult = (event) => this.onResult(event);
      rec.onerror = (event) => {
        if (FATAL_ERRORS.has(event.error)) {
          // Permission revoked / mic gone — hard-stop the caption engine.
          this.stop();
          return;
        }
        // Transient (no-speech / aborted / network) — ignored here; the
        // onend watchdog below respawns the engine.
      };
      rec.onend = () => {
        this.rec = null;
        // AUTO-RESTART WATCHDOG: Chrome ends the session after every pause.
        // While the user is still in a live call with CC on and mic open,
        // immediately respawn (200ms backoff, try/catch-guarded) so captions
        // never die silently.
        if (this.active && this.micAllowed()) {
          this.scheduleRestart();
        }
      };

      rec.start();
    } catch {
      // start() throws when a session is already running — retry shortly.
      this.rec = null;
      this.scheduleRestart();
    }
  }

  private onResult(event: {
    resultIndex: number;
    results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
  }): void {
    if (!this.active || !this.params) return;
    // Muted speakers must not broadcast (mesh engine knows its mic state).
    if (!this.micAllowed()) return;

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
