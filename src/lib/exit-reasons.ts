/**
 * Exit reasons master — HRMS_BUG_564 / HRMS_BUG_593
 *
 * The `exit_reason` master carries BOTH separation lists, told apart by the
 * item code: 'Voluntary' = resignation reasons (employee side, "My
 * Resignation"), 'Involuntary' = termination types (HR side, "Employee
 * Termination"). Both pickers draw from the SAME master so HR edits it in one
 * place, and this module keeps every list clean on the way out:
 *
 *   • each reason appears once (case-insensitive de-duplication)
 *   • 'Unknown' is never offered (the reason is mandatory on both forms)
 *   • 'Performance' and the other involuntary grounds never reach the
 *     resignation list (HRMS_BUG_593)
 *
 * Dependency-free (client-safe): imported by the dashboard pages and by the
 * API routes that validate the submitted reason.
 */

export const RESIGNATION_REASONS: readonly string[] = [
  'Better opportunity',
  'Higher studies',
  'Relocation',
  'Personal / family',
  'Work-life balance',
  'Manager relationship',
  'Compensation',
  'Career growth',
];

export const TERMINATION_TYPES: readonly string[] = [
  'Performance',
  'Misconduct',
  'Redundancy / Restructuring',
  'Absconding',
  'Non-performance during probation',
  'Other',
];

export interface ExitReasonItem {
  name: string;
  code?: string | null;
  extra?: string | null;
  status?: string | null;
}

export interface ExitReasonLists {
  /** Resignation reasons (employee side). */
  resignation: string[];
  /** Termination types (HR side). */
  termination: string[];
}

const VOLUNTARY_CODES = new Set(['voluntary', 'resignation', 'resignation reason']);
const INVOLUNTARY_CODES = new Set(['involuntary', 'termination', 'termination type']);
const INVOLUNTARY_HINT = /(misconduct|performance|abscond|redundan|restructur|terminat|layoff|policy violation|probation failure|contract end)/i;

function cleanName(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Split exit-reason master rows into the two clean lists. Items without a
 * classification code are matched against the canonical lists by name; a
 * custom row that matches neither goes to the list its wording suggests
 * (involuntary keywords → termination types, everything else → resignation
 * reasons) so HR's own entries are never lost.
 */
export function splitExitReasons(items: ExitReasonItem[] | null | undefined): ExitReasonLists {
  const resignation: string[] = [];
  const termination: string[] = [];
  const seen = new Set<string>();
  const pushOnce = (list: string[], name: string) => {
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push(name);
  };
  for (const raw of items || []) {
    const status = String(raw?.status ?? 'active').toLowerCase();
    if (status && status !== 'active') continue;
    const name = cleanName(raw?.name);
    const key = name.toLowerCase();
    if (!name || key === 'unknown' || key === 'n/a' || key === 'none') continue;
    const code = cleanName(raw?.code).toLowerCase();
    const extra = cleanName(raw?.extra).toLowerCase();
    if (VOLUNTARY_CODES.has(code) || VOLUNTARY_CODES.has(extra)) { pushOnce(resignation, name); continue; }
    if (INVOLUNTARY_CODES.has(code) || INVOLUNTARY_CODES.has(extra)) { pushOnce(termination, name); continue; }
    if (RESIGNATION_REASONS.some((r) => r.toLowerCase() === key)) { pushOnce(resignation, name); continue; }
    if (TERMINATION_TYPES.some((t) => t.toLowerCase() === key)) { pushOnce(termination, name); continue; }
    if (INVOLUNTARY_HINT.test(name)) pushOnce(termination, name);
    else pushOnce(resignation, name);
  }
  return { resignation, termination };
}

/** Canonical fallback lists for a picker while the master loads / is empty. */
export function resignationReasonsOr(items: ExitReasonItem[] | null | undefined): string[] {
  const lists = splitExitReasons(items);
  return lists.resignation.length ? lists.resignation : [...RESIGNATION_REASONS];
}

export function terminationTypesOr(items: ExitReasonItem[] | null | undefined): string[] {
  const lists = splitExitReasons(items);
  return lists.termination.length ? lists.termination : [...TERMINATION_TYPES];
}

/**
 * Server-side validation (HRMS_BUG_593): a submitted reason is mandatory,
 * must not be 'Unknown', and — when the tenant's master has the list — must
 * be one of the offered reasons for that side. Returns the error text or null.
 */
export function validateExitReason(
  side: 'resignation' | 'termination',
  reason: unknown,
  items: ExitReasonItem[] | null | undefined,
): string | null {
  const value = cleanName(reason);
  if (!value) return side === 'resignation' ? 'Please select a reason category.' : 'Please select a termination type.';
  if (['unknown', 'n/a', 'none'].includes(value.toLowerCase())) return `"${value}" is not an accepted ${side === 'resignation' ? 'resignation reason' : 'termination type'} — pick one from the list.`;
  const lists = splitExitReasons(items);
  const allowed = side === 'resignation' ? lists.resignation : lists.termination;
  if (!allowed.length) return null; // master empty — nothing to enforce against
  const ok = allowed.some((r) => r.toLowerCase() === value.toLowerCase());
  if (ok) return null;
  return `"${value}" is not in the configured ${side === 'resignation' ? 'resignation reasons' : 'termination types'} — pick one from the list.`;
}

/** Maps a submitted value onto the master's exact spelling (case/slash tolerant). */
export function matchExitReason(items: ExitReasonItem[] | null | undefined, value: unknown): string | null {
  const key = cleanName(value).toLowerCase().replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ');
  if (!key) return null;
  for (const raw of items || []) {
    const name = cleanName(raw?.name);
    const k = name.toLowerCase().replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ');
    if (k === key) return name;
  }
  return null;
}
