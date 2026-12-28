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
}

/**
 * Tier gate for lifecycle decisions (termination / resignation / transfer).
 * `priorApprovals` = number of already-recorded tier approvals on the record
 * (approvalHistory entries). When a workflow config exists ONLY the resolved
 * approver of the current tier (or the override audience) may act.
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
    return { configured: false, allowed: true, tierIndex: 1, totalTiers: 0, label: '', tiers: [] };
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
  const allowed = OVERRIDE_ROLES.includes(auth.role) || userIds.includes(auth.userId);
  return { configured: true, allowed, tierIndex: idx + 1, totalTiers: tiers.length, label, tiers };
}
