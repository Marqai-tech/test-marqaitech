/**
 * First-login password change — when may the current-password check be skipped?
 *
 * Background (user report: "when he tries to update his password it shows
 * 'please enter the password'"): HR issues a temporary password, the joiner
 * signs in with it (POST /api/auth/login verifies the bcrypt hash and issues
 * the session JWT) and the client forces /set-new-password. That screen used
 * to demand the temporary password AGAIN from a sessionStorage stash; when the
 * stash was missing (refresh in a new tab, invitation-link login, blocked
 * storage) the joiner could never get past "Enter the temporary password from
 * your email", and POST /api/auth/change-password answered 400 "Current
 * password and new password are required" even though the password had been
 * verified seconds earlier at login.
 *
 * Rule (enforced on the server, used by the client for its UI):
 *   • currentPassword present            → 'verify' (bcrypt check, as before)
 *   • currentPassword EMPTY and the account still carries mustChangePassword
 *                                         → 'trusted_first_login' — the sign-in
 *                                           proved the temporary password, so
 *                                           the change proceeds without it
 *   • anything else                      → 'required' (400 "Enter your current
 *                                           password")
 *
 * Pure module (no imports) so the API route, the page and a Bun check all
 * share the same decision.
 */

export type CurrentPasswordDecision = 'verify' | 'trusted_first_login' | 'required';

export const ENTER_CURRENT_PASSWORD_MESSAGE = 'Enter your current password';

export function decideCurrentPasswordCheck(input: {
  currentPassword: string | null | undefined;
  mustChangePassword: boolean | null | undefined;
}): CurrentPasswordDecision {
  if (String(input.currentPassword || '')) return 'verify';
  return input.mustChangePassword === true ? 'trusted_first_login' : 'required';
}
