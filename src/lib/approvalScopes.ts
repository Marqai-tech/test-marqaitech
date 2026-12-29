/**
 * Approval assignment scopes — the dynamic link between
 * /employees/approval-config (EmployeeWorkflowConfig tiers) and:
 *
 *   • GET /api/employees/my-approvals  — who may open the page and which
 *     request types they see (BUG: page was reachable by everyone and admins
 *     saw every request type regardless of assignment)
 *   • lifecycle decision gates (termination / resignation / transfer) —
 *     only the approver configured for the CURRENT tier may act on a record
 *
 * "Assigned to a workflow" means: the user matches at least one tier of the
 * active EmployeeWorkflowConfig for that workflow type (role-based tier or a
 * specific_user / specific_employee tier). reporting_manager tiers are
 * per-record (the employee's manager), so they are reported separately as
 * managerTypes and matched per record.
 *
 * super_admin / tenant_admin / ceo are an override audience — they keep full
 * visibility and can always decide (matches the probation engine's isMDAdmin).
 */
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
import type { ApprovalStepInfo } from '@/lib/approvalEngine';

export interface ApprovalWorkflowMeta {
  type: string;
  label: string;
  apiType: 'update-request' | 'probation' | 'transfer' | 'termination' | 'resignation' | 'activation' | 'promotion';
}

/** Mirrors WF_TYPES on /employees/approval-config. */
export const APPROVAL_WORKFLOW_TYPES: ApprovalWorkflowMeta[] = [
  { type: 'update_profile', label: 'Profile Update', apiType: 'update-request' },
  { type: 'probation_confirmation', label: 'Probation Confirmation', apiType: 'probation' },
  { type: 'transfer', label: 'Transfer', apiType: 'transfer' },
  { type: 'termination', label: 'Termination', apiType: 'termination' },
  { type: 'resignation', label: 'Resignation', apiType: 'resignation' },
  { type: 'employee_activation', label: 'Employee Activation', apiType: 'activation' },
  // BUG_320 — Promotion is a configurable workflow type (approval-config
  // exposes it; the promotion flow starts engine requests for it).
  { type: 'promotion', label: 'Promotion', apiType: 'promotion' },
];

const OVERRIDE_ROLES = ['super_admin', 'tenant_admin', 'ceo'];
/** Same role audience resolveTierApprovers() uses for an hr_admin tier. */
const HR_TIER_ROLES = ['admin', 'hr_admin', 'company_hr_admin', 'tenant_admin', 'ceo'];
const FINANCE_TIER_ROLES = ['finance', 'finance_admin'];

export interface UserApprovalScopes {
  override: boolean;
  isApprover: boolean;
  /** Types where a role-based / specific tier matches this user. */
  staticTypes: string[];
  /** Types whose chain contains a reporting_manager tier (per-record match). */
  managerTypes: string[];
  /** The user's own employee id (for reporting-manager matching). */
  employeeId: string | null;
}

interface DbLike {
  employeeWorkflowConfig?: {
    findFirst: (args: Record<string, unknown>) => Promise<{ config?: string | null } | null>;
  };
  employee: {
    findFirst: (args: Record<string, unknown>) => Promise<{ id: string } | null>;
  };
  /** HRMS_BUG_595 — explicit-member check of a resolved tier audience. */
  user?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<{ id: string }>>;
  };
}

/** Active tier list saved for a workflow type — null when HR never configured it. */
export async function loadActiveWorkflowTiers(
  db: DbLike,
  tenantId: string | null | undefined,
  workflowType: string,
): Promise<WorkflowTier[] | null> {
  if (!tenantId) return null;
  try {
    const cfg = await db.employeeWorkflowConfig?.findFirst?.({
      where: { tenantId, workflowType, isActive: true },
      orderBy: { updatedAt: 'desc' },
    });
    if (!cfg?.config) return null;
    const parsed = JSON.parse(String(cfg.config)) as { tiers?: WorkflowTier[] };
    const tiers = Array.isArray(parsed.tiers) ? parsed.tiers.filter((t) => t && t.approverType) : [];
    return tiers.length ? (tiers as WorkflowTier[]) : null;
  } catch {
    return null;
  }
}

// BUG_513 — scopes are config-driven only. Every process now refuses to start
// when its workflow is not configured (or saved as Draft), so nobody can be
// "assigned" to an unconfigured type: the earlier seed fallback (which mirrored
// the retired hardcoded HR chain) granted My Approvals access and empty type
// chips for workflows that could never produce a request. HR configures the
// workflow first; assignment then follows automatically.

function tierMatchesUser(tier: WorkflowTier, role: string, userId: string, employeeId: string | null): 'static' | 'manager' | null {
  switch (tier.approverType) {
    case 'reporting_manager':
      return 'manager';
    case 'hr_admin':
    // hr_head — legacy alias of hr_admin (BUG_513), same role audience.
    case 'hr_head':
      return HR_TIER_ROLES.includes(role) ? 'static' : null;
    case 'tenant_admin':
    case 'ceo':
      return OVERRIDE_ROLES.includes(role) ? 'static' : null;
    case 'finance':
      return FINANCE_TIER_ROLES.includes(role) ? 'static' : null;
    case 'specific_user':
      return tier.approverUserId && tier.approverUserId === userId ? 'static' : null;
    case 'specific_employee':
      return tier.employeeId && employeeId && tier.employeeId === employeeId ? 'static' : null;
    default:
      return null;
  }
}

/** Which approval workflows is this user assigned to (dynamic, config-driven). */
export async function loadUserApprovalScopes(
  db: DbLike,
  auth: { userId: string; role: string; tenantId?: string | null },
): Promise<UserApprovalScopes> {
  const override = OVERRIDE_ROLES.includes(auth.role);
  let employeeId: string | null = null;
  try {
    const emp = await db.employee.findFirst({ where: { userId: auth.userId }, select: { id: true } });
    employeeId = emp?.id || null;
  } catch { /* non-fatal */ }

  const staticTypes = new Set<string>();
  const managerTypes = new Set<string>();

  for (const meta of APPROVAL_WORKFLOW_TYPES) {
    const saved = await loadActiveWorkflowTiers(db, auth.tenantId, meta.type);
    const tiers: WorkflowTier[] = saved || [];
    for (const tier of tiers) {
      const match = tierMatchesUser(tier, auth.role, auth.userId, employeeId);
      if (match === 'static') staticTypes.add(meta.type);
      if (match === 'manager') managerTypes.add(meta.type);
    }
  }

  return {
    override,
    isApprover: override || staticTypes.size > 0 || managerTypes.size > 0,
    staticTypes: [...staticTypes],
    managerTypes: [...managerTypes],
    employeeId,
  };
}

export interface LifecycleDecisionGate {
  /** false = no active config — caller falls back to its legacy role gate. */
  configured: boolean;
  allowed: boolean;
  /** 1-based index of the tier currently awaiting a decision. */
  tierIndex: number;
  totalTiers: number;
  label: string;
  tiers: WorkflowTier[];
  /** HRMS_BUG_595 — 0-based index of a LATER tier this user is explicitly assigned to (-1 = none). */
  laterTierIndex: number;
}

/**
 * HRMS_BUG_595 — roles that count as EXPLICIT members of a role-based tier.
 * resolveTierApprovers() widens an hr_admin tier to every admin / hr_admin /
 * company_hr_admin / tenant_admin / ceo account (so HR alerts reach everyone);
 * explicit membership ignores that widening — an hr_admin tier counts only
 * for the HR roles, a tenant_admin / ceo tier only for those roles, finance
 * for the finance roles. reporting_manager / specific_* tiers are exact.
 */
export function explicitTierRoles(approverType: string | null | undefined): string[] {
  switch (approverType) {
    case 'hr_admin':
    case 'hr_head':
      return ['admin', 'hr_admin', 'company_hr_admin'];
    case 'tenant_admin':
    case 'ceo':
      return OVERRIDE_ROLES;
    case 'finance':
      return FINANCE_TIER_ROLES;
    default:
      return [];
  }
}

/**
 * HRMS_BUG_595 — is the user an EXPLICIT member of this tier's audience? A
 * Tenant Admin configured as the LATER level is not an approver of the current
 * HR level even though the widened audience lists them.
 * `resolvedUserIds` (optional) lets callers that only know a resolved audience
 * (engine steps) settle the exact-identity tiers.
 */
export async function explicitTierMembership(
  db: DbLike,
  auth: { userId: string; role: string; employeeId?: string | null },
  tier: WorkflowTier | null | undefined,
  employeeId: string | null | undefined,
  resolvedUserIds?: string[],
): Promise<boolean> {
  if (!tier || !tier.approverType) return false;
  switch (tier.approverType) {
    case 'reporting_manager': {
      if (!auth.employeeId || !employeeId) return false;
      try {
        const emp = await db.employee.findFirst({ where: { id: employeeId }, select: { id: true, reportingManagerId: true } }) as unknown as { id: string; reportingManagerId?: string | null } | null;
        return !!emp?.reportingManagerId && emp.reportingManagerId === auth.employeeId;
      } catch { return false; }
    }
    case 'specific_user':
      if (tier.approverUserId) return tier.approverUserId === auth.userId;
      return !!resolvedUserIds?.includes(auth.userId);
    case 'specific_employee':
      if (tier.employeeId) return !!auth.employeeId && tier.employeeId === auth.employeeId;
      return !!resolvedUserIds?.includes(auth.userId);
    default:
      return explicitTierRoles(tier.approverType).includes(auth.role);
  }
}

/**
 * HRMS_BUG_595 — 0-based index of the first tier AFTER the current one that the
 * user is explicitly assigned to (-1 when none). A later-level approver must wait
 * for the earlier levels even when their role is in the override audience.
 */
export async function laterExplicitTierIndex(
  db: Parameters<typeof explicitTierMembership>[0],
  auth: { userId: string; role: string; employeeId?: string | null },
  tiers: WorkflowTier[] | null | undefined,
  employeeId: string | null | undefined,
  currentIndex0: number,
): Promise<number> {
  if (!tiers || !tiers.length) return -1;
  const from = Math.max(0, currentIndex0 + 1);
  for (let i = from; i < tiers.length; i++) {
    if (await explicitTierMembership(db, auth, tiers[i], employeeId)) return i;
  }
  return -1;
}

/** The signed-in user's own Employee id (for reporting-manager / specific-employee tiers). */
export async function employeeIdOfUser(db: DbLike, userId: string): Promise<string | null> {
  try {
    const emp = await db.employee.findFirst({ where: { userId }, select: { id: true } });
    return emp?.id || null;
  } catch { return null; }
}

/**
 * HRMS_BUG_595 — does the RESOLVED (widened) audience of a tier contain at
 * least one user who is an EXPLICIT member of it? When nobody is, the level
 * would dead-end and the override fallback must stay open to admins.
 */
export async function tierHasExplicitMember(
  db: DbLike,
  tier: WorkflowTier | null | undefined,
  resolvedUserIds: string[],
): Promise<boolean> {
  if (!tier || !tier.approverType || !resolvedUserIds.length) return false;
  const roles = explicitTierRoles(tier.approverType);
  if (!roles.length) return true; // reporting_manager / specific tiers resolve to exactly the assigned people
  try {
    const users = await db.user?.findMany({ where: { id: { in: resolvedUserIds.slice(0, 200) }, role: { in: roles } }, select: { id: true } });
    return users ? users.length > 0 : true;
  } catch { return true; }
}

export interface CurrentTierDecision {
  allowed: boolean;
  /** HRMS_BUG_595 — 1-based LATER level the user is assigned to, when they must wait. */
  laterLevel: number | null;
}

/**
 * HRMS_BUG_595 — may the signed-in user decide NOW at the current tier?
 *   • an explicit member of the current tier: yes;
 *   • a user explicitly assigned to a LATER level: no — waits for the earlier
 *     levels (returned as laterLevel), even for the override audience, UNLESS
 *     nobody explicit is assigned to the current level (dead-end guard);
 *   • otherwise the resolved audience / the override audience decide as before.
 */
export async function mayDecideAtCurrentTier(
  db: DbLike,
  auth: { userId: string; role: string; employeeId?: string | null },
  tier: WorkflowTier | null | undefined,
  resolvedUserIds: string[],
  tiers: WorkflowTier[] | null | undefined,
  employeeId: string | null | undefined,
  currentIndex0: number,
): Promise<CurrentTierDecision> {
  if (await explicitTierMembership(db, auth, tier, employeeId, resolvedUserIds)) return { allowed: true, laterLevel: null };
  const override = OVERRIDE_ROLES.includes(auth.role);
  const inAudience = resolvedUserIds.includes(auth.userId);
  const laterIdx = await laterExplicitTierIndex(db, auth, tiers, employeeId, currentIndex0);
  if (laterIdx >= 0) {
    const deadEnd = !(await tierHasExplicitMember(db, tier, resolvedUserIds));
    if (override && deadEnd) return { allowed: true, laterLevel: laterIdx + 1 };
    return { allowed: false, laterLevel: laterIdx + 1 };
  }
  return { allowed: override || inAudience, laterLevel: null };
}

/** HRMS_BUG_595 — the tier definition behind a sequential-engine step (approverUserIds is the resolved, possibly widened, audience). */
export function stepTierOf(s: { approverType: string; approverUserIds: string[] }): WorkflowTier {
  return { approverType: s.approverType, approverUserId: s.approverType === 'specific_user' ? s.approverUserIds[0] : undefined } as WorkflowTier;
}

/**
 * HRMS_BUG_595 — may the user decide the CURRENT engine step now? Applied after
 * the member / proxy / override check: a later-level approver (a member only
 * through the widened audience, or an override admin) waits for the earlier levels.
 */
export async function mayDecideEngineStep(
  db: DbLike,
  auth: { userId: string; role: string; employeeId?: string | null },
  req: { steps: ApprovalStepInfo[]; currentLevel: number; requesterEmployeeId: string | null },
): Promise<CurrentTierDecision> {
  const cur = req.steps.find((s) => s.levelNo === req.currentLevel);
  if (!cur) return { allowed: true, laterLevel: null };
  return mayDecideAtCurrentTier(db, auth, stepTierOf(cur), cur.approverUserIds, req.steps.map(stepTierOf), req.requesterEmployeeId, req.currentLevel - 1);
}

/**
 * Tier gate for lifecycle decisions (termination / resignation / transfer).
 * `priorApprovals` = number of already-recorded tier approvals on the record
 * (approvalHistory entries). When a workflow config exists ONLY the resolved
 * approver of the current tier (or the override audience) may act.
 *
 * HRMS_BUG_595 — sequential chains stay honest for the override audience too: a
 * super_admin / tenant_admin / ceo who is EXPLICITLY assigned to a LATER level
 * (tenant_admin / ceo / specific tier) must wait for the earlier levels; the
 * override stays available only for admins who are not part of the chain at all
 * (and for an unresolvable current tier), so a request is actionable only by the
 * CURRENT level's approver (see mayDecideAtCurrentTier).
 */
export async function gateLifecycleDecision(
  db: DbLike,
  auth: { userId: string; role: string; tenantId?: string | null },
  workflowType: string,
  employeeId: string,
  priorApprovals: number,
): Promise<LifecycleDecisionGate> {
  const tiers = await loadActiveWorkflowTiers(db, auth.tenantId, workflowType);
  if (!tiers || !tiers.length) {
    return { configured: false, allowed: true, tierIndex: 1, totalTiers: 0, label: '', tiers: [], laterTierIndex: -1 };
  }
  const idx = Math.min(Math.max(priorApprovals, 0), tiers.length - 1);
  const tier = tiers[idx];
  let label = '';
  let userIds: string[] = [];
  try {
    const resolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, tier, employeeId);
    label = resolved.label;
    userIds = resolved.userIds;
  } catch { /* treat as unresolvable */ }
  // An UNRESOLVABLE current tier (e.g. reporting manager with no manager / no
  // login) keeps the override fallback so the request never dead-ends.
  if (OVERRIDE_ROLES.includes(auth.role) && userIds.length === 0) {
    return { configured: true, allowed: true, tierIndex: idx + 1, totalTiers: tiers.length, label, tiers, laterTierIndex: -1 };
  }
  const me = { userId: auth.userId, role: auth.role, employeeId: await employeeIdOfUser(db, auth.userId) };
  const decision = await mayDecideAtCurrentTier(db, me, tier, userIds, tiers, employeeId, idx);
  return { configured: true, allowed: decision.allowed, tierIndex: idx + 1, totalTiers: tiers.length, label, tiers, laterTierIndex: decision.laterLevel ? decision.laterLevel - 1 : -1 };
}
