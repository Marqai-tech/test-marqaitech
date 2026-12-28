/**
 * Employee policy assignment helpers shared by
 *   • PUT /api/employees/[id]/policies   (profile → Policies tab)
 *   • the Transfer module (BUG_519/BUG_520 — "Apply new leave & attendance
 *     policy" on final approval) so a transfer assigns policies exactly the
 *     way the established policy-assignment API stores them:
 *
 *   - Employee.leavePolicyId / attendancePolicyId (the mapped policy ids)
 *   - Employee.leavePolicyIds (runtime TEXT column — multiple leave policies
 *     as a JSON array; the first id is mirrored into leavePolicyId)
 *   - LeavePolicyRule.employeeIds — when an id references a Leave Setup
 *     "policy card" (LeavePolicyRule) rather than a Policy document, the rule's
 *     employee list is synced so the rule's leave types apply on Apply Leave
 *     (leave-policy-resolver scores an employee-specific rule highest)
 *
 * Tenant-DB safe: every write has a raw-SQL fallback (the established pattern
 * for tenant DBs with schema drift).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PolicyAssignmentInput {
  leavePolicyId?: string | null;
  attendancePolicyId?: string | null;
  /** Explicit list (JSON array) — when given it wins over leavePolicyId */
  leavePolicyIds?: string[] | string | null;
  /** Do not touch the leave mapping when false (attendance-only update) */
  includeLeave?: boolean;
  /** false → only Employee.leavePolicyId is written (no multi-policy column /
   *  LeavePolicyRule sync) — the legacy single-id behaviour of the policies PUT */
  syncLeavePolicyIds?: boolean;
}

export interface PolicyAssignmentResult {
  leavePolicyId: string | null;
  attendancePolicyId: string | null;
  leavePolicyIds: string[] | null;
  /** LeavePolicyRule cards the employee was added to / removed from */
  ruleCardsAdded: string[];
  ruleCardsRemoved: string[];
}

const parseIds = (v: string | string[] | null | undefined): string[] => {
  if (Array.isArray(v)) return v.map(String);
  try {
    const a = typeof v === 'string' ? JSON.parse(v) : v;
    return Array.isArray(a) ? a.map(String) : [];
  } catch { return []; }
};

/**
 * Write the mapping onto the employee record and sync the LeavePolicyRule
 * employee lists (BUG_255 semantics of the policies PUT).
 */
export async function assignEmployeePolicies(
  db: any,
  employeeId: string,
  input: PolicyAssignmentInput,
): Promise<PolicyAssignmentResult> {
  const includeLeave = input.includeLeave !== false;
  let leaveIds: string[] | null = null;
  let leavePolicyId: string | null = null;
  if (includeLeave) {
    if (input.leavePolicyIds !== undefined && input.leavePolicyIds !== null) {
      leaveIds = parseIds(input.leavePolicyIds);
      leavePolicyId = leaveIds[0] || null;
    } else if (input.leavePolicyId !== undefined) {
      leavePolicyId = input.leavePolicyId ? String(input.leavePolicyId) : null;
      leaveIds = leavePolicyId ? [leavePolicyId] : null;
    }
  }
  const attendancePolicyId = input.attendancePolicyId !== undefined
    ? (input.attendancePolicyId ? String(input.attendancePolicyId) : null)
    : undefined;

  const updateData: Record<string, unknown> = {};
  // Leave mapping is written only when the caller provided a leave input
  // (a null leave id clears the mapping — same semantics as the policies PUT).
  if (includeLeave && (input.leavePolicyIds !== undefined || input.leavePolicyId !== undefined)) {
    updateData.leavePolicyId = leavePolicyId;
  }
  if (attendancePolicyId !== undefined) updateData.attendancePolicyId = attendancePolicyId;
  if (Object.keys(updateData).length > 0) {
    try {
      await db.employee.update({ where: { id: employeeId }, data: updateData });
    } catch {
      const sets: string[] = [];
      const params: unknown[] = [];
      let p = 1;
      if ('leavePolicyId' in updateData) { sets.push(`"leavePolicyId" = $${p++}`); params.push(updateData.leavePolicyId); }
      if ('attendancePolicyId' in updateData) { sets.push(`"attendancePolicyId" = $${p++}`); params.push(updateData.attendancePolicyId); }
      params.push(employeeId);
      await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE "id" = $${p}`, ...params);
    }
  }

  // leavePolicyIds runtime column + LeavePolicyRule employeeIds sync
  if (includeLeave && leaveIds !== null && input.syncLeavePolicyIds !== false) {
    try { await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "leavePolicyIds" TEXT`); } catch { /* exists */ }
    try { await db.$executeRawUnsafe(`UPDATE "Employee" SET "leavePolicyIds" = $1 WHERE "id" = $2`, JSON.stringify(leaveIds), employeeId); } catch (e) { console.warn('[transfer-policies] leavePolicyIds update failed:', e); }
    const ruleCardsAdded: string[] = [];
    const ruleCardsRemoved: string[] = [];
    try {
      if (leaveIds.length > 0) {
        const ruleRows: Array<{ id: string; employeeIds: string | null; name?: string }> = await db.$queryRawUnsafe(
          `SELECT id, "employeeIds" FROM "LeavePolicyRule" WHERE id = ANY($1::text[])`, leaveIds,
        ).catch(() => []);
        for (const r of ruleRows) {
          const current = parseIds(r.employeeIds);
          const nextIds = current.includes(employeeId) ? current : [...current, employeeId];
          if (JSON.stringify(nextIds) !== JSON.stringify(current)) {
            await db.$executeRawUnsafe(`UPDATE "LeavePolicyRule" SET "employeeIds" = $1 WHERE id = $2`, JSON.stringify(nextIds), r.id).catch(() => null);
            ruleCardsAdded.push(r.id);
          }
        }
        // Rules that previously included this employee but are no longer selected lose the assignment.
        const staleRows: Array<{ id: string; employeeIds: string | null }> = await db.$queryRawUnsafe(
          `SELECT id, "employeeIds" FROM "LeavePolicyRule" WHERE "employeeIds" LIKE $1 AND id <> ALL($2::text[])`,
          `%"${employeeId}"%`, leaveIds,
        ).catch(() => []);
        for (const r of staleRows) {
          const current = parseIds(r.employeeIds);
          const nextIds = current.filter(x => x !== employeeId);
          if (nextIds.length !== current.length) {
            await db.$executeRawUnsafe(`UPDATE "LeavePolicyRule" SET "employeeIds" = $1 WHERE id = $2`, JSON.stringify(nextIds), r.id).catch(() => null);
            ruleCardsRemoved.push(r.id);
          }
        }
      }
    } catch (e) {
      console.warn('[transfer-policies] LeavePolicyRule employeeIds sync failed (non-fatal):', e);
    }
    return { leavePolicyId, attendancePolicyId: attendancePolicyId === undefined ? null : attendancePolicyId, leavePolicyIds: leaveIds, ruleCardsAdded, ruleCardsRemoved };
  }
  return { leavePolicyId, attendancePolicyId: attendancePolicyId === undefined ? null : attendancePolicyId, leavePolicyIds: null, ruleCardsAdded: [], ruleCardsRemoved: [] };
}

/**
 * BUG_520 — "Leave balance on transfer" rule applied to the employee's
 * current-year LeaveBalance rows through the leave ledger (immutable history):
 *   • 'Carry forward as-is'       → balances untouched (recorded in the audit)
 *   • 'Carry forward (pro-rated)' → the available days are flagged as carried
 *                                   forward (LeaveBalance.carryForward = remaining)
 *                                   so the new policy's carry-forward cap applies
 *                                   at year end
 *   • 'Encash & reset'            → remaining days posted as 'encash' ledger
 *                                   entries (remaining → 0; the payout itself
 *                                   runs through payroll)
 * Returns readable lines for the audit trail.
 */
export async function applyLeaveBalanceRuleOnTransfer(db: any, params: {
  employeeId: string;
  rule: string;
  actorId: string | null;
  transferId: string;
  year?: number;
}): Promise<string[]> {
  const lines: string[] = [];
  const rule = String(params.rule || 'Carry forward (pro-rated)');
  if (/as-is/i.test(rule)) return ['Leave balance carried forward as-is (no change to the balances)'];
  const year = params.year || new Date().getFullYear();
  let rows: Array<{ id: string; leaveTypeId: string; remaining: number | string | null; carryForward: number | string | null }> = [];
  try {
    rows = await db.$queryRawUnsafe(
      `SELECT b."id", b."leaveTypeId", b."remaining", b."carryForward", COALESCE(lt."name", lt."code", '') AS "leaveTypeName"
       FROM "LeaveBalance" b LEFT JOIN "LeaveType" lt ON lt."id" = b."leaveTypeId"
       WHERE b."employeeId" = $1 AND b."year" = $2`, params.employeeId, year,
    );
  } catch (e) {
    console.warn('[transfer-policies] balance read failed:', e);
    return lines;
  }
  for (const b of rows) {
    const remaining = Number(b.remaining) || 0;
    if (remaining <= 0) continue;
    try {
      if (/encash/i.test(rule)) {
        const { appendLedgerEntry } = await import('@/lib/leave-ledger');
        await appendLedgerEntry(db, {
          employeeId: params.employeeId, leaveTypeId: b.leaveTypeId, year,
          transactionType: 'encash', days: -remaining,
          sourceType: 'transfer', sourceId: params.transferId,
          reason: 'Leave balance encashed & reset on transfer (policy: Encash & reset)',
          createdBy: params.actorId || undefined,
        });
        lines.push(`${remaining} day(s) encashed & reset (${(b as any).leaveTypeName || b.leaveTypeId})`);
      } else {
        await db.$executeRawUnsafe(
          `UPDATE "LeaveBalance" SET "carryForward" = GREATEST(COALESCE("carryForward", 0), COALESCE("remaining", 0)), "updatedAt" = NOW() WHERE "id" = $1`, b.id,
        );
        lines.push(`${remaining} day(s) carried forward (pro-rated) under the new policy (${(b as any).leaveTypeName || b.leaveTypeId})`);
      }
    } catch (e) {
      console.warn('[transfer-policies] balance rule failed for row', b.id, e);
    }
  }
  if (!lines.length) lines.push(remainingSummary(rows));
  return lines;
}

function remainingSummary(rows: Array<{ remaining: number | string | null }>): string {
  const total = rows.reduce((s, r) => s + (Number(r.remaining) || 0), 0);
  return `No leave balance rows with remaining days for the current year (total remaining across rows: ${total})`;
}

/**
 * BUG_518/BUG_520 — re-route an employee's PENDING leave approvals to the
 * approver their CURRENT tier resolves to now (i.e. the new reporting manager),
 * using the leave workflow's own tier resolver (resolveApproverForTier in
 * lib/leave-workflow). Only reporting-manager-relative tiers move — a tier
 * that resolves to a specific user / HR keeps its audience. Legacy requests
 * without a tier snapshot fall back to the reporting manager's userId.
 *
 *   onlyIfApproverWasUserId — when set, a request is touched only while that
 *   user is the current approver (the "transfer pending approvals of reportees"
 *   case: the transferring manager's own queue).
 * Returns readable audit lines.
 */
export async function reroutePendingLeaveApprovals(db: any, params: {
  employeeId: string;
  tenantId: string;
  onlyIfApproverWasUserId?: string | null;
  reason?: string;
}): Promise<string[]> {
  const lines: string[] = [];
  let rows: Array<{ id: string; currentApproverId: string | null; workflowStage: string | null; workflowConfigSnapshot: string | null }> = [];
  try {
    rows = await db.$queryRawUnsafe(
      `SELECT "id", "currentApproverId", "workflowStage", "workflowConfigSnapshot" FROM "LeaveRequest" WHERE "employeeId" = $1 AND "status" = 'pending'`,
      params.employeeId,
    );
  } catch (e) {
    console.warn('[transfer-policies] pending leave read failed:', e);
    return lines;
  }
  if (!rows.length) return lines;
  type TierResolver = (dbArg: any, employeeId: string, tenantId: string, tier: { tier: number; approverType?: string }) => Promise<string | null>;
  let resolveTier: TierResolver | null = null;
  try {
    const mod = await import('@/lib/leave-workflow');
    resolveTier = mod.resolveApproverForTier as unknown as TierResolver;
  } catch { /* legacy fallback below */ }
  const mgrRows = await db.$queryRawUnsafe(
    `SELECT m."userId" FROM "Employee" e LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId" WHERE e."id" = $1 LIMIT 1`, params.employeeId,
  ).catch(() => [] as Array<{ userId: string | null }>);
  const legacyApprover = mgrRows?.[0]?.userId || null;

  let moved = 0;
  for (const r of rows) {
    if (params.onlyIfApproverWasUserId && r.currentApproverId !== params.onlyIfApproverWasUserId) continue;
    let next: string | null = null;
    let tierNo: number | null = null;
    try {
      const snap = r.workflowConfigSnapshot ? JSON.parse(r.workflowConfigSnapshot) : null;
      const tiers: Array<{ tier: number }> = Array.isArray(snap?.config?.tiers) ? snap.config.tiers : [];
      const m = /^tier_(\d+)_review$/.exec(String(r.workflowStage || ''));
      tierNo = m ? Number(m[1]) : null;
      const tier = tierNo !== null ? tiers.find(t => Number(t.tier) === tierNo) || null : null;
      if (resolveTier && tier) next = await resolveTier(db, params.employeeId, params.tenantId, tier);
      else if (resolveTier && tiers[0]) next = await resolveTier(db, params.employeeId, params.tenantId, tiers[0]);
      else next = legacyApprover;
    } catch { next = legacyApprover; }
    if (!next || next === r.currentApproverId) continue;
    try {
      await db.$executeRawUnsafe(`UPDATE "LeaveRequest" SET "currentApproverId" = $1, "updatedAt" = NOW() WHERE "id" = $2`, next, r.id);
      if (tierNo !== null) {
        await db.$executeRawUnsafe(
          `UPDATE "LeaveApprovalStep" SET "approverUserId" = $1 WHERE "leaveRequestId" = $2 AND "tier" = $3 AND "action" IS NULL`,
          next, r.id, tierNo,
        ).catch(() => null);
      }
      moved += 1;
    } catch (e) {
      console.warn('[transfer-policies] leave approval re-route failed for', r.id, e);
    }
  }
  if (moved) lines.push(`${moved} pending leave approval(s) re-routed to the current reporting manager${params.reason ? ` (${params.reason})` : ''}`);
  return lines;
}

/* ─── BUG_317 — designation move filter (Transfer = lateral, Promotion = up) ──
 * Shared by /employees/transfer and /employees/promotion:
 *   • lateral   — same grade LEVEL only (a Junior Tester can no longer move to
 *                 Senior Tester, which is a higher rung)
 *   • promotion — strictly HIGHER designations only. In the Designation master
 *                 a LOWER level number is a HIGHER rung (level 1 = top), which
 *                 matches the ladder the growth-path / promotion screens use.
 * When the master rows carry no level, a seniority-keyword score is used as the
 * fallback heuristic (trainee/intern/junior → assistant/executive → senior/lead
 * → principal/manager → head/director/chief/vp/president).
 */
export interface MoveDesignation {
  title: string;
  level?: number | null;
  minSalary?: number | null;
  maxSalary?: number | null;
}

export type MoveKind = 'lateral' | 'promotion';

/** Rough seniority score (higher = more senior) for masters without levels. */
export function designationSeniorityScore(title: string): number {
  const t = String(title || '').toLowerCase();
  if (!t) return 0;
  if (/\b(intern|trainee|apprentice|entry)\b/.test(t)) return 0;
  if (/\b(junior|jr\.?|assistant|asst\.?|associate)\b/.test(t)) return 1;
  if (/\b(executive|officer|analyst|engineer|tester|developer|specialist)\b/.test(t)) return 2;
  if (/\b(senior|sr\.?|lead|principal)\b/.test(t)) return 3;
  if (/\b(supervisor|manager|consultant|architect)\b/.test(t)) return 4;
  if (/\b(head|director|vp|vice president|avp|general manager|gm)\b/.test(t)) return 5;
  if (/\b(chief|president|cxo|ceo|coo|cio|cto|cfo|md|managing director)\b/.test(t)) return 6;
  return 2;
}

/**
 * Filter the designation master for a transfer (lateral) or promotion (up) move.
 * `current` carries the employee's CURRENT designation title and numeric grade
 * level (from the Designation master — prefer the level whenever available).
 */
export function filterDesignationsForMove<T extends MoveDesignation>(
  all: T[],
  current: { title?: string | null; level?: number | null },
  mode: MoveKind,
): T[] {
  const curTitle = String(current?.title || '').trim();
  const curLevel = Number(current?.level);
  const hasLevel = Number.isFinite(curLevel) && curLevel > 0;
  const notSame = (d: T) => !curTitle || String(d.title).trim().toLowerCase() !== curTitle.toLowerCase();

  if (hasLevel) {
    if (mode === 'lateral') return all.filter((d) => notSame(d) && Number(d.level) === curLevel);
    // promotion — a lower level number is a higher rung (level 1 = top)
    return all.filter((d) => notSame(d) && Number.isFinite(Number(d.level)) && Number(d.level) > 0 && Number(d.level) < curLevel);
  }

  // No levels on the master — seniority-keyword fallback.
  const curScore = designationSeniorityScore(curTitle);
  if (mode === 'lateral') {
    // Same seniority band; never offer a known-higher title (HRMS_BUG_317).
    const sameBand = all.filter((d) => notSame(d) && designationSeniorityScore(d.title) === curScore);
    if (sameBand.length) return sameBand;
    // Nothing shares the band — at least strip every clearly-higher title.
    return all.filter((d) => notSame(d) && designationSeniorityScore(d.title) <= curScore);
  }
  const higher = all.filter((d) => notSame(d) && designationSeniorityScore(d.title) > curScore);
  if (higher.length) return higher;
  // Unknown current title (score 0): anything except trainee/junior grades.
  return curTitle ? [] : all.filter((d) => designationSeniorityScore(d.title) > 0);
}

/* ─── BUG_316 — active-employee gate for the Transfer / Promotion pickers ──
 * Client-side mirror of the server NOT EXISTS rule (see eligibleEmployees in
 * the transfer / promotion APIs): only active, joined, not-separated
 * employees may be moved or promoted. */
const SEPARATED_STATUSES = ['inactive', 'terminated', 'resigned', 'exited', 'relieved'];

export function isMoveEligibleEmployee(e: Record<string, unknown> | null | undefined): boolean {
  if (!e || typeof e !== 'object') return false;
  const status = String(e.status ?? '').toLowerCase();
  const empStatus = String(e.employeeStatus ?? '').toLowerCase();
  if (SEPARATED_STATUSES.includes(status) || SEPARATED_STATUSES.includes(empStatus)) return false;
  if (status && !['active', 'on_leave', 'working', 'probation'].includes(status)) return false;
  const doj = e.dateOfJoining ? new Date(String(e.dateOfJoining)) : null;
  if (doj && !isNaN(doj.getTime()) && doj.getTime() > Date.now()) return false;
  return true;
}

/**
 * BUG_520 — "Attendance cut-off": the date from which attendance is counted
 * under the new branch / attendance policy.
 *   'Effective date'        → the transfer date itself
 *   'End of payroll month'  → the 1st of the month after the effective date
 */
export function attendanceCutOffDate(cutOff: string | null | undefined, effectiveDate: string | null | undefined): { date: string; label: string } {
  const eff = new Date(String(effectiveDate || '').slice(0, 10) + 'T00:00:00');
  const base = isNaN(eff.getTime()) ? new Date() : eff;
  if (/payroll month/i.test(String(cutOff || ''))) {
    const d = new Date(base.getFullYear(), base.getMonth() + 1, 1);
    return { date: d.toISOString().slice(0, 10), label: 'End of payroll month' };
  }
  return { date: `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`, label: 'Effective date' };
}
