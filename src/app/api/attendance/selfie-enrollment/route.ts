/**
 * SELFIE ENROLLMENT API — Selfie Punch initial setup + admin approval.
 *
 * Employee POV (Selfie Punch screen):
 *   POST /api/attendance/selfie-enrollment  body: { frontImage, leftImage,
 *        rightImage, gps? {lat,lng,accuracy} } — submits the 270° face
 *        training (front / left / right camera captures, each ≤1MB) for
 *        admin approval. No upload option — camera captures only.
 *   GET  /api/attendance/selfie-enrollment?me=1 — my enrollment status
 *        (none | pending | approved | rejected) so the screen knows whether
 *        selfie punch is usable or waiting.
 *
 * Tenant-admin POV (Punch Configuration → Selfie card):
 *   GET    /api/attendance/selfie-enrollment?pending=1 — the pending
 *          enrollment queue with the three views to preview.
 *   PATCH  /api/attendance/selfie-enrollment  body: { id, action:
 *          'approve' | 'reject', rejectReason? } — approve (unlocks selfie
 *          punch validation for that employee) or reject with a reason the
 *          employee sees so they can re-train.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS, getQuery } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { safeAuditLog } from '@/lib/audit-safe';
import { ensureSelfieEnrollmentSchema } from '@/lib/selfie-enrollment-schema';
import { validateSelfieDataUrl } from '@/lib/selfie-face-match';

export { OPTIONS };

function validGps(gps: unknown): { lat: number; lng: number; accuracy: number | null } | null {
  if (typeof gps !== 'object' || gps === null) return null;
  const g = gps as Record<string, unknown>;
  const lat = Number(g.lat);
  const lng = Number(g.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const accuracy = Number(g.accuracy);
  return { lat, lng, accuracy: Number.isFinite(accuracy) ? accuracy : null };
}

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  const q = getQuery(request);
  try {
    await ensureSelfieEnrollmentSchema(db);

    if (q.pending === '1' || q.pending) {
      // Admin queue — approved-role only.
      if (!isAdminRole(user.role)) return fail('Admin only', 403);
      const rows = await db.selfieEnrollment.findMany({
        where: { status: 'pending' },
        orderBy: { createdAt: 'asc' },
        take: 25,
        select: {
          id: true, employeeId: true, status: true, createdAt: true,
          gpsLat: true, gpsLng: true, gpsAccuracy: true,
          frontImage: true, leftImage: true, rightImage: true,
          employee: { select: { employeeId: true, firstName: true, lastName: true, email: true, department: { select: { name: true } } } },
        },
      }).catch(() => []);
      return ok({ pending: rows });
    }

    // Default: the caller's own latest enrollment (status for the screen).
    const employee = await db.employee.findFirst({
      where: { userId: user.userId || user.id },
      select: { id: true, firstName: true, lastName: true, employeeId: true },
    });
    if (!employee) return fail('No employee record for your account', 404);
    const mine = await db.selfieEnrollment.findFirst({
      where: { employeeId: employee.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, createdAt: true, reviewedAt: true, rejectReason: true, gpsLat: true, gpsLng: true },
    }).catch(() => null);
    return ok({ me: mine, employee: { id: employee.id, name: `${employee.firstName} ${employee.lastName}`.trim(), employeeId: employee.employeeId } });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to load selfie enrollment', 500);
  }
}

export async function POST(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    await ensureSelfieEnrollmentSchema(db);
    const employee = await db.employee.findFirst({ where: { userId: user.userId || user.id }, select: { id: true } });
    if (!employee) return fail('No employee record for your account', 404);

    // A rejected enrollment can be retrained; an approved or pending one
    // cannot be overwritten (protects the approved reference set).
    const existing = await db.selfieEnrollment.findFirst({
      where: { employeeId: employee.id },
      orderBy: { createdAt: 'desc' },
      select: { status: true },
    }).catch(() => null);
    if (existing && existing.status !== 'rejected') {
      return fail(
        existing.status === 'approved'
          ? 'Your face training is already approved — no retraining needed.'
          : 'Your face training is already submitted and waiting for admin approval.',
        409,
      );
    }

    const views = [
      ['frontImage', body.frontImage],
      ['leftImage', body.leftImage],
      ['rightImage', body.rightImage],
    ] as const;
    for (const [name, value] of views) {
      const check = validateSelfieDataUrl(value);
      if (!check.ok) return fail(`${name === 'frontImage' ? 'Front' : name === 'leftImage' ? 'Left' : 'Right'} view: ${check.error}`, 422);
    }

    const gps = validGps(body.gps);
    const enrollment = await db.selfieEnrollment.create({
      data: {
        employeeId: employee.id,
        frontImage: String(body.frontImage),
        leftImage: String(body.leftImage),
        rightImage: String(body.rightImage),
        gpsLat: gps?.lat ?? null,
        gpsLng: gps?.lng ?? null,
        gpsAccuracy: gps?.accuracy ?? null,
        status: 'pending',
      },
      select: { id: true, status: true },
    });

    await safeAuditLog(db, {
      userId: user.userId || user.id,
      action: 'SELFIE_ENROLLMENT_SUBMITTED',
      module: 'attendance',
      details: `270° face training submitted (front/left/right) for approval`,
    }).catch(() => null);

    return ok({ enrollment }, 201);
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to submit enrollment', 500);
  }
}

export async function PATCH(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Admin only — enrollment approvals are the tenant admin\u2019s', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    await ensureSelfieEnrollmentSchema(db);
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    if (!id) return fail('id is required', 422);
    if (action !== 'approve' && action !== 'reject') return fail('action must be approve or reject', 422);

    const enrollment = await db.selfieEnrollment.findUnique({ where: { id } });
    if (!enrollment) return fail('Enrollment not found', 404);
    if (enrollment.status !== 'pending') return fail(`Enrollment is already ${enrollment.status}`, 409);

    const updated = await db.selfieEnrollment.update({
      where: { id },
      data: {
        status: action === 'approve' ? 'approved' : 'rejected',
        reviewedBy: user.userId || user.id,
        reviewedAt: new Date(),
        rejectReason: action === 'reject' && typeof body.rejectReason === 'string' ? body.rejectReason.slice(0, 500) : null,
      },
      select: { id: true, status: true, employeeId: true },
    });

    await safeAuditLog(db, {
      userId: user.userId || user.id,
      action: action === 'approve' ? 'SELFIE_ENROLLMENT_APPROVED' : 'SELFIE_ENROLLMENT_REJECTED',
      module: 'attendance',
      targetEmployeeId: enrollment.employeeId,
      details: action === 'approve'
        ? 'Face training approved — selfie punch validation unlocked for this employee'
        : `Face training rejected: ${typeof body.rejectReason === 'string' ? body.rejectReason : 'no reason given'}`,
    }).catch(() => null);

    return ok({ enrollment: updated });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to review enrollment', 500);
  }
}
