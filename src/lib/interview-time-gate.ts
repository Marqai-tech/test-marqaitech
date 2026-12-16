/**
 * Interview timing gate — shared helper.
 *
 * Requirement (sign-off testing): an interview can only be ATTENDED, marked
 * completed, or given feedback on/at the scheduled date & time — not before.
 * The Interview row stores "date" (timestamp at local midnight) and "time"
 * (a 'HH:mm' string). A 'scheduled' interview whose start moment is in the
 * future must stay locked.
 *
 * Time-zone note: the row stores the *tenant's wall-clock* intent (HR books
 * "11:00"). The server compares against the same interpretation — the
 * interview's local wall time vs "now" in that same frame. We use a small
 * grace window (2 minutes before start) so a candidate who arrives slightly
 * early is not locked out by clock skew, but a next-day interview can never
 * be attended today.
 */
import type { PrismaClient } from '@prisma/client';

export const INTERVIEW_EARLY_GRACE_MS = 2 * 60 * 1000; // 2 minutes

/**
 * Compute the interview's start moment as a Date from its stored parts.
 * Returns null when the parts are unusable (no date) — callers decide.
 */
export function interviewStartMoment(row: { date: Date | string; time?: string | null }): Date | null {
  if (!row?.date) return null;
  const d = new Date(row.date);
  if (Number.isNaN(d.getTime())) return null;
  const timeStr = typeof row?.time === 'string' && /^\d{1,2}:\d{2}/.test(row.time) ? row.time : null;
  if (!timeStr) return new Date(d.getFullYear(), d.getMonth(), d.getDate()); // date-only → midnight
  const [h, m] = timeStr.split(':').map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0, 0);
}

export type TimeGateResult = {
  allowed: boolean;
  startsInMs?: number;
  startMoment?: Date;
  message?: string;
};

/**
 * Gate: is this interview's scheduled start moment reached?
 * `true` when now >= start - grace (early arrival allowed within grace).
 */
export function gateInterviewStart(
  row: { date: Date | string; time?: string | null },
  now: Date = new Date(),
): TimeGateResult {
  const start = interviewStartMoment(row);
  if (!start) {
    // No parsable date stored — fail CLOSED (cannot verify schedule, do not unlock).
    return { allowed: false, message: 'Interview schedule missing or invalid — locked for safety.' };
  }
  const diff = start.getTime() - now.getTime();
  if (diff <= INTERVIEW_EARLY_GRACE_MS) {
    return { allowed: true, startMoment: start, startsInMs: diff };
  }
  return {
    allowed: false,
    startsInMs: diff,
    startMoment: start,
    message: `This interview is not open yet. It is scheduled for ${start.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}.`,
  };
}
