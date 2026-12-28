/**
 * QR re-issue — GET /api/qr-pass/reissue?id=<passId>
 *
 * The DB stores only the SHA-256 hash of a pass's token, so the employee
 * cannot re-view an old QR image from a list row. Instead: re-issue —
 * mint a FRESH 32-byte token for the same pass (same purpose, holder,
 * maxUses, TTL family), store its hash, and hand back the raw token once.
 * Any prior unconsumed capacity of the old token dies with the rehash
 * (screenshots of the old QR stop validating immediately).
 *
 * Employee: own passes only. Admin/HR: any pass (guard desk reprint).
 */
import { requireUser, isAdminRole, findEmployeeByEmail, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import QRCode from 'qrcode';
import {
  mintToken,
  hashToken,
  buildQrPayload,
  qrCodeOptions,
  mintUniqueManualCode,
  TTL_POLICY,
  type QrPurpose,
} from '@/lib/qr-pass';

export { OPTIONS };

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  try {
    const id = new URL(request.url).searchParams.get('id') || '';
    if (!id) return fail('id is required');

    const pass = await db.qrPass.findUnique({ where: { id } });
    if (!pass) return fail('Pass not found', 404);

    if (!isAdminRole(user.role)) {
      const me = await findEmployeeByEmail(user.email, db);
      if (!me || pass.subjectRef !== me.id) {
        return fail('You can only re-issue your own passes', 403);
      }
    }
    if (pass.revokedAt) return fail('Pass was revoked — ask HR to issue a new one', 410);
    // null expiresAt = no time limit — the pass stays re-viewable until its
    // punches are consumed; only a TIMED pass goes stale after expiry+5 min.
    if (pass.expiresAt && Date.now() > new Date(pass.expiresAt).getTime() + 5 * 60 * 1000) {
      return fail('Pass expired too long ago — ask HR to issue a new one', 410);
    }

    // Mint fresh token; keep remaining scan capacity only for unused passes.
    const purpose = pass.purpose as QrPurpose;
    const remainingUses = Math.max(0, pass.maxUses - pass.usedCount);
    if (remainingUses <= 0) return fail('Pass fully consumed — screenshots are NOT valid', 410);

    /* Rotate the TOKEN only — the original expiry window and scan
     * capacity stay untouched. "Show QR again" must never quietly extend
     * an admin-set validity; rotating the hash also kills any printed /
     * shared copy of the previous QR immediately. The manual entry code is
     * NOT rotated — it identifies the pass (printed below the QR), so it
     * stays the same for the life of the pass. Passes issued before the
     * manual-code feature get one backfilled here, on their next view. */
    const raw = mintToken();
    const manualCode = (pass as any).manualCode || await mintUniqueManualCode(db);

    await db.qrPass.update({
      where: { id },
      data: {
        tokenHash: hashToken(raw),
        manualCode,
        maxUses: pass.purpose === 'temp_login' ? TTL_POLICY.temp_login.maxUses : pass.maxUses,
      },
    });

    const svg = await QRCode.toString(buildQrPayload(raw), qrCodeOptions());
    return ok({
      token: raw,
      payload: buildQrPayload(raw),
      manualCode,
      purpose,
      ttlSeconds: pass.expiresAt
        ? Math.max(0, Math.round((new Date(pass.expiresAt).getTime() - Date.now()) / 1000))
        : null,
      maxUses: pass.maxUses,
      expiresAt: pass.expiresAt ? new Date(pass.expiresAt).toISOString() : null,
      qrSvg: svg,
    });
  } catch (e: unknown) {
    console.error('[qr-pass reissue]', e);
    return fail(e instanceof Error ? e.message : 'Failed to re-issue QR pass', 500);
  }
}
