/**
 * QR Pass consume — the single point of verification (QR SCANNER module,
 * guard desk scan or temp-login scan). ONE atomic guarded UPDATE decides
 * everything:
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
 *             scanType: 'out' | 'in',       // legacy hint; the role is
 *                                           // decided by usedCount, not by the guard
 *             selfieDataUrl?: string,       // REQUIRED when the pass carries
 *                                           // selfie verification (S1/S2)
 *             lat?, lng? }                   // optional geofence pair
 *
 * Selfie verification (runs BEFORE the atomic consume so a rejected selfie
 * never burns a scan):
 *   • short_permission with selfieRequired (S1) — the scanned selfie is
 *     compared against the REQUESTER's approved 270° enrollment. A
 *     colleague who received the shared QR fails here — the anti-pass-
 *     sharing loophole.
 *   • visitor_pass with selfieRequired (S2) — ENTRY scan captures the
 *     visitor's selfie as the reference; EXIT scan compares a fresh
 *     selfie against it (dHash). Mismatch → retry.
 *
 * Every attempt lands in QrPassScan (audit trail for the QR module).
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { createToken } from '@/lib/auth';
import { compareSelfieToEnrollment, validateSelfieDataUrl, MATCH_MAX_DISTANCE } from '@/lib/selfie-face-match';
import { parseQrPayload, hashToken, consumePredicateSql } from '@/lib/qr-pass';
import { scanRoleFor, validateSelfieDataUrlLight } from '@/lib/qr-pass-policy';

export { OPTIONS };

const SEC_ROLES = ['security', 'it_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'hr_admin'];

export async function POST(request: Request) {
  const db = await getDb(request);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const scanned = String(body.scanned || '').trim();
    const selfieDataUrl = typeof body.selfieDataUrl === 'string' ? body.selfieDataUrl : null;
    const rawToken = parseQrPayload(scanned);
    if (!rawToken) return fail('Unrecognized QR payload', 400);

    /* ── Legacy GP-… tokens: AttendanceRequest.qrToken path ── */
    if (/^GP-/.test(rawToken)) {
      return ok({ legacy: true, gateScanEndpoint: '/api/attendance/requests/gate-scan', token: rawToken });
    }

    const tokenHash = hashToken(rawToken);

    /* ── temp_login: consume WITHOUT a session (the QR itself is the
     * proof). Strictly single-use: the same guarded UPDATE runs first. */
    const isTempLogin = await isTempLoginToken(db, tokenHash);

    let guardUser: Record<string, any> | null = null;
    if (!isTempLogin) {
      const { user, response } = await requireUser(request);
      if (!user) return response;
      if (!isAdminRole(user.role) && !SEC_ROLES.includes(String(user.role))) {
        return fail('Only the security desk can verify gate passes and permissions', 403);
      }
      guardUser = user;
    }

    /* ── PRE-CONSUME: selfie verification (S1 + S2) ──
     * Runs before the atomic UPDATE: a failed selfie must NOT consume one
     * of the pass's scans. */
    const prePass = await db.qrPass.findUnique({ where: { tokenHash } }).catch(() => null);
    if (!prePass) return fail('Unknown token', 404);

    let selfieMatchDistance: number | null = null;
    let entrySelfieToStore: string | null = null;

    if (prePass.selfieRequired && !isTempLogin) {
      if (prePass.purpose === 'short_permission') {
        /* S1 — employee permission QR: compare vs the requester's
         * approved enrollment (colleagues fail → no burn). */
        if (!selfieDataUrl) {
          await logScan(db, prePass.id, 'single', guardUser, null, null, 'rejected_no_selfie', body);
          return fail('Selfie verification required for this pass — capture the holder\'s selfie in the QR Scanner', 422);
        }
        if (!validateSelfieDataUrlLight(selfieDataUrl)) {
          return fail('Selfie image must be a jpeg/png/webp data URL of at most 1 MB', 422);
        }
        const enrollment = await db.selfieEnrollment.findFirst({
          where: { employeeId: prePass.subjectRef || '', status: 'approved' },
          orderBy: { createdAt: 'desc' },
          select: { frontImage: true, leftImage: true, rightImage: true },
        }).catch(() => null);
        if (!enrollment) {
          await logScan(db, prePass.id, 'single', guardUser, selfieDataUrl, null, 'rejected_no_enrollment', body);
          return fail('The requester has no approved face training — they must complete the selfie setup before this pass works', 403);
        }
        const verdict = await compareSelfieToEnrollment(selfieDataUrl, enrollment);
        selfieMatchDistance = verdict.distance;
        if (!verdict.match) {
          await logScan(db, prePass.id, 'single', guardUser, selfieDataUrl, verdict.distance, 'rejected_selfie_mismatch', body);
          return fail(
            `Selfie verification failed — the captured selfie does not match the pass holder (distance ${verdict.distance.toFixed(2)}, threshold ${MATCH_MAX_DISTANCE}). Shared QRs do NOT work. The holder must scan it themselves. Retake in good light.`,
            422,
          );
        }
      } else if (prePass.purpose === 'visitor_pass') {
        /* S2 — visitor QR: ENTRY captures the reference selfie; EXIT
         * compares a fresh selfie against the entry one. */
        if (!selfieDataUrl) {
          await logScan(db, prePass.id, 'single', guardUser, null, null, 'rejected_no_selfie', body);
          return fail('Selfie proof required for this visitor pass — capture the visitor\'s selfie', 422);
        }
        if (!validateSelfieDataUrlLight(selfieDataUrl)) {
          return fail('Selfie image must be a jpeg/png/webp data URL of at most 1 MB', 422);
        }
        const isFirstScan = (prePass.usedCount || 0) === 0;
        if (isFirstScan) {
          // Entry: the captured selfie becomes the reference for the exit.
          const check = validateSelfieDataUrl(selfieDataUrl);
          if (!check.ok) {
            return fail(`Selfie invalid: ${check.error}`, 422);
          }
          entrySelfieToStore = selfieDataUrl;
        } else {
          // Exit: compare against the entry selfie.
          if (!prePass.entrySelfieUrl) {
            await logScan(db, prePass.id, 'exit', guardUser, selfieDataUrl, null, 'rejected_no_entry_selfie', body);
            return fail('No entry selfie on file for this visitor — the entry scan must capture the selfie', 409);
          }
          // compareSelfieToEnrollment compares against three views; the
          // visitor reference is ONE image → use it as all three views so
          // the distance is exactly entry-vs-exit.
          const verdict = await compareSelfieToEnrollment(selfieDataUrl, {
            frontImage: prePass.entrySelfieUrl,
            leftImage: prePass.entrySelfieUrl,
            rightImage: prePass.entrySelfieUrl,
          });
          selfieMatchDistance = verdict.distance;
          if (!verdict.match) {
            await logScan(db, prePass.id, 'exit', guardUser, selfieDataUrl, verdict.distance, 'rejected_selfie_mismatch', body);
            return fail(
              `Visitor selfie does not match the entry selfie (distance ${verdict.distance.toFixed(2)}, threshold ${MATCH_MAX_DISTANCE}). The visitor must be the same person who entered. Retry the scan.`,
              422,
            );
          }
        }
      }
    }

    /* ── THE atomic consume ── */
    const result = await consumeOne(db, rawToken);
    if (!result) {
      const row = await db.qrPass.findUnique({ where: { tokenHash } });
      const why = !row
        ? 'Unknown token'
        : row.revokedAt
          ? `Pass revoked at ${new Date(row.revokedAt).toLocaleString()}`
          : (row.usedCount ?? 0) >= row.maxUses
            ? `Pass fully used (${row.usedCount}/${row.maxUses} scans) — screenshots are NOT valid`
            : row.expiresAt
              ? `Pass expired at ${new Date(row.expiresAt).toLocaleString()}`
              : 'Pass expired';
      const code = !row
        ? 'rejected_unknown'
        : (row.usedCount ?? 0) >= row.maxUses
          ? 'rejected_fully_used'
          : row.revokedAt
            ? 'rejected_revoked'
            : 'rejected_expired';
      await logScan(db, prePass.id, 'single', guardUser, null, null, code, body);
      return fail(why, 410);
    }

    /* Optional geofence pair check (guard device inside an active fence). */
    if (typeof body.lat === 'number' && typeof body.lng === 'number' && !isTempLogin) {
      const { booleanPointInPolygon } = await import('@turf/turf');
      const fences = await db.geofence.findMany({
        where: { isActive: true },
        select: { centerLat: true, centerLng: true, radiusMeters: true, polygon: true },
      }).catch(() => []);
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

    /* ── gate / permission / visitor result for the QR SCANNER console ── */
    const scanRole = scanRoleFor(result.purpose, result.maxUses, result.usedCount);
    const remaining = result.maxUses - result.usedCount;

    // Visitor entry: persist the selfie reference now that the scan burned.
    if (entrySelfieToStore) {
      await db.qrPass.update({
        where: { id: result.id },
        data: { entrySelfieUrl: entrySelfieToStore, entrySelfieAt: new Date() },
      }).catch(() => null);
    }
    await logScan(db, result.id, scanRole, guardUser, selfieDataUrl, selfieMatchDistance, 'accepted', body);

    const holderLabel = result.purpose === 'visitor_pass'
      ? `Visitor ${result.issuedTo || ''}`.trim()
      : result.issuedTo || 'Holder';

    const messages: Record<string, string> = {
      entry: 'ENTRY accepted — visitor selfie captured as the exit reference',
      exit: result.purpose === 'visitor_pass'
        ? 'EXIT accepted — visitor selfie matches the entry selfie'
        : 'IN scan accepted — pass complete',
      out: 'OUT scan accepted — scan the same pass on return (IN)',
      in: 'IN scan accepted — pass complete',
      single: 'Pass accepted — single use consumed',
    };
    return ok({
      purpose: result.purpose,
      scanRole,
      message: messages[scanRole] || 'Pass accepted',
      holder: holderLabel,
      visitorName: (result as any).visitorName || null,
      selfieVerified: !!result.selfieRequired,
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
    visitorName?: string | null; branchId: string | null; maxUses: number; usedCount: number;
    selfieRequired?: boolean; expiresAt: Date | null; lastUsedAt: Date | null; revokedAt: Date | null;
  };
}

/** Append the audit row for a scan attempt (accepted or rejected). */
async function logScan(
  db: any,
  qrPassId: string,
  scanRole: string,
  guardUser: Record<string, any> | null,
  selfieUrl: string | null,
  distance: number | null,
  verdict: string,
  body: Record<string, any>,
) {
  await db.qrPassScan.create({
    data: {
      qrPassId,
      scanRole,
      byUserId: guardUser?.userId || guardUser?.id || null,
      byName: guardUser?.email || null,
      selfieUrl: selfieUrl && validateSelfieDataUrlLight(selfieUrl) ? selfieUrl : null,
      selfieMatchDistance: distance,
      verdict,
      lat: typeof body.lat === 'number' ? body.lat : null,
      lng: typeof body.lng === 'number' ? body.lng : null,
    },
  }).catch(() => null);
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
