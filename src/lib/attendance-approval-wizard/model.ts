/* Attendance Approval Workflow wizard — pure model (screens 1–8 of the
 * "Attendance approval flow" reference).
 *
 * 5-step wizard for the Attendance Regularisation approval workflow:
 *   1. Approval Hierarchy & Request-Type rule   (levels + covered request types)
 *   2. Approval Availability and Fail-Back and Proxy Management
 *   3. Escalation Matrix
 *   4. Workflow Preview                        (simulator with sample data)
 *   5. Finish
 *
 * The draft maps onto the existing workflow engine
 * (src/lib/attendance-workflow.ts): each wizard level becomes a
 * WorkflowLevel { actorType, slaHours, onSla }, the SLA step becomes the
 * per-level slaHours + escalation behaviour, and availability/proxy mirror
 * the leave module's proxy-delegation semantics.
 *
 * Pure module (relative imports only) so it runs under `node --test`;
 * see ./model.test.ts.
 */

/* ─── step registry (screen order) ─── */

export interface AwStep {
  key: "hierarchy" | "availability" | "sla" | "preview" | "finish";
  title: string;
}

export const AW_STEPS: AwStep[] = [
  { key: "hierarchy", title: "Approval Hierarchy & Request-Type rule" },
  { key: "availability", title: "Approval Availability and Fail-Back and Proxy Management" },
  { key: "sla", title: "Escalation Matrix" },
  { key: "preview", title: "Workflow Preview" },
  { key: "finish", title: "Finish" },
];

/* ─── request-type groups (the 4 cards on screen 1 — the user confirmed the
 * fields are IDENTICAL for all groups; only title, member types and the card
 * image differ. The UNIFIED card covers WFH/Permission/GatePass/HolidayWork/
 * Comp-off.) ─── */

export type AwGroupKey = "REGULARIZATION" | "ON_DUTY" | "OVERTIME" | "UNIFIED";

export interface AwRequestGroup {
  key: AwGroupKey;
  /** card title exactly as on screen 1 */
  title: string;
  /** card description text */
  desc: string;
  /** card image asset (the user's 4 uploaded PNGs) */
  image: string;
  /** engine request types this group covers */
  members: AwRequestType[];
}

export const AW_REQUEST_GROUPS: AwRequestGroup[] = [
  {
    key: "REGULARIZATION",
    title: "Attendance Regularisation",
    desc: "Submit missed punch and attendance correction requests for review and approval.",
    image: "/images/approval-flow/regularization.png",
    members: ["REGULARIZATION"],
  },
  {
    key: "ON_DUTY",
    title: "On Duty (OD)",
    desc: "Request approval for official duty outside the workplace with date and duty details.",
    image: "/images/approval-flow/on-duty.png",
    members: ["ON_DUTY"],
  },
  {
    key: "OVERTIME",
    title: "Overtime (OT)",
    desc: "Submit extra-hours claims for manager review and approval.",
    image: "/images/approval-flow/overtime.png",
    members: ["OVERTIME"],
  },
  {
    key: "UNIFIED",
    title: "WFH - Permission - Gate Pass - Holiday Work - Comp-off",
    desc: "Manage work-from-home, leave permissions, gate passes, holiday work and compensatory off request through a unified approval process.",
    image: "/images/approval-flow/unified.png",
    members: ["WFH", "HOURLY_PERMISSION", "GATE_PASS", "HOLIDAY_WORK", "COMP_OFF"],
  },
];

export function awGroupByKey(key: string): AwRequestGroup {
  return AW_REQUEST_GROUPS.find((g) => g.key === key) ?? AW_REQUEST_GROUPS[0]!;
}

/* legacy flat list kept for the step-1 chips (member types of all groups) */
export const AW_REQUEST_TYPES = [
  { value: "REGULARIZATION", label: "Attendance Regularisation" },
  { value: "ON_DUTY", label: "On Duty (OD)" },
  { value: "OVERTIME", label: "Overtime (OT)" },
  { value: "WFH", label: "WFH - Permission - Gate Pass" },
  { value: "HOURLY_PERMISSION", label: "Hourly Permission" },
  { value: "GATE_PASS", label: "Gate Pass" },
  { value: "HOLIDAY_WORK", label: "Holiday Work" },
  { value: "COMP_OFF", label: "Comp-off" },
] as const;

export type AwRequestType = (typeof AW_REQUEST_TYPES)[number]["value"];

export const AW_LEVEL_ACTIONS = ["approve", "reject", "recommend"] as const;
export type LevelAction = (typeof AW_LEVEL_ACTIONS)[number];

/** BUG_038: maximum length of a level title — blank titles are blocked and
 * anything longer than this cap is rejected with a message. */
export const LEVEL_TITLE_MAX = 100;

/** BUG_036: approver roles valid for attendance approvals (the wizard's
 * Approver dropdown). Security (Turnstile) verifies gate/visitor passes —
 * it is not an approver for regularisation / OD / OT / unified requests,
 * so it must not be offered. */
export const AW_APPROVER_ROLE_OPTIONS: { value: string; label: string }[] = [
  { value: "reporting_manager", label: "Reporting Manager (L1)" },
  { value: "department_head", label: "Department Head / HOD" },
  { value: "hr_admin", label: "HR Administrator" },
  { value: "project_manager", label: "Project Manager" },
  { value: "vp_director", label: "VP / Director" },
];

/* ─── level draft (screens 2 + 3) ─── */

export interface ApprovalLevelDraft {
  /** display title, e.g. "Line Manager" / "Level 2 - custom" */
  title: string;
  /** role hint shown under the title, e.g. "Reporting manager (Employee Management)" */
  roleHint: string;
  /** engine actorType once configured (reporting_manager / hr_admin / …) */
  approverRole: string;
  /** organization / company scope of the level ("all" or a company id) */
  organizationId: string;
  /** department scope ("all" or a department id) */
  departmentScope: string;
  /** grade scope ("all" or a grade id) */
  gradeScope: string;
  /** specific approver person (employee id) or "" for the role itself */
  approverPerson: string;
  /** "Required" / "If previous rejected" / … engine: always required for now */
  levelBehaviour: string;
  /** available actions checked in the edit modal */
  actions: LevelAction[];
  /** reject requires a comment (screen 2: "comment mandatory") */
  commentOnReject: boolean;
  /** mandatory level (screen 2 toggle) */
  mandatory: boolean;
}

/* ─── availability draft (screen 4) ─── */

export interface AvailabilityDraft {
  /** where unavailability comes from: delegation + leave calendar */
  source: "delegation_leave_calendar" | "manual_mark_out" | "none";
  /** HR fallback recipient label */
  hrFallbackRecipient: "hr_responsibility" | "specific_hr" | "none";
  /** "Non-response never means absent" checkbox */
  nonResponseMeansAbsent: boolean;
}

/** BUG_043: valid availability sources — the whitelist shared by the
 * wizard's dropdown, the workflow-config PUT sanitizer and the tests. */
export const AW_AVAILABILITY_SOURCES = ["delegation_leave_calendar", "manual_mark_out", "none"] as const;

/** BUG_043: display label for an availability source (Step 2 dropdown and
 * the Finish summary) — never the raw enum value. */
export function availabilitySourceLabel(v: string): string {
  if (v === "manual_mark_out") return "Manual mark-out only";
  if (v === "none") return "Always available";
  if (v === "delegation_leave_calendar") return "Delegation rules + leave calendar";
  return v;
}

/** BUG_044: valid HR fallback recipients — the whitelist shared by the
 * Step-2 dropdown, the workflow-config PUT sanitizer and the tests. */
export const AW_HR_FALLBACK_RECIPIENTS = ["hr_responsibility", "specific_hr", "none"] as const;

/** BUG_044: display label for a fallback recipient — identical to the
 * Step-2 dropdown wording, used by the Finish summary. */
export function hrFallbackRecipientLabel(v: string): string {
  if (v === "specific_hr") return "Specific HR user";
  if (v === "none") return "No fallback";
  return "HR responsibility for employee's company";
}

/* ─── SLA draft (screen 7) ─── */

/** BUG_057: the SLA setting whitelists shared by the Step-3 dropdowns, the
 * workflow-config PUT sanitizer and the tests — the chosen escalation
 * behaviour persists (rules.sla) instead of resetting on reload. */
export const AW_SLA_ESCALATION_RECIPIENTS = ["next_level", "hr_fallback", "original"] as const;
export const AW_SLA_ESCALATION_TRIGGERS = ["sla_expiry", "manual", "none"] as const;
export const AW_SLA_NOTIFICATIONS = ["in_app_email", "in_app", "email", "none"] as const;

export type EscalationRecipient = (typeof AW_SLA_ESCALATION_RECIPIENTS)[number];

export interface SlaDraft {
  /** per-level SLA in hours (screen 7: 24) */
  slaHours: number;
  /** trigger — the sweep already exists in the workflow builder */
  escalationTrigger: (typeof AW_SLA_ESCALATION_TRIGGERS)[number];
  /** who receives the escalation */
  escalationRecipient: EscalationRecipient;
  /** notification channel (client spec) */
  notifications: (typeof AW_SLA_NOTIFICATIONS)[number];
  /** auto-escalate on SLA breach (documented requirement) */
  autoEscalate: boolean;
}

/* ─── proxy row (screen 5 table + Add Proxy modal screen 6) ─── */

export interface ProxyDraft {
  id: string;
  approverName: string;
  proxyName: string;
  /** BUG_052: the row's person ids (when the backend provides them) so the
   * edit modal can prefill its pickers with the exact employees. */
  approverId?: string;
  proxyId?: string;
  startDate: string;
  endDate: string;
  /** "all" or "attendance" (scope dropdown on screen 6) */
  scope: string;
  status: "active" | "scheduled" | "expired";
}

/* ─── the whole wizard draft ─── */

export interface ApprovalWorkflowDraft {
  /** which request-type group this wizard configures */
  group: AwGroupKey;
  name: string;
  levels: ApprovalLevelDraft[];
  requestTypes: AwRequestType[];
  availability: AvailabilityDraft;
  sla: SlaDraft;
  proxies: ProxyDraft[];
  /** audit principle shown on screen 8 (documented requirement) */
  auditNote: string;
}

export const AW_AUDIT_NOTE =
  "Single history per request — approve/reject once per level; audit appended on every state change.";

/* ─── defaults ─── */

export function createDefaultApprovalDraft(group: AwGroupKey = "REGULARIZATION"): ApprovalWorkflowDraft {
  const g = awGroupByKey(group);
  return {
    group,
    name: `${g.title} Approval Workflow`,
    levels: [
      {
        title: "Line Manager",
        roleHint: "Reporting manager (Employee Management)",
        approverRole: "",
        organizationId: "",
        departmentScope: "all",
        gradeScope: "all",
        approverPerson: "",
        levelBehaviour: "Required",
        actions: ["approve", "reject"],
        commentOnReject: true,
        mandatory: true,
      },
    ],
    requestTypes: [...g.members],
    availability: {
      source: "delegation_leave_calendar",
      hrFallbackRecipient: "hr_responsibility",
      nonResponseMeansAbsent: false,
    },
    sla: {
      slaHours: 24,
      escalationTrigger: "sla_expiry",
      escalationRecipient: "next_level",
      notifications: "in_app_email",
      autoEscalate: true,
    },
    proxies: [],
    auditNote: AW_AUDIT_NOTE,
  };
}

/* ─── level helpers ─── */

/** Next free level number for the Add-level button — one more than the
 * current level count (levels are displayed 1-based). */
export function nextLevelNumber(levels: ApprovalLevelDraft[]): number {
  return levels.length + 1;
}

/** BUG_031: immutable append used ONLY by the Save-level path of the
 * Add-level popup. The popup keeps its new level in a pending copy, so
 * Cancel discards it instead of leaving an unconfigured row in the draft. */
export function appendLevel(d: ApprovalWorkflowDraft, level: ApprovalLevelDraft): ApprovalWorkflowDraft {
  return { ...d, levels: [...d.levels, level] };
}

const AUTO_LEVEL_TITLE = /^Level \d+$/;

/** BUG_039: auto-titled levels ("Level N") must carry their 1-based
 * position — number levels in order 1, 2, 3. After a delete (or when a
 * saved config reloads), stale auto-titles are renumbered to match their
 * position; custom titles are never rewritten. */
export function renumberLevelTitles(levels: ApprovalLevelDraft[]): ApprovalLevelDraft[] {
  return levels.map((l, i) => {
    const t = l.title.trim();
    return AUTO_LEVEL_TITLE.test(t) && t !== `Level ${i + 1}` ? { ...l, title: `Level ${i + 1}` } : l;
  });
}

/** Screen 2 action line: "Approve - Reject (comment mandatory)". The comment
 * suffix attaches to the Reject word itself, so a Recommend step follows it:
 * "Approve - Reject (comment mandatory) - Recommend". */
export function levelActionsLabel(actions: string[], commentMandatory: boolean): string {
  const words = actions
    .map((a) => {
      const w = String(a).toLowerCase();
      if (w === "approve") return "Approve";
      if (w === "reject") return commentMandatory ? "Reject (comment mandatory)" : "Reject";
      if (w === "recommend") return "Recommend";
      return String(a);
    })
    .filter(Boolean);
  if (words.length === 0) return "—";
  return words.join(" - ");
}

/* ─── proxy status (screen 5 table) ─── */

/** BUG_051: scope options for the Add Proxy modal — only the ACTIVE
 * request group's own scopes (plus the universal "all"). The hardcoded
 * list offered WFH / Hourly Permission / Gate Pass while configuring
 * Attendance Regularisation — scopes unrelated to that workflow. */
export function proxyScopeOptions(group: AwGroupKey): { value: string; label: string }[] {
  const members = awGroupByKey(group).members;
  return [
    { value: 'all', label: 'All attendance request types' },
    ...members.map((m) => ({
      value: m.toLowerCase(),
      label: AW_REQUEST_TYPES.find((t) => t.value === m)?.label ?? String(m).replace(/_/g, ' '),
    })),
  ];
}

/** BUG_051: display label for a committed proxy row's scope value —
 * request-type labels instead of the raw snake_case value. */
export function proxyScopeLabel(v: string): string {
  if (v === 'all') return 'All attendance request types';
  const hit = AW_REQUEST_TYPES.find((t) => t.value.toLowerCase() === v.toLowerCase());
  return hit ? hit.label : v;
}

export function proxyStatusFor(
  start: string | null | undefined,
  end: string | null | undefined,
  asOf: Date = new Date(),
): "active" | "scheduled" | "expired" {
  const day = (v: Date | string | null | undefined): number | null => {
    if (v === null || v === undefined) return null;
    const s = v instanceof Date ? v.toISOString() : String(v);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? Date.parse(s.slice(0, 10) + "T00:00:00Z") : null;
  };
  const today = day(asOf)!;
  const s = day(start);
  const e = day(end);
  if (s !== null && s > today) return "scheduled";
  if (e !== null && e < today) return "expired";
  return "active";
}

/* ─── escalation labels (screen 7 dropdown) ─── */

const ESCALATION_RECIPIENT_LABELS: Record<string, string> = {
  next_level: "Next-level approver in the chain",
  hr_fallback: "HR fallback recipient",
  original: "Original approver again",
};

export function escalationRecipientLabel(v: string): string {
  return ESCALATION_RECIPIENT_LABELS[v] ?? ESCALATION_RECIPIENT_LABELS.next_level!;
}

/* ─── last-level escalation fallback (BUG_058) ─── */

/** BUG_058: the warning shown on Step 3 when escalations are routed to the
 * next level — the LAST level of every chain has no next level to escalate
 * to, so its escalations fall back to the HR fallback recipient (the same
 * fallback the preview's escalation scenario simulates). */
export const ESCALATION_FALLBACK_WARNING =
  "The last approval level has no next level to escalate to — its escalations fall back to the HR fallback recipient.";

/** BUG_058: returns the warning when the configured recipient is the next
 * level and the chain has a last level to escalate from; undefined when
 * the warning does not apply (another recipient, or an empty chain). */
export function escalationFallbackWarning(d: ApprovalWorkflowDraft): string | undefined {
  if (d.sla.escalationRecipient !== "next_level" || d.levels.length === 0) return undefined;
  return ESCALATION_FALLBACK_WARNING;
}

/* ─── per-level validation (edit popup Save) ─── */

/** BUG_035: dropdown scope options must appear exactly once — the edit
 * popup prepends its own "All …"/"Select …" entry while the page's scope
 * lists already lead with an entry carrying the same value. Dedupes by
 * value only: distinct persons may legitimately share a display label. */
export function dedupeScopeOptions<T extends { value: string; label: string }>(options: T[]): T[] {
  const seen = new Set<string>();
  return options.filter((o) => {
    if (seen.has(o.value)) return false;
    seen.add(o.value);
    return true;
  });
}

export interface LevelFieldErrors {
  title?: string;
  approverRole?: string;
  actions?: string;
}

/* ─── duplicate approver across levels (BUG_041) ─── */

/** Identity of a level's approver: role + specific person + scope. Two
 * levels carrying the same identity resolve to the same human — the
 * request would be reviewed twice by the same person with no added
 * control, which QA must be warned about / blocked from. A configured
 * specific person overrides the role resolution, so it defines the
 * identity on its own (same person, any role label). */
function approverIdentity(l: ApprovalLevelDraft): string {
  const person = l.approverPerson.trim();
  if (person) return `person:${person}`;
  return ["role:" + l.approverRole.trim(), l.organizationId.trim(), l.departmentScope, l.gradeScope].join('|');
}

/** BUG_041: indices of levels whose approver is also used on another
 * level — every occurrence is reported so each level card (and the
 * matching edit popup) shows the message. Unconfigured levels (empty
 * approver) do not participate; the "Approver is required" error owns
 * those. */
export function duplicateApproverLevels(levels: ApprovalLevelDraft[]): Set<number> {
  const firstSeen = new Map<string, number>();
  const dup = new Set<number>();
  levels.forEach((l, i) => {
    if (!l.approverRole.trim()) return;
    const id = approverIdentity(l);
    const first = firstSeen.get(id);
    if (first === undefined) firstSeen.set(id, i);
    else {
      dup.add(first);
      dup.add(i);
    }
  });
  return dup;
}

/** BUG_041: message shown under the Approver picker when the level would
 * duplicate another level's approver. */
export const DUPLICATE_APPROVER_MESSAGE = "Duplicate approver — the same approver must not review two levels";

/** BUG_034: field errors for one level, checked by the edit popup's
 * "Save level" button — a level must not enter the wizard draft with an
 * empty Approver ("Select Approver"). Empty object = level is saveable.
 * BUG_037: an all-unticked actions list is equally unsaveable — at least
 * one of Approve / Reject / Recommend must remain.
 * BUG_038: the title is required and capped at LEVEL_TITLE_MAX.
 * BUG_041: `siblings` are the OTHER levels of the draft — the save also
 * refuses an approver that another level already uses. */
export function validateLevel(l: ApprovalLevelDraft, siblings: ApprovalLevelDraft[] = []): LevelFieldErrors {
  const errors: LevelFieldErrors = {};
  if (!l.approverRole.trim()) errors.approverRole = "Approver is required";
  else if (duplicateApproverLevels([...siblings, l]).has(siblings.length)) errors.approverRole = DUPLICATE_APPROVER_MESSAGE;
  if (!l.actions.length) errors.actions = "Select at least one available action";
  if (!l.title.trim()) errors.title = "Level title is required";
  else if (l.title.trim().length > LEVEL_TITLE_MAX) errors.title = `Level title must be at most ${LEVEL_TITLE_MAX} characters`;
  return errors;
}

/* ─── Add Proxy form validation (screen 6 modal — BUG_047) ─── */

export interface ProxyFormValues {
  approverPerson: string;
  proxyPerson: string;
  startDate: string;
  endDate: string;
}

export interface ProxyFormErrors {
  approver?: string;
  proxy?: string;
  startDate?: string;
  endDate?: string;
}

/** BUG_047: per-field validation for the Add Proxy modal (screen 6). A
 * complete valid form ALWAYS enables the Add proxy button (the QA's
 * scenario: valid approver, proxy and dates must never leave it grey);
 * every failing rule explains itself instead of silently greying the
 * button.
 * BUG_048: the same person in both fields is blocked with the exact QA
 * message — 'Proxy must be different from approver'.
 * BUG_049: an inverted window is blocked with the exact QA message —
 * 'End date must be after Start date' (equal start/end stays valid: a
 * same-day hand-over is legitimate and is the modal's default).
 * BUG_050: past start dates are blocked — a NEW delegation cannot start
 * before today. (Expired windows already in the step-2 table stay
 * legitimate history; only the Add Proxy form rejects past dates.)
 * BUG_052: `originalStartISO` is the row's existing start when the form is
 * used to EDIT a delegation — a start the row already carries (and that
 * the edit keeps) is legitimate history, so only a NEW past start is
 * rejected; changing the start to a different past day still fails. */
export function validateProxyForm(
  v: ProxyFormValues,
  todayISO: string = new Date().toISOString().slice(0, 10),
  originalStartISO?: string,
): ProxyFormErrors {
  const errors: ProxyFormErrors = {};
  if (!v.approverPerson.trim()) errors.approver = "Approver is required";
  if (!v.proxyPerson.trim()) errors.proxy = "Proxy is required";
  if (v.approverPerson && v.proxyPerson && v.approverPerson === v.proxyPerson) {
    errors.proxy = "Proxy must be different from approver";
  }
  if (!v.startDate || !v.endDate) {
    if (!v.startDate) errors.startDate = "Start date is required";
    if (!v.endDate) errors.endDate = "End date is required";
  } else if (v.endDate < v.startDate) {
    errors.endDate = "End date must be after Start date";
  }
  /* BUG_050: the window starts today or later — the picker's min and this
   * guard both use the same `today`. BUG_052: an unchanged original start
   * (an edit that keeps the row's existing start) stays valid. */
  if (v.startDate && v.startDate < todayISO && v.startDate !== originalStartISO) {
    errors.startDate = "Start date cannot be in the past";
  }
  return errors;
}

/* ─── proxy row soundness (BUG_045 — step 2 validation) ─── */

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** BUG_045: structural soundness of one committed proxy row (the table on
 * step 2, screen 5). Names must be present, the proxy must differ from
 * the original approver, and the window must be ordered. A window in the
 * past is legitimate history (an expired delegation), so only the Add
 * Proxy form blocks past dates. Returns undefined when the row is sound. */
export function validateProxyRow(px: ProxyDraft): string | undefined {
  if (!px.approverName.trim()) return "Original approver is required";
  if (!px.proxyName.trim()) return "Proxy is required";
  if (px.proxyName === px.approverName) return "Proxy must be different from approver";
  if (!ISO_DAY.test(px.startDate) || !ISO_DAY.test(px.endDate)) return "Start and end dates are required";
  if (px.endDate < px.startDate) return "End date must be after Start date";
  return undefined;
}

/* ─── SLA hours input text (BUG_055) ─── */

/** BUG_055: canonical text for the SLA hours input — leading zeros are
 * stripped as the value is entered ("012" → "12", "007" → "7", "-05" →
 * "-5"). A lone "0" (or "-0") passes through so the user can keep typing a
 * fresh number, and an empty/bad input (type="number" yields "") is left
 * as-is for the validator to flag. */
export function normalizeSlaHoursInput(raw: string): string {
  return raw.replace(/^(-?)0+(?=\d)/, "$1");
}

/* ─── validation ─── */

const intFail = (v: unknown): boolean => v === null || v === undefined || Number.isNaN(Number(v)) || !Number.isFinite(Number(v));

export function validateStep(stepKey: string, d: ApprovalWorkflowDraft): { ok: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const fail = (k: string, msg: string) => {
    errors[k] = msg;
  };

  if (stepKey === "hierarchy") {
    if (!d.levels.length) fail("levels", "At least one approval level is required");
    /* BUG_041: the same approver must not review two levels — every level
     * whose approver identity also appears on another level is flagged. */
    const dupApproverIdx = duplicateApproverLevels(d.levels);
    d.levels.forEach((l, i) => {
      if (!l.title.trim()) fail(`levels.${i}.title`, "Level title is required");
      /* BUG_038: same cap as the popup's Save guard */
      else if (l.title.trim().length > LEVEL_TITLE_MAX) fail(`levels.${i}.title`, `Level title must be at most ${LEVEL_TITLE_MAX} characters`);
      if (!l.approverRole.trim()) fail(`levels.${i}.approverRole`, "Approver role / name is required");
      else if (dupApproverIdx.has(i)) fail(`levels.${i}.approverRole`, DUPLICATE_APPROVER_MESSAGE);
      if (!l.actions.length) fail(`levels.${i}.actions`, "Select at least one available action");
    });
    if (!d.requestTypes.length) fail("requestTypes", "At least one request type is required");
  }

  if (stepKey === "availability") {
    /* BUG_045: Next on Step 2 is enabled only when the step's data is
     * valid — the source and the fallback recipient must be real
     * selections and every committed proxy row must be structurally
     * sound. Proxies themselves stay optional (an empty table is fine). */
    if (!(AW_AVAILABILITY_SOURCES as readonly string[]).includes(d.availability.source)) {
      fail("availability.source", "Availability source is required");
    }
    if (!(AW_HR_FALLBACK_RECIPIENTS as readonly string[]).includes(d.availability.hrFallbackRecipient)) {
      fail("availability.hrFallbackRecipient", "HR fallback recipient is required");
    }
    d.proxies.forEach((px, i) => {
      const rowError = validateProxyRow(px);
      if (rowError) fail(`proxies.${i}`, rowError);
    });
  }

  if (stepKey === "sla") {
    /* BUG_054: the exact QA message — shown under the SLA field (Next is
     * disabled while the value is invalid, and now the reason is visible).
     * BUG_056: only 1..168 WHOLE numbers are accepted — a fractional value
     * (2.5) shows the same message instead of passing silently. */
    if (
      intFail(d.sla.slaHours) ||
      !Number.isInteger(Number(d.sla.slaHours)) ||
      d.sla.slaHours < 1 ||
      d.sla.slaHours > 168
    ) {
      fail("sla.slaHours", "Enter hours between 1 and 168");
    }
  }

  return { ok: Object.keys(errors).length === 0, errors };
}

export function validateAll(d: ApprovalWorkflowDraft): { ok: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  for (const s of AW_STEPS) {
    const r = validateStep(s.key, d);
    for (const [k, v] of Object.entries(r.errors)) errors[`${s.key}.${k}`] = v;
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

/* ─── save payload → engine shape ─── */

export interface AwSavePayload {
  /** which request-type group this config belongs to */
  group: AwGroupKey;
  name: string;
  /** engine WorkflowLevel-compatible list */
  levels: Array<{
    level: number;
    actorType: string;
    label: string;
    slaHours: number;
    onSla: "none" | "auto_approve" | "auto_escalate";
    scope: { organizationId: string; departmentId: string; gradeId: string; approverPerson: string };
    actions: string[];
    commentOnReject: boolean;
    mandatory: boolean;
  }>;
  requestTypes: string[];
  availability: AvailabilityDraft;
  sla: SlaDraft;
}

export function buildSavePayload(d: ApprovalWorkflowDraft): AwSavePayload {
  return {
    group: d.group,
    name: d.name || `${awGroupByKey(d.group).title} Approval Workflow`,
    levels: d.levels.map((l, i) => ({
      level: i + 1,
      actorType: l.approverRole,
      label: l.title,
      slaHours: d.sla.slaHours,
      // screen 7: auto-escalate on SLA breach re-assigns the pending level
      onSla: d.sla.autoEscalate ? "auto_escalate" : "none",
      scope: {
        organizationId: l.organizationId || "",
        departmentId: l.departmentScope === "all" ? "" : l.departmentScope,
        gradeId: l.gradeScope === "all" ? "" : l.gradeScope,
        approverPerson: l.approverPerson || "",
      },
      actions: [...l.actions],
      commentOnReject: l.commentOnReject,
      mandatory: l.mandatory,
    })),
    requestTypes: [...d.requestTypes],
    availability: { ...d.availability },
    sla: { ...d.sla },
  };
}

export function draftFromSaved(row: Record<string, unknown>): ApprovalWorkflowDraft {
  const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
  const groupKey = str(row.group || row.requestType) as AwGroupKey;
  const d = createDefaultApprovalDraft(
    AW_REQUEST_GROUPS.some((g) => g.key === groupKey) ? groupKey : "REGULARIZATION",
  );
  d.name = str(row.name) || `${awGroupByKey(d.group).title} Approval Workflow`;

  const levels = Array.isArray(row.levels) ? row.levels : [];
  if (levels.length) {
    d.levels = renumberLevelTitles(levels.map((raw: Record<string, unknown>) => {
      const scope = (raw.scope ?? {}) as Record<string, unknown>;
      return {
        title: str(raw.label || raw.title) || "Level",
        roleHint: str(raw.roleHint) || "Configured role",
        approverRole: str(raw.actorType || raw.approverRole),
        organizationId: str(scope.organizationId),
        departmentScope: str(scope.departmentId) || "all",
        gradeScope: str(scope.gradeId) || "all",
        approverPerson: str(scope.approverPerson),
        levelBehaviour: str(raw.levelBehaviour) || "Required",
        actions: Array.isArray(raw.actions)
          ? (raw.actions.map(String) as LevelAction[])
          : ["approve", "reject"],
        commentOnReject: raw.commentOnReject !== false,
        mandatory: raw.mandatory !== false,
      };
    }));
  }

  const rt = Array.isArray(row.requestTypes) ? row.requestTypes.map(String) : [];
  if (rt.length) d.requestTypes = rt as AwRequestType[];

  const avail = (row.availability ?? {}) as Record<string, unknown>;
  if (avail.source) d.availability.source = avail.source as AvailabilityDraft["source"];
  if (avail.hrFallbackRecipient) d.availability.hrFallbackRecipient = avail.hrFallbackRecipient as AvailabilityDraft["hrFallbackRecipient"];
  if (avail.nonResponseMeansAbsent !== undefined) d.availability.nonResponseMeansAbsent = avail.nonResponseMeansAbsent === true;

  const sla = (row.sla ?? {}) as Record<string, unknown>;
  const slaHours = Number(sla.slaHours);
  if (!intFail(slaHours) && slaHours > 0) d.sla.slaHours = slaHours;
  if (sla.escalationTrigger) d.sla.escalationTrigger = sla.escalationTrigger as SlaDraft["escalationTrigger"];
  if (sla.escalationRecipient) d.sla.escalationRecipient = sla.escalationRecipient as EscalationRecipient;
  if (sla.notifications) d.sla.notifications = sla.notifications as SlaDraft["notifications"];
  if (sla.autoEscalate !== undefined) d.sla.autoEscalate = sla.autoEscalate !== false;

  d.auditNote = str(row.auditNote) || AW_AUDIT_NOTE;
  return d;
}

/** BUG_060: the preview's proxy summary — how many delegations are
 * configured and which are active right now (each as "proxy for
 * approver"), so the Step-4 preview shows the real configured proxies
 * instead of omitting them. */
export function proxySummary(d: ApprovalWorkflowDraft, asOf: Date = new Date()): { total: number; active: string[] } {
  const active = d.proxies
    .filter((p) => proxyStatusFor(p.startDate, p.endDate, asOf) === "active")
    .map((p) => `${p.proxyName} for ${p.approverName}`);
  return { total: d.proxies.length, active };
}

/* ─── workflow preview / simulator (screen 8) ─── */

export type AwScenario = "normal" | "recommend" | "fallback" | "escalation" | "final";

export const AW_SCENARIOS: { value: AwScenario; label: string }[] = [
  { value: "normal", label: "Normal approval" },
  { value: "recommend", label: "Recommend step" },
  { value: "fallback", label: "Fallback /delegation" },
  { value: "escalation", label: "Escalation" },
  { value: "final", label: "Final decision recorded" },
];

export interface SimStep {
  kind: "submit" | "level" | "note" | "final";
  text: string;
  /** badge text shown on the right of a step (e.g. "AUDIT") */
  badge?: string;
}

/** Sample employees from screen 8 — prototype simulation, sample data. */
export const SIM_EMPLOYEE = "Jignesh Patel";
export const SIM_REQUEST_LABEL = "Attendance Regularisation request";

/** Submit-line label for a group: "<group title> request" (screen 8). */
export function simRequestLabel(group: AwGroupKey): string {
  return `${awGroupByKey(group).title} request`;
}

export function simulateRouting(d: ApprovalWorkflowDraft, scenario: AwScenario, asOf: Date = new Date()): SimStep[] {
  const steps: SimStep[] = [
    { kind: "submit", text: `${SIM_EMPLOYEE} submits ${simRequestLabel(d.group)}` },
  ];

  const activeProxy = d.proxies.find((p) => proxyStatusFor(p.startDate, p.endDate, asOf) === "active");

  d.levels.forEach((l, i) => {
    const last = i === d.levels.length - 1;
    if (scenario === "fallback" && activeProxy && i === 0) {
      steps.push({
        kind: "level",
        text: `${activeProxy.proxyName} approves on behalf of ${activeProxy.approverName}`,
      });
      return;
    }
    if (scenario === "recommend" && l.actions.includes("recommend") && !last) {
      steps.push({ kind: "level", text: `${l.title} recommends to the next level` });
      return;
    }
    if (scenario === "recommend" && l.actions.includes("recommend") && last && d.levels.length === 1) {
      // single recommend-capable level: the recommend step precedes the decision
      steps.push({ kind: "level", text: `${l.title} recommends before approving` });
      return;
    }
    if (scenario === "escalation" && d.sla.autoEscalate) {
      const nextTitle = d.levels[i + 1]?.title ?? "HR fallback";
      steps.push({
        kind: "level",
        text: `${l.title} — SLA expired, escalated to ${nextTitle}`,
        badge: "ESCALATED",
      });
      return;
    }
    steps.push({ kind: "level", text: `${l.title} approves` });
  });

  steps.push({ kind: "final", text: "Final decision recorded", badge: "AUDIT" });
  return steps;
}
