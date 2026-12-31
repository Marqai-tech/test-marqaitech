import { NextResponse, after } from 'next/server';
import { getPlatformDb, getDbForTenant, getDbForTenantById } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders, authTokenCookieHeader } from '@/lib/auth';
import { recordLoginEvent, loginRequestMeta } from '@/lib/login-activity';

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

export async function POST(request: Request) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) {
      return NextResponse.json(
        { error: 'No token provided' },
        { status: 401, headers: corsHeaders() }
      );
    }

    const decoded = await verifyToken(token);
    if (!decoded) {
      return NextResponse.json(
        { error: 'Invalid or expired token' },
        { status: 401, headers: corsHeaders() }
      );
    }

    const userId = decoded.userId as string;
    const tenantId = decoded.tenantId as string | undefined;
    const tenantSlug = request.headers.get('x-tenant-slug') || '';

    // ─── Two-phase user lookup for logout ───
    // Same pattern as login/me: find the user in the correct DB
    // so we can update lastLogout and create loginActivity in the right place.
    const platformDb = getPlatformDb();
    let db = platformDb;
    const userSelect = { id: true, email: true, name: true } as const;
    let dbUser: { id: string; email: string | null; name: string | null } | null = null;

    // Try platform DB first
    const platformUser = await platformDb.user.findUnique({
      where: { id: userId },
      select: userSelect,
    });
    dbUser = platformUser;

    if (!platformUser) {
      // Try tenant DB
      try {
        let tenantDb: any = null;
        if (tenantSlug) {
          tenantDb = await getDbForTenant(tenantSlug);
        } else if (tenantId) {
          tenantDb = await getDbForTenantById(tenantId);
        }
        if (tenantDb) {
          const tenantUser = await tenantDb.user.findUnique({
            where: { id: userId },
            select: userSelect,
          });
          if (tenantUser) {
            db = tenantDb;
            dbUser = tenantUser;
          }
        }
      } catch (e) {
        console.error('[Logout] Tenant DB lookup failed (non-fatal):', e);
      }
    }

    try {
      await db.user.update({
        where: { id: userId },
        data: { lastLogout: new Date() },
      });
    } catch (e) {
      console.error('[Logout] Failed to update lastLogout (non-fatal):', e);
    }

    // HRMS QA — Login Activity report: the sign-out is one more history row,
    // written to the DB the report reads (tenant DB; platform DB for super
    // admins) — same resolution as the sign-in in /api/auth/login. Best-effort,
    // after the response: a failed write must never break the logout.
    const historyDb = db !== platformDb || decoded.role === 'super_admin' || !tenantId
      ? db
      : await getDbForTenantById(tenantId).catch(() => db);
    const historyUser = dbUser;
    const meta = loginRequestMeta(request);
    after(async () => {
      try {
        const employeeId = typeof decoded.employeeId === 'string' && decoded.employeeId
          ? decoded.employeeId
          : (await db.employee.findFirst({ where: { userId }, select: { id: true } }).catch(() => null))?.id ?? null;
        await recordLoginEvent(historyDb, {
          userId,
          employeeId,
          email: historyUser?.email ?? null,
          userName: historyUser?.name ?? null,
          method: 'logout',
          outcome: 'success',
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
      } catch (e) {
        console.error('[Logout] Failed to record login history (non-fatal):', e);
      }
    });

    return NextResponse.json(
      { message: 'Logged out successfully' },
      { headers: { ...corsHeaders(), 'Set-Cookie': authTokenCookieHeader(null, 0) } }
    );
  } catch (error) {
    console.error('Logout error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}
