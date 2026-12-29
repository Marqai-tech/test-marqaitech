/**
 * Employee Edit Log API — BUG_528 / BUG_529 / BUG_530 / BUG_531
 *
 *   GET /api/employees/edit-log?scope=mine&employeeId=&limit=&offset=&days=
 *
 * Role-scoped view over the structured AuditLog rows (module 'employees'):
 *   - Employees / ESS  → only rows that touch their own employee record.
 *   - Admin / HR roles → every employee change in the tenant.
 *
 * BUG_528 — transfer-related audit rows (action *_TRANSFER_* or details
 * mentioning 'transfer request' / 'transferId') are formatted server-side:
 * the employee cuid and the department / designation / branch ids embedded in
 * the audit details are resolved via db lookups to real names and returned as
 * { employeeName, employeeCode, summary, changes: [{ field, from, to }] } so
 * the page never prints raw JSON or database ids.
 *
 * BUG_529 — role-change rows ('Updated employee <code> (role: <role>)' and
 * EMPLOYEE_ROLE_SET entries) become dedicated 'role_change' entries carrying
 * oldRole → newRole and privilegeChange: true. The previous role is recovered
 * from the employee's earlier role audit row when available.
 *
 * BUG_530 — the 'reference' field was dropped from this response at the time
 * (the Reference column had been removed from the Edit Log page).
 * HRMS_BUG_279 — the design columns are back in full: every entry carries
 * field / oldValue / newValue (derived from the structured columns or the
 * details JSON) plus `reference` (readable request number such as RES-009, or
 * the linked record id) and `referenceId` for the Reference column.
 *
 * BUG_531 — profile-photo values (data:...base64 payloads or long file paths)
 * are sanitized to 'uploaded' (short URLs are kept as-is) and photo rows carry
 * a photoUrl the page can render as a thumbnail — the raw base64 / path never
 * reaches the response.
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { assertEssActivated } from '@/lib/ess-gate';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

type DbClient = Awaited<ReturnType<typeof getDb>>;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'];
const NOT_PROVIDED = 'Not provided';

// BUG_528 — transfer rows: CREATE_/APPROVE_/REJECT_/APPLY_*_TRANSFER plus
// APPROVE_TRANSFER_LEVEL; details fallback per the bug spec.
const TRANSFER_ACTIONS = /TRANSFER/i;
const TRANSFER_DETAILS = /transfer request|transferId/i;

// BUG_529 — role-change rows.
const ROLE_UPDATED_RE = /Updated employee\s+(\S+)\s+\(role:\s*([a-z0-9_]+)\)/i;
const ROLE_INTENT_RE = /Employee\s+(\S+)\s+-\s+(.+?)\s+intended role:\s*([a-z0-9_]+)/i;
// Employee codes look like TECH-078 (uppercase prefix + digits) — used to bind
// free-text rows (photo reviews, role updates) to an employee record.
const EMPLOYEE_CODE_RE = /\b([A-Z]{2,}-\d{1,6})\b/;

// BUG_531 — media values that must never reach the log UI.
const DATA_URL_RE = /^data:[^,]*;base64,/i;

interface AuditRow {
  id: string;
  createdAt: string;
  action: string;
  details: string | null;
  userId: string | null;
  targetEmployeeId: string | null;
  section: string | null;
  fieldName: string | null;
  oldValue: string | null;
  newValue: string | null;
  reason: string | null;
  requestId: string | null;
  approvalStatus: string | null;
}

interface DetailsObj {
  obj: Record<string, unknown>;
  text: string;
}

interface ChangeRow {
  field: string;
  from: string;
  to: string;
}

interface TransferRec {
  id: string;
  employeeId: string;
  fromDepartmentId: string | null;
  toDepartmentId: string | null;
  fromDesignationId: string | null;
  toDesignationId: string | null;
  fromBranchId: string | null;
  toBranchId: string | null;
  status: string | null;
  createdAt: string;
}

interface EmpRef {
  id: string;
  name: string;
  code: string;
}

interface LogEntry {
  id: string;
  timestamp: string;
  action: string;
  kind: 'change' | 'transfer' | 'role_change' | 'photo';
  actorId: string | null;
  changedBy: string;
  employeeId: string | null;
  employeeName: string | null;
  employeeCode: string | null;
  section: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  reason: string;
  requestId: string | null;
  approvalStatus: string | null;
  source: string;
  summary?: string;
  changes?: ChangeRow[];
  oldRole?: string;
  newRole?: string;
  privilegeChange?: boolean;
  photoUrl?: string;
  /** HRMS_BUG_279 — Reference column: readable request number (RES-009 …) or the linked record id. */
  reference?: string | null;
  /** HRMS_BUG_279 — raw linked record id behind `reference` (never rendered directly). */
  referenceId?: string | null;
}

interface FormatCtx {
  userById: Map<string, string>;
  empById: Map<string, EmpRef>;
  empByCode: Map<string, EmpRef>;
  deptName: Map<string, string>;
  desgName: Map<string, string>;
  branchName: Map<string, string>;
  transferById: Map<string, TransferRec>;
  latestTransferByEmp: Map<string, TransferRec>;
  token: string;
  requestUrl: string;
}

// ─── Small helpers ──────────────────────────────────────────────────────────

function parseDetails(raw: string | null | undefined): DetailsObj {
  const text = String(raw || '');
  if (text.trim().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { obj: parsed as Record<string, unknown>, text };
      }
    } catch {
      // fall through — treat as plain text
    }
  }
  return { obj: {}, text };
}

function toStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

/** Readable label for a structured fieldName (camelCase key → words). */
function fieldLabelOf(fieldName: string | null | undefined): string {
  const key = String(fieldName || '').trim();
  if (!key) return '';
  const spaced = key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Readable fallback label for an unmapped action (VERB_RESOURCE → words). */
function humanizeAction(action: string): string {
  const spaced = String(action || '').replace(/_/g, ' ').toLowerCase().trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : 'Employee change';
}

/**
 * HRMS_BUG_279 — Reference column. The linked request / record behind an audit
 * row: the structured requestId first, then the id keys the lifecycle writers
 * store inside the details JSON (resignationId, transferId, requestNo …).
 * (BUG_530 had dropped the column; the design columns include it again.)
 */
const REFERENCE_KEYS = ['requestNo', 'requestNumber', 'requestId', 'resignationId', 'terminationId', 'transferId', 'probationId', 'activationId', 'promotionId', 'ref', 'reference'];
function referenceIdOf(l: AuditRow, details: DetailsObj): string {
  const direct = toStr(l.requestId);
  if (direct) return direct;
  for (const k of REFERENCE_KEYS) {
    const v = toStr(details.obj[k]);
    if (v) return v;
  }
  return '';
}

/**
 * HRMS_BUG_279 / HRMS_BUG_280 — display form of a stored audit value. Status
 * values ('pending_approval', 'rejected' …) read as words so a lifecycle row
 * shows "Status: Pending → Rejected" instead of raw keys.
 */
function displayValue(fieldName: string | null | undefined, v: string): string {
  if (!v) return v;
  if (/status/i.test(String(fieldName || ''))) {
    const spaced = v.replace(/_/g, ' ').trim();
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
  }
  return v;
}

/**
 * BUG_528 — extract an id token that follows a keyword inside free-text
 * details ("Created transfer request for employee cmx… → dept cmx…").  Only
 * lowercase id-like tokens of 10+ chars match, so words like "unchanged",
 * "N/A" or employee codes (TECH-078) never match.
 */
function embeddedIdAfter(text: string, keyword: string): string {
  const m = text.match(new RegExp(`${keyword}\\s+([a-z0-9]{10,})`, 'i'));
  return m ? m[1] : '';
}

/** BUG_531 — data:...base64 payloads or very long path-like values. */
function isMediaValue(v: unknown): boolean {
  const s = toStr(v);
  if (!s) return false;
  return DATA_URL_RE.test(s) || (s.length > 300 && /[\\/]/.test(s));
}

/**
 * BUG_531 — sanitize any value that looks like a data:...base64 payload or a
 * long path.  Photo values collapse to 'uploaded'; short real URLs are kept
 * (the page can render them); anything else oversized is truncated.
 */
function sanitizeValue(v: unknown, isPhotoValue: boolean): string {
  const s = toStr(v);
  if (!s) return '';
  if (/^data:/i.test(s)) return isPhotoValue ? 'uploaded' : '[embedded data omitted]';
  if (/^https?:\/\//i.test(s) && s.length <= 200) return s;
  if (isMediaValue(s)) return isPhotoValue ? 'uploaded' : `${s.slice(0, 140)}…`;
  if (s.length > 500) return `${s.slice(0, 140)}…`;
  return s;
}

/**
 * BUG_531 — thumbnail URL for a photo-change row.  Mirrors the established
 * employeePhotoApiPath pattern: <img> tags cannot send the Authorization
 * header, so the caller's bearer token is embedded as a query param.
 */
function photoApiPath(employeeCuid: string, requestUrl: string, token: string): string {
  const qs = new URLSearchParams();
  try {
    const url = new URL(requestUrl);
    const tenantId = url.searchParams.get('tenantId');
    const companyId = url.searchParams.get('companyId');
    if (tenantId) qs.set('tenantId', tenantId);
    if (companyId) qs.set('companyId', companyId);
  } catch {
    // request URL parsing is best-effort
  }
  if (token) qs.set('token', token);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return `/api/employees/${employeeCuid}/photo${suffix}`;
}

/** Source badge vocabulary — aligned with /api/employees/audit-log (BUG_481). */
const SOURCE_OF_ACTION: Record<string, string> = {
  admin_edit: 'HR Admin edit',
  update_request_applied: 'Update Request',
  update_request_rejected: 'Update Request',
  update_request_withdrawn: 'Update Request',
  self_service_applied: 'Self Service',
  PROFILE_PHOTO_REVIEW: 'Update Request',
  bulk_import: 'Bulk Import',
  EMPLOYEE_PROFILE_SUBMITTED: 'Onboarding',
  EMPLOYEE_PROFILE_SECTION_SUBMITTED: 'Onboarding',
  EMPLOYEE_PROFILE_DRAFT_SAVED: 'Onboarding',
  EMPLOYEE_PROFILE_FIELD_UPDATED: 'Onboarding',
  EMPLOYEE_DOCUMENT_UPLOADED: 'Onboarding',
  EMPLOYEE_DOCUMENT_VERSION_UPLOADED: 'Onboarding',
  EMPLOYEE_INVITATION_SENT: 'System',
  EMPLOYEE_INVITATION_RESENT: 'System',
  EMPLOYEE_INVITATION_FAILED: 'System',
  EMPLOYEE_SELF_FILL_BANK: 'Employee',
  EMPLOYEE_ROLE_SET: 'System',
  CREATE_EMPLOYEE: 'HR',
  UPDATE_EMPLOYEE: 'HR',
  DELETE_EMPLOYEE: 'HR',
  UPDATE_REPORTING_MANAGER: 'HR',
  EMPLOYEE_SETTINGS_UPDATED: 'HR',
  ALTERNATE_APPROVER_ASSIGNED: 'HR',
};

function sourceOf(action: string, details: DetailsObj): string {
  const mapped = SOURCE_OF_ACTION[action];
  if (mapped) return mapped;
  const fromDetails = toStr(details.obj.source) || toStr(details.obj.origin);
  if (fromDetails) return fromDetails;
  if (/^HR_SECTION/.test(action)) return 'Onboarding Tracker';
  if (/^EMPLOYEE_ACTIVATION/.test(action)) return 'Onboarding Tracker';
  if (/^LIFECYCLE/.test(action)) return 'Lifecycle';
  if (/^(CREATE|APPROVE|REJECT|CANCEL|UPDATE|DELETE)_(RESIGNATION|TERMINATION|PROBATION|REJOIN|TRANSFER)_/.test(action) || /^PROBATION_/.test(action)) return 'Lifecycle';
  return 'System';
}

// ─── Normalization of the two fetch paths (prisma / raw SQL fallback) ───────

function toDateOnly(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  const s = toStr(v);
  return s;
}

function toNullable(v: unknown): string | null {
  const s = toStr(v);
  return s || null;
}

function asAuditRow(r: Record<string, unknown>): AuditRow {
  return {
    id: toStr(r.id),
    createdAt: toDateOnly(r.createdAt),
    action: toStr(r.action),
    details: toNullable(r.details),
    userId: toNullable(r.userId),
    targetEmployeeId: toNullable(r.targetEmployeeId),
    section: toNullable(r.section),
    fieldName: toNullable(r.fieldName),
    oldValue: toNullable(r.oldValue),
    newValue: toNullable(r.newValue),
    reason: toNullable(r.reason),
    requestId: toNullable(r.requestId),
    approvalStatus: toNullable(r.approvalStatus),
  };
}

function asTransferRec(r: Record<string, unknown>): TransferRec | null {
  const id = toStr(r.id);
  if (!id) return null;
  return {
    id,
    employeeId: toStr(r.employeeId),
    fromDepartmentId: toNullable(r.fromDepartmentId),
    toDepartmentId: toNullable(r.toDepartmentId),
    fromDesignationId: toNullable(r.fromDesignationId),
    toDesignationId: toNullable(r.toDesignationId),
    fromBranchId: toNullable(r.fromBranchId),
    toBranchId: toNullable(r.toBranchId),
    status: toNullable(r.status),
    createdAt: toDateOnly(r.createdAt),
  };
}

function withinWindow(transfer: TransferRec | undefined, auditCreatedAt: string, ms = 15 * 60 * 1000): boolean {
  if (!transfer) return false;
  const t = Date.parse(transfer.createdAt);
  const a = Date.parse(auditCreatedAt);
  return Number.isFinite(t) && Number.isFinite(a) && Math.abs(t - a) <= ms;
}

function nameFor(map: Map<string, string>, id: string | null | undefined): string {
  if (!id) return '';
  return map.get(id) || '';
}

/** "Sarah Ahmed (TECH-078)" — degrades to the code, then to a bare label. */
function whoLabel(employeeName: string, employeeCode: string): string {
  if (employeeName) return employeeCode ? `${employeeName} (${employeeCode})` : employeeName;
  if (employeeCode) return `employee ${employeeCode}`;
  return '';
}

// ─── Per-row formatter ──────────────────────────────────────────────────────

async function formatEntry(db: DbClient, ctx: FormatCtx, l: AuditRow): Promise<LogEntry> {
  const details = parseDetails(l.details);
  const action = l.action;

  // Kind detection — order matters (transfer beats role beats photo).
  const isTransfer =
    TRANSFER_ACTIONS.test(action) ||
    TRANSFER_DETAILS.test(details.text) ||
    'transferId' in details.obj;
  const roleUpdated = details.text.match(ROLE_UPDATED_RE);
  const roleIntent = details.text.match(ROLE_INTENT_RE);
  const isRoleChange = action === 'EMPLOYEE_ROLE_SET' || !!roleUpdated || !!roleIntent;
  const isPhoto =
    ['profilephoto', 'avatar'].includes(String(l.fieldName || '').toLowerCase()) ||
    /profile ?photo|avatar/i.test(details.text) ||
    isMediaValue(l.oldValue) ||
    isMediaValue(l.newValue);

  const kind: LogEntry['kind'] = isTransfer ? 'transfer' : isRoleChange ? 'role_change' : isPhoto ? 'photo' : 'change';

  // Employee resolution: structured column first, then details extraction.
  let employeeCuid = l.targetEmployeeId || '';
  let employeeCode = '';
  let employeeName = '';
  if (isTransfer) {
    const detailsCuid = toStr(details.obj.employeeId) || embeddedIdAfter(details.text, 'employee');
    if (!employeeCuid && detailsCuid) employeeCuid = detailsCuid;
  }
  if (roleUpdated) employeeCode = roleUpdated[1];
  else if (roleIntent) employeeCode = roleIntent[1];
  else if (isPhoto && !employeeCuid) employeeCode = (details.text.match(EMPLOYEE_CODE_RE)?.[1]) || '';

  const empById = employeeCuid ? ctx.empById.get(employeeCuid) : undefined;
  const empByCode = employeeCode ? ctx.empByCode.get(employeeCode) : undefined;
  if (empById) {
    employeeName = empById.name;
    employeeCode = empById.code || employeeCode;
  } else if (empByCode) {
    employeeName = empByCode.name;
    employeeCode = empByCode.code;
    employeeCuid = empByCode.id;
  } else if (roleIntent && roleIntent[2]) {
    // EMPLOYEE_ROLE_SET rows carry the employee's name in the details text.
    employeeName = roleIntent[2];
  }

  // Actor ("Changed By").
  const actorId = l.userId;
  const changedBy =
    (actorId ? ctx.userById.get(actorId) : '') ||
    toStr(details.obj.actorName) ||
    toStr(details.obj.updatedBy) ||
    toStr(details.obj.changedBy) ||
    'System';

  const base: LogEntry = {
    id: l.id,
    timestamp: l.createdAt,
    action,
    kind,
    actorId,
    changedBy,
    employeeId: employeeCuid || null,
    employeeName: employeeName || null,
    employeeCode: employeeCode || null,
    section: l.section || toStr(details.obj.section) || toStr(details.obj.category) || 'Employee',
    field: '',
    oldValue: null,
    newValue: null,
    reason: toStr(l.reason) || toStr(details.obj.reason) || toStr(details.obj.rejectionReason) || '—',
    requestId: l.requestId || toNullable(details.obj.requestId),
    approvalStatus: l.approvalStatus || toNullable(details.obj.approvalStatus),
    source: sourceOf(action, details),
    // HRMS_BUG_279 — linked request / record for the Reference column
    referenceId: referenceIdOf(l, details) || null,
    reference: null,
  };

  // ── BUG_528 — transfer rows: readable summary + old → new change rows ──
  if (isTransfer) {
    const transferId = toStr(details.obj.transferId);
    let transfer = transferId ? ctx.transferById.get(transferId) : undefined;
    if (!transfer && withinWindow(ctx.latestTransferByEmp.get(employeeCuid), l.createdAt)) {
      transfer = ctx.latestTransferByEmp.get(employeeCuid);
    }

    const changes: ChangeRow[] = [];
    const fromDep = nameFor(ctx.deptName, transfer?.fromDepartmentId);
    const toDepId = transfer?.toDepartmentId || embeddedIdAfter(details.text, 'dept');
    const toDep = nameFor(ctx.deptName, toDepId);
    if (fromDep || toDep) changes.push({ field: 'Department', from: fromDep || NOT_PROVIDED, to: toDep || NOT_PROVIDED });

    const fromDesg = nameFor(ctx.desgName, transfer?.fromDesignationId);
    const toDesgId = transfer?.toDesignationId || embeddedIdAfter(details.text, 'desg');
    const toDesg = nameFor(ctx.desgName, toDesgId);
    if (fromDesg || toDesg) changes.push({ field: 'Designation', from: fromDesg || NOT_PROVIDED, to: toDesg || NOT_PROVIDED });

    const fromBranch = nameFor(ctx.branchName, transfer?.fromBranchId);
    const toBranchId = transfer?.toBranchId || embeddedIdAfter(details.text, 'branch');
    const toBranch = nameFor(ctx.branchName, toBranchId);
    if (fromBranch || toBranch) changes.push({ field: 'Branch', from: fromBranch || NOT_PROVIDED, to: toBranch || NOT_PROVIDED });

    // Promotion rows carry grade / revised CTC as literal values (not ids).
    const grade = (details.text.match(/\bgrade\s+([^,)]+)/i)?.[1] || '').trim();
    if (grade && !/^(n\/?a|unchanged)$/i.test(grade)) changes.push({ field: 'Grade', from: NOT_PROVIDED, to: grade });
    const ctc = (details.text.match(/revised ctc\s+([^,)]+)/i)?.[1] || '').trim();
    if (ctc && !/^(n\/?a|unchanged)$/i.test(ctc)) changes.push({ field: 'Revised CTC', from: NOT_PROVIDED, to: ctc });

    const who = whoLabel(employeeName, employeeCode);
    let summary: string;
    if (action === 'CREATE_TRANSFER_REQUEST') summary = `Transfer request created${who ? ` for ${who}` : ''} — pending approval`;
    else if (action === 'APPLY_PROMOTION_TRANSFER') summary = `Promotion with transfer applied${who ? ` for ${who}` : ''}`;
    else if (action === 'APPROVE_TRANSFER_REQUEST') {
      summary = `Transfer request approved${who ? ` for ${who}` : ''}`;
      const effective = toStr(details.obj.effectiveDate);
      if (effective) summary += ` — effective ${effective.slice(0, 10)}`;
      if (toStr(details.obj.employeeUpdateOk) === 'false') summary += ' — employee record update failed; apply the changes manually';
    } else if (action === 'REJECT_TRANSFER_REQUEST') summary = `Transfer request rejected${who ? ` for ${who}` : ''}`;
    else if (/APPROVE_TRANSFER_LEVEL/.test(action)) {
      const level = toStr(details.obj.level);
      summary = `Transfer approval level ${level || '—'} recorded${who ? ` for ${who}` : ''}`;
    } else summary = `Transfer update${who ? ` for ${who}` : ''}`;

    return {
      ...base,
      section: l.section || 'Transfer',
      // HRMS_BUG_279 — Field / Old Value / New Value columns for transfer rows:
      // the changed master data fields and their from → to values.
      field: changes.length ? changes.map((c) => c.field).join(', ') : 'Transfer',
      oldValue: changes.length ? changes.map((c) => c.from).join(' | ') : null,
      newValue: changes.length ? changes.map((c) => c.to).join(' | ') : null,
      summary,
      changes,
    };
  }

  // ── BUG_529 — role-change rows: old → new role, privilege-change flag ──
  if (isRoleChange) {
    let newRole = roleUpdated ? roleUpdated[2] : roleIntent ? roleIntent[3] : '';
    if (!newRole) newRole = toStr(details.obj.intendedRole) || toStr(details.obj.role);
    let oldRole = '';
    if (roleUpdated && employeeCode) {
      // Previous role audit row for the same employee code → the "old" role.
      try {
        const prev = await db.auditLog.findFirst({
          where: {
            action: 'UPDATE_EMPLOYEE',
            details: { contains: `${employeeCode} (role:` },
            createdAt: { lt: new Date(l.createdAt) },
          },
          orderBy: { createdAt: 'desc' },
          select: { details: true },
        });
        const prevRole = prev?.details ? prev.details.match(ROLE_UPDATED_RE)?.[2] : undefined;
        if (prevRole) oldRole = prevRole;
      } catch {
        // old role stays empty — rendered as 'Not provided'
      }
    }

    const who = whoLabel(employeeName, employeeCode);
    const summary = oldRole
      ? `Role changed for ${who || 'employee'}: ${oldRole} → ${newRole || NOT_PROVIDED} by ${changedBy}`
      : `Role set to ${newRole || NOT_PROVIDED} for ${who || 'employee'} by ${changedBy}`;

    return {
      ...base,
      section: l.section || 'Role & Access',
      field: 'Role',
      oldValue: oldRole || null,
      newValue: newRole || null,
      summary,
      oldRole: oldRole || NOT_PROVIDED,
      newRole: newRole || NOT_PROVIDED,
      privilegeChange: true,
    };
  }

  // ── BUG_531 — photo rows: sanitized values + optional thumbnail URL ──
  if (isPhoto) {
    const sanitizedOld = sanitizeValue(l.oldValue ?? details.obj.oldValue ?? details.obj.from, true);
    const sanitizedNew = sanitizeValue(l.newValue ?? details.obj.newValue ?? details.obj.to, true);
    const plainDetails = details.text && !details.text.startsWith('{') && details.text.length <= 160 ? details.text : '';
    const who = whoLabel(employeeName, employeeCode);
    const summary = plainDetails || (who ? `Profile photo updated for ${who}` : 'Profile photo updated');
    return {
      ...base,
      section: l.section || 'Profile photo',
      field: 'Profile photo',
      oldValue: sanitizedOld || null,
      newValue: sanitizedNew || null,
      summary,
      ...(employeeCuid && ctx.token ? { photoUrl: photoApiPath(employeeCuid, ctx.requestUrl, ctx.token) } : {}),
    };
  }

  // ── Default: structured field change (never prints raw details JSON) ──
  let field = fieldLabelOf(l.fieldName) || humanizeAction(action);
  let oldValue = sanitizeValue(l.oldValue ?? details.obj.oldValue ?? details.obj.from, false);
  let newValue = sanitizeValue(l.newValue ?? details.obj.newValue ?? details.obj.to, false);
  // HRMS_BUG_279 / HRMS_BUG_280 — lifecycle decision rows written before the
  // structured status fields existed: the outcome is still known (approvalStatus
  // column / details.newStatus), so the row reads "Status: … → Rejected" instead
  // of two "Not provided" values.
  if (!oldValue && !newValue && /^(APPROVE|REJECT|CANCEL)_(RESIGNATION|TERMINATION|PROBATION|TRANSFER)_/.test(action)) {
    const outcome = toStr(details.obj.newStatus) || toStr(l.approvalStatus);
    if (outcome) {
      field = 'Status';
      oldValue = displayValue('status', toStr(details.obj.oldStatus));
      newValue = displayValue('status', outcome);
      const kind = action.match(/_(RESIGNATION|TERMINATION|PROBATION|TRANSFER)_/)?.[1];
      base.section = l.section || (kind ? kind.charAt(0) + kind.slice(1).toLowerCase() : 'Lifecycle');
    }
  }
  // HRMS_BUG_280 — status values read as words ("Pending" → "Rejected")
  if (/^status$/i.test(field)) {
    oldValue = displayValue('status', oldValue);
    newValue = displayValue('status', newValue);
  }
  let summary = '';
  if (!oldValue && !newValue && Object.keys(details.obj).length) {
    // Readable one-line digest of JSON details (id-like keys skipped).
    summary = Object.entries(details.obj)
      .filter(([k]) => !/(^|Id$|_id$)/.test(k))
      .map(([k, v]) => `${fieldLabelOf(k)}: ${toStr(v)}`)
      .join(' · ')
      .slice(0, 200);
  }
  return {
    ...base,
    field,
    oldValue: oldValue || null,
    newValue: newValue || null,
    ...(summary ? { summary } : {}),
  };
}

// ─── GET ────────────────────────────────────────────────────────────────────

export async function GET(request: Request) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const { searchParams } = new URL(request.url);
    const scope = searchParams.get('scope') || '';
    const employeeIdParam = searchParams.get('employeeId') || '';
    const limitParam = parseInt(searchParams.get('limit') || '50');
    const limit = Math.min(Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 50, 200);
    const offsetParam = parseInt(searchParams.get('offset') || '0');
    const offset = Number.isFinite(offsetParam) && offsetParam > 0 ? offsetParam : 0;
    const daysParam = parseInt(searchParams.get('days') || '0');
    const days = Number.isFinite(daysParam) && daysParam > 0 ? daysParam : 0;

    const db = await getDb(request);
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot use this self-service module (403 NOT_ACTIVATED).
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], String(decoded.userId || ''), String(decoded.role || ''));
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status, headers: corsHeaders() });

    const role = (decoded.role as string) || 'employee';
    const isAdmin = ADMIN_ROLES.includes(role);

    let targetEmployeeId = employeeIdParam;
    if (scope === 'mine' || (!targetEmployeeId && !isAdmin)) {
      try {
        const own = await db.employee.findFirst({
          where: { userId: decoded.userId as string },
          select: { id: true, employeeId: true, firstName: true, lastName: true },
        });
        if (own) targetEmployeeId = own.id;
        else return NextResponse.json({ logs: [], message: 'No employee record found' }, { headers: corsHeaders() });
      } catch {
        return NextResponse.json({ logs: [], message: 'Could not resolve employee record' }, { headers: corsHeaders() });
      }
    }

    let rows: AuditRow[] = [];
    try {
      const found = await db.auditLog.findMany({
        where: {
          AND: [
            { OR: [{ action: { startsWith: 'EMPLOYEE_' } }, { action: { startsWith: 'EMP_' } }, { action: { startsWith: 'HR_SECTION_' } }, { action: { startsWith: 'EMPLOYEE_ACTIVATION_' } }, { action: { startsWith: 'EMPLOYEE_INVITATION_' } }, { action: { startsWith: 'EMPLOYEE_DOCUMENT_' } }, { action: { startsWith: 'EMPLOYEE_PROFILE_' } }, { module: 'employees' }] },
            ...(targetEmployeeId ? [{ OR: [{ targetEmployeeId }, { details: { contains: targetEmployeeId } }] }] : []),
            ...(days > 0 ? [{ createdAt: { gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) } }] : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      });
      rows = found.map((r) => asAuditRow(r as unknown as Record<string, unknown>));
    } catch {
      try {
        const params: string[] = [];
        let whereClause = `("action" LIKE 'EMPLOYEE_%' OR "action" LIKE 'EMP_%' OR "action" LIKE 'HR_SECTION_%' OR "action" LIKE 'EMPLOYEE_ACTIVATION_%' OR "action" LIKE 'EMPLOYEE_INVITATION_%' OR "action" LIKE 'EMPLOYEE_DOCUMENT_%' OR "action" LIKE 'EMPLOYEE_PROFILE_%' OR "module" = 'employees')`;
        if (targetEmployeeId) {
          whereClause += ` AND ("targetEmployeeId" = $1 OR "details" LIKE '%' || $1 || '%')`;
          params.push(targetEmployeeId);
        }
        if (days > 0) {
          params.push(new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString());
          whereClause += ` AND "createdAt" >= $${params.length}::timestamptz`;
        }
        const raw = await db.$queryRawUnsafe(
          `SELECT * FROM "AuditLog" WHERE ${whereClause} ORDER BY "createdAt" DESC LIMIT ${limit} OFFSET ${offset}`,
          ...params,
        );
        rows = (Array.isArray(raw) ? raw : []).map((r) => asAuditRow(r as Record<string, unknown>));
      } catch {
        return NextResponse.json({ logs: [], message: 'Audit log not available' }, { headers: corsHeaders() });
      }
    }

    // ─── First pass: classify transfer rows and collect ids to resolve ───
    const userCuids = new Set<string>();
    const employeeCuids = new Set<string>();
    const employeeCodes = new Set<string>();
    const transferIds = new Set<string>();
    const deptIds = new Set<string>();
    const desgIds = new Set<string>();
    const branchIds = new Set<string>();

    for (const l of rows) {
      if (l.userId) userCuids.add(l.userId);
      if (l.targetEmployeeId) employeeCuids.add(l.targetEmployeeId);
      const details = parseDetails(l.details);
      const isTransfer = TRANSFER_ACTIONS.test(l.action) || TRANSFER_DETAILS.test(details.text) || 'transferId' in details.obj;
      if (isTransfer) {
        const cuid = toStr(details.obj.employeeId) || embeddedIdAfter(details.text, 'employee');
        if (cuid) employeeCuids.add(cuid);
        const tid = toStr(details.obj.transferId);
        if (tid) transferIds.add(tid);
        const dep = embeddedIdAfter(details.text, 'dept');
        const desg = embeddedIdAfter(details.text, 'desg');
        const br = embeddedIdAfter(details.text, 'branch');
        if (dep) deptIds.add(dep);
        if (desg) desgIds.add(desg);
        if (br) branchIds.add(br);
      }
      const roleUpdated = details.text.match(ROLE_UPDATED_RE);
      const roleIntent = details.text.match(ROLE_INTENT_RE);
      if (roleUpdated) employeeCodes.add(roleUpdated[1]);
      if (roleIntent) employeeCodes.add(roleIntent[1]);
      if (/profile ?photo|avatar/i.test(details.text) || l.fieldName === 'profilePhoto') {
        const code = details.text.match(EMPLOYEE_CODE_RE)?.[1];
        if (code) employeeCodes.add(code);
      }
    }

    // ─── Transfer records (raw table — not part of the prisma schema) ───
    const transferById = new Map<string, TransferRec>();
    const latestTransferByEmp = new Map<string, TransferRec>();
    const T_COLS = `"id","employeeId","fromDepartmentId","toDepartmentId","fromDesignationId","toDesignationId","fromBranchId","toBranchId","status","createdAt"`;
    try {
      if (transferIds.size) {
        const ids = [...transferIds];
        const list = ids.map((_, i) => `$${i + 1}`).join(',');
        const raw = await db.$queryRawUnsafe(`SELECT ${T_COLS} FROM "Transfer" WHERE "id" IN (${list})`, ...ids);
        for (const r of (Array.isArray(raw) ? raw : []) as Record<string, unknown>[]) {
          const rec = asTransferRec(r);
          if (rec) transferById.set(rec.id, rec);
        }
      }
      if (employeeCuids.size) {
        const cuids = [...employeeCuids];
        const list = cuids.map((_, i) => `$${i + 1}`).join(',');
        const raw = await db.$queryRawUnsafe(
          `SELECT ${T_COLS} FROM "Transfer" WHERE "employeeId" IN (${list}) ORDER BY "createdAt" DESC`,
          ...cuids,
        );
        for (const r of (Array.isArray(raw) ? raw : []) as Record<string, unknown>[]) {
          const rec = asTransferRec(r);
          if (rec && !latestTransferByEmp.has(rec.employeeId)) latestTransferByEmp.set(rec.employeeId, rec);
        }
      }
    } catch {
      // Transfer table may not exist in some tenants — entries still render
      // with the names resolved from the audit details.
    }
    for (const rec of transferById.values()) {
      if (rec.fromDepartmentId) deptIds.add(rec.fromDepartmentId);
      if (rec.toDepartmentId) deptIds.add(rec.toDepartmentId);
      if (rec.fromDesignationId) desgIds.add(rec.fromDesignationId);
      if (rec.toDesignationId) desgIds.add(rec.toDesignationId);
      if (rec.fromBranchId) branchIds.add(rec.fromBranchId);
      if (rec.toBranchId) branchIds.add(rec.toBranchId);
    }

    // ─── Name resolution (employees, actors, departments, designations, branches) ───
    const userById = new Map<string, string>();
    try {
      if (userCuids.size) {
        const users = await db.user.findMany({
          where: { id: { in: [...userCuids] } },
          select: { id: true, name: true, email: true },
        });
        for (const u of users) userById.set(u.id, u.name || u.email);
      }
    } catch { /* actors fall back to 'System' */ }

    const empById = new Map<string, EmpRef>();
    const empByCode = new Map<string, EmpRef>();
    try {
      // Look employees up by the cuids found in structured rows AND by the
      // employee codes (TECH-078) found in free-text role / photo rows.
      type EmployeeIdFilter = { id: { in: string[] } } | { employeeId: { in: string[] } };
      const orFilters: EmployeeIdFilter[] = [];
      if (employeeCuids.size) orFilters.push({ id: { in: [...employeeCuids] } });
      if (employeeCodes.size) orFilters.push({ employeeId: { in: [...employeeCodes] } });
      if (orFilters.length) {
        const emps = await db.employee.findMany({
          where: { OR: orFilters },
          select: { id: true, employeeId: true, firstName: true, lastName: true },
        });
        for (const e of emps) {
          const ref: EmpRef = { id: e.id, name: `${e.firstName || ''} ${e.lastName || ''}`.trim(), code: e.employeeId };
          empById.set(e.id, ref);
          if (e.employeeId) empByCode.set(e.employeeId, ref);
        }
      }
    } catch { /* names fall back to code-only labels */ }

    const deptName = new Map<string, string>();
    const desgName = new Map<string, string>();
    const branchName = new Map<string, string>();
    try {
      if (deptIds.size) {
        const rowsD = await db.department.findMany({ where: { id: { in: [...deptIds] } }, select: { id: true, name: true } });
        for (const d of rowsD) deptName.set(d.id, d.name);
      }
      if (desgIds.size) {
        const rowsG = await db.designation.findMany({ where: { id: { in: [...desgIds] } }, select: { id: true, title: true } });
        for (const d of rowsG) desgName.set(d.id, d.title);
      }
      if (branchIds.size) {
        const rowsB = await db.branch.findMany({ where: { id: { in: [...branchIds] } }, select: { id: true, name: true } });
        for (const b of rowsB) branchName.set(b.id, b.name);
      }
    } catch { /* masters may be missing — ids then render as 'Not provided' */ }

    const ctx: FormatCtx = {
      userById,
      empById,
      empByCode,
      deptName,
      desgName,
      branchName,
      transferById,
      latestTransferByEmp,
      token,
      requestUrl: request.url,
    };

    // §15 — structured fields preferred, details JSON parsed for older rows;
    // BUG_528/529/531 formatting applied per row.
    const formatted: LogEntry[] = [];
    for (const l of rows) {
      try {
        formatted.push(await formatEntry(db, ctx, l));
      } catch {
        // A single broken row must not blank the whole log.
        formatted.push({
          id: l.id,
          timestamp: l.createdAt,
          action: l.action,
          kind: 'change',
          actorId: l.userId,
          changedBy: 'System',
          employeeId: l.targetEmployeeId,
          employeeName: null,
          employeeCode: null,
          section: l.section || 'Employee',
          field: fieldLabelOf(l.fieldName) || humanizeAction(l.action),
          oldValue: null,
          newValue: null,
          reason: '—',
          requestId: l.requestId,
          approvalStatus: l.approvalStatus,
          source: 'System',
          referenceId: null,
          reference: null,
        });
      }
    }

    // ─── HRMS_BUG_279 — Reference column: resolve linked record ids to the
    // readable request number (res-… → RES-009) with ONE batched lookup; rows
    // whose id cannot be resolved keep the id itself as the reference.
    const resIds = [...new Set(formatted.map((f) => f.referenceId || '').filter((v) => /^res-/.test(v)))];
    const resNoById = new Map<string, string>();
    if (resIds.length) {
      try {
        const list = resIds.map((_, i) => `$${i + 1}`).join(',');
        const raw = await db.$queryRawUnsafe(`SELECT "id","requestNo" FROM "Resignation" WHERE "id" IN (${list})`, ...resIds);
        for (const r of (Array.isArray(raw) ? raw : []) as Array<{ id: string; requestNo: string | null }>) {
          if (r.requestNo) resNoById.set(r.id, r.requestNo);
        }
      } catch {
        // Resignation table may not exist on a fresh tenant — ids stay as-is
      }
    }
    for (const f of formatted) {
      const rid = f.referenceId || '';
      if (!rid) { f.reference = null; continue; }
      f.reference = resNoById.get(rid) || rid;
    }

    return NextResponse.json({ logs: formatted, count: formatted.length, offset, limit }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[Edit Log API] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
