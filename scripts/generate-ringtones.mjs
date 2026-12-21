#!/usr/bin/env node
/**
 * generate-ringtones.mjs — synthesizes the enterprise (Microsoft Teams-style)
 * call ringtones for the HRMS as 16-bit PCM WAV files.
 *
 *   public/sounds/teams-pro-ringtone.wav   INCOMING call ring
 *   public/sounds/outgoing-ringback.wav    OUTGOING dial / ringback
 *
 * INCOMING — "warm melodic polyphonic enterprise ringtone":
 *   F Major 9th arpeggio, F4 → A4 → C5 → E5 → G5 (349.23 / 440 / 523.25 /
 *   659.26 / 783.99 Hz). Each note is a layered sine (fundamental, warm) +
 *   triangle (2nd harmonic shimmer, quieter) voice with a smooth exponential
 *   ADSR envelope (fast attack, exponential decay, gentle sustain + release)
 *   and notes slightly overlapped for a marimba / electric-piano feel. The
 *   motif is followed by a 1.8-second pause so the <audio loop> playback
 *   breathes exactly like Teams' ring.
 *
 * OUTGOING — "soft dual-tone ringback":
 *   The classic 440 + 480 Hz pair, heavily softened (low-amplitude sines with
 *   a gentle fade-in/out and a faint low-octave warmth), 2s on / 4s silence.
 *
 * Usage:  node scripts/generate-ringtones.mjs
 * Deterministic, dependency-free — writes 44.1 kHz mono 16-bit PCM WAVs.
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'sounds');

const SAMPLE_RATE = 44_100;

/* ─── Envelope helpers ─────────────────────────────────────────────────── */

/**
 * Exponential ADSR for one plucked note (marimba / electric piano feel).
 *   t      seconds since the note started
 *   dur    total note duration (seconds)
 * a = 8ms linear-ish attack, d = exponential decay to 35% by 60% of the note,
 * a short sustain and a 60ms exponential release so loops never click.
 */
function noteEnvelope(t, dur) {
  const attack = 0.008;
  const release = 0.06;
  const decayEnd = Math.max(attack + 0.01, dur * 0.6);
  if (t < attack) {
    // smooth quadratic attack (no click, still fast)
    const p = t / attack;
    return p * p;
  }
  if (t < decayEnd) {
    // exponential decay from 1 → 0.35
    const p = (t - attack) / (decayEnd - attack);
    return 0.35 + 0.65 * Math.exp(-4.2 * p) * (1 - 0.35 * p) / 1; // ≈ 1 → 0.35
  }
  if (t < dur - release) {
    return 0.35;
  }
  const tail = dur - t;
  if (tail <= 0) return 0;
  return 0.35 * Math.exp(-5 * (1 - tail / release));
}

/** Soft bell-ish envelope for the ringback (slow 60ms fade, clean 120ms tail). */
function toneEnvelope(t, dur) {
  const fadeIn = 0.06;
  const fadeOut = 0.12;
  if (t < fadeIn) return t / fadeIn;
  if (t > dur - fadeOut) return Math.max(0, (dur - t) / fadeOut);
  return 1;
}

/* ─── Voices ───────────────────────────────────────────────────────────── */

/** One layered note: sine fundamental + triangle 2nd harmonic + soft sine octave. */
function addNote(samples, startSample, freq, dur, amp) {
  const w = 2 * Math.PI * freq;
  for (let i = 0; i < dur * SAMPLE_RATE; i += 1) {
    const idx = startSample + i;
    if (idx >= samples.length) break;
    const t = i / SAMPLE_RATE;
    const env = noteEnvelope(t, dur);
    if (env <= 0) continue;
    const sine = Math.sin(w * t);
    // triangle approximation of the 2nd harmonic (marimba shimmer)
    const tri = Math.abs((((2 * freq * t) % 1) * 4) - 2) - 1; // [-1, 1] triangle @ 2f
    const octave = Math.sin(2 * w * t);
    samples[idx] += amp * env * (0.78 * sine + 0.16 * tri + 0.06 * octave);
  }
}

/* ─── WAV encoding (44.1kHz mono 16-bit PCM) ───────────────────────────── */

function encodeWav(samples) {
  const dataLen = samples.length * 2;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);        // PCM chunk size
  buf.writeUInt16LE(1, 20);         // PCM format
  buf.writeUInt16LE(1, 22);         // mono
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32);         // block align
  buf.writeUInt16LE(16, 34);        // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataLen, 40);
  for (let i = 0; i < samples.length; i += 1) {
    let s = samples[i];
    if (s > 1) s = 1;
    if (s < -1) s = -1;
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}

/* ─── 1. INCOMING — F Major 9th arpeggio (Teams-style) ─────────────────── */

function buildIncomingRingtone() {
  // Fmaj9: F4 → A4 → C5 → E5 → G5, with the low F4 re-struck as a gentle
  // bass anchor under the last two notes (the "9th chord" bloom).
  const NOTES = [
    { freq: 349.23, at: 0.00, dur: 0.42, amp: 0.30 }, // F4
    { freq: 440.00, at: 0.14, dur: 0.42, amp: 0.28 }, // A4
    { freq: 523.25, at: 0.28, dur: 0.44, amp: 0.28 }, // C5
    { freq: 659.26, at: 0.42, dur: 0.55, amp: 0.26 }, // E5
    { freq: 783.99, at: 0.58, dur: 0.85, amp: 0.24 }, // G5 (the 9th — let it ring)
    { freq: 349.23, at: 0.58, dur: 0.85, amp: 0.10 }, // F4 anchor underneath
  ];
  // Motif + tail, then the 1.8s pause before the loop repeats.
  const motifSec = 1.75;
  const pauseSec = 1.8;
  const totalSec = motifSec + pauseSec;
  const samples = new Float64Array(Math.ceil(totalSec * SAMPLE_RATE));
  for (const n of NOTES) {
    addNote(samples, Math.floor(n.at * SAMPLE_RATE), n.freq, n.dur, n.amp);
  }
  return encodeWav(samples);
}

/* ─── 2. OUTGOING — soft dual-tone ringback ────────────────────────────── */

function buildOutgoingRingback() {
  // 440 + 480 Hz, 2s on / 4s silence (6s period) — softened with a warm
  // sub-octave layer and conservative amplitude (never harsh).
  const onSec = 2.0;
  const periodSec = 6.0;
  const samples = new Float64Array(Math.ceil(periodSec * SAMPLE_RATE));
  const start = 0;
  for (let i = 0; i < onSec * SAMPLE_RATE; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = toneEnvelope(t, onSec);
    if (env <= 0) continue;
    const v =
      0.20 * Math.sin(2 * Math.PI * 440 * t) +
      0.20 * Math.sin(2 * Math.PI * 480 * t) +
      0.03 * Math.sin(2 * Math.PI * 220 * t); // faint warmth
    samples[start + i] += v * env;
  }
  return encodeWav(samples);
}

/* ─── Main ─────────────────────────────────────────────────────────────── */

mkdirSync(OUT_DIR, { recursive: true });

const ringtone = buildIncomingRingtone();
writeFileSync(join(OUT_DIR, 'teams-pro-ringtone.wav'), ringtone);
console.log(`[ringtones] wrote public/sounds/teams-pro-ringtone.wav (${(ringtone.length / 1024).toFixed(0)} KB, ${(ringtone.length - 44) / 2 / SAMPLE_RATE}s)`);

const ringback = buildOutgoingRingback();
writeFileSync(join(OUT_DIR, 'outgoing-ringback.wav'), ringback);
console.log(`[ringtones] wrote public/sounds/outgoing-ringback.wav (${(ringback.length / 1024).toFixed(0)} KB, ${(ringback.length - 44) / 2 / SAMPLE_RATE}s)`);

console.log('[ringtones] done — Fmaj9 arpeggio (F4 A4 C5 E5 G5) + soft dual-tone ringback');
