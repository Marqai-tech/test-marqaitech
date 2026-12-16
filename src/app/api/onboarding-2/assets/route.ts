/**
 * /api/onboarding-2/assets — Assets & IT provisioning (screen 2).
 *
 * Role matrix (enforced HERE, server-side):
 *   - IT Admin (it_admin): creates assignments and sees/works ONLY items
 *     assigned by them (own queue). GET results and PATCH targets are
 *     filtered by assignedByUserId === current userId.
 *   - HR read-only (hr_admin / company_hr_admin / hrhead): full visibility
 *     of every employee's assignments, but 403 on any write.
 *   - HR Admin tier (super_admin / tenant_admin / ceo / admin): may assign
 *     and view every employee's assignments.
 *
 * GET    ?employeeId=… → that employee's items (+ viewer scoping for IT Admin)
 * GET                  → all visible items + stats + employee directory
 * GET    ?mine=1       → EMPLOYEE self-service: the caller's own Onboarding 2
 *                        items only (server-scoped by User→Employee.userId;
 *                        HR/IT params ignored). Powers the "My Onboarding"
 *                        acknowledgement view.
 * POST   { employeeId, itemType, name, identifier?, assetId?, dueDate?, notes? }
 * PATCH  { id, action: 'status'|'handover'|'acknowledge'|'delete', … }
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  ensureOnboarding2Schema,
  canViewOnb2Hr,
  canAssignOnb2Assets,
  isOnb2HrAdmin,
  onboarding2EmployeeWhere,
  ONB2_EMPLOYEE_SELECT,
  type Onb2EmployeeRow,
} from '@/lib/onboarding2';
import type PrismaClient from '@/generated/prisma/client';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

type Decoded = { userId?: string; role?: string; tenantId?: string; email?: string };

function searchParamsHint(request: NextRequest): boolean {
  try { return new URL(request.url).searchParams.get('mine') === '1'; } catch { return false; }
}

async function actorName(db: PrismaClient, userId: string): Promise<string> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { name: true } }).catch(() => null);
  return user?.name || 'Unknown';
}

/** For it_admin, restrict Prisma filters to their own assignments. */
function scopeForRole(role: string, userId: string) {
  const isIt = role === 'it_admin';
  return isIt ? { assignedByUserId: userId } : {};
}

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    const userId = String(decoded.userId);

    // ── Employee self-service: own items only ──
    if (searchParamsHint(request)) {
      await ensureOnboarding2Schema(db);
      const own = await db.employee.findFirst({ where: { userId }, select: { id: true, firstName: true, lastName: true, employeeId: true, userId: true } });
      if (!own) return NextResponse.json({ error: 'No employee record is linked to your account' }, { status: 404, headers: CORS });
      const items = await db.onboarding2AssetAssignment.findMany({
        where: { employeeId: own.id },
        orderBy: { createdAt: 'asc' },
        include: { asset: { select: { name: true, assetTag: true, category: true, brand: true, model: true } } },
      });
      return NextResponse.json({ items, employee: { id: own.id, employeeId: own.employeeId, name: `${own.firstName} ${own.lastName}`.trim() }, viewer: { role, selfService: true } }, { headers: CORS });
    }

    if (!canViewOnb2Hr(role) && role !== 'it_admin') {
      return NextResponse.json({ error: 'Forbidden — HR/Admin/IT access only' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId');
    const scope = scopeForRole(role, userId);

    if (employeeId) {
      const [items, employee] = await Promise.all([
        db.onboarding2AssetAssignment.findMany({
          where: { employeeId, ...scope },
          orderBy: { createdAt: 'asc' },
        }),
        db.employee.findUnique({
          where: { id: employeeId },
          select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, dateOfJoining: true, designation: { select: { title: true } }, department: { select: { name: true } } },
        }),
      ]);
      // Available inventory devices (HR Admin tier + IT Admin can pick them).
      const availableAssets = canAssignOnb2Assets(role)
        ? await db.asset.findMany({ where: { status: 'available' }, orderBy: { name: 'asc' }, take: 100, select: { id: true, name: true, assetTag: true, category: true, brand: true, model: true } })
        : [];
      return NextResponse.json({
        items,
        employee,
        availableAssets,
        viewer: { role, canAssign: canAssignOnb2Assets(role) && (role === 'it_admin' ? true : true) },
      }, { headers: CORS });
    }

    const canAssign = canAssignOnb2Assets(role);
    const [employees, items, availableAssets] = await Promise.all([
      db.employee.findMany({ where: onboarding2EmployeeWhere(), select: ONB2_EMPLOYEE_SELECT, orderBy: { dateOfJoining: 'asc' }, take: 300 }) as unknown as Promise<Onb2EmployeeRow[]>,
      db.onboarding2AssetAssignment.findMany({
        where: scope,
        orderBy: { createdAt: 'desc' },
        include: { asset: { select: { name: true, assetTag: true, category: true, brand: true, model: true } } },
      }),
      canAssign
        ? db.asset.findMany({ where: { status: 'available' }, orderBy: { name: 'asc' }, take: 100, select: { id: true, name: true, assetTag: true, category: true, brand: true, model: true } })
        : Promise.resolve([] as { id: string; name: string; assetTag: string; category: string; brand: string | null; model: string | null }[]),
    ]);
    const nameById = new Map(employees.map((e) => [e.id, e]));
    type AssetItemRow = {
      id: string; employeeId: string; itemType: string; name: string; identifier: string | null;
      status: string; handoverStatus: string; assignedByName: string | null;
      asset: { name: string; assetTag: string; category: string; brand: string | null; model: string | null } | null;
    };
    const itemsWithMeta = (items as unknown as AssetItemRow[]).map((item) => {
      const emp = nameById.get(item.employeeId);
      return {
        ...item,
        employeeName: emp ? `${emp.firstName} ${emp.lastName}`.trim() : null,
        employeeCode: emp?.employeeId || null,
      };
    });
    const stats = {
      employees: employees.length,
      assigned: itemsWithMeta.filter((i) => i.status !== 'completed').length,
      inProgress: itemsWithMeta.filter((i) => i.status === 'in_progress').length,
      completed: itemsWithMeta.filter((i) => i.status === 'completed').length,
    };
    return NextResponse.json({
      items: itemsWithMeta,
      employees: employees.map((e) => ({ id: e.id, code: e.employeeId, name: `${e.firstName} ${e.lastName}`.trim(), jobTitle: e.designation?.title || null, department: e.department?.name || null, onboarding: Boolean(e.preboardingCandidateId) })),
      stats,
      availableAssets,
      viewer: { role, canAssign, ownQueueOnly: role === 'it_admin' },
    }, { headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/assets] GET failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}

export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    if (!canAssignOnb2Assets(role)) {
      return NextResponse.json({ error: 'Forbidden — only IT Admin or HR Admin can assign assets' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const body = await request.json().catch(() => ({}));
    const employeeId = String(body.employeeId || '');
    const itemType = ['device', 'account', 'access', 'other'].includes(String(body.itemType)) ? String(body.itemType) : 'other';
    const name = String(body.name || '').trim();
    if (!employeeId || !name) {
      return NextResponse.json({ error: 'employeeId and name are required' }, { status: 400, headers: CORS });
    }

    const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, userId: true, firstName: true, lastName: true, preboardingCandidateId: true, status: true } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: CORS });
    if (['terminated', 'resigned'].includes(String(employee.status || ''))) {
      return NextResponse.json({ error: 'Employee is terminated or resigned' }, { status: 409, headers: CORS });
    }
    if (!employee.userId) {
      return NextResponse.json({ error: 'Employee has no login account yet — create the account first (Employees → Credentials)' }, { status: 409, headers: CORS });
    }

    let assetId: string | null = null;
    if (body.assetId) {
      const asset = await db.asset.findUnique({ where: { id: String(body.assetId) } });
      if (!asset) return NextResponse.json({ error: 'Asset not found' }, { status: 404, headers: CORS });
      if (asset.status !== 'available') return NextResponse.json({ error: `Asset is not available (current status: ${asset.status})` }, { status: 409, headers: CORS });
      assetId = asset.id;
    }

    const assignedByName = await actorName(db, String(decoded.userId));
    const created = await db.onboarding2AssetAssignment.create({
      data: {
        tenantId: (decoded.tenantId as string) || null,
        employeeId,
        assetId,
        itemType,
        name,
        identifier: body.identifier ? String(body.identifier).trim() : null,
        dueDate: body.dueDate ? new Date(String(body.dueDate)) : null,
        notes: body.notes ? String(body.notes).trim() : null,
        status: 'pending',
        handoverStatus: 'pending',
        assignedByUserId: String(decoded.userId),
        assignedByName,
      },
    });
    if (assetId) await db.asset.update({ where: { id: assetId }, data: { status: 'assigned' } }).catch(() => 0);

    return NextResponse.json({ item: created, message: 'Asset assigned' }, { status: 201, headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/assets] POST failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}

export async function PATCH(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    const userId = String(decoded.userId);
    await ensureOnboarding2Schema(db);

    const body = await request.json().catch(() => ({}));
    const id = String(body.id || '');
    const action = String(body.action || '');
    if (!id || !action) return NextResponse.json({ error: 'id and action are required' }, { status: 400, headers: CORS });

    const item = await db.onboarding2AssetAssignment.findUnique({ where: { id } });
    if (!item) return NextResponse.json({ error: 'Assignment not found' }, { status: 404, headers: CORS });

    const isOwner = item.assignedByUserId === userId;
    const isHrAdmin = isOnb2HrAdmin(role);
    const isIt = role === 'it_admin';

    if (action === 'acknowledge') {
      // Employee self-acknowledgement OR owner/HR Admin records it.
      let allowed = isOwner || isHrAdmin;
      if (!allowed && !isIt) {
        const own = await db.employee.findFirst({ where: { userId }, select: { id: true } });
        allowed = Boolean(own && own.id === item.employeeId);
      }
      if (!allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: CORS });
      const updated = await db.onboarding2AssetAssignment.update({
        where: { id },
        data: {
          acknowledgedAt: new Date(),
          acknowledgedByName: await actorName(db, userId),
          acknowledgementNote: body.note ? String(body.note).trim() : (item.acknowledgementNote || null),
        },
      });
      return NextResponse.json({ item: updated, message: 'Acknowledgement recorded' }, { headers: CORS });
    }

    // All other actions: IT Admin works only their own queue; HR read-only 403.
    if (isIt && !isOwner) {
      return NextResponse.json({ error: 'Forbidden — IT Admin can only work assignments created by them' }, { status: 403, headers: CORS });
    }
    if (!isIt && !isHrAdmin) {
      return NextResponse.json({ error: 'Forbidden — HR has read-only access to asset assignments' }, { status: 403, headers: CORS });
    }

    if (action === 'status') {
      const status = String(body.status || '');
      if (!['pending', 'in_progress', 'completed'].includes(status)) {
        return NextResponse.json({ error: 'status must be pending, in_progress or completed' }, { status: 400, headers: CORS });
      }
      const updated = await db.onboarding2AssetAssignment.update({
        where: { id },
        data: {
          status,
          notes: body.notes !== undefined && String(body.notes).trim() !== '' ? String(body.notes).trim() : item.notes,
        },
      });
      if (status === 'completed' && item.handoverStatus !== 'handed_over') {
        await db.onboarding2AssetAssignment.update({ where: { id }, data: { handoverStatus: 'handed_over', handoverAt: new Date() } }).catch(() => 0);
      }
      return NextResponse.json({ item: updated, message: `Status updated to ${status.replaceAll('_', ' ')}` }, { headers: CORS });
    }

    if (action === 'handover') {
      const updated = await db.onboarding2AssetAssignment.update({
        where: { id },
        data: { handoverStatus: 'handed_over', handoverAt: new Date(), handoverNotes: body.notes ? String(body.notes).trim() : item.handoverNotes },
      });
      return NextResponse.json({ item: updated, message: 'Handover recorded' }, { headers: CORS });
    }

    if (action === 'delete') {
      if (!isOwner && !isHrAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: CORS });
      if (item.assetId) await db.asset.update({ where: { id: item.assetId }, data: { status: 'available' } }).catch(() => 0);
      await db.onboarding2AssetAssignment.delete({ where: { id } });
      return NextResponse.json({ message: 'Assignment removed' }, { headers: CORS });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400, headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/assets] PATCH failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
