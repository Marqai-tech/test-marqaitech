import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { APPROVAL_WORKFLOW_TYPES, loadUserApprovalScopes } from '@/lib/approvalScopes';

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

/**
 * GET /api/employees/approval-scopes — lightweight, assignment-only probe.
 *
 * Returns whether the logged-in user is an approver in at least one active
 * approval workflow (Employees > Approval Config) and WHICH request types are
 * assigned to them. Used by the dashboard chrome (Sidebar / layout) to show or
 * hide the "My Approvals" navigation entry dynamically — the page itself and
 * the consolidated inbox API enforce the same gate server-side.
 */
export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const scopes = await loadUserApprovalScopes(db, {
      userId: auth.userId,
      role: auth.role,
      tenantId: auth.tenantId,
    });

    const types = scopes.override
      ? APPROVAL_WORKFLOW_TYPES
      : APPROVAL_WORKFLOW_TYPES.filter((t) => scopes.staticTypes.includes(t.type) || scopes.managerTypes.includes(t.type));

    return NextResponse.json(
      {
        allowed: scopes.isApprover,
        override: scopes.override,
        staticTypes: scopes.staticTypes,
        managerTypes: scopes.managerTypes,
        types: types.map(({ type, label }) => ({ type, label })),
      },
      { headers: corsHeaders() },
    );
  } catch (error) {
    console.error('approval-scopes GET error:', error);
    // A transient error must not hide a legit approver's nav entry — the page
    // and the consolidated inbox API still enforce the real gate server-side.
    return NextResponse.json({ allowed: true, override: false, staticTypes: [], managerTypes: [], types: [], degraded: true }, { status: 200, headers: corsHeaders() });
  }
}
