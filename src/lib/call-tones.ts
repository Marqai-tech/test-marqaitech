/**
 * Call ringtones — Teams-style rings for the HRMS calls.
 *
 * Two looping patterns:
 *   OUTGOING (dial / ringback): classic dual tone 440+480 Hz — 2s on, 4s off
 *                               (Web Audio API synthesis).
 *   INCOMING (ringtone):        the recorded marimba motif in
 *                               /sounds/ringtone.mp3 played on LOOP, with
 *                               a Web-Audio synthesized fallback when the
 *                               asset cannot load/play.
 *
 * BROWSER AUTOPLAY POLICY — the fallback unlock:
 *   Both <audio> playback and AudioContext output are blocked until the page
 *   has had a user gesture. startIncomingRingtone() runs the moment an
 *   incoming call popup appears — often without any interaction in that tab
 *   yet — so:
 *     1. primeCallTones() creates + resumes the context and, while suspended,
 *     2. arms one-shot listeners on pointerdown / keydown / touchstart / click;
 *        the pending ring starts (or resumes) on the FIRST user interaction.
 *
 * Lifecycle contract (wired in useMiroCall):
 *   startOutgoingRingback()  → caller is dialing (until accepted/declined/…)
 *   startIncomingRingtone()  → callee is being rung (until accept/decline/…)
 *   stopCallTones()          → accepted / declined / missed / cancelled —
 *                              stops the loop timer, pauses + rewinds the
 *                              audio file, and resets everything.
 */

type RingLoopKind = 'outgoing' | 'incoming';

/* ─── Engine state (module singleton — one AudioContext per page) ─── */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let loopTimer: ReturnType<typeof setInterval> | null = null;
let activeLoop: RingLoopKind | null = null;
let pendingLoop: RingLoopKind | null = null;
let unlockArmed = false;

/* ─── Incoming ringtone audio FILE (recorded marimba motif, looping) ─── */

const RINGTONE_FILE_URL = '/sounds/ringtone.mp3';
let incomingAudio: HTMLAudioElement | null = null;

function ensureIncomingAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!incomingAudio) {
      incomingAudio = new Audio(RINGTONE_FILE_URL);
      incomingAudio.loop = true;
      incomingAudio.preload = 'auto';
      incomingAudio.volume = 0.85;
    }
    return incomingAudio;
  } catch {
    return null;
  }
}

/**
 * Try to loop the recorded ringtone file. Always resolves true/false —
 * false means the play() was rejected (autoplay policy, missing asset) and
 * the caller must start the synthesized fallback.
 */
function startIncomingAudioFile(): Promise<boolean> {
  const el = ensureIncomingAudio();
  if (!el) return Promise.resolve(false);
  try {
    el.currentTime = 0;
    const p = el.play();
    if (p && typeof p.then === 'function') {
      return p.then(() => true).catch(() => false);
    }
    return Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}

function stopIncomingAudioFile(): void {
  try {
    if (incomingAudio && !incomingAudio.paused) {
      incomingAudio.pause();
    }
    if (incomingAudio) incomingAudio.currentTime = 0;
  } catch { /* ignore */ }
}

function ensureContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!ctx) {
      const AC: typeof AudioContext | undefined =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      // Comfortable ring volume — clearly audible without being piercing.
      master.gain.value = 0.5;
      master.connect(ctx.destination);
    }
    return ctx;
  } catch {
    return null;
  }
}

/* ─── Tone synthesis ─── */

/** Play a short tone burst (one or more stacked sine frequencies). */
function playTone(freqs: number[], startAtSec: number, durationSec: number, volume: number): void {
  if (!ctx || !master) return;
  try {
    const t0 = Math.max(ctx.currentTime + 0.02, startAtSec);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t0);
    env.gain.linearRampToValueAtTime(volume, t0 + 0.02); // quick attack, no click
    env.gain.setValueAtTime(volume, t0 + Math.max(0.03, durationSec - 0.05));
    env.gain.linearRampToValueAtTime(0, t0 + durationSec); // clean release
    env.connect(master);
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      osc.connect(env);
      osc.start(t0);
      osc.stop(t0 + durationSec + 0.05);
      osc.onended = () => {
        try { osc.disconnect(); } catch { /* already detached */ }
      };
    }
    window.setTimeout(() => {
      try { env.disconnect(); } catch { /* already detached */ }
    }, Math.ceil((t0 - ctx.currentTime + durationSec + 0.2) * 1000));
  } catch {
    // Audio graph hiccups must never break the call flow.
  }
}

/** OUTGOING — classic ringback: 440+480 Hz, 2s on, 4s off (6s period). */
function scheduleOutgoingCycle(): void {
  if (!ctx) return;
  playTone([440, 480], ctx.currentTime + 0.05, 2.0, 0.18);
}

/** INCOMING — Teams-like "du-du … du-duu" motif (~3.2s period). */
function scheduleIncomingCycle(): void {
  if (!ctx) return;
  const t = ctx.currentTime + 0.05;
  playTone([880], t, 0.16, 0.22);          // ding 1 (short)
  playTone([659.25], t + 0.18, 0.30, 0.22); // dong 1
  playTone([880], t + 0.62, 0.16, 0.22);    // ding 2
  playTone([659.25], t + 0.80, 0.46, 0.22); // dong 2 (long)
}

/* ─── Loop control ─── */

/** Synthesized-fallback path for the INCOMING ring (Web Audio motif loop). */
function startIncomingSynthLoop(): void {
  const c = ensureContext();
  if (!c) return;
  activeLoop = 'incoming';
  if (c.state !== 'running') {
    // Blocked by the autoplay policy — remember what to play and arm the
    // one-shot gesture unlock; the ring starts on the first interaction.
    pendingLoop = 'incoming';
    armUnlock();
    void c.resume().catch(() => { /* retry on next gesture */ });
    return;
  }
  pendingLoop = null;
  if (loopTimer) clearInterval(loopTimer);
  const fire = () => {
    if (activeLoop === 'incoming') scheduleIncomingCycle();
    else if (activeLoop === 'outgoing') scheduleOutgoingCycle();
  };
  fire(); // first burst immediately
  loopTimer = setInterval(fire, 3200);
}

function runLoop(kind: RingLoopKind): void {
  // INCOMING — prefer the recorded ringtone file (richer, Teams-like). If it
  // cannot play right now (autoplay policy, missing asset), fall back to the
  // synthesized motif — including on the next user gesture (unlock).
  if (kind === 'incoming') {
    activeLoop = 'incoming';
    pendingLoop = null;
    void startIncomingAudioFile().then((ok) => {
      if (ok || activeLoop !== 'incoming') return;
      // File refused (blocked or 404) → synthesized fallback. If the AudioContext
      // itself is suspended, startIncomingSynthLoop arms the gesture unlock so
      // the ring begins on the first interaction.
      stopIncomingAudioFile();
      startIncomingSynthLoop();
    });
    return;
  }
  const c = ensureContext();
  if (!c) return;
  activeLoop = kind;
  if (c.state !== 'running') {
    // Blocked by the autoplay policy — remember what to play and arm the
    // one-shot gesture unlock; the ring starts on the first interaction.
    pendingLoop = kind;
    armUnlock();
    void c.resume().catch(() => { /* retry on next gesture */ });
    return;
  }
  pendingLoop = null;
  if (loopTimer) clearInterval(loopTimer);
  const fire = () => {
    if (activeLoop === 'outgoing') scheduleOutgoingCycle();
    else if (activeLoop === 'incoming') scheduleIncomingCycle();
  };
  fire(); // first burst immediately
  loopTimer = setInterval(fire, kind === 'outgoing' ? 6000 : 3200);
}

function armUnlock(): void {
  if (unlockArmed || typeof window === 'undefined') return;
  unlockArmed = true;
  const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart', 'click'];
  const onGesture = () => {
    for (const ev of events) window.removeEventListener(ev, onGesture);
    unlockArmed = false;
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => { /* ignore */ });
    if (pendingLoop) {
      const kind = pendingLoop;
      pendingLoop = null;
      if (kind === 'incoming') {
        // The unlocked tab can play the recorded file now — synth only if the
        // file still refuses (e.g. 404 asset).
        void startIncomingAudioFile().then((ok) => {
          if (ok || activeLoop !== 'incoming') return;
          stopIncomingAudioFile();
          startIncomingSynthLoop();
        });
      } else {
        runLoop(kind);
      }
    }
  };
  for (const ev of events) window.addEventListener(ev, onGesture, { passive: true });
}

/* ─── Public API ─── */

/**
 * Create/resume the shared AudioContext early (e.g. on a call button click —
 * a user gesture — so the caller's ringback is never autoplay-blocked).
 */
export function primeCallTones(): void {
  const c = ensureContext();
  if (!c) return;
  if (c.state === 'suspended') {
    armUnlock();
    void c.resume().catch(() => { /* armed listeners will retry */ });
  }
}

/** Caller side — loop the dial/ringback tone until the call resolves. */
export function startOutgoingRingback(): void {
  runLoop('outgoing');
}

/** Callee side — loop the incoming ringtone until accept/decline/timeout. */
export function startIncomingRingtone(): void {
  runLoop('incoming');
}

/** Accepted / declined / missed / cancelled — stop + reset everything. */
export function stopCallTones(): void {
  pendingLoop = null;
  activeLoop = null;
  stopIncomingAudioFile();
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
}
