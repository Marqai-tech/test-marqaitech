import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/**
 * GET /api/employees/reportees?employeeId=<Employee.id | employeeId code>
 *
 * BUG_537 — the Management List "Direct Reports" cell only showed initials
 * plus a count and "Reports To" was always "—"; there was no API that could
 * answer "who actually reports to this manager". This route is the generic
 * manager/reportee lookup:
 *
 *   - reportees : employees whose reportingManagerId = the given employee
 *                 resolved to { id, name, employeeId, designation, branch }
 *                 (+ department/status for the UI and the Transfer module)
 *   - reportsTo : the manager's OWN manager as { id, name, employeeId }
 *
 * The `employeeId` query param accepts the internal Employee primary key
 * (cuid) OR the public employee code (e.g. TECH-055) so callers can pass
 * whichever they hold. The same contract is reused by the Transfer module,
 * so keep the response shape generic.
 */
export async function GET(request: Request) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    const decoded = await verifyToken(token);
    if (!decoded) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    }

    const { searchParams } = new URL(request.url);
    const employeeIdParam = (searchParams.get('employeeId') || '').trim();
    if (!employeeIdParam) {
      return NextResponse.json({ error: 'employeeId query parameter is required' }, { status: 400, headers: corsHeaders() });
    }

    const db = await getDb(request);

    const managerSelect = {
      id: true,
      employeeId: true,
      firstName: true,
      lastName: true,
      reportingManagerId: true,
    } as const;

    // Resolve the manager: primary key first, then the public employee code.
    let manager: {
      id: string;
      employeeId: string | null;
      firstName: string | null;
      lastName: string | null;
      reportingManagerId: string | null;
    } | null = await db.employee.findUnique({
      where: { id: employeeIdParam },
      select: managerSelect,
    }).catch(() => null);

    if (!manager) {
      manager = await db.employee.findFirst({
        where: { employeeId: { equals: employeeIdParam, mode: 'insensitive' } },
        select: managerSelect,
      }).catch(() => null);
    }

    if (!manager) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders() });
    }

    const fullName = (e: { firstName?: string | null; lastName?: string | null; employeeId?: string | null; id?: string }): string => {
      const n = `${e.firstName || ''} ${e.lastName || ''}`.trim();
      return n || e.employeeId || e.id || '—';
    };

    const [reporteesRaw, reportsToRaw] = await Promise.all([
      db.employee.findMany({
        where: { reportingManagerId: manager.id },
        select: {
          id: true,
          employeeId: true,
          firstName: true,
          lastName: true,
          status: true,
          designation: { select: { title: true } },
          branch: { select: { name: true } },
          department: { select: { name: true } },
        },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      }).catch(() => []),
      manager.reportingManagerId
        ? db.employee.findUnique({
            where: { id: manager.reportingManagerId },
            select: { id: true, employeeId: true, firstName: true, lastName: true },
          }).catch(() => null)
        : Promise.resolve(null),
    ]);

    return NextResponse.json(
      {
        manager: {
          id: manager.id,
          name: fullName(manager),
          employeeId: manager.employeeId || null,
        },
        count: reporteesRaw.length,
        reportees: reporteesRaw.map((e: {
          id: string;
          employeeId: string | null;
          firstName: string | null;
          lastName: string | null;
          status: string | null;
          designation?: { title: string | null } | null;
          branch?: { name: string | null } | null;
          department?: { name: string | null } | null;
        }) => ({
          id: e.id,
          name: fullName(e),
          employeeId: e.employeeId || null,
          designation: e.designation?.title || '—',
          branch: e.branch?.name || '—',
          department: e.department?.name || '—',
          status: e.status || null,
        })),
        // The manager's own manager ("Reports To")
        reportsTo: reportsToRaw
          ? {
              id: reportsToRaw.id,
              name: fullName(reportsToRaw),
              employeeId: reportsToRaw.employeeId || null,
            }
          : null,
      },
      { headers: corsHeaders() },
    );
  } catch (error) {
    console.error('[Reportees GET] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
