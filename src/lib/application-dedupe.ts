/**
 * QA 2026-12-30 (user requirement: prevent multiple applications for the
 * same job) — shared definition of ACTIVE application stages.
 *
 * A candidate may hold only ONE ACTIVE application per Job ID. Re-applying is
 * allowed only when every previous application for that job is TERMINAL
 * (rejected / withdrawn / offer declined / offer expired) — and never blocks
 * applications for DIFFERENT Job IDs.
 */
export const TERMINAL_APPLICATION_STATUSES = [
  'rejected',
  'withdrawn',
  'offer_declined',
  'offer_expired',
];

/** Stages that hold an active claim on the job — re-apply is blocked while any of these exists. */
export const ACTIVE_APPLICATION_STATUSES = [
  'applied',
  'screening',
  'shortlisted',
  'interview',
  'interview_completed',
  'offered',
  'offer_accepted',
  'preboarding',
  'bgv_in_progress',
  'bgv_passed',
  'hired',
  'talent_pool',
];

export const DUPLICATE_APPLICATION_MESSAGE =
  'You have already applied for this job. Your application is currently under process.';

/**
 * Returns the still-active application for (jobPostingId, candidateEmail),
 * or null when the candidate may apply again (no prior application, or every
 * prior one is in a terminal stage).
 */
export function pickActiveApplication<T extends { status?: string | null }>(rows: T[]): T | null {
  return rows.find((r) => ACTIVE_APPLICATION_STATUSES.includes(String(r.status || 'applied'))) || null;
}
