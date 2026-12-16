/**
 * NEW ONBOARDING module — API auth + company scope helpers.
 *
 * Same conventions as the rest of the platform: Bearer token from the
 * session (per-tab storage), tenant DB via getDb(request), company scope
 * resolved from the token (admins may pass ?companyId= from the global
 * CompanySwitcher — the company picker that already sits fixed in the
 * header, which is why the module's own filter panel has no Company
 * dropdown).
 */
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { getDataScope } from '@/lib/roleAccess';
import type { PrismaClient } from '@/generated/prisma/client';

export interface NewOnboardingScope {
  db: PrismaClient;
  userId: string;
  role: string;
  /** null = all companies (admin with no company selected) */
  companyId: string | null;
}

export async function resolveNewOnboardingScope(
  request: Request,
): Promise<NewOnboardingScope | { error: true; status: number; message: string }> {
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

/**
 * Employee record ids visible under the company scope — used to scope the
 * NewOnboardingEmployee mirror rows (linked via employeeRecordId).
 */
export async function scopedEmployeeIds(db: PrismaClient, companyId: string | null): Promise<string[] | null> {
  if (!companyId) return null; // all companies
  const emps = await db.employee.findMany({ where: { companyId }, select: { id: true } });
  return emps.map(e => e.id);
}

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};
