/**
 * Attendance Workflow Configuration API — Rule Engine + Workflow Builder settings
 *
 *  GET  /api/attendance/workflow-config?companyId= — resolved config for all 4 request types
 *  PUT  /api/attendance/workflow-config            — upsert config (admin only)
 *  POST /api/attendance/workflow-config            — { action: 'sla-sweep' } process overdue SLAs
 */
import { requireUser, isAdminRole, parseBody, getQuery, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import {
  REQUEST_TYPES, DEFAULT_WORKFLOW_CONFIGS, processSlaOverdue,
  type AttendanceRequestType,
} from '@/lib/attendance-workflow';
import {
  AW_AVAILABILITY_SOURCES,
  AW_HR_FALLBACK_RECIPIENTS,
  AW_SLA_ESCALATION_RECIPIENTS,
  AW_SLA_ESCALATION_TRIGGERS,
  AW_SLA_NOTIFICATIONS,
} from '@/lib/attendance-approval-wizard/model';

export { OPTIONS };

/* ─── BUG_043/BUG_044: the wizard's availability rides inside the rules JSON
 * (the engine reads only its own keys, so the extra field is inert). Only
 * whitelisted values are persisted — the source (BUG_043), the HR fallback
 * recipient and the non-response toggle (BUG_044). A PUT that does not carry
 * availability (level-delete / older callers) preserves the previously
 * saved value. ─── */
const AVAILABILITY_SOURCES = new Set<string>(AW_AVAILABILITY_SOURCES);
const HR_FALLBACK_RECIPIENTS = new Set<string>(AW_HR_FALLBACK_RECIPIENTS);

function sanitizeAvailability(a: unknown): { source: string; hrFallbackRecipient?: string; nonResponseMeansAbsent?: boolean } | null {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const o = a as Record<string, unknown>;
  const source = String(o.source ?? '');
  if (!AVAILABILITY_SOURCES.has(source)) return null;
  const recipient = String(o.hrFallbackRecipient ?? '');
  return {
    source,
    ...(HR_FALLBACK_RECIPIENTS.has(recipient) ? { hrFallbackRecipient: recipient } : {}),
    ...(typeof o.nonResponseMeansAbsent === 'boolean' ? { nonResponseMeansAbsent: o.nonResponseMeansAbsent } : {}),
  };
}

/* ─── BUG_057: the wizard's SLA / escalation settings also ride inside the
 * rules JSON (the same inert-extra-field trick as availability). Only
 * whitelisted values are persisted — the escalation recipient / trigger /
 * notification channel and the auto-escalate toggle — and a PUT that omits
 * them keeps the previously saved values. ─── */
const SLA_ESCALATION_RECIPIENTS = new Set<string>(AW_SLA_ESCALATION_RECIPIENTS);
const SLA_ESCALATION_TRIGGERS = new Set<string>(AW_SLA_ESCALATION_TRIGGERS);
const SLA_NOTIFICATIONS = new Set<string>(AW_SLA_NOTIFICATIONS);

function sanitizeSlaSettings(s: unknown): { escalationRecipient?: string; escalationTrigger?: string; notifications?: string; autoEscalate?: boolean } | null {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const o = s as Record<string, unknown>;
  const recipient = String(o.escalationRecipient ?? '');
  const trigger = String(o.escalationTrigger ?? '');
  const notifications = String(o.notifications ?? '');
  const clean: { escalationRecipient?: string; escalationTrigger?: string; notifications?: string; autoEscalate?: boolean } = {};
  if (SLA_ESCALATION_RECIPIENTS.has(recipient)) clean.escalationRecipient = recipient;
  if (SLA_ESCALATION_TRIGGERS.has(trigger)) clean.escalationTrigger = trigger;
  if (SLA_NOTIFICATIONS.has(notifications)) clean.notifications = notifications;
  if (typeof o.autoEscalate === 'boolean') clean.autoEscalate = o.autoEscalate;
  return Object.keys(clean).length > 0 ? clean : null;
}

/* ─── Approval-workflow groups (route-local — engine untouched) ───
 * The 4 wizard cards on /attendance/approval-workflows each configure one
 * group. REGULARIZATION + the UNIFIED members exist in the engine's union;
 * ON_DUTY / OVERTIME / COMP_OFF are served + persisted here only, using the
 * REGULARIZATION blueprint as their default shape. Engine consumers
 * (requests API, SLA sweep) resolve only engine types and are unaffected. */
const GROUP_TYPES = ['ON_DUTY', 'OVERTIME', 'COMP_OFF'] as const;
type RouteType = AttendanceRequestType | (typeof GROUP_TYPES)[number];
const ROUTE_TYPES: RouteType[] = [...REQUEST_TYPES, ...GROUP_TYPES];
const VALID = new Set<string>(ROUTE_TYPES);

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  try {
    const q = getQuery(request);
    const companyId = (q.companyId as string) || null;

    const configs: Record<string, unknown> = {};
    for (const type of ROUTE_TYPES) {
      // Resolution order: company-scoped → tenant-wide → blueprint defaults
      let row: Record<string, unknown> | null = null;
      let scope = 'default';
      try {
        row = await (db as any).attendanceWorkflowConfig?.findFirst({
          where: { requestType: type, isActive: true, ...(companyId ? { companyId } : {}) },
          orderBy: { updatedAt: 'desc' },
        });
        if (row) scope = (row as any).companyId ? 'company' : 'tenant';
      } catch { /* table may not exist yet */ }

      // engine types use their own blueprint; route-local group types
      // (ON_DUTY / OVERTIME / COMP_OFF) fall back to the REGULARIZATION shape
      const defaults = DEFAULT_WORKFLOW_CONFIGS[type as AttendanceRequestType] ?? DEFAULT_WORKFLOW_CONFIGS.REGULARIZATION;
      if (row) {
        let levels = defaults.levels;
        let rules = defaults.rules;
        try { const parsed = JSON.parse((row as any).levels || '[]'); if (Array.isArray(parsed) && parsed.length) levels = parsed; } catch { /* defaults */ }
        try { rules = { ...defaults.rules, ...JSON.parse((row as any).rules || '{}') }; } catch { /* defaults */ }
        configs[type] = {
          levels, rules,
          configId: (row as any).id,
          name: (row as any).name,
          scope,
          updatedAt: (row as any).updatedAt,
          // Scope fields (new — unification pass)
          policyDocumentId: (row as any).policyDocumentId || null,
          employmentType: (row as any).employmentType || 'all',
          branchId: (row as any).branchId || null,
          departmentId: (row as any).departmentId || null,
          employeeStatus: (row as any).employeeStatus || 'all',
        };
      } else {
        configs[type] = {
          levels: defaults.levels, rules: defaults.rules,
          configId: null, name: 'Standard Blueprint', scope: 'default', updatedAt: null,
          policyDocumentId: null, employmentType: 'all', branchId: null, departmentId: null, employeeStatus: 'all',
        };
      }
    }
    return ok({ configs, requestTypes: ROUTE_TYPES });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to load workflow configs', 500);
  }
}

export async function PUT(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Admin only', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const requestType = body.requestType as string;
    if (!VALID.has(requestType)) return fail('Valid requestType is required (REGULARIZATION, WFH, HOURLY_PERMISSION, GATE_PASS, HOLIDAY_WORK, ON_DUTY, OVERTIME, COMP_OFF)');
    const companyId = (body.companyId as string) || null;
    const levels = Array.isArray(body.levels) ? body.levels : null;
    const rules = body.rules && typeof body.rules === 'object' ? body.rules : null;
    if (!levels || levels.length === 0) return fail('At least one workflow level is required');
    if (!rules) return fail('rules object is required');

    // Sanitize levels
    /* BUG_029: the wizard's Edit-level modal must re-open with the saved
     * values — persist the level scope (organization/department/grade/
     * approver person), actions and toggles alongside the engine fields.
     * The engine reads only its own keys, so the extra fields are inert. */
    const cleanLevelScope = (s: unknown): { organizationId: string; departmentId: string; gradeId: string; approverPerson: string } => {
      const o = s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : {};
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      return {
        organizationId: str(o.organizationId),
        departmentId: str(o.departmentId),
        gradeId: str(o.gradeId),
        approverPerson: str(o.approverPerson),
      };
    };
    const cleanLevels = levels.map((l: Record<string, unknown>, i: number) => ({
      level: i + 1,
      actorType: String(l.actorType || 'reporting_manager'),
      label: String(l.label || `Level ${i + 1}`),
      slaHours: Math.max(0, Number(l.slaHours) || 0),
      onSla: ['none', 'auto_approve', 'auto_escalate'].includes(String(l.onSla)) ? String(l.onSla) : 'none',
      /* BUG_029: scope + actions + toggles survive the save so the edit
       * popup prefills with the saved level instead of opening blank. */
      scope: cleanLevelScope(l.scope),
      actions: Array.isArray(l.actions)
        ? (l.actions as unknown[]).map(String).filter((a: string) => ['approve', 'reject', 'recommend'].includes(a))
        : ['approve', 'reject'],
      commentOnReject: l.commentOnReject !== false,
      mandatory: l.mandatory !== false,
      skipIf: l.skipIf && (l.skipIf as Record<string, unknown>).field ? l.skipIf : null,
      autoApproveIf: l.autoApproveIf && (l.autoApproveIf as Record<string, unknown>).field ? l.autoApproveIf : null,
    }));

    const cleanRules: Record<string, unknown> = {
      // Submission-window / cap rules
      windowDays: Math.max(0, Number(rules.windowDays) || 0),
      monthlyCap: Math.max(0, Number(rules.monthlyCap) || 0),
      weeklyCap: Math.max(0, Number(rules.weeklyCap) || 0),
      overCapAction: rules.overCapAction === 'block' ? 'block' : 'review',
      autoDeductThresholdHours: Math.max(0, Number(rules.autoDeductThresholdHours) || 0),
      autoDeductLeaveDays: Math.max(0, Number(rules.autoDeductLeaveDays) || 0),
      geoFencingEnabled: !!rules.geoFencingEnabled,
      allowedIps: Array.isArray(rules.allowedIps) ? rules.allowedIps.map(String).filter(Boolean) : [],
      requireQrVerification: rules.requireQrVerification !== false,
      // Shift & Grace policy (unified from legacy AttendancePolicyRule)
      shiftStartDefault: typeof rules.shiftStartDefault === 'string' ? rules.shiftStartDefault : '09:30',
      shiftEndDefault: typeof rules.shiftEndDefault === 'string' ? rules.shiftEndDefault : '18:30',
      breakDurationMinutes: Math.max(0, Math.min(180, Number(rules.breakDurationMinutes) || 60)),
      breakStartDefault: typeof rules.breakStartDefault === 'string' ? rules.breakStartDefault : '13:30',
      breakEndDefault: typeof rules.breakEndDefault === 'string' ? rules.breakEndDefault : '14:30',
      lateGraceMinutes: Math.max(0, Math.min(120, Number(rules.lateGraceMinutes) || 30)),
      earlyGraceMinutes: Math.max(0, Math.min(120, Number(rules.earlyGraceMinutes) || 10)),
      // Late-mark policy
      lateMarkAllowancePerMonth: Math.max(0, Math.min(31, Number(rules.lateMarkAllowancePerMonth) || 0)),
      lateMarkHalfDayOnExceed: !!rules.lateMarkHalfDayOnExceed,
      halfDayAfterMinutes: Math.max(0, Math.min(480, Number(rules.halfDayAfterMinutes) || 0)),
      lateMarkNotApplicableOnTour: rules.lateMarkNotApplicableOnTour !== false,
      // Overtime policy
      autoOvertimeEnabled: rules.autoOvertimeEnabled !== false,
      overtimeThresholdMinutes: Math.max(0, Math.min(1440, Number(rules.overtimeThresholdMinutes) || 480)),
      overtimeRequiresProductionThreshold: rules.overtimeRequiresProductionThreshold !== false,
      firstPunchIsCheckIn: rules.firstPunchIsCheckIn !== false,
      laterBiometricPunchIsCheckout: rules.laterBiometricPunchIsCheckout !== false,
      latestPunchIsFinalCheckout: rules.latestPunchIsFinalCheckout !== false,
      biometricBreaksEnabled: rules.biometricBreaksEnabled === true,
      duplicatePunchWindowMinutes: Math.max(0, Math.min(30, Number(rules.duplicatePunchWindowMinutes) || 2)),
      // Gate-pass policy
      gatePassMaxPerMonth: Math.max(0, Math.min(31, Number(rules.gatePassMaxPerMonth) || 0)),
      gatePassHalfDayOnExceed: rules.gatePassHalfDayOnExceed !== false,
      gatePassHalfDayNextDay: rules.gatePassHalfDayNextDay !== false,
      gatePassEarlyHours: Math.max(0, Math.min(12, Number(rules.gatePassEarlyHours) || 0)),
    };

    /* BUG_043: persist the wizard's availability source inside the rules
     * JSON. The engine reads only its own keys, so the extra field is
     * inert to it.
     * BUG_057: the SLA / escalation settings persist the same way. */
    const availFromBody = sanitizeAvailability((rules as Record<string, unknown>).availability);
    if (availFromBody) cleanRules.availability = availFromBody;
    const slaFromBody = sanitizeSlaSettings((rules as Record<string, unknown>).sla);
    if (slaFromBody) cleanRules.sla = slaFromBody;

    const name = (body.name as string) || `Attendance Workflow — ${requestType}`;
    const data = {
      requestType,
      companyId,
      name,
      isActive: true,
      levels: JSON.stringify(cleanLevels),
      rules: JSON.stringify(cleanRules),
      // Policy document linkage + employee scope (new — unification pass)
      policyDocumentId: (body.policyDocumentId as string) || null,
      employmentType: ['all', 'full-time', 'part-time', 'contract', 'internship'].includes(String(body.employmentType))
        ? String(body.employmentType) : 'all',
      branchId: (body.branchId as string) || null,
      departmentId: (body.departmentId as string) || null,
      employeeStatus: ['all', 'active', 'on_leave', 'inactive'].includes(String(body.employeeStatus))
        ? String(body.employeeStatus) : 'all',
    };

    // Find existing config by requestType + companyId + scope (so different
    // scopes can coexist — e.g. one config for full-time, another for contract).
    const existing = await (db as any).attendanceWorkflowConfig?.findFirst({
      where: {
        requestType,
        isActive: true,
        companyId: companyId || null,
        employmentType: data.employmentType,
        branchId: data.branchId,
        departmentId: data.departmentId,
        employeeStatus: data.employeeStatus,
      },
    });
    let saved: unknown;
    if (existing) {
      /* BUG_043: a PUT that does not carry availability (the wizard's
       * level-delete path, older callers) keeps the previously saved
       * source instead of silently resetting it.
       * BUG_057: the same preservation applies to the SLA settings. */
      if (!availFromBody || !slaFromBody) {
        try {
          const prevRules = JSON.parse((existing as any).rules || '{}');
          let preserved = { ...cleanRules };
          if (!availFromBody) {
            const prevAvail = sanitizeAvailability((prevRules as Record<string, unknown>)?.availability);
            if (prevAvail) preserved = { ...preserved, availability: prevAvail };
          }
          if (!slaFromBody) {
            const prevSla = sanitizeSlaSettings((prevRules as Record<string, unknown>)?.sla);
            if (prevSla) preserved = { ...preserved, sla: prevSla };
          }
          data.rules = JSON.stringify(preserved);
        } catch { /* nothing to preserve */ }
      }
      saved = await (db as any).attendanceWorkflowConfig.update({ where: { id: existing.id }, data });
    } else {
      saved = await (db as any).attendanceWorkflowConfig.create({ data });
    }
    return ok({ config: saved }, 201);
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to save workflow config', 500);
  }
}

export async function POST(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Admin only', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    if (body.action === 'sla-sweep') {
      const result = await processSlaOverdue(db, null);
      return ok({ message: 'SLA sweep complete', ...result });
    }
    return fail('Unknown action');
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'SLA sweep failed', 500);
  }
}
