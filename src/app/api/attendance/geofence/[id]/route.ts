/**
 * Geofence update/delete (admin) — Geo Fencing configuration screen.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { safeAuditLog } from '@/lib/audit-safe';

export { OPTIONS };

/* Validates a GeoJSON polygon Feature drawn on the map (same rules as POST):
 * closed outer ring, ≥4 [lng,lat] positions, coordinates in range. */
function validPolygon(body: Record<string, unknown>): { polygon: unknown } | { error: string } {
  const raw = body.polygon as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') return { error: 'Invalid polygon payload' };
  const geo = (raw.type === 'Feature' ? raw.geometry : raw) as Record<string, unknown> | undefined;
  if (!geo || geo.type !== 'Polygon' || !Array.isArray(geo.coordinates) || (geo.coordinates as unknown[]).length < 1) {
    return { error: 'Invalid polygon — must be GeoJSON {type:"Polygon", coordinates:[[[lng,lat],…]]}' };
  }
  const outer = (geo.coordinates as [number, number][][])[0];
  if (!Array.isArray(outer) || outer.length < 4) return { error: 'Polygon needs at least 4 boundary points (a closed triangle)' };
  for (const pt of outer) {
    if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(Number(pt[0])) || !Number.isFinite(Number(pt[1]))
      || Number(pt[0]) < -180 || Number(pt[0]) > 180 || Number(pt[1]) < -90 || Number(pt[1]) > 90) {
      return { error: 'Polygon coordinates must be [lng, lat] pairs within range' };
    }
  }
  const first = outer[0], last = outer[outer.length - 1];
  if (Number(first[0]) !== Number(last[0]) || Number(first[1]) !== Number(last[1])) {
    return { error: 'Polygon ring is not closed (first point must equal last)' };
  }
  return { polygon: { type: 'Feature', geometry: { type: 'Polygon', coordinates: geo.coordinates }, properties: { name: String(body.name || '') } } };
}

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
    /* Map-drawn area fence: replace the stored shape with the new GeoJSON. */
    if (body.polygon !== undefined) {
      if (body.polygon === null) {
        data.polygon = { type: 'Circle', center: [Number(body.centerLat ?? data.centerLat ?? 0), Number(body.centerLng ?? data.centerLng ?? 0)], radius: Number(body.radiusMeters ?? data.radiusMeters ?? 200) } as never;
      } else {
        const check = validPolygon(body);
        if ('error' in check) return fail(check.error, 422);
        data.polygon = check.polygon as never;
      }
    }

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
