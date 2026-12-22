/**
 * GENSPARK ONBOARDING — sync-data endpoint.
 *
 * Feeds the Genspark Onboarding module's Templates screen with LIVE master
 * data owned by other modules (single source of truth — no re-entry):
 *
 *   • departments      ← Employee module (Department master)
 *   • leavePolicies    ← Leave module → Leave Setup tab → Create Policy
 *                        (/api/policies?category=leave — Policy model)
 *   • attendancePolicies ← Attendance module → Policy Rules tab → Add Policy
 *                        (AttendancePolicyVersion model)
 *
 * Conventions mirror src/lib/genspark-onboarding-api.ts (Bearer token,
 * getDb(request) tenant routing, company scope). For scope-'all' roles
 * (hr_admin & friends) the ?companyId= query wins; when absent we fall
 * back to the caller's own Employee row so an admin without a company
 * switcher selection still gets their company's data instead of a
 * cross-company dump.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const db = await getDb(req);
    const token = getTokenFromHeaders(req);
    if (!token) return goErr('No token provided', 401);
    const decoded = (await verifyToken(token).catch(() => null)) as
      | { userId?: string; role?: string; tenantId?: string }
      | null;
    if (!decoded?.userId) return goErr('Invalid or expired token', 401);

    const { searchParams } = new URL(req.url);

    // ── Company scope ────────────────────────────────────────────────
    // 1. explicit ?companyId= (company switcher / effectiveCompanyId)
    // 2. caller's own Employee row (admin without a selection)
    // 3. null → unscoped (last-resort only)
    let companyId: string | null = searchParams.get('companyId') || null;
    if (!companyId) {
      const own = await db.employee
        .findFirst({
          where: { userId: decoded.userId, status: 'active' },
          select: { companyId: true },
        })
        .catch(() => null);
      companyId = own?.companyId ?? null;
    }
    const companyFilter = companyId ? { companyId } : {};

    // ── Parallel fetch of the three sync sources ─────────────────────
    const [departments, leavePolicies, attendancePolicies] = await Promise.all([
      db.department
        .findMany({
          where: { status: 'active', ...companyFilter },
          orderBy: { name: 'asc' },
          select: { id: true, name: true },
          take: 200,
        })
        .catch(() => []),
      db.policy
        .findMany({
          where: { category: 'leave', ...companyFilter },
          orderBy: [{ status: 'asc' }, { title: 'asc' }],
          select: {
            id: true,
            title: true,
            category: true,
            version: true,
            status: true,
            description: true,
            effectiveDate: true,
          },
          take: 100,
        })
        .catch(() => []),
      db.attendancePolicyVersion
        .findMany({
          where: { status: 'active', ...companyFilter },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            name: true,
            policyCode: true,
            version: true,
            policyStatus: true,
            versionStatus: true,
            description: true,
            effectiveFrom: true,
          },
          take: 100,
        })
        .catch(() => []),
    ]);

    // Departments: dedupe by name (same rule as /api/departments).
    const seen = new Set<string>();
    const deptNames = departments
      .filter((d) => {
        const key = (d.name || '').toLowerCase().trim();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((d) => d.name);

    return NextResponse.json(
      {
        departments: deptNames,
        leavePolicies: leavePolicies.map((p) => ({
          id: p.id,
          title: p.title,
          version: p.version,
          status: p.status,
          description: p.description,
          effectiveDate: p.effectiveDate ? p.effectiveDate.toISOString().slice(0, 10) : null,
        })),
        attendancePolicies: attendancePolicies.map((p) => ({
          id: p.id,
          name: p.name,
          policyCode: p.policyCode,
          version: p.version,
          policyStatus: p.policyStatus,
          versionStatus: p.versionStatus,
          description: p.description,
          effectiveFrom: p.effectiveFrom ? p.effectiveFrom.toISOString().slice(0, 10) : null,
        })),
        companyId,
        syncedAt: new Date().toISOString(),
      },
      { headers: GO_CORS },
    );
  } catch (error) {
    console.error('[genspark-onboarding/sync-data] GET error:', error);
    return goErr('Failed to load sync data', 500);
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: GO_CORS });
}
