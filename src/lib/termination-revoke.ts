/**
 * Termination revoke rule (termination: remove Last Working Day field + revoke flow).
 *
 * A termination request may be revoked by its requester / HR while it is still
 * revocable:
 *   • status 'pending' at ANY approval level — nothing has taken effect yet;
 *   • status 'approved' / 'processing' whose effective date (terminationDate,
 *     falling back to lastWorkingDate) is still in the future.
 *
 * Once the effective date has arrived the exit auto-actions sweep finalizes the
 * record (employee → terminated, lifecycle exited), so revoking is refused
 * ("Termination already effective"). Rejected / completed / revoked rows are
 * terminal states and never revocable.
 *
 * Dependency-free (plain TS) so the API route, the client page and a unit
 * check can all import it.
 */

export type RevocableTerminationRow = {
  status?: string | null;
  terminationDate?: string | Date | null;
  lastWorkingDate?: string | Date | null;
};

/** Effective instant of a termination row (terminationDate, else lastWorkingDate); NaN when unknown. */
export function terminationEffectiveAt(row: RevocableTerminationRow): number {
  const raw = row.terminationDate ?? row.lastWorkingDate;
  const dt = raw ? new Date(raw as string | Date) : null;
  return dt && !isNaN(dt.getTime()) ? dt.getTime() : NaN;
}

export function canRevokeTermination(row: RevocableTerminationRow, now: Date = new Date()): boolean {
  const status = String(row.status || '').toLowerCase();
  if (status === 'pending') return true;
  if (status !== 'approved' && status !== 'processing') return false;
  const effectiveAt = terminationEffectiveAt(row);
  if (isNaN(effectiveAt)) return false; // unknown date → treat as effective (conservative)
  // Same instant comparison as the exit sweep (`terminationDate <= NOW()` acts):
  // the moment the sweep would finalize the row, revoking is no longer possible.
  return effectiveAt > now.getTime();
}

/**
 * BUG_614 — Revoke / Reinstate of a termination that has ALREADY taken effect.
 * The row reached 'completed' (the termination date arrived and the exit
 * finalization ran: employee → terminated, lifecycle exited, portal access
 * removed). Management approval — HR / admin directly, or through the
 * employee's APPROVED revocation request — reinstates the employee: the SAME
 * employee ID keeps its history, the status goes back to Active, portal access
 * is restored and every step is logged. Rejected / already-revoked rows stay
 * terminal.
 */
export function canReinstateTermination(row: RevocableTerminationRow, _now: Date = new Date()): boolean {
  return String(row.status || '').toLowerCase() === 'completed';
}

/**
 * HRMS_BUG_298 — the EMPLOYEE's own revocation request (ask HR to revoke).
 * Narrower than `canRevokeTermination`: the termination must already be
 * APPROVED (or processing) but not yet effective. A pending request is still
 * HR's / the approvers' to reject, and terminal rows are final; a pending
 * employee request is tracked on the row (revokeRequest.status) by the API.
 */
export function canRequestTerminationRevocation(row: RevocableTerminationRow, now: Date = new Date()): boolean {
  const status = String(row.status || '').toLowerCase();
  if (status !== 'approved' && status !== 'processing') return false;
  return canRevokeTermination(row, now);
}

/** Roles that may revoke ANY revocable termination (HR / admin audience). */
export const TERMINATION_REVOKE_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'];

export function roleCanRevokeTermination(role?: string | null): boolean {
  return TERMINATION_REVOKE_ROLES.includes(String(role || ''));
}
