/**
 * Geofence API — REQ-ATT-04 + Geo Fencing configuration screen.
 *  GET  — list geofences (admin config screen; employees may read for the
 *         "am I inside the fence?" helper on the punch screens)
 *  POST — create a new geofence (admin only)
 *
 * Geo Fencing is the dynamic fence source for WEB + SELFIE punches: an admin
 * sets the office fence (name, center point, radius, active) here and the
 * punch endpoint validates every web/selfie punch against it — no fence
 * configured means no punch is recorded.
 */
import { requireUser, isAdminRole, parseBody, getQuery, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { safeAuditLog } from '@/lib/audit-safe';

export { OPTIONS };

function cleanFenceData(body: Record<string, unknown>) {
  const name = String(body.name || '').trim();
  if (!name) return { error: 'Name is required' as const };
  const centerLat = Number(body.centerLat);
  const centerLng = Number(body.centerLng);
  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLng)) return { error: 'A valid center point (lat, lng) is required' as const };
  if (centerLat === 0 && centerLng === 0) return { error: 'Center point cannot be 0, 0 (null island) — pick the office location on the map' as const };
  if (centerLat < -90 || centerLat > 90 || centerLng < -180 || centerLng > 180) return { error: 'Center point is out of range' as const };
  const radiusMeters = Number(body.radiusMeters);
  if (!Number.isFinite(radiusMeters) || radiusMeters < 20 || radiusMeters > 50000) return { error: 'Radius must be between 20 m and 50 km' as const };

  /* Polygon fences drawn on the map arrive as a GeoJSON Feature
   * {type:'Feature', geometry:{type:'Polygon', coordinates:[[[lng,lat],…]…]}}.
   * Validated strictly: closed ring, ≥4 positions, real [lng,lat] pairs —
   * stored as standard GeoJSON so it exports cleanly to any database/GIS. */
  let polygon: unknown = null;
  const raw = body.polygon as Record<string, unknown> | undefined;
  if (raw && typeof raw === 'object') {
    const geo = (raw.type === 'Feature' ? raw.geometry : raw) as Record<string, unknown> | undefined;
    if (!geo || geo.type !== 'Polygon' || !Array.isArray(geo.coordinates) || geo.coordinates.length < 1) {
      return { error: 'Invalid polygon — must be GeoJSON {type:"Polygon", coordinates:[[[lng,lat],…]]}' as const };
    }
    const rings = geo.coordinates as [number, number][][];
    const outer = rings[0];
    if (!Array.isArray(outer) || outer.length < 4) {
      return { error: 'Polygon needs at least 4 boundary points (a closed triangle)' as const };
    }
    for (const pt of outer) {
      if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(Number(pt[0])) || !Number.isFinite(Number(pt[1]))
        || Number(pt[0]) < -180 || Number(pt[0]) > 180 || Number(pt[1]) < -90 || Number(pt[1]) > 90) {
        return { error: 'Polygon coordinates must be [lng, lat] pairs within range' as const };
      }
    }
    const first = outer[0], last = outer[outer.length - 1];
    if (Number(first[0]) !== Number(last[0]) || Number(first[1]) !== Number(last[1])) {
      return { error: 'Polygon ring is not closed (first point must equal last)' as const };
    }
    polygon = { type: 'Feature', geometry: { type: 'Polygon', coordinates: rings }, properties: { name } };
  }
  if (!polygon) {
    /* Circle fence marker (kept for backward compat with the old writer). */
    polygon = { type: 'Circle', center: [centerLat, centerLng], radius: radiusMeters };
  }
  return {
    data: {
      name,
      branchId: (body.branchId as string) || null,
      polygon: polygon as never,
      centerLat,
      centerLng,
      radiusMeters,
      isActive: body.isActive !== false,
    },
  };
}

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  try {
    const q = getQuery(request);
    const where: Record<string, unknown> = {};
    if (q.branchId) where.branchId = q.branchId;
    if (q.active === 'true') where.isActive = true;

    const items = await db.geofence.findMany({
      where,
      include: { branch: { select: { id: true, name: true, city: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }).catch(() => []);
    // Hide degenerate 0,0 seed rows from the config UI (they can never
    // validate a real punch) so admins are not confused by phantom fences.
    const usable = (items as Array<Record<string, unknown>>).filter(
      f => Number(f.centerLat) !== 0 || Number(f.centerLng) !== 0,
    );
    return ok({ geofences: usable, total: usable.length });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to load', 500);
  }
}

export async function POST(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Admin only — Geo Fencing is configured by the tenant admin', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const check = cleanFenceData(body);
    if ('error' in check) return fail(check.error, 422);

    const record = await db.geofence.create({ data: check.data });
    await safeAuditLog(db, {
      userId: user.userId || user.id,
      action: 'GEOFENCE_CREATED',
      module: 'attendance',
      details: `Geo fence "${check.data.name}" created @ ${check.data.centerLat.toFixed(4)}, ${check.data.centerLng.toFixed(4)} r=${check.data.radiusMeters}m`,
    }).catch(() => null);
    return ok({ geofence: record }, 201);
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to create', 500);
  }
}
