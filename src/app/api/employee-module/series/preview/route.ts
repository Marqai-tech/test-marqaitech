import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { withSchemaSync } from '@/lib/schema-sync';
import { highestIssuedNumberFor, peekEmployeeCode, pickSeries } from '@/lib/employee-module-rules';

/**
 * Employee Code Series — NON-CONSUMING preview of the next employee code.
 *
 * GET /api/employee-module/series/preview?employmentType=Intern&departmentId=<uuid>
 *   → { code, seriesId, seriesName, nextNumber, lastIssuedCode, highestIssuedNumber,
 *       manualAllowed, lastIssuedCodes[] }
 *
 * BUG_466 / BUG_435 / BUG_497 — the Add Employee card previews the ID with the
 * SAME generator the create endpoint uses (peekEmployeeCode → pickSeries → the
 * series counter continued past the highest code an existing employee already
 * holds). The old client-side estimate only saw the first page of the employee
 * list, so it promised TECH-003 while the server assigned TECH-078. Nothing is
 * written here: the preview never advances the running number (that happens once,
 * atomically, inside POST /api/employees).
 */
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

export async function GET(request: NextRequest) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });

    const db = await getDb(request);
    await withSchemaSync(() => Promise.resolve());
    const tenantId = (decoded.tenantId as string) || 'shared';

    const sp = new URL(request.url).searchParams;
    const employmentType = (sp.get('employmentType') || '').trim() || null;
    const departmentId = (sp.get('departmentId') || '').trim() || null;

    // Department code exactly as POST /api/employees derives it (stored code,
    // else the first three letters of the department name).
    let departmentCode: string | null = null;
    if (departmentId) {
      const dep = await db.department.findUnique({ where: { id: departmentId }, select: { code: true, name: true } }).catch(() => null);
      departmentCode = dep?.code || (dep?.name ? String(dep.name).slice(0, 3).toUpperCase() : null);
    }

    const rows = await db.employeeCodeSeries.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }).catch(() => []);
    const series = rows.length ? pickSeries(rows, employmentType) : null;

    if (!series) {
      return NextResponse.json({ code: null, seriesId: null, seriesName: null, manualAllowed: false }, { headers: corsHeaders() });
    }

    const peek = await peekEmployeeCode(db, tenantId, { employmentType, departmentCode });
    const highestIssuedNumber = await highestIssuedNumberFor(db, series).catch(() => 0);
    // Same floor the generator applies: continue after the series counter OR
    // after the highest code an employee already holds — whichever is higher.
    const startFloor = series.startNumber || 1;
    const nextNumber = Math.max(
      series.lastIssuedNumber != null && series.lastIssuedNumber >= startFloor ? series.lastIssuedNumber + 1 : startFloor,
      highestIssuedNumber + 1,
    );
    // The last few codes this series already issued (newest first) — the
    // "Following: …" hint under the previewed ID.
    const lastIssuedCodes: string[] = [];
    try {
      const sep = series.separator || '-';
      const issued = await db.employee.findMany({
        where: { employeeId: { startsWith: `${series.prefix}${sep}` } },
        select: { employeeId: true },
        take: 500,
      });
      for (const e of issued as Array<{ employeeId: string }>) lastIssuedCodes.push(e.employeeId);
      lastIssuedCodes.sort((a, b) => {
        const na = parseInt(a.replace(/\D/g, ''), 10) || 0;
        const nb = parseInt(b.replace(/\D/g, ''), 10) || 0;
        return nb - na;
      });
    } catch { /* hint only */ }

    return NextResponse.json(
      {
        code: peek?.code || null,
        seriesId: series.id,
        seriesName: series.name,
        nextNumber,
        lastIssuedNumber: series.lastIssuedNumber ?? 0,
        lastIssuedCode: series.lastIssuedCode || null,
        highestIssuedNumber,
        lastIssuedCodes: lastIssuedCodes.slice(0, 3),
        manualAllowed: series.allowManual === true,
      },
      { headers: { ...corsHeaders(), 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    console.error('GET /api/employee-module/series/preview error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
