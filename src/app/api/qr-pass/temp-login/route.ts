/**
 * Temporary-login QR — GET /api/qr-pass/temp-login
 *
 * The 90-second auto-refreshing login QR (R&D: "Temporary employee login
 * 60–120 s TTL, strictly single use"). The employee's phone displays a
 * rotating QR; they scan it on the shared terminal / guard kiosk to log
 * in for a scoped 15-minute session.
 *
 * Flow:
 *   1. GET /api/qr-pass/temp-login (authenticated employee) → issues a
 *      fresh single-use pass, revokes the employee's previous UNCONSUMED
 *      temp-login pass (only one live at a time), returns raw token +
 *      expiry + rendered SVG.
 *   2. Client re-fetches ~5 s before expiry → the QR visibly rotates,
 *      screenshots age out in 90 s.
 *   3. The kiosk POSTs the scanned payload to /api/qr-pass/consume →
 *      atomic single-use UPDATE → scoped session JWT (15 min).
 */
import { requireUser, findEmployeeByEmail, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import QRCode from 'qrcode';
import {
  mintToken,
  hashToken,
  buildQrPayload,
  qrCodeOptions,
  TTL_POLICY,
} from '@/lib/qr-pass';

export { OPTIONS };

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  try {
    const me = await findEmployeeByEmail(user.email, db);
    const subjectRef = me?.id || user.userId || user.id || null;

    // Only one live temp-login pass per employee: revoke stale unconsumed
    // temp-login passes issued for this employee (screenshots die fast).
    await db.qrPass.updateMany({
      where: {
        purpose: 'temp_login',
        subjectRef,
        revokedAt: null,
        usedCount: 0,
      },
      data: { revokedAt: new Date() },
    });

    const raw = mintToken();
    const { ttlSeconds, maxUses } = TTL_POLICY.temp_login;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

    await db.qrPass.create({
      data: {
        tokenHash: hashToken(raw),
        purpose: 'temp_login',
        subjectRef,
        issuedBy: user.userId || user.id || null,
        issuedTo: me ? `${me.firstName} ${me.lastName}`.trim() : String(user.email || ''),
        branchId: me?.branchId || null,
        maxUses,
        expiresAt,
        notes: 'auto-refreshing temp login QR',
      },
    });

    const svg = await QRCode.toString(buildQrPayload(raw), qrCodeOptions());
    return ok({
      token: raw,
      payload: buildQrPayload(raw),
      ttlSeconds,
      expiresAt: expiresAt.toISOString(),
      qrSvg: svg,
    });
  } catch (e: unknown) {
    console.error('[qr-pass temp-login]', e);
    return fail(e instanceof Error ? e.message : 'Failed to issue temp-login QR', 500);
  }
}
