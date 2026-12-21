/**
 * Ringtone generator — synthesizes the 3Boxes HRMS incoming-call ringtone
 * as a WAV (44.1 kHz 16-bit mono) using pure Node (no deps), then the caller
 * converts it to MP3 with ffmpeg.
 *
 * Sound design — Teams-style marimba motif, ~2.0 s seamless loop:
 *   a rising-then-settling 6-note marimba arpeggio with soft mallet attack,
 *   exponential decay, and 2nd/3rd harmonics for warmth. Loops cleanly
 *   (all notes end before the loop boundary).
 *
 *   t=0.00  E5     t=0.22  A5     t=0.44  C#6
 *   t=0.74  E6     t=1.30  C#6    t=1.52  A5
 */
const fs = require('fs');
const path = require('path');

const SAMPLE_RATE = 44100;
const LOOP_SEC = 2.0;

// Marimba-ish note: fundamental + harmonics with fast mallet decay.
function renderNote(samples, startSec, freq, durSec, gain) {
  const start = Math.floor(startSec * SAMPLE_RATE);
  const total = Math.floor(durSec * SAMPLE_RATE);
  const attack = Math.floor(0.008 * SAMPLE_RATE); // 8 ms soft attack
  const tau = durSec * 0.45;                       // decay time constant
  for (let i = 0; i < total; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= samples.length) continue;
    const t = i / SAMPLE_RATE;
    const env =
      (i < attack ? i / attack : Math.exp(-(i - attack) / (tau * SAMPLE_RATE)));
    const w =
      0.62 * Math.sin(2 * Math.PI * freq * t) +
      0.20 * Math.sin(2 * Math.PI * freq * 2 * t) +
      0.07 * Math.sin(2 * Math.PI * freq * 3 * t);
    samples[idx] += gain * env * w;
  }
}

function main() {
  const n = Math.floor(LOOP_SEC * SAMPLE_RATE);
  const samples = new Float64Array(n);

  const notes = [
    // start, freq, dur, gain
    [0.00, 659.25, 0.30, 0.42], // E5
    [0.22, 880.00, 0.30, 0.42], // A5
    [0.44, 1108.73, 0.36, 0.44], // C#6
    [0.74, 1318.51, 0.52, 0.46], // E6
    [1.30, 1108.73, 0.30, 0.40], // C#6
    [1.52, 880.00, 0.42, 0.42], // A5
  ];
  for (const [s, f, d, g] of notes) renderNote(samples, s, f, d, g);

  // Soft limiter + fade-out tail already handled by note decay; normalize.
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const norm = peak > 0 ? 0.82 / peak : 1;

  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] * norm));
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }

  // WAV header (16-bit PCM mono)
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);

  const out = process.argv[2] || path.join(__dirname, '..', 'public', 'sounds', 'ringtone.wav');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.concat([header, pcm]));
  console.log('WAV written:', out, `(${(pcm.length / SAMPLE_RATE).toFixed(2)}s, ${(pcm.length / 1024).toFixed(0)} KiB)`);
}

main();
