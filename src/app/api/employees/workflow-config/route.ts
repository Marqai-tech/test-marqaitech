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
 *   { workflowType, name?, description?, tiers: [{ approverType, approverUserId?, approverName?, slaHours?, onBreach? }],
 *     fieldSensitivity?, isActive?, appliesTo?, condition?,
 *     options?: { skipIfRequester, allowDelegation, notifyEmail, notifyInApp, proxyTimeoutHours, parallelApproval } }
 *
 * BUG_525 — the options object is persisted inside the config JSON next to
 * tiers; the approval engine (getActiveWorkflow) reads parsed.options from
 * the same row, so saved values survive reloads and drive the chain:
 *   skipIfRequester     — a level whose only approver IS the requester is skipped
 *   allowDelegation     — ApprovalProxy delegations are honoured while active
 *   notifyEmail / notifyInApp — per-level notifications
 *   proxyTimeoutHours   — escalation window for proxy-routed levels
 *   parallelApproval    — editor setting (all approvers at a level must approve); persisted, not yet acted on by the engine
 *
 * Approval Workflows editor: the per-tier slaHours / onBreach and the Trigger
 * block (appliesTo / condition) are persisted too — the tier whitelist below
 * keeps them so they survive the round-trip (the engine ignores them for now).
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { APPROVER_TYPE_LABELS, WorkflowTier } from '@/lib/approverResolve';
import { normalizeSlaHours, normalizeBreach } from '@/lib/approval-workflow-form';

// HRMS_BUG_320 — 'promotion' added so a Promotion approval workflow can be
// SAVED from /employees/approval-config (the settings page dropdown lists it;
// the promotion route reads the configured chain via getActiveWorkflow(...,
// 'promotion') and the engine runs it like a transfer). The approval engine
// itself is type-agnostic — only this whitelist needed the new type.
const VALID_TYPES = ['update_profile', 'probation_confirmation', 'termination', 'resignation', 'transfer', 'employee_activation', 'promotion'];
const VALID_APPROVER_TYPES = ['reporting_manager', 'hr_admin', 'hr_head', 'tenant_admin', 'ceo', 'specific_user', 'specific_employee', 'finance'];

/** BUG_525 — mirror of the engine's WorkflowOptions defaults (approvalEngine.ts) + the editor's parallelApproval. */
function normalizeOptions(raw: unknown): {
  skipIfRequester: boolean; allowDelegation: boolean; notifyEmail: boolean; notifyInApp: boolean; proxyTimeoutHours: number; parallelApproval: boolean;
} {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    skipIfRequester: o.skipIfRequester === undefined ? true : Boolean(o.skipIfRequester),
    allowDelegation: o.allowDelegation === undefined ? true : Boolean(o.allowDelegation),
    notifyEmail: o.notifyEmail === undefined ? true : Boolean(o.notifyEmail),
    notifyInApp: o.notifyInApp === undefined ? true : Boolean(o.notifyInApp),
    // decimals allowed (0.25 = 15 minutes) so the escalation window can be tested quickly
    proxyTimeoutHours: Number(o.proxyTimeoutHours) > 0 ? Math.min(8760, Number(o.proxyTimeoutHours)) : 48,
    // Approval Workflows editor — default off (sequential approval stays the engine behaviour)
    parallelApproval: o.parallelApproval === undefined ? false : Boolean(o.parallelApproval),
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

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body — send the workflow as JSON' }, { status: 400, headers: corsHeaders() });
    }
    const { workflowType, name, description, tiers, fieldSensitivity, appliesTo, condition } = body;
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
    // BUG_526 — validate every level before touching the database: no empty
    // level, a known approver type, and a selected user / employee where the
    // type requires one.
    if (!Array.isArray(tiers) || tiers.length === 0) {
      return NextResponse.json({ error: 'At least one approval level is required — add a level before saving' }, { status: 400, headers: corsHeaders() });
    }
    if (tiers.length > 6) {
      return NextResponse.json({ error: 'A maximum of 6 approval levels is supported' }, { status: 400, headers: corsHeaders() });
    }

    // Validate + normalize tiers (lookups happen outside the transaction)
    const cleanTiers: WorkflowTier[] = [];
    const alternateAudits: string[] = [];
    for (const [idx, t] of tiers.entries()) {
      const approverType = String(t?.approverType || '').trim();
      if (!approverType) {
        return NextResponse.json({ error: `Level ${idx + 1}: select an approver for this level (the level cannot be empty)` }, { status: 400, headers: corsHeaders() });
      }
      if (!VALID_APPROVER_TYPES.includes(approverType)) {
        return NextResponse.json({ error: `Level ${idx + 1}: invalid approver type "${approverType}". Valid: ${VALID_APPROVER_TYPES.join(', ')}` }, { status: 400, headers: corsHeaders() });
      }
      if (approverType === 'specific_user' && !t?.approverUserId) {
        return NextResponse.json({ error: `Level ${idx + 1}: "Specific User" requires a selected approver` }, { status: 400, headers: corsHeaders() });
      }
      if (approverType === 'specific_employee' && !t?.employeeId) {
        return NextResponse.json({ error: `Level ${idx + 1}: "Specific Employee" requires a selected employee` }, { status: 400, headers: corsHeaders() });
      }
      // Alternate approver justification
      let empDesignationId: string | null = null;
      let empDesignationName: string | null = null;
      let empName: string | null = null;
      if (approverType === 'specific_employee' && t?.employeeId) {
        try {
          const emp = await db.employee.findUnique({ where: { id: String(t.employeeId) }, select: { id: true, firstName: true, lastName: true, designationId: true, designation: { select: { title: true } } } });
          if (emp) { empDesignationId = emp.designationId; empDesignationName = emp.designation?.title || null; empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim(); }
          else return NextResponse.json({ error: `Level ${idx + 1}: the selected employee no longer exists` }, { status: 400, headers: corsHeaders() });
        } catch { /* lookup failures are tolerated — the justification gate below stays */ }
      }
      const tierDesignationId = t?.designationId ? String(t.designationId) : null;
      const isAlternate = approverType === 'specific_employee' && tierDesignationId && empDesignationId && tierDesignationId !== empDesignationId;
      if (isAlternate && !t?.alternateApproverReason?.trim()) {
        return NextResponse.json({ error: `Level ${idx + 1}: Employee "${empName}" has designation "${empDesignationName}" which doesn't match the default. "Reason for Selecting Alternate Approver" is mandatory.` }, { status: 400, headers: corsHeaders() });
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
        // Approval Workflows editor — SLA + breach action per level (kept whole so they round-trip)
        slaHours: normalizeSlaHours(t?.slaHours),
        onBreach: normalizeBreach(t?.onBreach),
      });
      // Audit log for alternate approver assignments (written inside the save transaction)
      if (isAlternate && t?.employeeId) {
        alternateAudits.push(`Workflow: ${workflowType}, Employee: ${empName} (${t.employeeId}), Reason: ${sanitizeMultiLineText(String(t.alternateApproverReason), 2000)}`);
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
    // Approval Workflows editor — Trigger block; only overwritten when the editor sends it
    const triggerAppliesTo = appliesTo !== undefined && appliesTo !== null ? sanitizeMultiLineText(String(appliesTo), 60) : undefined;
    const triggerCondition = condition !== undefined && condition !== null ? sanitizeMultiLineText(String(condition), 60) : undefined;
    const triggerBlock = {
      ...(triggerAppliesTo ? { appliesTo: triggerAppliesTo } : {}),
      ...(triggerCondition ? { condition: triggerCondition } : {}),
    };
    const configJson = JSON.stringify({
      ...priorParsed,
      tiers: cleanTiers,
      options,
      ...triggerBlock,
      ...(workflowType === 'update_profile' && fieldSensitivity && typeof fieldSensitivity === 'object' ? { fieldSensitivity } : {}),
    });

    // BUG_526 — ONE transaction: the alternate-approver audit entries, the
    // config upsert (levels + options + active state) and the WORKFLOW_SAVED
    // audit entry either all land or none does — a failed save never leaves
    // a half-written workflow behind.
    const savedName = name ? sanitizeMultiLineText(String(name), 150) : null;
    const savedDescription = description !== undefined ? sanitizeMultiLineText(String(description || ''), 500) : null;
    const existing = existingBeforeUpsert;
    let saved: Record<string, unknown> | null = null;
    let finalActive = false;
    try {
      await db.$transaction(async (tx: any) => {
        for (const details of alternateAudits) {
          await tx.auditLog.create({ data: { userId: auth.userId, action: 'ALTERNATE_APPROVER_ASSIGNED', module: 'employees', details } });
        }
        // Upsert: one config per type per tenant. The lookup must NOT filter on
        // isActive — otherwise a row saved as Draft would be abandoned and a new
        // active row created on every subsequent save.
        if (existing) {
          saved = await tx.employeeWorkflowConfig.update({
            where: { id: existing.id },
            data: {
              config: configJson,
              ...(savedName ? { name: savedName } : {}),
              ...(savedDescription !== null ? { description: savedDescription } : {}),
              ...(isActive !== undefined ? { isActive } : {}),
            },
          });
        } else {
          saved = await tx.employeeWorkflowConfig.create({
            data: {
              tenantId: auth.tenantId,
              workflowType,
              isActive: isActive === undefined ? true : isActive,
              name: savedName || (workflowType === 'update_profile' ? 'Profile Update Approval Workflow' : workflowType === 'employee_activation' ? 'Employee Activation Approval Workflow' : workflowType === 'resignation' ? 'Resignation Approval Workflow' : workflowType === 'probation_confirmation' ? 'Probation Confirmation Approval Workflow' : workflowType === 'termination' ? 'Termination Approval Workflow' : 'Approval Workflow'),
              description: savedDescription,
              config: configJson,
            },
          });
        }
        finalActive = Boolean(saved?.isActive ?? (isActive === undefined ? (existingBeforeUpsert as { isActive?: boolean } | null)?.isActive ?? true : isActive));
        // Audit trail for every workflow save (levels + active state)
        await tx.auditLog.create({
          data: {
            userId: auth.userId,
            action: 'WORKFLOW_SAVED',
            module: 'employees',
            details: `Workflow ${workflowType} saved — ${cleanTiers.length} level${cleanTiers.length === 1 ? '' : 's'} (${cleanTiers.map((t) => t.approverName || t.approverType).join(' → ')}), active: ${finalActive}, options: skipIfRequester=${options.skipIfRequester}, allowDelegation=${options.allowDelegation}, parallel=${options.parallelApproval}, email=${options.notifyEmail}, inApp=${options.notifyInApp}, proxyTimeoutHours=${options.proxyTimeoutHours}`,
          },
        });
      });
    } catch (txErr: any) {
      console.error('Employee workflow config POST transaction error:', txErr);
      // BUG_526 — surface the REAL error so the toast is not a generic failure.
      const code = String(txErr?.code || '');
      const firstLine = String(txErr?.message || '').split('\n').find((l) => l.trim() && !/^\s*at\s/.test(l.trim())) || '';
      const message = code === 'P2002' ? 'A workflow for this request type already exists — reload and edit it instead'
        : code === 'P2034' || /transaction|deadlock|conflict/i.test(firstLine) ? 'The workflow is being updated by someone else — retry in a moment'
          : /Invalid `prisma\.|Argument|Unknown arg|Unknown field/i.test(firstLine) ? 'Workflow save failed — the configuration is not compatible with the stored schema'
            : (firstLine || 'Failed to save workflow config').slice(0, 300);
      return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
    }

    return NextResponse.json({
      config: { ...(saved || {}), config: undefined, parsedConfig: { ...priorParsed, tiers: cleanTiers, options, ...triggerBlock } },
      message: finalActive ? 'Approval workflow saved and active' : 'Approval workflow saved as Draft',
    }, { headers: corsHeaders() });
  } catch (error: any) {
    console.error('Employee workflow config POST error:', error);
    const message = error instanceof Error && error.message ? error.message.slice(0, 300) : 'Failed to save workflow config';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
