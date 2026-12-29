/**
 * HRMS_BUG_556 — one status → colour mapping for every surface that shows
 * onboarding progress (employee portal, ESS dashboard, HR Onboarding Tracker,
 * Employees list). Before this module each page carried its own tone table and
 * the same status read green in one place and amber in another.
 *
 * Semantics (QA sheet "Submitted status colour"):
 *   • Submitted / completed states  → GREEN  (submitted_for_verification,
 *     resubmitted, active; section submitted / resubmitted / verified)
 *   • "Awaiting verification"       → AMBER  (verification_in_progress,
 *     pending_approval; section under_review — the only waiting states)
 *   • "Needs correction"            → RED    (needs_correction)
 *   • not started / in progress     → NEUTRAL / BLUE
 *
 * Dependency-free (plain constants) — safe to import from client components,
 * API routes and Edge middleware alike. Tone keys are the badge classes used
 * by emp-ui's Badge (`b-gray`, `b-blue`, `b-amber`, `b-green`, `b-red`,
 * `b-purple`).
 */

export type StatusTone = 'gray' | 'blue' | 'amber' | 'green' | 'red' | 'purple';

/** employees.lifecycleStatus → tone (keys lowercase; unknown → gray). */
export const LIFECYCLE_STATUS_TONES: Record<string, StatusTone> = {
  draft: 'gray',
  pending_joining: 'gray',
  invitation_sent: 'blue',
  profile_in_progress: 'blue',
  submitted_for_verification: 'green',
  verification_in_progress: 'amber',
  needs_correction: 'red',
  resubmitted: 'green',
  pending_approval: 'amber',
  active: 'green',
  exited: 'gray',
  // BUG_483 — honest invite-failure state shown on the Employees list.
  invite_failed: 'red',
};

/** EmployeeProfileSection.status → tone. */
export const SECTION_STATUS_TONES: Record<string, StatusTone> = {
  not_started: 'gray',
  in_progress: 'blue',
  submitted: 'green',
  under_review: 'amber',
  verified: 'green',
  needs_correction: 'red',
  resubmitted: 'green',
};

export function lifecycleTone(status?: string | null): StatusTone {
  return LIFECYCLE_STATUS_TONES[String(status || '').toLowerCase()] || 'gray';
}

export function sectionTone(status?: string | null): StatusTone {
  return SECTION_STATUS_TONES[String(status || '').toLowerCase()] || 'gray';
}
