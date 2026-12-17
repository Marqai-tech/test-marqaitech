import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { withSchemaSync } from '@/lib/schema-sync';
import { getEmpModuleRules, empDenyReason } from '@/lib/employee-module-rules';

/**
 * Employee Code Series CRUD — "Existing Series" table on the Employee Code
 * settings screen (both /employees/configuration and /employees/settings).
 *
 * GET  → list the tenant's series
 * POST → create a series  { name, prefix, startNumber, digits, suffix?,
 *                           separator, includeDepartmentCode, appliesTo,
 *                           scope, resetPolicy, allowManual, sortOrder }
 */

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'admin'];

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

export async function GET(request: NextRequest) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });

    const db = await getDb(request);
    await withSchemaSync(() => Promise.resolve());
    const tenantId = (decoded.tenantId as string) || 'shared';

    const series = await db.employeeCodeSeries.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }).catch(() => []);

    return NextResponse.json({ series }, { headers: corsHeaders() });
  } catch (error) {
    console.error('GET /api/employee-module/series error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

export async function POST(request: NextRequest) {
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

    const body = await request.json();
    const name = String(body?.name || '').trim();
    const prefix = String(body?.prefix || '').trim();
    if (!name || !prefix) {
      return NextResponse.json({ error: 'Series Name and Prefix are required' }, { status: 400, headers: corsHeaders() });
    }

    const clash = await db.employeeCodeSeries.findFirst({ where: { tenantId, name } }).catch(() => null);
    if (clash) {
      return NextResponse.json({ error: `A series named "${name}" already exists` }, { status: 409, headers: corsHeaders() });
    }

    const series = await db.employeeCodeSeries.create({
      data: {
        tenantId,
        name,
        prefix: prefix.toUpperCase().slice(0, 6),
        suffix: body?.suffix ? String(body.suffix).toUpperCase().slice(0, 6) : null,
        startNumber: Math.max(1, parseInt(String(body?.startNumber ?? '1'), 10) || 1),
        digits: Math.min(8, Math.max(2, parseInt(String(body?.digits ?? 4), 10) || 4)),
        separator: typeof body?.separator === 'string' && body.separator.length <= 2 ? body.separator : '-',
        includeDepartmentCode: !!body?.includeDepartmentCode,
        appliesTo: body?.appliesTo || 'All employees',
        scope: body?.scope || 'Per company',
        resetPolicy: body?.resetPolicy || 'Never',
        allowManual: !!body?.allowManual,
        lastIssuedNumber: Math.max(0, parseInt(String(body?.lastIssuedNumber ?? 0), 10) || 0),
        lastIssuedCode: body?.lastIssuedCode || null,
        sortOrder: parseInt(String(body?.sortOrder ?? 99), 10) || 99,
      },
    });

    return NextResponse.json({ series }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('POST /api/employee-module/series error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
