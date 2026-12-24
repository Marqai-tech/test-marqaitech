/* eslint-disable @typescript-eslint/no-explicit-any -- employeeWorkflowConfig is consumed through the loosely-typed tenant db handle, mirroring the sibling employee routes */
/**
 * Employee Workflow Configuration API — approver chain for:
 *   - update_profile           (employee profile-change requests)
 *   - probation_confirmation   (probation → confirmed workflow)
 *
 *   GET  /api/employees/workflow-config?type=update_profile|probation_confirmation
 *   POST /api/employees/workflow-config        — upsert the active config for a type
 *
 * POST body:
 *   { workflowType, name?, description?, tiers: [{ approverType, approverUserId?, approverName? }],
 *     fieldSensitivity?, isActive?,
 *     options?: { skipIfRequester, allowDelegation, notifyEmail, notifyInApp, proxyTimeoutHours } }
 *
 * BUG_525 — the options object is persisted inside the config JSON next to
 * tiers; the approval engine (getActiveWorkflow) reads parsed.options from
 * the same row, so saved values survive reloads and drive the chain:
 *   skipIfRequester     — a level whose only approver IS the requester is skipped
 *   allowDelegation     — ApprovalProxy delegations are honoured while active
 *   notifyEmail / notifyInApp — per-level notifications
 *   proxyTimeoutHours   — escalation window for proxy-routed levels
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { APPROVER_TYPE_LABELS, WorkflowTier } from '@/lib/approverResolve';

const VALID_TYPES = ['update_profile', 'probation_confirmation', 'termination', 'resignation', 'transfer', 'employee_activation'];
const VALID_APPROVER_TYPES = ['reporting_manager', 'hr_admin', 'hr_head', 'tenant_admin', 'ceo', 'specific_user', 'specific_employee', 'finance'];

/** BUG_525 — mirror of the engine's WorkflowOptions defaults (approvalEngine.ts). */
function normalizeOptions(raw: unknown): {
  skipIfRequester: boolean; allowDelegation: boolean; notifyEmail: boolean; notifyInApp: boolean; proxyTimeoutHours: number;
} {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    skipIfRequester: o.skipIfRequester === undefined ? true : Boolean(o.skipIfRequester),
    allowDelegation: o.allowDelegation === undefined ? true : Boolean(o.allowDelegation),
    notifyEmail: o.notifyEmail === undefined ? true : Boolean(o.notifyEmail),
    notifyInApp: o.notifyInApp === undefined ? true : Boolean(o.notifyInApp),
    proxyTimeoutHours: Number(o.proxyTimeoutHours) > 0 ? Math.min(8760, Math.round(Number(o.proxyTimeoutHours))) : 48,
  };
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'].includes(auth.role);
    if (!isAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });

    const url = new URL(req.url);
    const type = url.searchParams.get('type');

    const where: Record<string, unknown> = { tenantId: auth.tenantId };
    if (type && VALID_TYPES.includes(type)) where.workflowType = type;

    const configs = await (db as any).employeeWorkflowConfig?.findMany({
      where,
      orderBy: [{ workflowType: 'asc' }, { updatedAt: 'desc' }],
      take: 50,
    }) || [];

    const parsed = configs.map((c: Record<string, unknown>) => {
      let cfg: { tiers?: unknown[]; fieldSensitivity?: Record<string, string> } = {};
      try { cfg = JSON.parse(String(c.config || '{}')); } catch { /* ignore */ }
      return { ...c, config: undefined, parsedConfig: cfg };
    });

    return NextResponse.json({ configs: parsed }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Employee workflow config GET error:', error);
    return NextResponse.json({ configs: [] }, { headers: corsHeaders() });
  }
}

export async function POST(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'].includes(auth.role);
    if (!isAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
    if (!auth.tenantId) return NextResponse.json({ error: 'Tenant context missing' }, { status: 400, headers: corsHeaders() });

    const body = await req.json();
    const { workflowType, name, description, tiers, fieldSensitivity } = body;
    // BUG_525 — options persist alongside tiers so the engine + settings page
    // reload with the saved values.
    const options = normalizeOptions(body.options);
    // BUG_513 — Active/Draft is a real persisted state: isActive=false keeps
    // the row (badge 'Draft') but every start/decision gate treats the type
    // as unconfigured (loadActiveWorkflowTiers filters isActive: true).
    const isActive = body.isActive === undefined ? undefined : Boolean(body.isActive);

    if (!VALID_TYPES.includes(workflowType)) {
      return NextResponse.json({ error: `workflowType must be one of: ${VALID_TYPES.join(', ')}` }, { status: 400, headers: corsHeaders() });
    }
    if (!Array.isArray(tiers) || tiers.length === 0) {
      return NextResponse.json({ error: 'At least one approval tier is required' }, { status: 400, headers: corsHeaders() });
    }
    if (tiers.length > 6) {
      return NextResponse.json({ error: 'A maximum of 6 approval tiers is supported' }, { status: 400, headers: corsHeaders() });
    }

    // Validate + normalize tiers
    const cleanTiers: WorkflowTier[] = [];
    for (const [idx, t] of tiers.entries()) {
      const approverType = String(t?.approverType || '');
      if (!VALID_APPROVER_TYPES.includes(approverType)) {
        return NextResponse.json({ error: `Invalid approverType: ${approverType}. Valid: ${VALID_APPROVER_TYPES.join(', ')}` }, { status: 400, headers: corsHeaders() });
      }
      if (approverType === 'specific_user' && !t?.approverUserId) {
        return NextResponse.json({ error: `Tier ${idx + 1}: "Specific User" requires a selected approver` }, { status: 400, headers: corsHeaders() });
      }
      if (approverType === 'specific_employee' && !t?.employeeId) {
        return NextResponse.json({ error: `Tier ${idx + 1}: "Specific Employee" requires a selected employee` }, { status: 400, headers: corsHeaders() });
      }
      // Alternate approver justification
      let empDesignationId: string | null = null;
      let empDesignationName: string | null = null;
      let empName: string | null = null;
      if (approverType === 'specific_employee' && t?.employeeId) {
        try {
          const emp = await db.employee.findUnique({ where: { id: String(t.employeeId) }, select: { id: true, firstName: true, lastName: true, designationId: true, designation: { select: { title: true } } } });
          if (emp) { empDesignationId = emp.designationId; empDesignationName = emp.designation?.title || null; empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim(); }
        } catch {}
      }
      const tierDesignationId = t?.designationId ? String(t.designationId) : null;
      const isAlternate = approverType === 'specific_employee' && tierDesignationId && empDesignationId && tierDesignationId !== empDesignationId;
      if (isAlternate && !t?.alternateApproverReason?.trim()) {
        return NextResponse.json({ error: `Tier ${idx + 1}: Employee "${empName}" has designation "${empDesignationName}" which doesn't match the default. "Reason for Selecting Alternate Approver" is mandatory.` }, { status: 400, headers: corsHeaders() });
      }
      cleanTiers.push({
        approverType: approverType as WorkflowTier['approverType'],
        approverUserId: approverType === 'specific_user' ? String(t.approverUserId) : null,
        approverName: t?.approverName ? sanitizeMultiLineText(String(t.approverName), 100) : (APPROVER_TYPE_LABELS as Record<string, string>)[approverType] || approverType,
        designationId: tierDesignationId,
        designationName: t?.designationName ? sanitizeMultiLineText(String(t.designationName), 100) : null,
        employeeId: approverType === 'specific_employee' ? String(t.employeeId) : null,
        employeeName: empName,
        alternateApproverReason: isAlternate ? sanitizeMultiLineText(String(t.alternateApproverReason), 2000) : (t?.alternateApproverReason ? sanitizeMultiLineText(String(t.alternateApproverReason), 2000) : null),
        alternateApproverAssignedBy: isAlternate ? auth.userId : (t?.alternateApproverAssignedBy || null),
        alternateApproverAssignedAt: isAlternate ? new Date().toISOString() : (t?.alternateApproverAssignedAt || null),
      });
    }
    // Audit log for alternate approver assignments
    for (const tier of cleanTiers) {
      if (tier.alternateApproverReason && tier.employeeId) {
        try { await db.auditLog.create({ data: { userId: auth.userId, action: 'ALTERNATE_APPROVER_ASSIGNED', module: 'employees', details: `Workflow: ${workflowType}, Employee: ${tier.employeeName} (${tier.employeeId}), Reason: ${tier.alternateApproverReason}` } }); } catch {}
      }
    }

    // BUG_525/526 — the upsert must not discard config keys saved by other
    // editors (fieldSensitivity on update_profile, actionRules/extension on
    // probation_confirmation): merge over the existing parsed JSON.
    const existingBeforeUpsert = await (db as any).employeeWorkflowConfig?.findFirst({
      where: { tenantId: auth.tenantId, workflowType },
      orderBy: { updatedAt: 'desc' },
    });
    let priorParsed: Record<string, unknown> = {};
    try { priorParsed = JSON.parse(String(existingBeforeUpsert?.config || '{}')) || {}; } catch { /* fresh */ }
    const configJson = JSON.stringify({
      ...priorParsed,
      tiers: cleanTiers,
      options,
      ...(workflowType === 'update_profile' && fieldSensitivity && typeof fieldSensitivity === 'object' ? { fieldSensitivity } : {}),
    });

    // Upsert: one config per type per tenant. The lookup must NOT filter on
    // isActive — otherwise a row saved as Draft would be abandoned and a new
    // active row created on every subsequent save.
    const existing = existingBeforeUpsert;

    let saved;
    if (existing) {
      saved = await (db as any).employeeWorkflowConfig?.update({
        where: { id: existing.id },
        data: {
          config: configJson,
          name: name ? sanitizeMultiLineText(String(name), 150) : existing.name,
          description: description !== undefined ? sanitizeMultiLineText(String(description || ''), 500) : existing.description,
          ...(isActive !== undefined ? { isActive } : {}),
        },
      });
    } else {
      saved = await (db as any).employeeWorkflowConfig?.create({
        data: {
          tenantId: auth.tenantId,
          workflowType,
          isActive: isActive === undefined ? true : isActive,
          name: name ? sanitizeMultiLineText(String(name), 150) : (workflowType === 'update_profile' ? 'Profile Update Approval Workflow' : workflowType === 'employee_activation' ? 'Employee Activation Approval Workflow' : workflowType === 'resignation' ? 'Resignation Approval Workflow' : workflowType === 'probation_confirmation' ? 'Probation Confirmation Approval Workflow' : workflowType === 'termination' ? 'Termination Approval Workflow' : 'Approval Workflow'),
          description: description ? sanitizeMultiLineText(String(description), 500) : null,
          config: configJson,
        },
      });
    }

    // BUG_526 — audit trail for every workflow save (levels + active state).
    try {
      const finalActive = isActive !== undefined ? Boolean(isActive) : Boolean((existingBeforeUpsert as { isActive?: boolean } | null)?.isActive ?? true);
      await db.auditLog.create({
        data: {
          userId: auth.userId,
          action: 'WORKFLOW_SAVED',
          module: 'employees',
          details: `Workflow ${workflowType} saved — ${cleanTiers.length} levels, active: ${finalActive}`,
        },
      });
    } catch { /* audit is non-critical */ }

    return NextResponse.json({
      config: { ...saved, config: undefined, parsedConfig: { ...priorParsed, tiers: cleanTiers, options } },
      message: 'Approval workflow saved',
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Employee workflow config POST error:', error);
    return NextResponse.json({ error: 'Failed to save workflow config' }, { status: 500, headers: corsHeaders() });
  }
}
