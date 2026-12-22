/**
 * getEmployeeDisplayName — THE single source of truth for rendering a
 * human-readable employee name anywhere in the HRMS (Issue 4).
 *
 * Why: names were assembled ad-hoc (`${firstName} ${lastName}`.trim(),
 * `user.name`, email prefixes, "Guest", "Colleague", raw ids) in a dozen
 * places — MiroTalk join payloads (video tiles), callToken JWTs, Windows
 * push titles, incoming-call modals and chat typing indicators. Any record
 * with a missing/malformed field leaked an email, a raw id or "Guest" into
 * the UI. This helper encodes the ONE canonical precedence chain:
 *
 *   1. full_name / fullName                       (pre-assembled full name)
 *   2. [first_name, last_name] / [firstName, lastName].filter(Boolean).join(' ')
 *   3. name — ONLY when it does not look like an email (contains '@')
 *   4. formatted email prefix (user.email.split('@')[0])
 *   5. '' — caller decides the final fallback ('Guest', 'Colleague', …)
 *
 * Isomorphic (no DOM / no node APIs) so the SAME function runs in Next.js
 * route handlers, the realtime service context and client components.
 */

export interface DisplayNameUser {
  full_name?: string | null;
  fullName?: string | null;
  first_name?: string | null;
  firstName?: string | null;
  last_name?: string | null;
  lastName?: string | null;
  name?: string | null;
  email?: string | null;
}

/** True when a string is safe to show as a person's name. */
function isPresentable(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  return v.length > 0;
}

export function getEmployeeDisplayName(user: DisplayNameUser | null | undefined): string {
  if (!user) return '';

  // 1. Explicit full-name fields.
  if (isPresentable(user.full_name)) return (user.full_name as string).trim();
  if (isPresentable(user.fullName)) return (user.fullName as string).trim();

  // 2. First + last (snake_case then camelCase), skipping empty halves.
  const snake = [user.first_name, user.last_name].filter(isPresentable).join(' ').trim();
  if (snake) return snake;
  const camel = [user.firstName, user.lastName].filter(isPresentable).join(' ').trim();
  if (camel) return camel;

  // 3. `name` — but never an email address (legacy rows sometimes store it).
  if (isPresentable(user.name) && !(user.name as string).includes('@')) {
    return (user.name as string).trim();
  }

  // 4. Formatted email local-part ("rahul.sharma" → "rahul.sharma"; the UI
  //    layer may title-case it, but we never invent names here).
  if (isPresentable(user.email) && (user.email as string).includes('@')) {
    return (user.email as string).split('@')[0].trim();
  }

  return '';
}

/** Convenience wrapper with the conventional UI fallback. */
export function getEmployeeDisplayNameOr(user: DisplayNameUser | null | undefined, fallback: string): string {
  return getEmployeeDisplayName(user) || fallback;
}
