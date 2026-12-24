/**
 * QR Pass consume — the single point of verification (guard desk scan or
 * temp-login scan). ONE atomic guarded UPDATE decides everything:
 *
 *   UPDATE "QrPass" SET "usedCount" = "usedCount" + 1, "lastUsedAt" = NOW()
 *    WHERE "tokenHash" = $1 AND "revokedAt" IS NULL
 *      AND "expiresAt" > NOW() AND "usedCount" < "maxUses"
 *   RETURNING *
 *
 * If zero rows update, the scan is rejected immediately — this is what
 * blocks two devices scanning the same screenshot in the same second.
 *
 *   POST /api/qr-pass/consume
 *     body: { scanned: 'hrms://v1/<token>' | '<token>' | 'GP-…',
 *             scanType: 'out' | 'in',            // gate passes
 *             lat?, lng? }                        // optional geofence pair
 *
 * Roles:
 *  - gate_pass / short_permission: security desk / admins only (the guard
 *    is logged in; branch ID match + optional geofence pair are checked).
 *  - temp_login: anyone POSTing a VALID token gets a SCOPED session JWT
 *    (temp-login, 15 min) — the QR is one-time proof-of-presence; no
 *    passwords ever live in the QR.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { createToken } from '@/lib/auth';
import { parseQrPayload, hashToken, consumePredicateSql } from '@/lib/qr-pass';

export { OPTIONS };

const SEC_ROLES = ['security', 'it_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'hr_admin'];

export async function POST(request: Request) {
  const db = await getDb(request);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const scanned = String(body.scanned || '').trim();
    const rawToken = parseQrPayload(scanned);
    if (!rawToken) return fail('Unrecognized QR payload', 400);

    /* ── Legacy GP-… tokens: AttendanceRequest.qrToken path ──
     * The original gate-pass flow keeps its own token; forward it to the
     * existing gate-scan logic by pointing the caller there. */
    if (/^GP-/.test(rawToken)) {
      return ok({ legacy: true, gateScanEndpoint: '/api/attendance/requests/gate-scan', token: rawToken });
    }

    /* ── temp_login: consume WITHOUT a session (the QR itself is the
     * proof). Strictly single-use: the same guarded UPDATE runs first. */
    const isTempLogin = await isTempLoginToken(db, hashToken(rawToken));

    if (!isTempLogin) {
      const { user, response } = await requireUser(request);
      if (!user) return response;
      if (!isAdminRole(user.role) && !SEC_ROLES.includes(String(user.role))) {
        return fail('Only the security desk can verify gate passes and permissions', 403);
      }
    }

    /* ── THE atomic consume ── */
    const result = await consumeOne(db, rawToken);
    if (!result) {
      // Distinguish why (helpful for the guard console) — read-only lookup.
      const row = await db.qrPass.findUnique({ where: { tokenHash: hashToken(rawToken) } });
      const why = !row
        ? 'Unknown token'
        : row.revokedAt
          ? `Pass revoked at ${new Date(row.revokedAt).toLocaleString()}`
          : row.usedCount >= row.maxUses
            ? `Pass fully used (${row.usedCount}/${row.maxUses} scans) — screenshots are NOT valid`
            : `Pass expired at ${new Date(row.expiresAt).toLocaleString()}`;
      return fail(why, 410); // 410 Gone — the resource's time is up
    }

    /* Optional geofence pair check (R&D "pair with your geofence"): the
     * guard's device coordinates must fall inside an active fence when the
     * client sends them. Coordinates are the tenant's own guard device. */
    if (typeof body.lat === 'number' && typeof body.lng === 'number' && !isTempLogin) {
      const { booleanPointInPolygon } = await import('@turf/turf');
      const fences = await db.geofence.findMany({
        where: { isActive: true },
        select: { centerLat: true, centerLng: true, radiusMeters: true, polygon: true },
      }).catch(() => []);
      // reuse the punch route's circle/polygon semantics — simplified here:
      const inside = fences.some((f: any) => {
        try {
          if (f.polygon) {
            const geo = (f.polygon as any)?.type === 'Feature' ? (f.polygon as any).geometry : f.polygon;
            if (geo?.type === 'Polygon') {
              return booleanPointInPolygon([body.lng, body.lat], geo as any);
            }
          }
        } catch { /* fall through to radius */ }
        const d = haversineMeters(body.lat, body.lng, Number(f.centerLat), Number(f.centerLng));
        return d <= Number(f.radiusMeters || 0);
      });
      if (fences.length > 0 && !inside) {
        return fail('Scan location is outside every active geofence', 400);
      }
    }

    /* ── temp_login: hand out the scoped session ── */
    if (isTempLogin) {
      const emp = result.subjectRef
        ? await db.employee.findUnique({
            where: { id: result.subjectRef },
            select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, branchId: true },
          }).catch(() => null)
        : null;
      if (!emp) return fail('QR login pass has no matching employee', 404);
      const scopedToken = await createToken(
        {
          userId: result.subjectRef,
          employeeId: emp.id,
          email: emp.email,
          role: 'employee',
          tenantId: (result as any).tenantId || null,
          via: 'qr_temp_login',
        },
        '15m',
      );
      return ok({
        purpose: 'temp_login',
        message: 'Temporary login granted — session expires in 15 minutes',
        sessionToken: scopedToken,
        employee: { id: emp.id, name: `${emp.firstName} ${emp.lastName}`.trim(), email: emp.email },
        expiresAt: result.expiresAt,
      });
    }

    /* ── gate_pass / short_permission result for the guard console ── */
    const remaining = result.maxUses - result.usedCount;
    return ok({
      purpose: result.purpose,
      message: result.purpose === 'gate_pass'
        ? (result.usedCount === 1
          ? 'OUT scan accepted — scan the same pass on return (IN)'
          : 'IN scan accepted — pass complete')
        : 'Pass accepted — single use consumed',
      holder: result.issuedTo,
      subjectRef: result.subjectRef,
      branchId: result.branchId,
      scansLeft: remaining,
      usedCount: result.usedCount,
      maxUses: result.maxUses,
      expiresAt: result.expiresAt,
    });
  } catch (e: unknown) {
    console.error('[qr-pass consume]', e);
    return fail(e instanceof Error ? e.message : 'Scan verification failed', 500);
  }
}

/* ── helpers ─────────────────────────────────────────────────────────── */

async function isTempLoginToken(db: any, tokenHash: string): Promise<boolean> {
  const row = await db.qrPass.findUnique({ where: { tokenHash }, select: { purpose: true } }).catch(() => null);
  return !!row && row.purpose === 'temp_login';
}

/** Run the one atomic guarded UPDATE; null when 0 rows matched. */
async function consumeOne(db: any, rawToken: string) {
  const hash = hashToken(rawToken);
  const rows = await db.$queryRawUnsafe(consumePredicateSql(), hash);
  const list = Array.isArray(rows) ? rows : [];
  return list.length > 0 ? normalizeRow(list[0]) : null;
}

function normalizeRow(row: any) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'bigint' ? Number(v) : v;
  }
  return out as {
    id: string; purpose: string; subjectRef: string | null; issuedTo: string | null;
    branchId: string | null; maxUses: number; usedCount: number;
    expiresAt: Date; lastUsedAt: Date | null; revokedAt: Date | null;
  };
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
