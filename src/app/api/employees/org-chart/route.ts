import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { getDataScope } from '@/lib/roleAccess';
import { resolveCompanyScope } from '@/lib/companyScope';
import { employeeIdsWithStoredPhoto, employeePhotoApiPath } from '@/lib/profile-photo';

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

/** Only currently-employed people appear on the org chart. */
const ACTIVE_STATUSES = ['active', 'on_leave'];

/** Row shape selected below (explicit so the file type-checks without the generated client). */
interface OrgChartRow {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  status: string;
  reportingManagerId: string | null;
  department: { name: string } | null;
  designation: { title: string } | null;
  branch: { name: string } | null;
}

/** One entry per active employee in the response (`nodes`). */
interface OrgChartNode {
  id: string;
  employeeId: string;
  name: string;
  firstName: string;
  lastName: string;
  designation: string | null;
  department: string | null;
  branch: string | null;
  avatarUrl: string | null;
  reportingManagerId: string | null;
  status: string;
}

/**
 * GET /api/employees/org-chart
 *
 * feat(org-chart) — flat list of the ACTIVE employees (status active / on_leave;
 * terminated, resigned and inactive people are excluded) that the caller may
 * see, with the fields the /org-chart page needs to draw the reporting tree.
 * Employees WITHOUT a login are included — the chart is built from
 * Employee.reportingManagerId, not from User rows.
 *
 * Visibility follows the same gate as the GET /api/employees list:
 *   - tenant admin / HR / admin roles → every active employee of the tenant
 *   - manager ('team' scope)                         → own record + direct reports
 *   - employee ('self' scope)                        → own record + department colleagues
 * The scope comes from resolveCompanyScope (the helper the list uses) with a
 * JWT-role fallback through getDataScope, so an employee never gets a 500 and
 * never sees more than the employee directory already shows them.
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

    const db = await getDb(request);

    // ─── Scope gate (mirrors /api/employees GET) ───
    const scopeResult = await resolveCompanyScope(request);
    const jwtRole = (decoded.role as string) || 'employee';
    const role = scopeResult?.role || jwtRole;
    const userId = scopeResult?.userId || (decoded.userId as string | undefined) || undefined;
    const scope = scopeResult?.scope || getDataScope(jwtRole);

    const where: Record<string, unknown> = { status: { in: ACTIVE_STATUSES } };

    if (scope === 'self' && userId) {
      // Employee directory scope: own record + department colleagues.
      const ownEmp = await db.employee
        .findFirst({ where: { userId, status: { in: ACTIVE_STATUSES } }, select: { id: true, departmentId: true } })
        .catch(() => null);
      if (ownEmp?.departmentId) {
        where.OR = [{ userId }, { departmentId: ownEmp.departmentId }];
      } else {
        where.userId = userId;
      }
    } else if (scope === 'team' && userId) {
      // Manager: own record + direct reports (the reporting line the chart draws).
      const ownEmp = await db.employee
        .findFirst({ where: { userId }, select: { id: true } })
        .catch(() => null);
      if (ownEmp) {
        where.OR = [{ id: ownEmp.id }, { reportingManagerId: ownEmp.id }];
      } else {
        where.id = '__never__';
      }
    } else if (role === 'admin') {
      // Same exclusion as the employee list: the platform super_admin's own
      // record is hidden from 'admin' logins. Employees without a login
      // (user is null) stay visible — NOT(...) is false for them.
      where.NOT = { user: { role: 'super_admin' } };
    }

    const rows: OrgChartRow[] = await db.employee.findMany({
      where,
      select: {
        id: true,
        employeeId: true,
        firstName: true,
        lastName: true,
        status: true,
        reportingManagerId: true,
        department: { select: { name: true } },
        designation: { select: { title: true } },
        branch: { select: { name: true } },
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });

    // Photos: only employees with a stored photo get an avatarUrl (the photo
    // endpoint accepts ?token= so <image> tags can load it without a header).
    const withPhoto = await employeeIdsWithStoredPhoto(db, rows.map((r) => r.id));

    const nodes: OrgChartNode[] = rows.map((r) => {
      const name = `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.employeeId || r.id;
      return {
        id: r.id,
        employeeId: r.employeeId,
        name,
        firstName: r.firstName || '',
        lastName: r.lastName || '',
        designation: r.designation?.title || null,
        department: r.department?.name || null,
        branch: r.branch?.name || null,
        avatarUrl: withPhoto.has(r.id) ? employeePhotoApiPath(r.id, request.url, token) : null,
        reportingManagerId: r.reportingManagerId || null,
        status: r.status || 'active',
      };
    });

    return NextResponse.json(
      { nodes, count: nodes.length, scope, role },
      { headers: corsHeaders() },
    );
  } catch (error) {
    console.error('[OrgChart GET] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
