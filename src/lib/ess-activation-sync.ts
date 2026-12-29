/**
 * ESS activation sync — HRMS_BUG_292
 *
 * "New employee sets password on first login → 'Account not activated'
 * although Employee status Active."
 *
 * Add Employee creates the joiner with employees.status = 'active' (the status
 * HR sees in the Directory) but lifecycleStatus = 'pending_joining', and the
 * ESS gate (src/lib/ess-gate.ts) only trusts lifecycleStatus. The joiner logs
 * in with the HR-issued temporary password, is forced to set a new one
 * (BUG_352 → /set-new-password → POST /api/auth/change-password) and from
 * there every module answered 403 { code: NOT_ACTIVATED }.
 *
 * This helper runs AFTER a successful first-login password change and syncs
 * the account activation with the employee status — through the canonical
 * lifecycle transition (history row + activatedAt), so HR's Onboarding
 * Tracker shows what happened. The decision itself (which rows qualify) is
 * the pure `shouldActivateOnPasswordSet` in ess-gate.ts: only an employee
 * whose status is 'active' and whose lifecycle has not entered HR
 * verification is activated; everyone genuinely not activated stays gated.
 */

import type { PrismaClient } from '@/generated/prisma/client';
import { transitionLifecycle } from '@/lib/employee-lifecycle';
import { shouldActivateOnPasswordSet } from '@/lib/ess-gate';

export type EssActivationSyncResult =
  | { activated: false; reason: 'no_employee' | 'not_eligible' | 'transition_failed'; employeeId?: string }
  | { activated: true; employeeId: string };

export async function syncEssActivationOnPasswordSet(
  db: Pick<PrismaClient, 'employee'>,
  userId: string,
  opts: { actorName?: string | null } = {}
): Promise<EssActivationSyncResult> {
  const employee = await db.employee.findFirst({
    where: { userId },
    select: { id: true, status: true, lifecycleStatus: true },
  });
  if (!employee) return { activated: false, reason: 'no_employee' };

  if (!shouldActivateOnPasswordSet(employee.status, employee.lifecycleStatus)) {
    return { activated: false, reason: 'not_eligible', employeeId: employee.id };
  }

  try {
    await transitionLifecycle(db as unknown as PrismaClient, employee.id, 'active', {
      actorUserId: userId,
      actorName: opts.actorName ?? 'Employee (first login)',
      reason: 'first_login_password_set',
      remarks: 'Account activated when the employee set their own password on first login (HR-issued credentials, employee status Active)',
    });
    return { activated: true, employeeId: employee.id };
  } catch {
    // Invalid transition (e.g. the lifecycle moved on concurrently) — the gate
    // keeps protecting the account; never fail the password change for this.
    return { activated: false, reason: 'transition_failed', employeeId: employee.id };
  }
}
