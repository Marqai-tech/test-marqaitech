import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

/**
 * GET /api/presence/online — the canonical initial-load presence snapshot
 * (Feature: "Immediately Show Online (Green) When Any Employee Opens the
 * Application").
 *
 * The frontend presence store (src/store/presenceStore.ts, fed by
 * PresenceBridge) initializes itself from THIS endpoint on page load and
 * then stays live via the socket's `presence:init` / `presence:update`
 * events (plus the legacy `online:list` / `user:online` / `user:offline`
 * aliases). Source of truth is the unified realtime service's in-memory
 * presence store: Map<employeeId, Set<socketId>> — one socket per tab,
 * heartbeat ping every 10s / timeout 5s, so a dropped internet shows red
 * within seconds. This route is a server-to-server proxy:
 *
 *   HRMS API ──GET ${CHAT_REALTIME_URL}/presence (x-internal-secret)──▶ service
 *
 * Response: { online: string[], source: 'realtime' | 'unavailable' }
 * When the realtime service is not configured (plain Vercel deploy without
 * the side service) the client keeps the socket snapshot instead — this
 * endpoint stays the documented initial-load path.
 */
export async function GET(request: NextRequest) {
  const token = getTokenFromHeaders(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const decoded = await verifyToken(token);
  if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

  const base = (process.env.CHAT_REALTIME_URL || '').replace(/\/+$/, '');
  if (!base) {
    // No realtime service behind this deployment — clients use the socket
    // snapshot (`presence:init`); keep the contract but signal the fallback.
    return NextResponse.json({ online: [], source: 'unavailable' });
  }

  try {
    const res = await fetch(`${base}/presence`, {
      headers: { 'x-internal-secret': process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev' },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) throw new Error(`service responded ${res.status}`);
    const data = (await res.json()) as { online?: string[] };
    return NextResponse.json({ online: Array.isArray(data.online) ? data.online : [], source: 'realtime' });
  } catch (err) {
    console.warn('[api/presence/online] realtime service unreachable:', (err as Error).message);
    return NextResponse.json({ online: [], source: 'unavailable' });
  }
}
