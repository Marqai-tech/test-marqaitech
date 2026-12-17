/**
 * Geofence update/delete (admin) — Geo Fencing configuration screen.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { safeAuditLog } from '@/lib/audit-safe';

export { OPTIONS };

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Admin only — Geo Fencing is configured by the tenant admin', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  const { id } = await params;

  try {
    const data: Record<string, unknown> = {};
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return fail('Name cannot be empty', 422);
      data.name = name;
    }
    if (body.centerLat !== undefined) data.centerLat = Number(body.centerLat);
    if (body.centerLng !== undefined) data.centerLng = Number(body.centerLng);
    if (Number(data.centerLat) === 0 && Number(data.centerLng) === 0) {
      return fail('Center point cannot be 0, 0 — pick the office location on the map', 422);
    }
    if (body.radiusMeters !== undefined) {
      const r = Number(body.radiusMeters);
      if (!Number.isFinite(r) || r < 20 || r > 50000) return fail('Radius must be between 20 m and 50 km', 422);
      data.radiusMeters = r;
    }
    if (body.isActive !== undefined) data.isActive = Boolean(body.isActive);

    const updated = await db.geofence.update({ where: { id }, data });
    await safeAuditLog(db, {
      userId: user.userId || user.id,
      action: 'GEOFENCE_UPDATED',
      module: 'attendance',
      details: `Geo fence "${updated.name}" updated (r=${updated.radiusMeters}m, active=${updated.isActive})`,
    }).catch(() => null);
    return ok({ geofence: updated });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to update', 500);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Admin only — Geo Fencing is configured by the tenant admin', 403);
  const { id } = await params;
  try {
    const existing = await db.geofence.findUnique({ where: { id } });
    await db.geofence.delete({ where: { id } });
    await safeAuditLog(db, {
      userId: user.userId || user.id,
      action: 'GEOFENCE_DELETED',
      module: 'attendance',
      details: `Geo fence "${existing?.name || id}" deleted`,
    }).catch(() => null);
    return ok({ deleted: true });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to delete', 500);
  }
}
