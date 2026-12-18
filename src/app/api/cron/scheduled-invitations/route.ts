import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { processScheduledInvitations } from '@/lib/scheduled-invitations';

/**
 * GET /api/cron/scheduled-invitations — bug sheet issue 6.
 *
 * Sends the onboarding invitation emails that HR scheduled for a specific
 * date (Add Employee → Send Invitation → "Schedule"). Each due invitation
 * (status 'pending', scheduledFor <= now) is emailed exactly once with the
 * same credentials template as the immediate send, then marked sent and its
 * stored temporary-password copy is wiped.
 *
 * Auth (same pattern as the other cron routes):
 *   - Authorization: Bearer <CRON_SECRET>   (Vercel Cron / daily-tasks relay)
 *   - ?secret=<CRON_SECRET>
 *   - Admin JWT (manual trigger from the browser) — sweeps the caller's tenant
 *
 * Wired into the unified daily cron (/api/cron/daily-tasks) AND invoked
 * opportunistically after POST /api/employees and on employee list loads so
 * a scheduled email is never delayed until the next daily sweep when HR is
 * actively using the app.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CRON_SECRET = process.env.CRON_SECRET || '3boxes-hrms-cron-2026';

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: cors() });
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const secret = searchParams.get('secret');
  const bearer = request.headers.get('authorization');
  const bearerToken = bearer?.startsWith('Bearer ') ? bearer.slice(7).trim() : null;
  const isCronSecret = secret === CRON_SECRET || bearerToken === CRON_SECRET;

  if (!isCronSecret) {
    // Admin JWT fallback — any valid auth token is accepted here because the
    // sweep is tenant-scoped by the resolved tenant DB (getDb(request)) and
    // only sends invitations that HR already queued for that tenant.
    const { verifyToken, getTokenFromHeaders } = await import('@/lib/auth');
    const token = getTokenFromHeaders(request);
    const decoded = token ? await verifyToken(token).catch(() => null) : null;
    if (!decoded) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: cors() });
    }
  }

  try {
    const db = await getDb(request);
    const result = await processScheduledInvitations(db);
    return NextResponse.json({ success: true, ...result, at: new Date().toISOString() }, { headers: cors() });
  } catch (error) {
    console.error('[cron/scheduled-invitations] sweep error:', error);
    return NextResponse.json(
      { error: 'Sweep failed', details: error instanceof Error ? error.message : 'Unknown' },
      { status: 500, headers: cors() }
    );
  }
}
