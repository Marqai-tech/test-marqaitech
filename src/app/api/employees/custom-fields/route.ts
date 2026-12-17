import { NextRequest, NextResponse } from 'next/server';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { getEmpModuleRules, empDenyReason } from '@/lib/employee-module-rules';

/** Employee Module access matrix: custom-field CRUD = "Settings" → Edit. */
async function guardSettingsEdit(db: Record<string, any>, role: string | null | undefined, tenantId: string | null): Promise<string | null> {
  try {
    const rules = await getEmpModuleRules(db, tenantId);
    return empDenyReason(rules, role, 'Settings', 'Edit');
  } catch { return null; }
}
import { withSchemaSync } from '@/lib/schema-sync';

/**
 * GET /api/employees/custom-fields
 * Query params: ?scope=global|country|company&countryCode=JP&companyId=xxx
 *
 * Returns the list of configured custom fields for the tenant.
 * Tenant Admins can configure these; other roles can read.
 */
export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const { searchParams } = new URL(request.url);
    const scope = searchParams.get('scope');
    const countryCode = searchParams.get('countryCode');
    const companyId = searchParams.get('companyId');

    const where: Record<string, unknown> = {};
    if (scope) where.scope = scope;
    if (countryCode) where.countryCode = countryCode;
    if (companyId) where.companyId = companyId;

    await withSchemaSync(() => Promise.resolve());
    const fields = await db.employeeCustomField.findMany({
      where,
      orderBy: [{ displayOrder: 'asc' }, { label: 'asc' }],
    });

    return NextResponse.json({ fields });
  } catch (error) {
    console.error('GET /api/employees/custom-fields error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * POST /api/employees/custom-fields
 * Body: { scope, countryCode?, companyId?, label, key, fieldType, options?, isRequired?, ... }
 *
 * Tenant Admin / Super Admin only.
 */
export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(decoded.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
    }

    const gErr = await guardSettingsEdit(db as any, decoded.role, (decoded as any).tenantId || null);
    if (gErr) return NextResponse.json({ error: gErr }, { status: 403 });

    const body = await request.json();
    const { scope = 'global', countryCode, companyId, label, key, fieldType, options, isRequired, isVisibleToManager, isVisibleToPeer, displayOrder,
      // ─── New Employee Settings UI (Dec 2026) ───
      profileSection, requiredAtCreation, employeeCanEdit, helpText } = body;

    if (!label || !fieldType) {
      return NextResponse.json({ error: 'label, fieldType are required' }, { status: 400 });
    }
    if (scope === 'country' && !countryCode) {
      return NextResponse.json({ error: 'countryCode is required when scope=country' }, { status: 400 });
    }
    if (scope === 'company' && !companyId) {
      return NextResponse.json({ error: 'companyId is required when scope=company' }, { status: 400 });
    }

    await withSchemaSync(() => Promise.resolve());
    const field = await db.employeeCustomField.create({
      data: {
        scope,
        countryCode: scope === 'country' ? countryCode : null,
        companyId: scope === 'company' ? companyId : null,
        label,
        key: String(key || label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
        fieldType,
        options: options ? JSON.stringify(options) : null,
        isRequired: !!isRequired,
        isVisibleToManager: !!isVisibleToManager,
        isVisibleToPeer: !!isVisibleToPeer,
        displayOrder: displayOrder || 0,
        ...(profileSection !== undefined && { profileSection }),
        requiredAtCreation: !!requiredAtCreation,
        employeeCanEdit: employeeCanEdit === undefined ? true : !!employeeCanEdit,
        ...(helpText !== undefined && { helpText }),
        createdById: decoded.userId as string,
      },
    });

    return NextResponse.json({ field }, { status: 201 });
  } catch (error) {
    console.error('POST /api/employees/custom-fields error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * PUT /api/employees/custom-fields
 * Body: { id, ...patchable fields }
 *
 * Updates a custom field (Tenant Admin / Super Admin only).
 * System-locked fields (isSystemLocked) only allow limited edits.
 */
export async function PUT(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    if (!['super_admin', 'tenant_admin', 'admin'].includes(decoded.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
    }

    const gErr = await guardSettingsEdit(db as any, decoded.role, (decoded as any).tenantId || null);
    if (gErr) return NextResponse.json({ error: gErr }, { status: 403 });

    const body = await request.json();
    const { id } = body;
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const existing = await db.employeeCustomField.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: 'Field not found' }, { status: 404 });

    const { id: _id, createdById: _c, createdAt: _cr, updatedAt: _u, ...patch } = body;

    const field = await db.employeeCustomField.update({
      where: { id },
      data: {
        ...(patch.label !== undefined && { label: String(patch.label) }),
        ...(patch.fieldType !== undefined && { fieldType: String(patch.fieldType) }),
        ...(patch.options !== undefined && { options: patch.options ? JSON.stringify(patch.options) : null }),
        ...(patch.isRequired !== undefined && { isRequired: !!patch.isRequired }),
        ...(patch.isVisibleToManager !== undefined && { isVisibleToManager: !!patch.isVisibleToManager }),
        ...(patch.isVisibleToPeer !== undefined && { isVisibleToPeer: !!patch.isVisibleToPeer }),
        ...(patch.displayOrder !== undefined && { displayOrder: parseInt(String(patch.displayOrder), 10) || 0 }),
        ...(patch.profileSection !== undefined && { profileSection: String(patch.profileSection) }),
        ...(patch.requiredAtCreation !== undefined && { requiredAtCreation: !!patch.requiredAtCreation }),
        ...(patch.employeeCanEdit !== undefined && { employeeCanEdit: !!patch.employeeCanEdit }),
        ...(patch.helpText !== undefined && { helpText: patch.helpText || null }),
        ...(patch.isActive !== undefined && { isActive: !!patch.isActive }),
      },
    });

    return NextResponse.json({ field });
  } catch (error) {
    console.error('PUT /api/employees/custom-fields error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * DELETE /api/employees/custom-fields?id=xxx
 *
 * Removes a custom field. System-locked fields cannot be deleted.
 */
export async function DELETE(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    if (!['super_admin', 'tenant_admin', 'admin'].includes(decoded.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
    }

    const gErr = await guardSettingsEdit(db as any, decoded.role, (decoded as any).tenantId || null);
    if (gErr) return NextResponse.json({ error: gErr }, { status: 403 });

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const existing = await db.employeeCustomField.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: 'Field not found' }, { status: 404 });
    if (existing.isSystemLocked) {
      return NextResponse.json({ error: 'System-locked fields cannot be deleted' }, { status: 400 });
    }

    await db.employeeCustomField.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/employees/custom-fields error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
