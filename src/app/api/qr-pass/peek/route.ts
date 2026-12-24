/**
 * QR pass peek — POST /api/qr-pass/peek { scanned }
 *
 * Read-only pre-scan check for the QR SCANNER module: what will this code
 * require? The guard desk gets the holder, purpose, scan number and —
 * critically — whether a SELFIE must be captured before the consume call.
 * Nothing is consumed, nothing burns a scan.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { parseQrPayload, hashToken, TTL_POLICY } from '@/lib/qr-pass';
import { scanRoleFor, permissionSelfiePlan, type PermissionSelfiePlan } from '@/lib/qr-pass-policy';

export { OPTIONS };

const SEC_ROLES = ['security', 'it_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'hr_admin'];

export async function POST(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role) && !SEC_ROLES.includes(String(user.role))) {
    return fail('Only the security desk can inspect QR passes', 403);
  }
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const rawToken = parseQrPayload(String(body.scanned || '').trim());
    if (!rawToken) return fail('Unrecognized QR payload', 400);
    if (/^GP-/.test(rawToken)) {
      return ok({ legacy: true, token: rawToken, selfieRequired: false });
    }
    const pass = await db.qrPass.findUnique({ where: { tokenHash: hashToken(rawToken) } });
    if (!pass) return fail('Unknown token', 404);

    // Employee permission QRs: which selfie path applies to the NEXT punch?
    // (enrolled face → verify against enrollment; no enrolled face → the
    // first punch stores the reference selfie, the second verifies vs it)
    let selfiePlan: PermissionSelfiePlan | null = null;
    if (pass.selfieRequired && pass.purpose === 'short_permission') {
      const enrollment = await db.selfieEnrollment.findFirst({
        where: { employeeId: pass.subjectRef || '', status: 'approved' },
        select: { id: true },
      }).catch(() => null);
      selfiePlan = permissionSelfiePlan({
        selfieRequired: true,
        hasEnrollment: !!enrollment,
        usedCount: pass.usedCount,
      });
    }

    // null expiresAt = no time limit — the pass only dies when its punches
    // are used up (OUT + IN / entry + exit).
    const expired = !!pass.expiresAt && Date.now() > new Date(pass.expiresAt).getTime();
    const spent = pass.usedCount >= pass.maxUses;
    const nextRole = scanRoleFor(pass.purpose, pass.maxUses, Math.min(pass.usedCount + 1, pass.maxUses));
    return ok({
      id: pass.id,
      purpose: pass.purpose,
      holder: pass.purpose === 'visitor_pass' ? `Visitor: ${pass.issuedTo || pass.visitorName || '—'}` : (pass.issuedTo || '—'),
      visitorName: pass.visitorName,
      maxUses: pass.maxUses,
      usedCount: pass.usedCount,
      scansLeft: Math.max(0, pass.maxUses - pass.usedCount),
      expiresAt: pass.expiresAt,
      expiresSoon: !expired && !!pass.expiresAt && new Date(pass.expiresAt).getTime() - Date.now() <= 10 * 60 * 1000,
      expired,
      spent,
      revoked: !!pass.revokedAt,
      selfieRequired: !!pass.selfieRequired,
      nextScanRole: nextRole,
      // entry (first) scan of a selfie-proof visitor pass captures the reference selfie
      selfieMode: selfiePlan === 'capture_reference'
        ? 'capture_reference'
        : pass.selfieRequired && pass.purpose === 'visitor_pass' && pass.usedCount === 0
          ? 'capture_reference'
          : pass.selfieRequired
            ? 'verify'
            : null,
      selfiePlan,
    });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Peek failed', 500);
  }
}
