import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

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

export async function GET(request: Request) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const { searchParams } = new URL(request.url);
    const scope = searchParams.get('scope') || '';
    const employeeIdParam = searchParams.get('employeeId') || '';
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 200);
    const offset = parseInt(searchParams.get('offset') || '0');

    const db = await getDb(request);
    const role = (decoded.role as string) || 'employee';

    let targetEmployeeId = employeeIdParam;
    if (scope === 'mine' || (!targetEmployeeId && role === 'employee')) {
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

    let logs: any[] = [];
    try {
      logs = await db.auditLog.findMany({
        where: {
          AND: [
            { OR: [{ action: { startsWith: 'EMPLOYEE_' } }, { action: { startsWith: 'EMP_' } }, { action: { startsWith: 'HR_SECTION_' } }, { action: { startsWith: 'EMPLOYEE_ACTIVATION_' } }, { action: { startsWith: 'EMPLOYEE_INVITATION_' } }, { action: { startsWith: 'EMPLOYEE_DOCUMENT_' } }, { action: { startsWith: 'EMPLOYEE_PROFILE_' } }, { module: 'employees' }] },
            ...(targetEmployeeId ? [{ OR: [{ targetEmployeeId }, { details: { contains: targetEmployeeId } }] }] : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      });
    } catch {
      try {
        const params: any[] = [];
        let whereClause = `("action" LIKE 'EMPLOYEE_%' OR "action" LIKE 'EMP_%' OR "action" LIKE 'HR_SECTION_%' OR "action" LIKE 'EMPLOYEE_ACTIVATION_%' OR "action" LIKE 'EMPLOYEE_INVITATION_%' OR "action" LIKE 'EMPLOYEE_DOCUMENT_%' OR "action" LIKE 'EMPLOYEE_PROFILE_%' OR "module" = 'employees')`;
        if (targetEmployeeId) {
          whereClause += ` AND ("targetEmployeeId" = $1 OR "details" LIKE '%' || $1 || '%')`;
          params.push(targetEmployeeId);
        }
        logs = await db.$queryRawUnsafe(
          `SELECT * FROM "AuditLog" WHERE ${whereClause} ORDER BY "createdAt" DESC LIMIT ${limit} OFFSET ${offset}`,
          ...params,
        ) as any[];
      } catch {
        return NextResponse.json({ logs: [], message: 'Audit log not available' }, { headers: corsHeaders() });
      }
    }

    // §15 — Use the structured AuditLog fields when available, fall back to
    // parsing details JSON for backward compat with older log entries.
    const formatted = logs.map((l: any) => {
      let details: any = {};
      try { details = typeof l.details === 'string' ? JSON.parse(l.details) : (l.details || {}); } catch { /* leave empty */ }
      return {
        id: l.id,
        timestamp: l.createdAt,
        action: l.action,
        actorId: l.userId,
        actorName: details.actorName || details.updatedBy || details.changedBy || '—',
        // §15 structured fields — prefer the dedicated column, fall back to details JSON
        section: l.section || details.section || details.category || 'Employee',
        field: l.fieldName || details.field || details.fieldName || '—',
        oldValue: l.oldValue || details.oldValue || details.from || '—',
        newValue: l.newValue || details.newValue || details.to || '—',
        reason: l.reason || details.reason || '—',
        requestId: l.requestId || details.requestId || details.reference || '—',
        approvalStatus: l.approvalStatus || details.approvalStatus || '—',
        targetEmployeeId: l.targetEmployeeId || null,
        source: details.source || details.origin || 'Manual',
        reference: details.reference || details.requestId || details.employeeId || l.requestId || '—',
      };
    });

    return NextResponse.json({ logs: formatted, count: formatted.length, offset, limit }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[Edit Log API] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
