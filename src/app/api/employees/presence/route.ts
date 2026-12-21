import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

/**
 * GET /api/employees/presence — who is ONLINE right now (Feature: real-time
 * Online/Offline employee status).
 *
 * Source of truth is the unified realtime service's in-memory presence store
 * (Map<employeeId, Set<socketId>> — one socket per tab, heartbeat ping every
 * 10s / timeout 5s, so a dropped internet shows red within seconds — never a
 * login/logout DB flag). This route is the server-to-server proxy:
 *
 *   HRMS API ──GET ${CHAT_REALTIME_URL}/presence (x-internal-secret)──▶ service
 *
 * Response: { online: string[], source: 'realtime' | 'unavailable' }
 * When the realtime service is not configured (plain Vercel deploy without
 * the side service) the client falls back to the socket's `online:list`
 * snapshot instead — this endpoint stays the documented initial-load path.
 */
export async function GET(request: NextRequest) {
  const token = getTokenFromHeaders(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const decoded = await verifyToken(token);
  if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

  const base = (process.env.CHAT_REALTIME_URL || '').replace(/\/+$/, '');
  if (!base) {
    // No realtime service behind this deployment — clients use the socket
    // snapshot (`online:list`); keep the contract but signal the fallback.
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
    console.warn('[api/employees/presence] realtime service unreachable:', (err as Error).message);
    return NextResponse.json({ online: [], source: 'unavailable' });
  }
}
