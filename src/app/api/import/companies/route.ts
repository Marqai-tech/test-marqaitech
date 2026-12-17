import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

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

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/import/companies
//
// Returns the list of companies the CURRENT logged-in admin can bulk-import
// into, with the DEFAULT company pre-resolved:
//
//   1. If the logged-in user has an Employee record:
//        • Default company  = the employee's own companyId (their primary
//          company) — "the company you have to [show for] the login admin".
//        • If that employee is mapped to MULTIPLE companies (via
//          EmployeeCompanyMapping) → ALL of those companies are returned so
//          the UI can show every company the employee belongs to.
//   2. If the user has NO employee record (pure tenant/super admin):
//        • All active companies of the tenant are returned; the first one
//          (alphabetical) is the default.
//
// Every company row also carries its live employee count so the review UI can
// render DB-backed context next to each company.
// ─────────────────────────────────────────────────────────────────────────────
export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const token = getTokenFromHeaders(req);
    if (!token) {
      return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    }
    const decoded = await verifyToken(token);
    if (!decoded) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    }
    const tenantId = decoded.tenantId as string;
    const userId = decoded.userId as string;
    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant ID not found in token' }, { status: 401, headers: corsHeaders() });
    }

    // ── All companies in the tenant (Company Master) ──
    const tenantCompanies = await db.company.findMany({
      where: { companyGroup: { tenantId }, status: 'active' },
      select: { id: true, name: true, code: true, status: true },
      orderBy: { name: 'asc' },
    });

    // Live employee counts per company (Company has no declared Employee
    // back-relation in the schema, so we groupBy on the raw column).
    const empCounts = await db.employee
      .groupBy({ by: ['companyId'], _count: { _all: true } })
      .catch(() => [] as { companyId: string | null; _count: { _all: number } }[]);
    const countByCompany = new Map<string, number>(
      empCounts.filter((e) => !!e.companyId).map((e) => [e.companyId as string, e._count._all])
    );

    // ── Resolve the logged-in user's own company (via their Employee record) ──
    const user = await db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        employee: {
          select: {
            id: true,
            companyId: true,
            companyMappings: {
              select: {
                companyId: true,
                isPrimary: true,
                status: true,
                company: { select: { id: true, name: true, code: true, status: true } },
              },
            },
          },
        },
      },
    });

    const shape = (id: string, isPrimary: boolean) => {
      const c = tenantCompanies.find((t) => t.id === id);
      if (!c) return null; // mapping points at a company from another tenant / inactive — skip
      return {
        id: c.id,
        name: c.name,
        code: c.code,
        status: c.status,
        employeeCount: countByCompany.get(c.id) || 0,
        isPrimary,
      };
    };

    const byId = new Map<string, { id: string; name: string; code: string | null; status: string; employeeCount: number; isPrimary: boolean }>();

    if (user?.employee) {
      // The employee's primary company comes first
      if (user.employee.companyId) {
        const c = shape(user.employee.companyId, true);
        if (c) byId.set(c.id, c);
      }
      // ...then every company the employee is mapped to (multi-company user)
      for (const m of user.employee.companyMappings || []) {
        if (m.status && m.status !== 'active') continue;
        const c = shape(m.companyId, m.isPrimary || m.companyId === user.employee.companyId);
        if (c && !byId.has(c.id)) byId.set(c.id, c);
      }
      // A primary company that is missing from Company Master should not be
      // silently kept — only mappings resolvable in the tenant's master list
      // survive the `shape()` filter above.
    }

    let source: 'employee' | 'tenant' = 'employee';
    let companies = Array.from(byId.values());

    // No employee record (or none of the mapped companies are in this tenant's
    // master list) → fall back to ALL active companies of the tenant.
    if (companies.length === 0) {
      source = 'tenant';
      companies = tenantCompanies.map((c) => ({
        id: c.id,
        name: c.name,
        code: c.code,
        status: c.status,
        employeeCount: countByCompany.get(c.id) || 0,
        isPrimary: false,
      }));
    }

    // Default = the primary (own) company, else the first tenant company
    const defaultCompanyId = companies.find((c) => c.isPrimary)?.id || companies[0]?.id || null;

    return NextResponse.json(
      {
        companies,
        defaultCompanyId,
        source,
        userCompany: user?.employee?.companyId || null,
        multiCompany: companies.length > 1,
      },
      { headers: corsHeaders() }
    );
  } catch (error: unknown) {
    console.error('[Import Companies] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
