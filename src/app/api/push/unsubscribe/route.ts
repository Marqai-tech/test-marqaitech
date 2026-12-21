import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

/**
 * POST /api/push/unsubscribe — remove the given browser endpoint for the
 * CALLING user (logout / revoked permission / stale device).
 *
 * Identity is ALWAYS resolved from the tb_token JWT — a user can only remove
 * their own subscriptions. Best-effort: an endpoint that belongs to another
 * user (or nobody) is never deleted through this route.
 *
 * Body: { endpoint: string }
 * Response: { ok: true, removed: number }
 */
export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint.slice(0, 500) : '';
    if (!endpoint) {
      return NextResponse.json({ error: 'endpoint is required' }, { status: 400 });
    }

    const employee = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    // Scoped to THIS employee — never touch another user's rows.
    const removed = await db.pushSubscription.deleteMany({
      where: { endpoint, userId: employee.id },
    });

    return NextResponse.json({ ok: true, removed: removed.count });
  } catch (err) {
    console.error('[push/unsubscribe] POST failed:', err);
    return NextResponse.json({ error: 'Failed to remove the subscription' }, { status: 500 });
  }
}
