import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';

/**
 * GET /api/collaboration/chat/calls/incoming
 *
 * Polling fallback for incoming calls. Returns calls that are currently
 * RINGING for the authenticated employee. Reads straight from Postgres, so
 * it works identically on Vercel (no socket service) and in the sandbox
 * (socket present — the poll is just a harmless safety net that the client
 * only runs when no call UI is open).
 */

/** Ringing calls older than this are stale and no longer offered (30s —
 *  mirrors RINGING_TTL_MS on the calls route and the client ring timeout). */
const RINGING_WINDOW_MS = 30_000;

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    /* GROUP-CALL FIX: a group call stays joinable for its OTHER members after
       one of them answered (status flips initiated → answered), so the ring
       must still be offered to everyone who has not joined yet while their
       ring window is open — otherwise polling-only clients miss the group
       call entirely. Direct 1:1 calls are unaffected (a single callee flips
       + accepts in one act). */
    const calls = await db.callLog.findMany({
      where: {
        status: { in: ['initiated', 'answered'] },
        startedAt: { gte: new Date(Date.now() - RINGING_WINDOW_MS) },
        initiatorId: { not: employee.id },
        participants: { some: { userId: employee.id, joinedAt: null } },
      },
      orderBy: { startedAt: 'desc' },
      take: 1,
      include: {
        initiator: { select: { id: true, firstName: true, lastName: true, avatar: true } },
      },
    }).catch(() => []);

    const call = calls[0];
    if (!call) return NextResponse.json({ calls: [], viewerId: employee.id });

    return NextResponse.json({
      viewerId: employee.id,
      calls: [{
        callId: call.id,
        callerId: call.initiatorId,
        callerName: call.initiator
          ? `${call.initiator.firstName} ${call.initiator.lastName}`.trim()
          : 'Unknown',
        callerAvatar: call.initiator
          ? avatarRef(call.initiator.avatar, call.initiator.id, request.url).url
          : null,
        callType: call.callType,
        roomId: call.roomId,
        provider: call.provider === 'mirotalksfu' ? 'mirotalksfu' : 'native_webrtc',
        meetingUrl: call.meetingUrl,
        createdAt: call.startedAt.toISOString(),
      }],
    });
  } catch (err) {
    console.error('[chat/calls/incoming] GET failed:', err);
    return NextResponse.json({ error: 'Failed to check incoming calls' }, { status: 500 });
  }
}
