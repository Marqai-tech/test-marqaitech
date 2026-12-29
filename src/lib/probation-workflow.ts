/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed workflow lib: tenant Prisma handle and review JSON payloads are consumed as any (kept surgical; no runtime change) */
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { createNotification } from '@/lib/notifications';
import { sendTenantEmail } from '@/lib/notification-channels';
import { buildBrandedEmailForTenant } from '@/lib/tenant-branding';
import { getEmpModuleRules, probationForType } from '@/lib/employee-module-rules';
import type { ProbationNoticeSection } from '@/lib/employee-module-defaults';
import { writeAuditLog } from '@/lib/employee-lifecycle';
import { ensureLetterSchema } from '@/lib/hr-letters';
import { renderTemplate, wrapWithLetterhead, type LetterheadLike } from '@/lib/hr-letters-catalog';
import type { WorkflowTier } from '@/lib/approverResolve';

// ─── Probation evaluation form (BUG_491) ───────────────────────────────
// The seven criteria every probation evaluation form must rate (1-5). Shared
// by the collection POST route (reviewFormRequired validation), the [id]
// PATCH route (decision-submit persistence) and the my-profile payload.
export const PROBATION_RATING_CRITERIA = [
  'Job Knowledge',
  'Quality of Work',
  'Productivity',
  'Communication',
  'Teamwork',
  'Attendance and Punctuality',
  'Learning Ability',
] as const;

export type ProbationRating = { criterion: string; score: number };

/** Keep only well-formed {criterion, score 1..5} entries from an untrusted payload. */
export function sanitizeProbationRatings(value: unknown): ProbationRating[] {
  if (!Array.isArray(value)) return [];
  const out: ProbationRating[] = [];
  for (const item of value) {
    const r = item as { criterion?: unknown; score?: unknown } | null;
    const criterion = typeof r?.criterion === 'string' ? r.criterion.trim() : '';
    const score = Number(r?.score);
    if (criterion && Number.isFinite(score) && score >= 1 && score <= 5) {
      out.push({ criterion, score: Math.round(score) });
    }
  }
  return out;
}

/** Average score across the submitted ratings, rounded to 1 decimal (0 when empty). */
export function averageProbationRating(ratings: ProbationRating[]): number {
  if (!ratings.length) return 0;
  const avg = ratings.reduce((sum, r) => sum + r.score, 0) / ratings.length;
  return Math.round(avg * 10) / 10;
}

export type ProbationHistoryEntry = {
  action: string;
  actorId: string;
  actorRole: string;
  comments: string;
  at: string;
  fromStatus?: string;
  toStatus?: string;
};

export function parseProbationData(value: unknown): Record<string, any> {
  if (typeof value !== 'string' || !value.trim().startsWith('{')) return {};
  try { return JSON.parse(value); } catch { return {}; }
}

export function cleanProbationComment(value: unknown): string {
  return sanitizeMultiLineText(value, 5000);
}

export function validateEffectiveDate(effectiveDate: unknown, joiningDate: Date): string | null {
  if (!effectiveDate) return null;
  const effective = new Date(String(effectiveDate));
  if (Number.isNaN(effective.getTime())) return 'Please enter a valid effective date.';
  const start = new Date(joiningDate);
  effective.setHours(0, 0, 0, 0);
  start.setHours(0, 0, 0, 0);
  return effective < start
    ? `Effective date cannot be before the employee start date (${start.toLocaleDateString('en-IN')}).`
    : null;
}

export function appendProbationHistory(data: Record<string, any>, entry: Omit<ProbationHistoryEntry, 'at' | 'comments'> & { comments?: unknown }) {
  const history = Array.isArray(data.statusHistory) ? data.statusHistory : [];
  data.statusHistory = [...history, {
    ...entry,
    comments: cleanProbationComment(entry.comments),
    at: new Date().toISOString(),
  }];
  return data;
}

// ─── Configuration (BUG_494) ─────────────────────────────────────────────

/** The tenant's Probation & Notice settings merged over the defaults (BUG_494).
 *  Never throws — defaults apply when the settings cannot be read. */
export async function loadProbationNoticeSettings(db: any, tenantId?: string | null): Promise<ProbationNoticeSection> {
  try {
    const rules = await getEmpModuleRules(db, tenantId || null);
    if (rules?.probationNotice) return rules.probationNotice;
  } catch { /* fall through to defaults */ }
  try {
    const { DEFAULT_PROBATION_NOTICE } = await import('@/lib/employee-module-defaults');
    return DEFAULT_PROBATION_NOTICE;
  } catch {
    return {
      probEnabled: true, months: 6, maxExtensions: '1', extDuration: '3 months', reviewReminder: 15,
      confirmBy: 'Manager + HR', confirmationMode: 'auto', noAction: 'Escalate to HR head',
      reviewFormRequired: true, autoLetter: true, restrictLeave: false, noticeRows: [],
      buyout: true, earlyRelease: true, leaveAdjust: false, withdrawalUntil: 'HR approval',
    } as ProbationNoticeSection;
  }
}

/**
 * BUG_494 — the effective confirmation approval chain: the persisted
 * EmployeeWorkflowConfig tiers, or — when "Confirmation approval by" (Probation
 * & Notice settings) names one of the fixed presets — that preset. Shared by
 * the [id] PATCH route (enforcement) and the list API (UI chain display).
 *
 * HRMS_BUG_592 — the CONFIGURED workflow is authoritative: its tiers are shown
 * as the route and become the approval steps whenever a chain is configured.
 * `seed` is the engine's first-run chain (what ensureWorkflowConfig persists
 * for a tenant that never configured the type); the legacy "Confirmation Done By"
 * preset (HRMS_BUG_590 — field removed) is only the last resort when neither
 * a configured chain nor a seed is supplied.
 */
export function resolveProbationTiers(
  confirmBy: string | null | undefined,
  configuredTiers: WorkflowTier[] | null | undefined,
  opts: { seed?: WorkflowTier[] | null } = {},
): WorkflowTier[] {
  if (configuredTiers && configuredTiers.length) return configuredTiers.map(t => ({ ...t }));
  if (opts.seed && opts.seed.length) return opts.seed.map(t => ({ ...t }));
  // Labels as stored by Employee Configuration → "Confirmation Done By"
  // (legacy aliases 'Manager' / 'HR' kept for older saved values).
  const CONFIRM_BY_TIERS: Record<string, WorkflowTier[]> = {
    'Manager + HR': [
      { approverType: 'reporting_manager', approverName: 'Reporting Manager' },
      { approverType: 'hr_admin', approverName: 'HR Admin' },
    ],
    'Reporting Manager': [{ approverType: 'reporting_manager', approverName: 'Reporting Manager' }],
    'Manager': [{ approverType: 'reporting_manager', approverName: 'Reporting Manager' }],
    'HR only': [{ approverType: 'hr_admin', approverName: 'HR Admin' }],
    'HR': [{ approverType: 'hr_admin', approverName: 'HR Admin' }],
  };
  const preset = CONFIRM_BY_TIERS[String(confirmBy || '').trim()];
  if (preset) return preset.map(t => ({ ...t }));
  return [];
}

/** Human-readable chain, e.g. "Reporting Manager → HR Admin" (BUG_494 UI). */
export function describeProbationChain(tiers: WorkflowTier[]): string {
  return tiers.map(t => t.approverName || t.approverType || 'Approver').join(' → ');
}

/**
 * HRMS_BUG_591 — the probation end date (ISO) of a review: the approved revised
 * end date after an extension, else start (+ joining-date fallback) + period
 * (+ extension). Null when no start is known.
 */
export function probationEndDateIso(data: Record<string, any>, joiningDate?: Date | string | null): string | null {
  if (data.revisedEndDate) { const d = new Date(data.revisedEndDate); if (!isNaN(d.getTime())) return d.toISOString(); }
  const startRaw = data.probationStartDate || joiningDate;
  if (!startRaw) return null;
  const start = new Date(startRaw);
  if (isNaN(start.getTime())) return null;
  const end = new Date(start);
  end.setMonth(end.getMonth() + Number(data.probationPeriod || 0) + Number(data.extensionPeriod || 0));
  return end.toISOString();
}

/** Number of extensions already recorded on a review (statusHistory 'extend'
 *  actions) — compared against maxExtensions (BUG_494). */
export function countProbationExtensions(data: Record<string, any>): number {
  const history = Array.isArray(data?.statusHistory) ? data.statusHistory : [];
  // Only FINALIZED extensions count (each finalized extension writes one
  // `final_extend` entry; tier-level `tier_n_extend` entries are its steps).
  const finalized = history.filter((h: any) => typeof h?.action === 'string' && h.action.toLowerCase().startsWith('final_') && h.action.toLowerCase().includes('extend')).length;
  // Earlier cycles archived on a re-opened review (extension finalized there).
  const cycles = Array.isArray(data?.previousCycles) ? data.previousCycles.filter((c: any) => Number(c?.extensionPeriod) > 0).length : 0;
  if (finalized) return finalized;
  // Legacy rows: an extension period with no history entry still counts.
  return cycles || (Number(data?.extensionPeriod) > 0 ? 1 : 0);
}

/** Read the JSON payload stored in PerformanceReview.comments (object or {}), never throws. */
export function readProbationPayload(comments: unknown): Record<string, any> {
  return parseProbationData(comments) || {};
}

function confirmationLetterText(employee: any, effectiveDate: string) {
  const name = `${employee.firstName || ''} ${employee.lastName || ''}`.trim();
  return `CONFIRMATION LETTER\n\nDate: ${new Date().toLocaleDateString('en-IN')}\n\nDear ${name},\n\nWe are pleased to confirm your employment with effect from ${new Date(effectiveDate).toLocaleDateString('en-IN')}. Your probation has been completed successfully. All employment terms and company policies continue to apply.\n\nCongratulations.\n\nHuman Resources`;
}

/** BUG_493 — HTML body of the probation confirmation letter (hr-letters
 *  template syntax) so the Letter row, the email and the PDF share one text. */
function confirmationLetterHtml(): string {
  return [
    `<p><strong>PROBATION COMPLETION &amp; CONFIRMATION OF EMPLOYMENT</strong></p>`,
    `<p>Date: {{letterDate}}</p>`,
    `<p>Dear {{employeeName}},</p>`,
    `<p>We are pleased to inform you that your probation period has been completed successfully. Your employment with <strong>{{companyName}}</strong> is hereby confirmed in the position of <strong>{{designation}}</strong>, {{department}} with effect from <strong>{{effectiveDate}}</strong>.</p>`,
    `<p>Your performance during the probation period has been evaluated and found satisfactory. All terms and conditions of your employment, including the applicable notice period and leave policies as per company policy for confirmed employees, apply from the effective date.</p>`,
    `<p>We look forward to your continued contribution and wish you a long and successful career with us.</p>`,
    `<p>Congratulations.</p>`,
    `<p>Sincerely,<br/>Human Resources</p>`,
  ].join('');
}

/** BUG_493 — persist the rendered confirmation letter as a Letter row (the
 *  hr-letters service pipeline: renderTemplate + letterhead wrap), so it is
 *  listed under HR Letters alongside the employee Document (PDF). */
async function storeConfirmationLetterRow(db: any, params: {
  employee: any; effectiveDate: string; tenantId: string; actorId: string | null; reviewId: string;
}): Promise<string | null> {
  try {
    await ensureLetterSchema(db);
    let companyId: string | null = null;
    try {
      const rows = await db.$queryRawUnsafe(`SELECT "companyId" FROM "Employee" WHERE "id" = $1 LIMIT 1`, params.employee.id) as Array<{ companyId: string | null }>;
      companyId = rows?.[0]?.companyId || null;
    } catch { /* optional */ }
    let lh: Record<string, any> | null = null;
    let companyName = '';
    if (companyId) {
      try {
        const lhRows = await db.$queryRawUnsafe(`SELECT * FROM "CompanyLetterhead" WHERE "companyId" = $1 AND "isActive" = true ORDER BY "updatedAt" DESC LIMIT 1`, companyId) as Array<Record<string, any>>;
        lh = lhRows?.[0] || null;
        const cRows = await db.$queryRawUnsafe(`SELECT "name" FROM "Company" WHERE "id" = $1 LIMIT 1`, companyId) as Array<{ name: string }>;
        companyName = cRows?.[0]?.name || '';
      } catch { /* letterhead optional */ }
    }
    const designation = params.employee.designation?.title || params.employee.designationName || '';
    const department = params.employee.department?.name || params.employee.departmentName || '';
    const data: Record<string, unknown> = {
      employeeName: `${params.employee.firstName || ''} ${params.employee.lastName || ''}`.trim(),
      employeeCode: params.employee.employeeId || '',
      designation: designation || 'the position held',
      department: department || '—',
      effectiveDate: new Date(params.effectiveDate).toLocaleDateString('en-IN'),
      letterDate: new Date().toLocaleDateString('en-IN'),
      companyName: lh?.companyName || companyName || 'the Company',
    };
    const rendered = renderTemplate(confirmationLetterHtml(), data);
    const content = wrapWithLetterhead(rendered, lh as LetterheadLike | null, String(data.companyName));
    const id = `ltr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const title = `Probation Confirmation Letter — ${data.employeeName}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "Letter" ("id","companyId","templateId","type","title","content","employeeId","recipientName","recipientEmail","sourceModule","sourceId","dataSnapshot","status","generatedById")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'generated',$13)`,
      id, companyId || null, null, 'probation_confirmation_letter', title, content, params.employee.id,
      data.employeeName, params.employee.email || null, 'employees', params.reviewId, JSON.stringify(data), params.actorId || null,
    );
    return id;
  } catch (e) {
    console.warn('[probation-workflow] confirmation Letter row failed (non-fatal):', e instanceof Error ? e.message : e);
    return null;
  }
}

async function ensureDocumentWorkflowColumns(db: any) {
  // Older tenant/test databases predate centralized document management.
  // Keep the upgrade allow-listed and idempotent so Prisma can read and create
  // Document rows without weakening any existing constraints.
  const statements = [
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'other'`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "fileNodeId" TEXT`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "uploadedById" TEXT`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "isRequested" BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "requestedById" TEXT`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "requestedAt" TIMESTAMP(3)`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "requiredFormat" TEXT`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "maxFileSizeMb" INTEGER`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "expiryAlertSent" BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "expiryAlertDays" INTEGER NOT NULL DEFAULT 30`,
  ];
  for (const statement of statements) await db.$executeRawUnsafe(statement);
}

/**
 * BUG_493 — leave policy switch on confirmation. Leave Setup policy cards
 * (LeavePolicyRule) carry employee-status eligibility (`empStatusJson`, e.g.
 * ["Probation"] / ["Confirmed"]); the apply-leave resolver evaluates that
 * eligibility live against Employee.employeeStatus, so the status flip above
 * already moves the employee from the probation card(s) to the confirmed
 * card(s). This step makes the switch explicit and auditable:
 *   • lists the cards that applied before (as probation) and after (as confirmed)
 *   • when the employee record holds EXPLICIT card assignments
 *     (Employee.leavePolicyIds, the Policies tab) that no longer apply, swaps
 *     them for the best confirmed-eligible card through the shared policy
 *     assignment helper (same storage as /api/employees/[id]/policies)
 * Returns readable audit lines; never throws.
 */
export async function switchLeavePolicyOnConfirmation(db: any, params: {
  employeeId: string; tenantId: string; actorId: string | null; reviewId: string;
}): Promise<string[]> {
  const lines: string[] = [];
  try {
    const emp = await db.employee.findUnique({
      where: { id: params.employeeId },
      select: { id: true, companyId: true, employeeType: true, branchId: true, departmentId: true, gender: true, employeeStatus: true },
    });
    if (!emp) return lines;
    const { matchesEmployee } = await import('@/lib/leave-policy-resolver');
    let rules: Array<Record<string, any>> = [];
    try {
      rules = await db.$queryRawUnsafe(
        `SELECT r."id", r."name", r."employmentType", r."branchId", r."departmentId", r."genderApplicability", r."employeeIds", r."empStatusJson"
           FROM "LeavePolicyRule" r
          WHERE r."status" = 'active' AND r."companyId" = $1
          ORDER BY r."priority" DESC NULLS LAST, r."createdAt" ASC`,
        emp.companyId,
      );
    } catch { /* rule table optional */ }
    if (!rules.length) return lines;
    const scopeOf = (r: Record<string, any>) => ({
      employmentType: r.employmentType, branchId: r.branchId, departmentId: r.departmentId,
      genderApplicability: r.genderApplicability, employeeIds: r.employeeIds, empStatusJson: r.empStatusJson,
    });
    const matchesNow = (r: Record<string, any>) => matchesEmployee(emp, scopeOf(r)).match;
    // Only status-restricted cards make the switch visible.
    const statusScoped = rules.filter(r => { try { return Array.isArray(JSON.parse(r.empStatusJson || 'null')) && JSON.parse(r.empStatusJson).length > 0; } catch { return false; } });
    if (statusScoped.length) {
      const beforeScoped = statusScoped.filter(r => matchesEmployee({ ...emp, employeeStatus: 'probation' }, scopeOf(r)).match).map(r => r.name);
      const afterScoped = statusScoped.filter(matchesNow).map(r => r.name);
      lines.push(`Leave policy eligibility switched with the status (Probation → Confirmed): ${beforeScoped.join(', ') || 'none'} → ${afterScoped.join(', ') || 'none'}`);
    }
    // Explicit card assignments that no longer apply are swapped for the best
    // confirmed-eligible card (same storage as the employee Policies tab).
    let explicitIds: string[] = [];
    try {
      const rows = await db.$queryRawUnsafe(`SELECT "leavePolicyIds" FROM "Employee" WHERE "id" = $1`, emp.id) as Array<{ leavePolicyIds: string | null }>;
      const parsed = JSON.parse(rows?.[0]?.leavePolicyIds || '[]');
      if (Array.isArray(parsed)) explicitIds = parsed.map(String).filter(Boolean);
    } catch { /* no explicit assignments */ }
    const stale = explicitIds.filter(id => { const r = rules.find(x => x.id === id); return r && !matchesNow(r); });
    if (stale.length) {
      const replacement = rules.find(r => matchesNow(r) && !explicitIds.includes(r.id) && (r.empStatusJson || '').toLowerCase().includes('confirmed')) || rules.find(r => matchesNow(r) && !explicitIds.includes(r.id));
      const nextIds = explicitIds.filter(id => !stale.includes(id));
      if (replacement) nextIds.push(replacement.id);
      const { assignEmployeePolicies } = await import('@/lib/transfer-policies');
      await assignEmployeePolicies(db, emp.id, { leavePolicyIds: JSON.stringify(nextIds) });
      const staleNames = stale.map(id => (rules.find(r => r.id === id)?.name) || id).join(', ');
      lines.push(`Explicit leave policy assignment updated on confirmation: ${staleNames} → ${replacement ? replacement.name : 'no confirmed-eligible card configured (scope-matched cards apply automatically)'}`);
      await writeAuditLog(db, {
        userId: params.actorId, action: 'PROBATION_CONFIRMED', module: 'employees', targetEmployeeId: emp.id,
        section: 'job', fieldName: 'leavePolicyIds', oldValue: JSON.stringify(explicitIds), newValue: JSON.stringify(nextIds),
        details: `Leave policy cards switched on probation confirmation (review ${params.reviewId}): ${staleNames} → ${replacement?.name || 'scope-matched'}.`,
      }).catch(() => null);
    }
  } catch (e) {
    console.warn('[probation-workflow] leave policy switch skipped:', e instanceof Error ? e.message : e);
  }
  return lines;
}

export async function applyFinalProbationDecision(params: {
  db: any;
  tenantId: string;
  reviewId: string;
  employeeId: string;
  action: string;
  effectiveDate?: string | null;
  extensionPeriod?: number | null;
  /** null for system-initiated decisions (e.g. "Auto-confirm on end date") */
  actorId: string | null;
  actorRole: string;
  comments?: unknown;
  probationData: Record<string, any>;
  terminateOnReject?: boolean;
}) {
  const { db, tenantId, employeeId, reviewId } = params;
  const employee = await db.employee.findUnique({
    where: { id: employeeId },
    // BUG_493 — employeeType / isManagement drive the configured notice
    // period row; employeeStatus / noticePeriodDays are the audit old-values;
    // designation / department feed the confirmation letter.
    select: {
      id: true, firstName: true, lastName: true, employeeId: true, email: true, userId: true, dateOfJoining: true,
      employeeType: true, isManagement: true, employeeStatus: true, noticePeriodDays: true,
      designation: { select: { title: true } }, department: { select: { name: true } },
    },
  });
  if (!employee) throw new Error('Employee not found while finalizing probation review.');
  // BUG_494 — Probation & Notice settings drive the letter policy (autoLetter).
  const settings = await loadProbationNoticeSettings(db, tenantId);

  const comments = cleanProbationComment(params.comments);
  const data = { ...params.probationData };
  let effectiveDate = params.effectiveDate || data.effectiveDate || new Date().toISOString();
  // HRMS_BUG_591 — Confirmation Date Mode (Employee Configuration → Probation & Notice):
  //   • Automatic — the confirmation date IS the probation end date (computed here,
  //     whatever the client sent);
  //   • Manual — HR enters the effective date when confirming; missing → refused.
  if (params.action === 'approve') {
    if (settings.confirmationMode === 'manual') {
      if (!params.effectiveDate && !data.effectiveDate) {
        throw new Error('Confirmation date is required — Confirmation Date Mode is Manual (HR enters the effective date)');
      }
    } else {
      const endIso = probationEndDateIso(data, employee.dateOfJoining);
      if (endIso) effectiveDate = endIso;
    }
  }
  const dateError = validateEffectiveDate(effectiveDate, employee.dateOfJoining);
  if (dateError) throw new Error(dateError);

  // HRMS_BUG_582 — a TERMINATE recommendation finalised by the chain raises a
  // Termination request (TERM-nnn) that routes through the Termination workflow;
  // the employee status changes only when that request is finally approved.
  const isTerminateRecommendation = params.action !== 'approve' && params.action !== 'extend'
    && String(data.decision || '').toLowerCase() === 'terminate';
  // Typed as a plain string so the explicit terminate decision stays a
  // complete state machine for the type-checker.
  const decision: string = params.action === 'approve'
    ? 'confirm'
    : params.action === 'extend'
      ? 'extend'
      // Rejecting a probation review must not terminate the employee. A
      // termination is a separate, explicit workflow decision (HRMS_BUG_582:
      // a terminate recommendation becomes a Termination request instead).
      : isTerminateRecommendation
        ? 'terminate'
        : 'rejected';
  // A terminate recommendation closes the probation chain but awaits the
  // Termination request's final approval before the status changes.
  const reviewStatus = decision === 'confirm' || decision === 'extend' || decision === 'terminate' ? 'completed' : 'rejected';
  appendProbationHistory(data, {
    action: `final_${decision}`,
    actorId: params.actorId || 'system',
    actorRole: params.actorRole,
    comments,
    fromStatus: String(data.decision || 'pending'),
    toStatus: decision,
  });
  data.decision = decision;
  data.workflowStage = 'completed';
  data.effectiveDate = effectiveDate;
  data.finalComments = comments;
  data.finalActionedBy = params.actorId;
  data.finalActionDate = new Date().toISOString();

  let letterDocument: any = null;
  let letterEmailHtml = '';
  let letterAvailable = false;
  // HRMS_BUG_582 — Termination request raised from a terminate recommendation
  let terminationRequest: { id: string; requestNo: string; pending: boolean; error?: string } | null = null;

  // Helper: update Employee status with Prisma-first + RAW SQL fallback
  // (same pattern as Task 159 — tenant DBs with schema drift make
  // db.employee.update throw, so we fall back to a targeted RAW SQL UPDATE).
  async function applyEmployeeStatus(empId: string, empStatus: string, status: string) {
    try {
      await db.employee.update({
        where: { id: empId },
        data: { employeeStatus: empStatus, status },
      });
    } catch (prismaErr) {
      console.warn('[probation-workflow] Prisma employee.update failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
      await db.$executeRawUnsafe(
        `UPDATE "Employee" SET "employeeStatus" = $1, "status" = $2, "updatedAt" = NOW() WHERE "id" = $3`,
        empStatus, status, empId,
      );
    }
  }

  if (decision === 'confirm') {
    // BUG_493 — confirmationMode 'manual' only gates WHO approves the
    // decision (the approval chain); once the authorized final decision is
    // submitted here, the status change always applies.
    const oldEmployeeStatus = employee.employeeStatus || null;
    await applyEmployeeStatus(employeeId, 'confirmed', 'active');
    // Structured audit for the employeeStatus change (old → new).
    try {
      await writeAuditLog(db, {
        userId: params.actorId,
        action: 'PROBATION_CONFIRMED',
        module: 'employees',
        targetEmployeeId: employeeId,
        section: 'job',
        fieldName: 'employeeStatus',
        oldValue: oldEmployeeStatus,
        newValue: 'confirmed',
        details: `Employee confirmed via probation review ${reviewId} (effective ${new Date(effectiveDate).toLocaleDateString('en-IN')}).`,
      });
    } catch { /* audit non-critical */ }
    // HRMS_BUG_589 — Growth Path History entry for the confirmation (date,
    // probation → confirmed, the final comments, the approver).
    try {
      const { recordGrowthEvent } = await import('@/lib/growth-history');
      const actor = params.actorId
        ? await db.user.findUnique({ where: { id: params.actorId }, select: { name: true } }).catch(() => null)
        : null;
      await recordGrowthEvent(db, {
        employeeId,
        eventType: 'confirmation',
        eventDate: effectiveDate,
        fromLabel: `Probation${employee.employeeStatus ? ` (${employee.employeeStatus})` : ''}`,
        toLabel: `Confirmed as ${employee.designation?.title || 'employee'}`,
        reason: comments || null,
        approvedBy: (actor as { name?: string | null } | null)?.name || (params.actorId === null ? 'System (auto-confirm)' : 'Authorized approver'),
        sourceTable: 'performance_review',
        sourceId: reviewId,
        requestNo: reviewId,
        createdBy: params.actorId,
      });
    } catch { /* growth-history is best-effort */ }
    // BUG_493 — the leave policy switches from the probation card(s) to the
    // confirmed card(s) with the status (eligibility is evaluated live by the
    // leave resolver); explicit card assignments are swapped + audited here.
    try {
      data.leavePolicySwitch = await switchLeavePolicyOnConfirmation(db, { employeeId, tenantId, actorId: params.actorId, reviewId });
    } catch { /* policy switch is best-effort — confirmation already applied */ }
    // BUG_493 — post-confirmation notice period comes from the Probation &
    // Notice settings (Configuration & Settings): noticeAfter for the
    // employee's employment type, managersNotice when they are management.
    try {
      const noticeRow = probationForType(settings, employee.employeeType || 'Full-time');
      const noticeDays = noticeRow
        ? (employee.isManagement ? (noticeRow.managersNotice ?? noticeRow.noticeAfter) : noticeRow.noticeAfter)
        : null;
      if (noticeDays && Number(noticeDays) > 0 && Number(noticeDays) !== Number(employee.noticePeriodDays ?? -1)) {
        data.noticePeriodDaysApplied = Number(noticeDays);
        try {
          await db.employee.update({ where: { id: employeeId }, data: { noticePeriodDays: Number(noticeDays) } });
        } catch (prismaErr) {
          console.warn('[probation-workflow] Prisma noticePeriodDays update failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
          await db.$executeRawUnsafe(
            `UPDATE "Employee" SET "noticePeriodDays" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
            Number(noticeDays), employeeId,
          );
        }
        try {
          await writeAuditLog(db, {
            userId: params.actorId,
            action: 'PROBATION_CONFIRMED',
            module: 'employees',
            targetEmployeeId: employeeId,
            section: 'job',
            fieldName: 'noticePeriodDays',
            oldValue: employee.noticePeriodDays != null ? String(employee.noticePeriodDays) : null,
            newValue: String(noticeDays),
            details: `Notice period set from Probation & Notice settings (${noticeRow?.type || 'Full-time'}${employee.isManagement ? ', management' : ''}) after confirmation.`,
          });
        } catch { /* audit non-critical */ }
      }
    } catch (noticeErr) {
      // Notice-period config is optional — confirmation proceeds without it.
      console.warn('[probation-workflow] notice period update skipped:', noticeErr instanceof Error ? noticeErr.message : noticeErr);
    }
    // Letter generation is BEST-EFFORT: a PDF/storage failure must never
    // block the confirmation itself (status, notice period, audits and the
    // employee notification all apply above regardless).
    // BUG_494 — "Generate confirmation letter automatically" (Probation &
    // Notice settings): when switched off, no letter document/row is produced
    // (HR issues it manually) and the notification no longer promises one.
    data.payrollEligible = true;
    data.payrollEligibilityDate = effectiveDate;
    if (settings?.autoLetter !== false) {
      try {
        await ensureDocumentWorkflowColumns(db);
        const letter = confirmationLetterText(employee, effectiveDate);
        letterEmailHtml = `<div style="white-space:pre-line;border:1px solid #ddd;padding:16px;margin-top:16px">${letter.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>`;
        const { jsPDF } = await import('jspdf');
        const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(11);
        pdf.text(pdf.splitTextToSize(letter, 490), 52, 70);
        const fileUrl = pdf.output('datauristring');
        letterDocument = await db.document.create({
          data: {
            employeeId,
            name: `Confirmation Letter - ${new Date(effectiveDate).toLocaleDateString('en-CA')}.pdf`,
            type: 'confirmation_letter',
            category: 'lifecycle',
            fileUrl,
            description: `Automatically generated after probation confirmation${params.actorId ? '' : ' (auto-confirm on end date)'}. Payroll eligible from ${new Date(effectiveDate).toLocaleDateString('en-IN')}.`,
            ...(params.actorId ? { uploadedById: params.actorId } : {}),
          },
        });
        data.confirmationLetter = letterDocument.id;
        // BUG_493 — the hr-letters service copy (Letter row, letterhead-wrapped HTML).
        const letterRowId = await storeConfirmationLetterRow(db, {
          employee, effectiveDate, tenantId, actorId: params.actorId, reviewId,
        });
        if (letterRowId) data.confirmationLetterRowId = letterRowId;
      } catch (letterErr) {
        console.warn('[probation-workflow] confirmation letter generation failed (non-fatal):', letterErr instanceof Error ? letterErr.message : letterErr);
        letterEmailHtml = '';
      }
    }
    letterAvailable = !!letterDocument;
  } else if (decision === 'extend') {
    // The clamped, cumulative extension stored on the review wins over the raw
    // request value (a second extension adds to the first — BUG_494 limits).
    const months = Number(data.extensionPeriod) || Number(params.extensionPeriod) || 0;
    data.extensionPeriod = months;
    const base = new Date(data.probationStartDate || employee.dateOfJoining);
    base.setMonth(base.getMonth() + Number(data.probationPeriod || 0) + months);
    data.revisedEndDate = base.toISOString();
    await applyEmployeeStatus(employeeId, 'probation', 'active');
  } else if (decision === 'terminate') {
    // HRMS_BUG_582 — the employee's status does NOT change here. A Termination
    // request (TERM-nnn) linked to this review is created and routed through the
    // Termination workflow; its final approval applies the status and closes
    // this record (closeLinkedProbationReview). If the request could not be
    // created (table unavailable) the explicit terminate decision falls back to
    // the direct status change so the authorized decision never dead-ends.
    let termination: { id: string; requestNo: string; pending: boolean; error?: string } | null = null;
    try {
      termination = await createProbationTerminationRequest(db, {
        tenantId, reviewId, employeeId, actorId: params.actorId, actorRole: params.actorRole,
        effectiveDate, comments: comments || data.finalComments || data.hrComments || data.reviewComments || '',
        ratings: Array.isArray(data.ratings) ? data.ratings : [],
      });
    } catch (termErr) {
      const err = termErr instanceof Error ? termErr.message : String(termErr);
      console.warn('[probation-workflow] termination request creation failed (falling back to direct status):', err);
      termination = { id: '', requestNo: '', pending: false, error: err };
    }
    data.terminationRequestId = termination?.id || null;
    data.terminationRequestNo = termination?.requestNo || null;
    data.terminationApplied = false;
    data.terminationPending = Boolean(termination?.pending);
    if (!termination?.pending) {
      await applyEmployeeStatus(employeeId, 'terminated', 'terminated');
      data.terminationApplied = true;
    }
    data.payrollEligible = false;
    terminationRequest = termination;
  }

  const review = await db.performanceReview.update({
    where: { id: reviewId },
    data: { status: reviewStatus, comments: JSON.stringify(data), reviewDate: new Date() },
  });

  const name = `${employee.firstName} ${employee.lastName}`.trim();
  const title = decision === 'confirm' ? 'Employment Confirmed' : decision === 'extend' ? 'Probation Extended' : decision === 'terminate' ? 'Probation Review Outcome – Employment Termination' : 'Probation Review Rejected';
  // BUG_492 — the employee-facing outcome (ratings, remarks, decision) is shown
  // in My Profile → Probation, so the notification links there.
  const employeeLink = '/my-profile';
  const message = decision === 'confirm'
    ? `Your employment is confirmed effective ${new Date(effectiveDate).toLocaleDateString('en-IN')}.${letterAvailable ? ' Your confirmation letter is available in Documents.' : ''}`
    : decision === 'extend'
      ? `Your probation has been extended${data.revisedEndDate ? ` until ${new Date(data.revisedEndDate).toLocaleDateString('en-IN')}` : ''}.`
      : decision === 'terminate'
        ? `Following the authorized probation decision, your employment is terminated effective ${new Date(effectiveDate).toLocaleDateString('en-IN')}. Please contact HR regarding the formal letter, final settlement, and exit formalities.`
        : 'Your probation review was rejected. Please contact HR for the next steps under your company policy.';
  // HRMS_BUG_582 — while the Termination request is pending approval the employee
  // is NOT told the employment ended (the authorized outcome is not final yet);
  // HR admins get the pending-request alert instead.
  const employeeFacing = !(decision === 'terminate' && terminationRequest?.pending);
  const inAppResult = employee.userId && employeeFacing
    ? await createNotification({ tenantId, userId: employee.userId, title, message, type: decision === 'terminate' ? 'warning' : 'success', category: 'performance', link: employeeLink })
    : null;
  let emailResult: { success: boolean; error?: string } | null = null;
  if (employee.email && employeeFacing) {
    // REQ 5 — wrap the probation-outcome body in the tenant-branded template.
    // BUG_491/492 — the email carries the evaluation ratings and remarks.
    const ratingLines = Array.isArray(data.ratings) && data.ratings.length
      ? `<p><strong>Performance ratings (1 = Poor · 5 = Excellent):</strong></p><ul>${(data.ratings as Array<{ criterion?: string; score?: number }>).map(r => `<li>${String(r.criterion || '').replace(/</g, '&lt;')}: ${Number(r.score) || 0}/5</li>`).join('')}</ul>`
      : '';
    const remarkLines = [
      data.strengths ? `<p><strong>Strengths:</strong><br/>${String(data.strengths).replace(/</g, '&lt;').replace(/\n/g, '<br/>')}</p>` : '',
      data.improvements ? `<p><strong>Areas of improvement:</strong><br/>${String(data.improvements).replace(/</g, '&lt;').replace(/\n/g, '<br/>')}</p>` : '',
    ].filter(Boolean).join('');
    const bodyHtml = `<p>Dear ${name},</p><p>${message}</p>${decision === 'confirm' ? `${ratingLines}${remarkLines}<p>Review the full outcome in My Profile → Probation.</p>${letterAvailable ? '<p>Your confirmation letter is stored in your employee Documents section.</p>' : ''}${letterEmailHtml}` : ''}<p>HR Team</p>`;
    try {
      const html = await buildBrandedEmailForTenant(tenantId, { title, bodyHtml });
      emailResult = await sendTenantEmail(db, tenantId, {
        to: employee.email,
        subject: title,
        html,
      }).catch((error) => ({ success: false, error: error instanceof Error ? error.message : 'Email delivery failed' }));
    } catch (error) {
      emailResult = { success: false, error: error instanceof Error ? error.message : 'Email build failed' };
    }
  }
  data.notificationHistory = Array.isArray(data.notificationHistory) ? data.notificationHistory : [];
  data.notificationHistory.push({
    event: `probation_${decision}`,
    recipientUserId: employee.userId || null,
    recipientEmail: employee.email || null,
    inAppStatus: inAppResult ? 'sent' : 'skipped',
    emailStatus: emailResult?.success ? 'sent' : employee.email ? 'failed' : 'skipped',
    emailError: emailResult?.error || null,
    approverId: params.actorId,
    comments,
    effectiveDate,
    revisedEndDate: data.revisedEndDate || null,
    at: new Date().toISOString(),
  });
  await db.performanceReview.update({ where: { id: reviewId }, data: { comments: JSON.stringify(data) } });
  // HRMS_BUG_582 — HR alert for the pending Termination request raised from this review
  if (decision === 'terminate' && terminationRequest?.pending && tenantId) {
    try {
      const admins = await db.user.findMany({ where: { tenantId, role: { in: ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'] }, status: 'active' }, select: { id: true }, take: 20 }).catch(() => [] as { id: string }[]);
      for (const a of admins) {
        await createNotification({ tenantId, userId: a.id, title: 'Termination request raised from a probation review', message: `Termination request ${terminationRequest.requestNo} for ${name} is pending approval (probation review recommended termination). The employee status changes on final approval.`, type: 'warning', category: 'workflow', link: '/employees/termination' }).catch(() => null);
      }
    } catch { /* alert is non-critical */ }
  }
  // BUG_493 — everything logged: decision, effective date, letter ids, notification status.
  await db.auditLog.create({ data: {
    userId: params.actorId || null,
    action: `PROBATION_${decision.toUpperCase()}`,
    module: 'employees',
    details: JSON.stringify({
      reviewId, employeeId, decision, comments, effectiveDate,
      terminationRequestId: terminationRequest?.id || null,
      terminationRequestNo: terminationRequest?.requestNo || null,
      terminationPending: Boolean(terminationRequest?.pending),
      noticePeriodDays: decision === 'confirm' ? data.noticePeriodDaysApplied ?? null : null,
      confirmationLetterDocumentId: data.confirmationLetter || null,
      confirmationLetterRowId: data.confirmationLetterRowId || null,
      leavePolicySwitch: Array.isArray(data.leavePolicySwitch) ? data.leavePolicySwitch : [],
      autoLetterSetting: settings?.autoLetter !== false,
      inApp: inAppResult ? 'sent' : 'skipped', email: emailResult?.success ? 'sent' : (employee.email && employeeFacing ? 'failed' : 'skipped'),
      timestamp: new Date().toISOString(),
    }),
  } }).catch(() => null);
  return { review, data, employee, letterDocument, decision, reviewStatus, letterRowId: (data.confirmationLetterRowId as string | undefined) || null, terminationRequest };
}

// ─── HRMS_BUG_582 — Terminate recommendation → Termination request ─────────

/** Editable-comment cap for the auto-raised termination's detailed reason. */
const PROBATION_TERMINATION_REASON_MAX = 2000;

function ratingsSummary(ratings: unknown): string {
  if (!Array.isArray(ratings) || !ratings.length) return '';
  return (ratings as Array<{ criterion?: string; score?: number }>)
    .map((r) => `${String(r.criterion || '').replace(/[^A-Za-z0-9 .\-/]/g, '').slice(0, 60)}: ${Number(r.score) || 0}/5`)
    .join('; ');
}

async function regClass(db: any, name: string): Promise<boolean> {
  try { const r = (await db.$queryRawUnsafe(`SELECT to_regclass($1) AS reg`, `"${name}"`)) as any[]; return Boolean(r?.[0]?.reg); } catch { return false; }
}

/**
 * Raise a Termination request (TERM-nnn) from a probation review whose final
 * recommendation is "Terminate". The request is linked to the review
 * (Termination.probationReviewId) and snapshotted with the ACTIVE Termination
 * workflow's tiers, so it routes through the same chain as a manually raised
 * termination and appears in My Approvals. The employee status is NOT changed
 * here — the termination's final approval does that and then closes the review
 * (closeLinkedProbationReview).
 *
 * Returns { id, requestNo, pending: true }. Throws when the Termination table
 * does not exist on the tenant (the caller falls back to the direct status).
 */
export async function createProbationTerminationRequest(db: any, params: {
  tenantId: string;
  reviewId: string;
  employeeId: string;
  actorId: string | null;
  actorRole: string;
  effectiveDate: string;
  comments: string;
  ratings: unknown;
}): Promise<{ id: string; requestNo: string; pending: boolean }> {
  if (!(await regClass(db, 'Termination'))) throw new Error('Termination table is not available on this tenant');
  try { await db.$executeRawUnsafe(`ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "probationReviewId" TEXT`); } catch { /* link column optional */ }
  const { nextRequestNumber } = await import('@/lib/request-numbering');
  const { loadActiveWorkflowTiers } = await import('@/lib/approvalScopes');
  const { resolveTierApprovers } = await import('@/lib/approverResolve');
  const { createNotification, sendNotificationEmail } = await import('@/lib/notifications');

  // One active termination per employee: reuse an in-flight request instead of a duplicate.
  const existing = (await db.$queryRawUnsafe(
    `SELECT "id", "requestNo" FROM "Termination" WHERE "employeeId"=$1 AND "status" IN ('pending','approved','processing') ORDER BY "createdAt" DESC LIMIT 1`, params.employeeId,
  ).catch(() => [])) as any[];
  if (existing?.[0]?.id) {
    const requestNo = String(existing[0].requestNo || '') || await nextRequestNumber(db, params.tenantId || null, 'termination');
    return { id: String(existing[0].id), requestNo, pending: true };
  }

  const id = `term-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const requestNo = await nextRequestNumber(db, params.tenantId || null, 'termination');
  const tiers = await loadActiveWorkflowTiers(db as unknown as Parameters<typeof loadActiveWorkflowTiers>[0], params.tenantId || null, 'termination').catch(() => null);
  const effective = new Date(params.effectiveDate);
  const effIso = isNaN(effective.getTime()) ? new Date().toISOString() : effective.toISOString();
  const summary = ratingsSummary(params.ratings);
  const reason = sanitizeMultiLineText(
    `Raised from the probation review (recommendation: Terminate).${summary ? ` Evaluation: ${summary}.` : ''}${params.comments ? ` Approver comments: ${params.comments}` : ''}`,
    PROBATION_TERMINATION_REASON_MAX,
  );
  await db.$executeRawUnsafe(
    `INSERT INTO "Termination" ("id","requestNo","employeeId","terminationType","terminationDate","lastWorkingDate","noticePeriodServed","reasonCategory","detailedReason","assetsToReturn","finalSettlementRequired","status","submittedById","settlementStatus","clearanceStatus","approvalHistory","notificationHistory","approvalTiers","attachmentName","probationReviewId")
     VALUES ($1,$2,$3,'Probation failure',$4,$4,false,'Performance',$5,NULL,true,'pending',$6,'pending_payroll_review','not_required',$7::jsonb,$8::jsonb,$9::jsonb,NULL,$10)`,
    id, requestNo, params.employeeId, effIso, reason || null, params.actorId || null,
    JSON.stringify([{ action: 'submitted', userId: params.actorId || null, at: new Date().toISOString(), source: 'probation', reviewId: params.reviewId }]),
    JSON.stringify([]), tiers ? JSON.stringify(tiers) : null, params.reviewId,
  );

  // Notify the resolved tier-1 approvers (or the admin roles when unresolvable).
  let notifyUsers: { id: string; email: string | null }[] = [];
  try {
    if (tiers?.length) {
      const t1 = await resolveTierApprovers(db as unknown as Record<string, unknown>, tiers[0], params.employeeId);
      if (t1.userIds.length) notifyUsers = await db.user.findMany({ where: { id: { in: t1.userIds }, status: 'active' }, select: { id: true, email: true } }).catch(() => []);
    }
  } catch { /* fall through to the role audience */ }
  if (!notifyUsers.length) {
    notifyUsers = await db.user.findMany({ where: { tenantId: params.tenantId, role: { in: ['super_admin', 'tenant_admin', 'ceo', 'admin'] }, status: 'active' }, select: { id: true, email: true } }).catch(() => []);
  }
  const link = '/employees/termination';
  for (const u of notifyUsers) {
    const n = await createNotification({ tenantId: params.tenantId, userId: u.id, title: 'Termination Request Pending Approval', message: `Termination request ${requestNo} (raised from a probation review) is pending approval.`, type: 'warning', category: 'employee_lifecycle' as never, link }).catch(() => null);
    if (n?.id && u.email) await sendNotificationEmail(db, params.tenantId, n, u.email, 'Termination Request Pending Approval', `<p>Termination request ${requestNo} (raised from a probation review) is pending approval.</p>`).catch(() => {});
  }
  try {
    await db.auditLog.create({ data: { userId: params.actorId || null, action: 'CREATE_TERMINATION_REQUEST', module: 'employees', details: `Termination request ${requestNo} raised from probation review ${params.reviewId} for ${params.employeeId} (recommendation: Terminate)` } });
  } catch { /* audit non-critical */ }
  return { id, requestNo, pending: true };
}

/**
 * HRMS_BUG_582 — called when the Termination request raised from a probation
 * review is finally approved and effective: the review is closed with the
 * outcome recorded (terminationApplied) and the employment status synced with
 * the terminated Employee row. Best-effort — never blocks the approval itself.
 */
export async function closeLinkedProbationReview(db: any, params: {
  tenantId?: string | null;
  reviewId: string | null | undefined;
  employeeId: string;
  requestNo: string;
  actorId: string | null;
  effectiveDate?: string | Date | null;
}): Promise<void> {
  if (!params.reviewId) return;
  try {
    const existing = await db.performanceReview.findUnique({ where: { id: params.reviewId }, select: { id: true, comments: true, status: true } });
    if (!existing) return;
    const data = parseProbationData(existing.comments);
    if (data.terminationApplied) return; // already closed by an earlier approval
    const appliedAt = new Date().toISOString();
    appendProbationHistory(data, {
      action: 'termination_approved',
      actorId: params.actorId || 'system',
      actorRole: 'system',
      comments: `Termination request ${params.requestNo} approved — employee status set to terminated`,
      fromStatus: String(data.decision || 'terminate'),
      toStatus: 'terminated',
    });
    data.decision = 'terminate';
    data.workflowStage = 'completed';
    data.terminationApplied = true;
    data.terminationAppliedAt = appliedAt;
    data.terminationRequestNo = params.requestNo;
    data.terminationEffectiveDate = params.effectiveDate ? new Date(params.effectiveDate).toISOString() : appliedAt;
    data.payrollEligible = false;
    await db.performanceReview.update({ where: { id: params.reviewId }, data: { status: 'completed', comments: JSON.stringify(data) } });
    // Keep the employment status in step with the terminated Employee row
    // (the probation terminate outcome sets employeeStatus 'terminated' too).
    try { await db.$executeRawUnsafe(`UPDATE "Employee" SET "employeeStatus"='terminated',"updatedAt"=NOW() WHERE "id"=$1 AND "status" IN ('terminated','inactive')`, params.employeeId); } catch { /* status sync optional */ }
    try {
      await writeAuditLog(db, { userId: params.actorId || null, action: 'probation_termination_applied', module: 'employees', targetEmployeeId: params.employeeId, section: 'job', fieldName: 'employeeStatus', oldValue: 'probation', newValue: 'terminated', details: JSON.stringify({ reviewId: params.reviewId, requestNo: params.requestNo, employeeId: params.employeeId }), approvalStatus: 'completed' });
    } catch { /* audit non-critical */ }
  } catch (err) {
    console.warn('[probation-workflow] linked probation review could not be closed:', err instanceof Error ? err.message : err);
  }
}
