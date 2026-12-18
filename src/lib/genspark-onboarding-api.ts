/**
 * GENSPARK ONBOARDING module — API auth + company scope helpers.
 * Same conventions as the rest of the platform: Bearer token from the
 * session, tenant DB via getDb(request), company scope from token/admin
 * query — mirroring src/lib/new-onboarding-api.ts.
 */
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { getDataScope } from '@/lib/roleAccess';
import type { PrismaClient } from '@/generated/prisma/client';

export interface GOScope {
  db: PrismaClient;
  userId: string;
  role: string;
  companyId: string | null;
}

export async function resolveGOScope(
  request: Request,
): Promise<GOScope | { error: true; status: number; message: string }> {
  const db = await getDb(request);
  const token = getTokenFromHeaders(request);
  if (!token) return { error: true, status: 401, message: 'No token provided' };
  const decoded = (await verifyToken(token).catch(() => null)) as
    | { userId?: string; role?: string; tenantId?: string }
    | null;
  if (!decoded?.userId) return { error: true, status: 401, message: 'Invalid or expired token' };

  const role = (decoded.role || 'employee') as string;
  const { searchParams } = new URL(request.url);
  const dataScope = getDataScope(role);

  let companyId: string | null = null;
  if (dataScope === 'all') {
    companyId = searchParams.get('companyId') || null;
  } else {
    const emp = await db.employee.findFirst({
      where: { userId: decoded.userId, status: 'active' },
      select: { companyId: true },
    });
    companyId = emp?.companyId ?? null;
  }

  return { db, userId: decoded.userId, role, companyId };
}

export const GO_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export function goErr(message: string, status = 400) {
  return Response.json({ error: message }, { status, headers: GO_CORS });
}
