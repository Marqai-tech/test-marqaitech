/**
 * GENSPARK ONBOARDING — notify endpoint.
 *
 * Sends REAL in-app notifications (Notification model, tenant DB) to a list
 * of employees — used by the module for:
 *   • buddy / manager / joiner notified when onboarding starts
 *   • manager & buddy notified on (re)assignment
 *   • joiner notified when IT provisioning completes / an asset is issued
 *   • manager & joiner notified when a follow-up review is scheduled /
 *     rescheduled
 *   • trainers & joiners notified of session invites
 *
 * Body: { title, message, link?, category?, employeeIds: string[] }
 * Employees without a linked user account are skipped (counted in `skipped`).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { withSchemaSync } from '@/lib/schema-sync';
import { createNotification } from '@/lib/notifications';
import { GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const db = await getDb(req);
    const token = getTokenFromHeaders(req);
    if (!token) return goErr('No token provided', 401);
    const decoded = (await verifyToken(token).catch(() => null)) as any;
    if (!decoded?.userId) return goErr('Invalid or expired token', 401);
    await withSchemaSync(() => Promise.resolve());

    const body = await req.json().catch(() => null);
    const title = String(body?.title || '').slice(0, 150);
    const message = String(body?.message || '').slice(0, 500);
    const link = body?.link ? String(body.link).slice(0, 200) : undefined;
    const category = String(body?.category || 'onboarding');
    const employeeIds: string[] = Array.isArray(body?.employeeIds) ? body.employeeIds.map(String).filter(Boolean) : [];
    if (!title || !message) return goErr('title and message are required', 400);
    if (!employeeIds.length) return goErr('employeeIds is required', 400);

    const tenantId = String(decoded.tenantId || 'default-tenant');
    const employees = await db.employee
      .findMany({
        where: { id: { in: employeeIds } },
        select: { id: true, userId: true, firstName: true, lastName: true },
      })
      .catch(() => []);

    let sent = 0;
    let skipped = 0;
    const notified: string[] = [];
    for (const emp of employees) {
      if (!emp.userId) { skipped += 1; continue; }
      try {
        await createNotification({
          tenantId,
          userId: emp.userId,
          title,
          message,
          type: 'info',
          category,
          link,
        });
        sent += 1;
        notified.push(emp.id);
      } catch {
        skipped += 1;
      }
    }

    return NextResponse.json({ sent, skipped, notified }, { headers: GO_CORS });
  } catch (error) {
    console.error('[genspark-onboarding/notify] POST error:', error);
    return goErr('Failed to send notifications', 500);
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: GO_CORS });
}
