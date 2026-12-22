import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

/**
 * GET /api/presence — the canonical initial-load presence snapshot (Issue 1).
 *
 * Frontend contract: on app load the global presence store initializes from
 * THIS endpoint, then stays live via the realtime service's
 * `presence:sync` / `presence:init` / `presence:update` socket events
 * (legacy `online:list` / `user:online` / `user:offline` aliases supported).
 *
 * Source of truth is the unified realtime service's in-memory presence
 * store: Map<String(employeeId), Set<socketId>> — one socket per tab,
 * heartbeat ping every 10s / timeout 5s, so a dropped internet shows red
 * within seconds — never a login/logout DB flag. Server-to-server proxy:
 *
 *   HRMS API ──GET ${CHAT_REALTIME_URL}/presence (x-internal-secret)──▶ service
 *
 * Response: { online: string[], source: 'realtime' | 'unavailable' }
 * When the realtime service is not configured (plain Vercel deploy without
 * the side service) the client keeps the socket snapshot instead — this
 * endpoint stays the documented initial-load path. /api/presence/online is
 * kept as a backward-compatible alias of this route.
 */
export async function GET(request: NextRequest) {
  const token = getTokenFromHeaders(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const decoded = await verifyToken(token);
  if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

  const base = (process.env.CHAT_REALTIME_URL || '').replace(/\/+$/, '');
  if (!base) {
    // No realtime service behind this deployment — clients use the socket
    // snapshot (`presence:sync`); keep the contract but signal the fallback.
    return NextResponse.json({ online: [], source: 'unavailable' });
  }

  try {
    const res = await fetch(`${base}/presence`, {
      headers: { 'x-internal-secret': process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev' },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) throw new Error(`service responded ${res.status}`);
    const data = (await res.json()) as { online?: string[] };
    // ISSUE-1 — ids cross the wire strictly as strings.
    return NextResponse.json({
      online: Array.isArray(data.online) ? data.online.map(String) : [],
      source: 'realtime',
    });
  } catch (err) {
    console.warn('[api/presence] realtime service unreachable:', (err as Error).message);
    return NextResponse.json({ online: [], source: 'unavailable' });
  }
}
