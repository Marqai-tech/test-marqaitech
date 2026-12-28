/**
 * Employee Audit Log API (BUG_450 / BUG_451)
 *
 *   GET /api/employees/audit-log?limit=200&employeeId=&section=&days=&userId=
 *
 * Role-scoped view over the structured AuditLog rows (module 'employees'):
 *   - Employee / ESS roles  → only changes that touch their own employee
 *     record (approvals applied to them, HR edits, their own request events).
 *   - HR / admin roles      → every employee change in the tenant, with
 *     optional filters by employee, section, actor and date range.
 *
 * Rows come from: admin/HR edits (PUT /api/employees/[id]), approved /
 * rejected / withdrawn update requests, low-risk self-service applies, photo
 * reviews, onboarding section submissions / drafts / field updates, document
 * uploads, invitation sends / failures, bank self-fill and the lifecycle
 * workflow events (resignation / termination / probation / rejoin / transfer)
 * — so the Edit Log pages show every change with source + status.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { assertEssActivated } from '@/lib/ess-gate';
import { getAuthInfo } from '@/lib/companyScope';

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

const SOURCE_OF_ACTION: Record<string, string> = {
  admin_edit: 'HR Admin edit',
  update_request_applied: 'Update Request',
  update_request_rejected: 'Update Request',
  update_request_withdrawn: 'Update Request',
  // BUG_450 — low-risk self-applied changes (no approver) and photo reviews
  self_service_applied: 'Self Service',
  PROFILE_PHOTO_REVIEW: 'Update Request',
  bulk_import: 'Bulk Import',
  // BUG_481 — onboarding-portal writes (sections route / submit route) and
  // document uploads previously fell through to the misleading 'Manual'.
  // EMPLOYEE_PROFILE_FIELD_UPDATED is written by the onboarding sections
  // route for per-field changes.
  EMPLOYEE_PROFILE_SUBMITTED: 'Onboarding',
  EMPLOYEE_PROFILE_SECTION_SUBMITTED: 'Onboarding',
  EMPLOYEE_PROFILE_DRAFT_SAVED: 'Onboarding',
  EMPLOYEE_PROFILE_FIELD_UPDATED: 'Onboarding',
  EMPLOYEE_DOCUMENT_UPLOADED: 'Onboarding',
  EMPLOYEE_DOCUMENT_VERSION_UPLOADED: 'Onboarding',
  // Invitation dispatch is a system event — an honest delivery result reads
  // as System, and the FAILED row must not masquerade as a manual edit.
  EMPLOYEE_INVITATION_SENT: 'System',
  EMPLOYEE_INVITATION_RESENT: 'System',
  EMPLOYEE_INVITATION_FAILED: 'System',
  // The employee filled an empty bank field themselves (self-service).
  EMPLOYEE_SELF_FILL_BANK: 'Employee',
  // System-managed credential / role changes.
  EMPLOYEE_ROLE_SET: 'System',
  // HR-side master-data and configuration writes (employees/[id],
  // employee-settings, workflow-config).
  CREATE_EMPLOYEE: 'HR',
  UPDATE_EMPLOYEE: 'HR',
  DELETE_EMPLOYEE: 'HR',
  UPDATE_REPORTING_MANAGER: 'HR',
  EMPLOYEE_SETTINGS_UPDATED: 'HR',
  ALTERNATE_APPROVER_ASSIGNED: 'HR',
};

/** Readable column header for a structured audit row (camelCase key → words). */
function fieldLabelOf(fieldName: string | null | undefined): string {
  const key = String(fieldName || '').trim();
  if (!key) return '';
  const spaced = key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// Tracker / lifecycle actions arrive as HR_SECTION_VERIFY, HR_SECTION_VERIFY_ALL,
// HR_SECTION_NEEDS_CORRECTION, EMPLOYEE_ACTIVATION_DIRECT, …
function sourceOf(action: string): string {
  if (SOURCE_OF_ACTION[action]) return SOURCE_OF_ACTION[action];
  if (action.startsWith('HR_SECTION')) return 'Onboarding Tracker';
  if (action.startsWith('EMPLOYEE_ACTIVATION')) return 'Onboarding Tracker';
  if (action.startsWith('LIFECYCLE')) return 'Lifecycle';
  // BUG_481 — lifecycle workflow events share the VERB_RESOURCE naming
  // (CREATE_/APPROVE_/REJECT_/CANCEL_ RESIGNATION | TERMINATION | PROBATION
  // | REJOIN | TRANSFER, plus PROBATION_*_REVIEW); none of them are manual.
  if (/^(CREATE|APPROVE|REJECT|CANCEL|UPDATE|DELETE)_(RESIGNATION|TERMINATION|PROBATION|REJOIN|TRANSFER)_/.test(action) || action.startsWith('PROBATION_')) return 'Lifecycle';
  // Every AuditLog row in this module is written programmatically — unmapped
  // actions are system events, not manual edits (BUG_481).
  return 'System';
}

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const url = new URL(req.url);
    const limit = Math.min(Number(url.searchParams.get('limit') || 200) || 200, 500);
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot use this self-service module (403 NOT_ACTIVATED).
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], auth.userId, auth.role);
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status, headers: corsHeaders() });

    const section = url.searchParams.get('section') || '';
    const employeeFilter = url.searchParams.get('employeeId') || '';
    const userFilter = url.searchParams.get('userId') || '';
    const days = Number(url.searchParams.get('days') || 0) || 0;

    const isAdmin = ADMIN_ROLES.includes(auth.role || '');

    const where: Record<string, unknown> = { module: 'employees' };

    if (isAdmin) {
      // HR/admin — everything in the tenant, with optional filters
      if (employeeFilter) where.targetEmployeeId = employeeFilter;
      if (userFilter) where.userId = userFilter;
    } else {
      // Employee — only their own record (or their own actor rows)
      const me = await db.employee.findFirst({ where: { userId: auth.userId }, select: { id: true } });
      where.OR = [{ targetEmployeeId: me?.id || '__none__' }, { userId: auth.userId }];
    }
    if (section) where.section = section;
    if (days > 0) where.createdAt = { gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) };

    const rows = await db.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { user: { select: { id: true, name: true, email: true } } },
    });

    // Resolve employee names for the target rows
    const empIds = [...new Set(rows.map((r) => r.targetEmployeeId).filter(Boolean))] as string[];
    const empRows = empIds.length
      ? await db.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, firstName: true, lastName: true, employeeId: true },
        })
      : [];
    const empMap = new Map(empRows.map((e) => [e.id, { name: `${e.firstName || ''} ${e.lastName || ''}`.trim(), code: e.employeeId }]));

    const logs = rows.map((r) => ({
      id: r.id,
      timestamp: r.createdAt,
      changedBy: r.user?.name || r.user?.email || 'System',
      changedById: r.userId,
      employeeId: r.targetEmployeeId || null,
      employeeName: r.targetEmployeeId ? (empMap.get(r.targetEmployeeId)?.name || '—') : null,
      employeeCode: r.targetEmployeeId ? (empMap.get(r.targetEmployeeId)?.code || '—') : null,
      section: r.section || null,
      fieldName: r.fieldName || null,
      fieldLabel: fieldLabelOf(r.fieldName) || r.details || r.action,
      oldValue: r.oldValue ?? null,
      newValue: r.newValue ?? null,
      reason: r.reason || null,
      action: r.action,
      source: sourceOf(r.action || ''),
      approvalStatus: r.approvalStatus || null,
      details: r.details || null,
      requestId: r.requestId || null,
    }));

    return NextResponse.json({ logs }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Employee audit log GET error:', error);
    return NextResponse.json({ logs: [] }, { headers: corsHeaders() });
  }
}
