import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { withSchemaSync } from '@/lib/schema-sync';
import { getEmpModuleRules, empDenyReason } from '@/lib/employee-module-rules';

/**
 * Employee Code Series — update / delete a single series by id.
 *
 * PUT    → update fields of one series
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
      const g = await getEmpModuleRules(db as any, String((decoded as any).tenantId ?? '') || null);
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
    // BUG_433 — the counter never goes backwards: a blank or smaller
    // Last Issued Number must not reset the series (TECH-078 → TECH-003
    // produced duplicate IDs).
    if (body?.lastIssuedNumber !== undefined) {
      const parsed = parseInt(String(body.lastIssuedNumber), 10);
      if (!Number.isFinite(parsed) || parsed < (existing.lastIssuedNumber || 0)) {
        return NextResponse.json({ error: `Last Issued Number cannot go below ${existing.lastIssuedNumber || 0} — the counter never moves backwards (duplicate-ID protection)` }, { status: 400, headers: corsHeaders() });
      }
    }
    // BUG_437 — prefix overlap guard: two active series must not share (or
    // nest) prefixes, otherwise generated codes collide across series.
    if (body?.prefix !== undefined) {
      const newPrefix = String(body.prefix).toUpperCase().trim();
      if (newPrefix) {
        const others = await db.employeeCodeSeries.findMany({ where: { tenantId, id: { not: id } } }).catch(() => [] as any[]);
        const clash = (others as any[]).find((s) => {
          const p = String(s.prefix || '').toUpperCase().trim();
          if (!p) return false;
          if (!s.isActive && !(body?.isActive ?? existing.isActive)) return false;
          return p === newPrefix || p.startsWith(newPrefix) || newPrefix.startsWith(p);
        });
        if (clash) {
          return NextResponse.json({ error: `Prefix "${newPrefix}" overlaps series "${clash.name}" (prefix "${clash.prefix}") — codes would collide. Choose a distinct prefix.` }, { status: 409, headers: corsHeaders() });
        }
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
      const g = await getEmpModuleRules(db as any, String((decoded as any).tenantId ?? '') || null);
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
