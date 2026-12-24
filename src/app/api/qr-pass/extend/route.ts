/**
 * QR pass validity extension (S2, 2026-12-24).
 *
 *   POST  /api/qr-pass/extend { id, reason, minutes? }
 *     — the EMPLOYEE (pass owner) requests an extension with a reason when
 *       the QR is about to expire (the UI alerts inside the last 10 min).
 *       Only one pending request at a time; notifications go to the HR
 *       admin users for review.
 *   PATCH /api/qr-pass/extend { id, action: 'approve'|'reject', addMinutes }
 *     — the ADMIN validates the reason and extends (or closes) it. On
 *       approve, expiresAt is pushed out by addMinutes (default 30).
 */
import { requireUser, isAdminRole, findEmployeeByEmail, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { extensionDecision } from '@/lib/qr-pass-policy';

export { OPTIONS };

const EXTENDABLE_PURPOSES = ['visitor_pass', 'short_permission', 'gate_pass'];

async function notifyAdmins(db: any, tenantId: string | null, title: string, message: string, link: string) {
  if (!tenantId) return;
  const admins = await db.user.findMany({
    where: { tenantId, role: { in: ['tenant_admin', 'admin', 'hr_admin'] } },
    select: { id: true },
    take: 25,
  }).catch(() => [] as { id: string }[]);
  for (const a of admins) {
    await db.notification.create({
      data: { tenantId, userId: a.id, title, message, type: 'warning', category: 'workflow', link },
    }).catch(() => null);
  }
}

export async function POST(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const id = String(body.id || '');
    if (!id) return fail('id is required');
    const reason = sanitizeMultiLineText(body.reason, 500);
    if (!reason) return fail('A reason is required for the extension request');
    const minutes = Number(body.minutes) > 0 ? Math.min(Math.round(Number(body.minutes)), 12 * 60) : null;

    const pass = await db.qrPass.findUnique({ where: { id } });
    if (!pass) return fail('Pass not found', 404);
    if (!EXTENDABLE_PURPOSES.includes(pass.purpose)) return fail('This pass type cannot be extended', 422);

    // owner (subjectRef = employee) or admin
    if (!isAdminRole(user.role)) {
      const me = await findEmployeeByEmail(user.email, db);
      if (!me || pass.subjectRef !== me.id) return fail('You can only request extensions for your own passes', 403);
    }
    if (pass.revokedAt) return fail('Pass was revoked — ask HR to issue a new one', 410);
    if (!pass.expiresAt) {
      return fail('This pass has no time limit — it stays valid until its punches are used, nothing to extend', 422);
    }
    if (Date.now() > new Date(pass.expiresAt).getTime()) {
      return fail('This pass already expired — ask HR to issue a new one', 410);
    }
    if (extensionDecision(pass.extensionStatus) === 'blocked') {
      return fail('An extension request is already pending review for this pass', 409);
    }

    await db.qrPass.update({
      where: { id },
      data: {
        extensionRequestedAt: new Date(),
        extensionRequestedBy: user.userId || user.id || null,
        extensionReason: reason,
        extensionMinutes: minutes,
        extensionStatus: 'pending',
        extensionReviewedAt: null,
        extensionReviewedBy: null,
      },
    });
    await notifyAdmins(db, (user.tenantId as string) || null, 'QR pass extension requested',
      `${pass.issuedTo || 'A pass holder'} requested a ${minutes ? `${minutes}-minute ` : ''}validity extension — reason: ${reason}`,
      '/attendance/requests');
    return ok({ requested: true, id, status: 'pending' });
  } catch (e: unknown) {
    console.error('[qr-pass extend POST]', e);
    return fail(e instanceof Error ? e.message : 'Failed to request extension', 500);
  }
}

export async function PATCH(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Only admins can review extension requests', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const id = String(body.id || '');
    const action = String(body.action || '');
    if (!id || !['approve', 'reject'].includes(action)) return fail('id and action "approve"|"reject" are required');
    const addMinutes = Number(body.addMinutes) > 0 ? Math.min(Math.round(Number(body.addMinutes)), 12 * 60) : 30;

    const pass = await db.qrPass.findUnique({ where: { id } });
    if (!pass) return fail('Pass not found', 404);
    if (pass.extensionStatus !== 'pending') return fail(`No pending extension on this pass (status: ${pass.extensionStatus || 'none'})`, 409);

    if (action === 'reject') {
      await db.qrPass.update({
        where: { id },
        data: {
          extensionStatus: 'rejected',
          extensionReviewedAt: new Date(),
          extensionReviewedBy: user.userId || user.id || null,
        },
      });
      await notifyOwner(db, pass, 'QR extension rejected',
        'Your QR pass extension request was reviewed and rejected — the original expiry stands.');
      return ok({ status: 'rejected', id });
    }

    // approve — extend from NOW by addMinutes (or the requested minutes when the admin didn't override)
    const minutes = body.addMinutes ? addMinutes : (pass.extensionMinutes || addMinutes);
    // a pass without a time limit is never extended (the request is rejected
    // above); treat a null expiresAt defensively as "from now"
    const base = Math.max(Date.now(), pass.expiresAt ? new Date(pass.expiresAt).getTime() : Date.now());
    const newExpiry = new Date(base + minutes * 60 * 1000);
    await db.qrPass.update({
      where: { id },
      data: {
        expiresAt: newExpiry,
        extensionStatus: 'approved',
        extensionReviewedAt: new Date(),
        extensionReviewedBy: user.userId || user.id || null,
      },
    });
    await notifyOwner(db, pass, 'QR pass extended',
      `Your QR pass validity was extended by ${minutes} minute(s) — new expiry ${newExpiry.toLocaleString()}.`);
    return ok({ status: 'approved', id, expiresAt: newExpiry.toISOString(), addedMinutes: minutes });
  } catch (e: unknown) {
    console.error('[qr-pass extend PATCH]', e);
    return fail(e instanceof Error ? e.message : 'Failed to review extension', 500);
  }
}

async function notifyOwner(db: any, pass: { subjectRef: string | null; purpose: string }, title: string, message: string) {
  if (!pass.subjectRef) return;
  const emp = await db.employee.findUnique({
    where: { id: pass.subjectRef },
    select: { userId: true },
  }).catch(() => null);
  if (emp?.userId) {
    const tenantId = await db.employee.findUnique({ where: { id: pass.subjectRef }, select: { tenantId: true } })
      .then((e: any) => e?.tenantId).catch(() => null);
    if (tenantId) {
      await db.notification.create({
        data: { tenantId, userId: emp.userId, title, message, type: 'info', category: 'workflow', link: '/attendance/requests' },
      }).catch(() => null);
    }
  }
}
