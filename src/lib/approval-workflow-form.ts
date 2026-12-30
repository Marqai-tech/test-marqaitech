/**
 * Pure helpers for the Approval Workflows editor (/employees/approval-config).
 * No React / DOM here, so the POST body builder, the level validation and the
 * test-run summary are unit-checkable with a plain Bun script.
 *
 * Everything the editor saves goes into the existing EmployeeWorkflowConfig
 * JSON (the workflow-config API validates + normalises it server-side):
 *   tiers[]            — the existing tier keys PLUS
 *                          slaHours  (24 | 48 | 72 | 168, default 48)
 *                          onBreach  ('escalate' | 'auto_approve' | 'notify', default 'escalate')
 *   options            — the existing engine options PLUS parallelApproval (boolean, default off)
 *   appliesTo/condition — the Trigger block (top-level keys of the config JSON)
 */

export type OnBreach = 'escalate' | 'auto_approve' | 'notify';
/** Design "Type" column — how the approver is resolved. */
export type ApproverKind = 'dynamic' | 'role' | 'specific';

/** Approver choices — same list the page has always offered (kept as the source of truth). */
export const APPROVER_TYPES: ReadonlyArray<readonly [string, string]> = [
  ['reporting_manager', 'Reporting Manager'],
  ['hr_admin', 'HR Admin'],
  ['hr_head', 'HR Head'],
  ['tenant_admin', 'MD / Tenant Admin'],
  ['ceo', 'CEO'],
  ['specific_employee', 'Specific Employee'],
  ['finance', 'Finance'],
];
const EXTRA_APPROVER_LABELS: Record<string, string> = { specific_user: 'Specific User' };

export const APPROVER_KINDS: ReadonlyArray<readonly [ApproverKind, string]> = [
  ['dynamic', 'Dynamic'],
  ['role', 'Role'],
  ['specific', 'Specific'],
];
export const APPROVER_KIND_LABEL: Record<ApproverKind, string> = { dynamic: 'Dynamic', role: 'Role', specific: 'Specific' };

/** Reporting Manager resolves dynamically per requester; admin roles are role-based; specific_* picks a person. */
export function approverKindOf(approverType: string | null | undefined): ApproverKind {
  if (approverType === 'reporting_manager') return 'dynamic';
  if (approverType === 'specific_employee' || approverType === 'specific_user') return 'specific';
  return 'role';
}

/** Approver options filtered by the design "Type" column. */
export function approverOptionsFor(kind: ApproverKind): Array<{ value: string; label: string }> {
  return APPROVER_TYPES.filter(([k]) => approverKindOf(k) === kind).map(([value, label]) => ({ value, label }));
}

/** First approver of a kind — used when the user switches the Type column. */
export function defaultApproverFor(kind: ApproverKind): { approverType: string; approverName: string } {
  const first = approverOptionsFor(kind)[0] || { value: 'reporting_manager', label: 'Reporting Manager' };
  return { approverType: first.value, approverName: first.label };
}

export function approverLabel(approverType: string | null | undefined, fallback?: string | null): string {
  const found = APPROVER_TYPES.find(([k]) => k === approverType)?.[1];
  return found || EXTRA_APPROVER_LABELS[String(approverType)] || fallback || String(approverType || '—');
}

/* ─── SLA / breach ─── */
export const SLA_OPTIONS: ReadonlyArray<{ label: string; hours: number }> = [
  { label: '24 hrs', hours: 24 },
  { label: '48 hrs', hours: 48 },
  { label: '72 hrs', hours: 72 },
  { label: '1 week', hours: 168 },
];
export const DEFAULT_SLA_HOURS = 48;
export const BREACH_OPTIONS: ReadonlyArray<{ label: string; value: OnBreach }> = [
  { label: 'Escalate to next', value: 'escalate' },
  { label: 'Auto-approve', value: 'auto_approve' },
  { label: 'Notify only', value: 'notify' },
];
export const DEFAULT_BREACH: OnBreach = 'escalate';

/** Any finite positive number is kept (so a saved custom SLA still round-trips); anything else → default. */
export function normalizeSlaHours(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SLA_HOURS;
}
export function normalizeBreach(v: unknown): OnBreach {
  return BREACH_OPTIONS.some((o) => o.value === v) ? (v as OnBreach) : DEFAULT_BREACH;
}
export function slaLabel(hours: unknown): string {
  const n = normalizeSlaHours(hours);
  return SLA_OPTIONS.find((o) => o.hours === n)?.label ?? `${n} hrs`;
}
/** Select options — a saved custom SLA (not one of the four presets) is kept selectable. */
export function slaOptionsFor(hours: unknown): Array<{ label: string; hours: number }> {
  const n = normalizeSlaHours(hours);
  return SLA_OPTIONS.some((o) => o.hours === n) ? [...SLA_OPTIONS] : [{ label: `${n} hrs`, hours: n }, ...SLA_OPTIONS];
}
/** Display name of a level's approver — a saved custom label (seeds use e.g. "HR Review") wins over the generic type label. */
export function tierApproverName(t: WorkflowFormTier | null | undefined): string {
  const custom = typeof t?.approverName === 'string' ? t.approverName.trim() : '';
  return custom || approverLabel(t?.approverType);
}
export function breachLabel(v: unknown): string {
  return BREACH_OPTIONS.find((o) => o.value === v)?.label ?? BREACH_OPTIONS[0].label;
}
/** Short form used inside the test-run summary: "escalate" / "auto-approve" / "notify only". */
export function breachShort(v: unknown): string {
  const b = normalizeBreach(v);
  return b === 'auto_approve' ? 'auto-approve' : b === 'notify' ? 'notify only' : 'escalate';
}

/* ─── Trigger block ─── */
export const APPLIES_TO_OPTIONS: ReadonlyArray<string> = ['All employees', 'New joiners only', 'Experienced hires only'];
export const CONDITION_OPTIONS: ReadonlyArray<string> = ['None', 'Department is …', 'Grade is …'];

/* ─── Tiers / options / payload ─── */
/** Loosely typed on purpose: the API stores the tier object whole, so unknown keys must survive. */
export interface WorkflowFormTier {
  approverType: string;
  [key: string]: unknown;
}
export interface WorkflowFormOptions {
  skipIfRequester?: boolean;
  allowDelegation?: boolean;
  notifyEmail?: boolean;
  notifyInApp?: boolean;
  proxyTimeoutHours?: number | string;
  parallelApproval?: boolean;
  [key: string]: unknown;
}

/** Engine option defaults — mirror approvalEngine.ts DEFAULT_OPTIONS (+ parallelApproval, off). */
export const DEFAULT_OPTIONS: WorkflowFormOptions = {
  skipIfRequester: true, allowDelegation: true, notifyEmail: true, notifyInApp: true, proxyTimeoutHours: 48, parallelApproval: false,
};

/** Fill the per-tier SLA / breach defaults on top of whatever was saved (existing keys untouched). */
export function normalizeTier(t: WorkflowFormTier): WorkflowFormTier & { slaHours: number; onBreach: OnBreach } {
  return { ...t, slaHours: normalizeSlaHours(t?.slaHours), onBreach: normalizeBreach(t?.onBreach) };
}

export interface WorkflowFormInput {
  workflowType: string;
  name: string;
  description?: string | null;
  tiers: WorkflowFormTier[];
  isActive: boolean;
  options: WorkflowFormOptions;
  appliesTo?: string;
  condition?: string;
}

/**
 * POST body for /api/employees/workflow-config — the SAME shape the page has
 * always sent (workflowType, name, description, tiers, isActive, options{…}),
 * with the new per-tier slaHours/onBreach, the new parallelApproval option and
 * the Trigger block (appliesTo / condition) added.
 */
export function buildWorkflowPayload(input: WorkflowFormInput) {
  const timeout = Number(input.options?.proxyTimeoutHours);
  return {
    workflowType: input.workflowType,
    name: String(input.name ?? '').trim(),
    description: input.description ?? '',
    tiers: (input.tiers || []).map(normalizeTier),
    isActive: Boolean(input.isActive),
    options: {
      ...DEFAULT_OPTIONS,
      ...(input.options || {}),
      proxyTimeoutHours: timeout,
      parallelApproval: Boolean(input.options?.parallelApproval),
    },
    appliesTo: input.appliesTo || APPLIES_TO_OPTIONS[0],
    condition: input.condition || CONDITION_OPTIONS[0],
  };
}

/**
 * BUG_526 — validate every level before saving / test-running: no empty level,
 * and a specific employee needs a designation + employee (+ a reason when the
 * employee's own designation differs from the selected one). Returns the first
 * error message, or null when the chain is valid.
 */
export function validateWorkflowTiers(
  tiers: WorkflowFormTier[] | null | undefined,
  employees: Array<{ id: string; designationId?: string | null }> = [],
): string | null {
  if (!tiers?.length) return 'Add at least one approval level';
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i] || ({} as WorkflowFormTier);
    const level = `Level ${i + 1}`;
    if (!t.approverType) return `${level}: select an approver for this level`;
    if (t.approverType === 'specific_employee') {
      if (!t.designationId) return `${level}: select a designation for the specific employee`;
      if (!t.employeeId) return `${level}: select the employee who approves at this level`;
      const emp = employees.find((e) => e.id === t.employeeId);
      const empDesigId = emp?.designationId;
      if (empDesigId && t.designationId !== empDesigId && !String(t.alternateApproverReason || '').trim()) {
        return `${level}: Reason for alternate approver is mandatory`;
      }
    }
  }
  return null;
}

/**
 * Test-run summary — "Request raised → L1 Reporting Manager (Dynamic, 48 hrs,
 * escalate) → … → Approved — apply changes". Pure string, no API call.
 */
export function describeChain(tiers: WorkflowFormTier[] | null | undefined): string {
  const parts = ['Request raised'];
  (tiers || []).forEach((t, i) => {
    const kind = APPROVER_KIND_LABEL[approverKindOf(t?.approverType)];
    parts.push(`L${i + 1} ${tierApproverName(t)} (${kind}, ${slaLabel(t?.slaHours)}, ${breachShort(t?.onBreach)})`);
  });
  parts.push('Approved — apply changes');
  return parts.join(' → ');
}
