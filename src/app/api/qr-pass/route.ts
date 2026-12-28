/**
 * QR Pass API — issue / list / revoke (the free QR stack, R&D 2026-12-22)
 *
 *   POST /api/qr-pass           { purpose, durationMinutes?, slotMinutes?,
 *                                 requestId?, issuedTo?, branchId?, notes? }
 *       → mints 32 random bytes (base64url), stores ONLY the SHA-256 hash,
 *         returns the raw token + expiry + the rendered SVG QR image.
 *   GET  /api/qr-pass?purpose=&active=   → my passes (admins: all, with
 *                                         holder name for the guard desk)
 *   PATCH /api/qr-pass          { id, action: 'revoke' }
 *
 * Purposes & TTL (TDD-locked in src/lib/qr-pass.test.ts):
 *   gate_pass        approved exit window, maxUses = 2 (OUT + IN)
 *   short_permission approved slot + 15 min grace, single use
 *   temp_login       90 s auto-refreshing window, strictly single use —
 *                    issues a SCOPED session for the employee, never a
 *                    password (the raw token is one-time proof-of-presence).
 *
 * The QR payload is the tiny `hrms://v1/<token>` URI (few modules → fast
 * scans on dimmed screens). Consume happens in /api/qr-pass/consume via
 * ONE atomic guarded UPDATE.
 */
import { NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { requireUser, isAdminRole, parseBody, getQuery, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { findEmployeeByEmail } from '@/lib/attendance-leave-api';
import {
  mintToken,
  hashToken,
  buildQrPayload,
  qrCodeOptions,
  mintUniqueManualCode,
  TTL_POLICY,
  type QrPurpose,
} from '@/lib/qr-pass';
import { ttlSecondsFromValidity } from '@/lib/qr-pass-source';

export { OPTIONS };

const PURPOSES = Object.keys(TTL_POLICY) as QrPurpose[];

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  try {
    const q = getQuery(request);
    const where: Record<string, unknown> = {};
    if (q.purpose) where.purpose = q.purpose;

    // Non-admins see only their own passes (matched via employee record).
    let me: { id: string } | null = null;
    if (!isAdminRole(user.role)) {
      me = await findEmployeeByEmail(user.email, db);
      if (!me) return ok({ passes: [] });
      where.subjectRef = me.id;
    } else if (q.subjectRef) {
      where.subjectRef = q.subjectRef;
    }
    if (q.requestId) where.requestId = q.requestId;
    if (q.sourceType) where.sourceType = q.sourceType;
    if (q.extensionPending === '1') where.extensionStatus = 'pending';
    if (q.active === '1') {
      where.revokedAt = null;
      // null expiresAt = no time limit (dies only after its punches)
      where.OR = [{ expiresAt: null }, { expiresAt: { gt: new Date() } }];
    }

    const passes = await db.qrPass.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true, purpose: true, subjectRef: true, issuedTo: true, branchId: true,
        maxUses: true, usedCount: true, expiresAt: true, lastUsedAt: true,
        revokedAt: true, notes: true, createdAt: true, manualCode: true,
        requestId: true, sourceType: true, visitorName: true, selfieRequired: true,
        entrySelfieAt: true,
        extensionStatus: true, extensionReason: true, extensionRequestedAt: true, extensionMinutes: true,
        scans: { orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, scanRole: true, verdict: true, byName: true, createdAt: true } },
        // tokenHash never leaves the server; the raw token is only shown
        // once at issue time (and on temp-login auto-refresh).
      },
    });
    return ok({ passes });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to load QR passes', 500);
  }
}

export async function POST(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const purpose = String(body.purpose || '') as QrPurpose;
    if (!PURPOSES.includes(purpose)) {
      return fail(`purpose must be one of: ${PURPOSES.join(', ')}`);
    }

    /* Who is the pass for?
     *  - gate_pass / short_permission: the EMPLOYEE (or the gatepass /
     *    permission request the workflow approved — subjectRef = requestId).
     *  - temp_login: the authenticated employee themselves.
     * Admins may issue for others (guard desk); employees only for self. */
    let subjectRef: string | null = null;
    let issuedTo: string | null = String(body.issuedTo || '').trim() || null;
    if (isAdminRole(user.role) && typeof body.subjectRef === 'string' && body.subjectRef) {
      subjectRef = body.subjectRef; // e.g. gatepass requestId
    } else {
      const me = await findEmployeeByEmail(user.email, db);
      subjectRef = me?.id || user.userId || user.id || null;
      issuedTo = issuedTo || (me ? `${me.firstName} ${me.lastName}`.trim() : String(user.email || ''));
    }

    // 2026-12-24 rule: a time limit ONLY when the issuer passed one —
    // no system default. No duration/slot minutes → no expiry: the pass
    // dies when its punches are used up.
    const ttlSeconds = ttlSecondsFromValidity(body.durationMinutes)
      ?? ttlSecondsFromValidity(body.slotMinutes);
    const maxUses = TTL_POLICY[purpose].maxUses;
    const raw = mintToken();
    // unique manual entry code (3 letters + 4 digits, ex. RTS8990)
    const manualCode = await mintUniqueManualCode(db);
    const expiresAt = ttlSeconds ? new Date(Date.now() + ttlSeconds * 1000) : null;

    await db.qrPass.create({
      data: {
        tokenHash: hashToken(raw),
        manualCode,
        purpose,
        subjectRef,
        issuedBy: user.userId || user.id || null,
        issuedTo,
        branchId: typeof body.branchId === 'string' ? body.branchId : null,
        maxUses,
        expiresAt,
        notes: typeof body.notes === 'string' ? body.notes.slice(0, 200) : null,
      },
    });

    // Tiny payload → small QR → fast scans; SVG with quiet zone (margin 3).
    const payload = buildQrPayload(raw);
    const svg = await QRCode.toString(payload, qrCodeOptions());
    return ok({
      token: raw, // shown ONCE — the app re-renders it into the QR image
      payload,
      manualCode,
      purpose,
      ttlSeconds,
      maxUses,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
      qrSvg: svg,
    });
  } catch (e: unknown) {
    console.error('[qr-pass POST]', e);
    return fail(e instanceof Error ? e.message : 'Failed to issue QR pass', 500);
  }
}

export async function PATCH(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    if (body.action !== 'revoke') return fail('action must be "revoke"');
    const id = String(body.id || '');
    if (!id) return fail('id is required');

    // Admins (HR/security desk) can revoke any pass; employees can revoke
    // only their own active passes.
    const where: Record<string, unknown> = { id };
    if (!isAdminRole(user.role)) {
      const me = await findEmployeeByEmail(user.email, db);
      where.subjectRef = me?.id || 'impossible';
    }
    const updated = await db.qrPass.updateMany({
      where: { ...where, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count === 0) return fail('Pass not found, already revoked, or not yours', 404);
    return ok({ revoked: true, id });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to revoke', 500);
  }
}
