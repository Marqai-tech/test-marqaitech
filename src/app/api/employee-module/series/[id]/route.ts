import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { withSchemaSync } from '@/lib/schema-sync';
import {
  getEmpModuleRules, empDenyReason, highestIssuedNumberFor,
  findSeriesOverlap, seriesOverlapMessage, type SeriesOverlapRow,
} from '@/lib/employee-module-rules';

/**
 * Employee Code Series — update / delete a single series by id.
 *
 * PUT    → update fields of one series (guards: BUG_433 counter floor at the
 *          highest issued code, BUG_437 no overlap with another active series)
 * DELETE → remove the series (the tenant's "Default" series cannot be deleted)
 */

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'admin'];

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    if (!ADMIN_ROLES.includes(decoded.role as string)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }

    const db = await getDb(request);
    await withSchemaSync(() => Promise.resolve());
    // Employee Module rules - access matrix: "Settings" → Edit
    try {
      const g = await getEmpModuleRules(db, (decoded.tenantId as string | undefined) || null);
      const gd = empDenyReason(g, String(decoded.role ?? ''), 'Settings', 'Edit');
      if (gd) return NextResponse.json({ error: gd }, { status: 403, headers: corsHeaders() });
    } catch {}
    const tenantId = (decoded.tenantId as string) || 'shared';
    const { id } = await params;

    const existing = await db.employeeCodeSeries.findFirst({ where: { id, tenantId } });
    if (!existing) return NextResponse.json({ error: 'Series not found' }, { status: 404, headers: corsHeaders() });

    const body = await request.json();
    if (body?.name) {
      const name = String(body.name).trim();
      const clash = await db.employeeCodeSeries.findFirst({ where: { tenantId, name, id: { not: id } } }).catch(() => null);
      if (clash && name !== existing.name) {
        return NextResponse.json({ error: `A series named "${name}" already exists` }, { status: 409, headers: corsHeaders() });
      }
    }
    const nextPrefix = String(body?.prefix !== undefined ? body.prefix : existing.prefix || '').toUpperCase().trim().slice(0, 6);
    const nextSep = String(body?.separator !== undefined ? (body.separator || '-') : (existing.separator || '-')).slice(0, 2) || '-';
    // BUG_433 — the counter never goes backwards AND never below the highest
    // code an EXISTING employee already carries for this series' prefix (the
    // counter could be behind codes issued manually / by a legacy import —
    // TECH-078 → TECH-003 produced duplicate IDs that way).
    if (body?.lastIssuedNumber !== undefined) {
      const parsed = parseInt(String(body.lastIssuedNumber), 10);
      const maxIssued = await highestIssuedNumberFor(db, {
        prefix: nextPrefix,
        separator: nextSep,
        includeDepartmentCode: body?.includeDepartmentCode !== undefined ? !!body.includeDepartmentCode : !!existing.includeDepartmentCode,
        suffix: body?.suffix !== undefined ? (body.suffix ? String(body.suffix).toUpperCase().slice(0, 6) : null) : (existing.suffix as string | null) || null,
      });
      const floor = Math.max(existing.lastIssuedNumber || 0, maxIssued);
      if (!Number.isFinite(parsed) || parsed < floor) {
        return NextResponse.json({
          error: maxIssued > (existing.lastIssuedNumber || 0)
            ? `Last Issued Number cannot go below ${maxIssued} — employee codes with prefix "${nextPrefix}" already exist up to running number ${maxIssued} (duplicate-ID protection)`
            : `Last Issued Number cannot go below ${floor} — the counter never moves backwards (duplicate-ID protection)`,
          code: 'SERIES_BELOW_ISSUED',
          maxIssuedNumber: maxIssued,
        }, { status: 400, headers: corsHeaders() });
      }
    }
    // BUG_437 — overlap guard: two ACTIVE series must not issue codes for the
    // same employment types with the same or a nested prefix, otherwise the
    // generated codes collide. Series whose Applies To scopes never meet may
    // share a prefix family.
    {
      const candidate: SeriesOverlapRow = {
        id,
        name: body?.name !== undefined ? String(body.name).trim() : existing.name,
        prefix: nextPrefix,
        appliesTo: body?.appliesTo !== undefined ? String(body.appliesTo || 'All employees') : (existing.appliesTo as string | null) || 'All employees',
        isActive: body?.isActive !== undefined ? !!body.isActive : existing.isActive !== false,
      };
      const others = (await db.employeeCodeSeries.findMany({ where: { tenantId, id: { not: id } } }).catch(() => [])) as SeriesOverlapRow[];
      const overlap = findSeriesOverlap(others, candidate, id);
      if (overlap) {
        return NextResponse.json({ error: seriesOverlapMessage(candidate, overlap) }, { status: 400, headers: corsHeaders() });
      }
    }

    const series = await db.employeeCodeSeries.update({
      where: { id },
      data: {
        ...(body?.name !== undefined && { name: String(body.name).trim() }),
        ...(body?.prefix !== undefined && { prefix: String(body.prefix).toUpperCase().slice(0, 6) }),
        ...(body?.suffix !== undefined && { suffix: body.suffix ? String(body.suffix).toUpperCase().slice(0, 6) : null }),
        ...(body?.startNumber !== undefined && { startNumber: Math.max(1, parseInt(String(body.startNumber), 10) || 1) }),
        ...(body?.digits !== undefined && { digits: Math.min(8, Math.max(2, parseInt(String(body.digits), 10) || 4)) }),
        ...(body?.separator !== undefined && { separator: String(body.separator).slice(0, 2) || '-' }),
        ...(body?.includeDepartmentCode !== undefined && { includeDepartmentCode: !!body.includeDepartmentCode }),
        ...(body?.appliesTo !== undefined && { appliesTo: String(body.appliesTo) }),
        ...(body?.scope !== undefined && { scope: String(body.scope) }),
        ...(body?.resetPolicy !== undefined && { resetPolicy: String(body.resetPolicy) }),
        ...(body?.allowManual !== undefined && { allowManual: !!body.allowManual }),
        ...(body?.lastIssuedNumber !== undefined && { lastIssuedNumber: Math.max(0, parseInt(String(body.lastIssuedNumber), 10) || 0) }),
        ...(body?.lastIssuedCode !== undefined && { lastIssuedCode: body.lastIssuedCode || null }),
        ...(body?.isActive !== undefined && { isActive: !!body.isActive }),
        ...(body?.sortOrder !== undefined && { sortOrder: parseInt(String(body.sortOrder), 10) || 0 }),
      },
    });

    return NextResponse.json({ series }, { headers: corsHeaders() });
  } catch (error) {
    console.error('PUT /api/employee-module/series/[id] error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    if (!ADMIN_ROLES.includes(decoded.role as string)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }

    const db = await getDb(request);
    await withSchemaSync(() => Promise.resolve());
    // Employee Module rules - access matrix: "Settings" → Edit
    try {
      const g = await getEmpModuleRules(db, (decoded.tenantId as string | undefined) || null);
      const gd = empDenyReason(g, String(decoded.role ?? ''), 'Settings', 'Edit');
      if (gd) return NextResponse.json({ error: gd }, { status: 403, headers: corsHeaders() });
    } catch {}
    const tenantId = (decoded.tenantId as string) || 'shared';
    const { id } = await params;

    const existing = await db.employeeCodeSeries.findFirst({ where: { id, tenantId } });
    if (!existing) return NextResponse.json({ error: 'Series not found' }, { status: 404, headers: corsHeaders() });
    if (existing.name === 'Default') {
      return NextResponse.json({ error: 'The Default series cannot be deleted' }, { status: 400, headers: corsHeaders() });
    }

    await db.employeeCodeSeries.delete({ where: { id } });
    return NextResponse.json({ success: true }, { headers: corsHeaders() });
  } catch (error) {
    console.error('DELETE /api/employee-module/series/[id] error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
