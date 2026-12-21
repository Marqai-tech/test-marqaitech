import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { pushConfigured } from '@/lib/web-push';

/**
 * Web Push subscription registry (Issue 2 — incoming calls while the HRMS
 * tab is closed).
 *
 * POST /api/push/subscribe    — upsert the CALLING user's browser subscription
 *                               (endpoint unique per browser; re-subscribes
 *                               overwrite keys, so re-login is cheap).
 * POST /api/push/unsubscribe  — remove the given endpoint (logout / revoked).
 *
 * Identity is ALWAYS resolved from the tb_token JWT — a user can only manage
 * their own subscriptions. Subscriptions live in the tenant DB next to the
 * Employee row (FK, cascade on delete) and are consumed by
 * src/lib/web-push.ts when a call starts.
 */
export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    if (!pushConfigured()) {
      return NextResponse.json(
        { error: 'Push notifications are not configured (VAPID keys missing)' },
        { status: 503 },
      );
    }

    const body = await request.json().catch(() => ({}));
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
    const p256dh = typeof body?.keys?.p256dh === 'string' ? body.keys.p256dh : '';
    const auth = typeof body?.keys?.auth === 'string' ? body.keys.auth : '';
    const userAgent = typeof request.headers.get('user-agent') === 'string'
      ? (request.headers.get('user-agent') as string).slice(0, 250)
      : null;

    if (!endpoint || !p256dh || !auth) {
      return NextResponse.json(
        { error: 'A PushSubscription payload { endpoint, keys: { p256dh, auth } } is required' },
        { status: 400 },
      );
    }

    const employee = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    await db.pushSubscription.upsert({
      where: { endpoint },
      update: { userId: employee.id, p256dh, auth, userAgent },
      create: { userId: employee.id, endpoint, p256dh, auth, userAgent },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[api/push/subscribe] POST failed:', err);
    return NextResponse.json({ error: 'Failed to save the push subscription' }, { status: 500 });
  }
}

/** POST /api/push/unsubscribe — remove the current user's endpoint. */
export async function DELETE(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
    if (!endpoint) return NextResponse.json({ error: 'endpoint is required' }, { status: 400 });

    const employee = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    // Only ever delete THIS user's rows — never another member's endpoint.
    await db.pushSubscription.deleteMany({
      where: { endpoint, userId: employee.id },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[api/push/subscribe] DELETE failed:', err);
    return NextResponse.json({ error: 'Failed to remove the push subscription' }, { status: 500 });
  }
}
