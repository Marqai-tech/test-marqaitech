import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';

/**
 * Native WebRTC meeting rooms — lobby API for the /meetings module.
 *
 * POST /api/meetings  — create an instant meeting room (unique shareable code)
 * GET  /api/meetings  — list live meeting rooms (joinable right now)
 *
 * A meeting room IS a CallLog row (provider native_webrtc, meetingCode set).
 * Media flows peer-to-peer between browsers (WebRTC mesh); signaling is
 * relayed through the CallSignal table — no external SFU, no WebSocket
 * service, works identically on Vercel's stateless functions.
 */

/** Human-shareable room code: mtg-<16 base36 chars> (~82 bits of entropy). */
function generateMeetingCode(): string {
  return `mtg-${randomBytes(10).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16)}`;
}

export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const employee = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true, firstName: true, lastName: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const body = await request.json().catch(() => ({}));
    const callType = (body as { callType?: string }).callType === 'audio' ? 'audio' : 'video';

    // Retry once on the (vanishingly unlikely) unique-code collision.
    let call = null as null | Awaited<ReturnType<typeof db.callLog.create>>;
    for (let attempt = 0; attempt < 2 && !call; attempt++) {
      call = await db.callLog.create({
        data: {
          callType,
          provider: 'native_webrtc',
          initiatorId: employee.id,
          roomId: null,
          meetingUrl: null,
          meetingCode: generateMeetingCode(),
          status: 'answered', // a meeting room is LIVE the moment it is created
          participants: {
            create: [{ userId: employee.id, joinedAt: new Date() }],
          },
        },
        include: { participants: true },
      }).catch(() => null);
    }
    if (!call) return NextResponse.json({ error: 'Failed to create the meeting room' }, { status: 500 });

    return NextResponse.json({
      room: {
        code: call.meetingCode,
        callId: call.id,
        callType: call.callType,
        hostName: `${employee.firstName} ${employee.lastName}`.trim(),
        createdAt: call.startedAt.toISOString(),
      },
      viewerId: employee.id,
    });
  } catch (err) {
    console.error('[meetings] POST failed:', err);
    return NextResponse.json({ error: 'Failed to create meeting' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const employee = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    // Rooms created in the last 24h that are still live (nobody marked the
    // call completed/ended). Ordered newest first.
    const rooms = await db.callLog.findMany({
      where: {
        meetingCode: { not: null },
        status: { in: ['initiated', 'answered'] },
        startedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
      orderBy: { startedAt: 'desc' },
      take: 20,
      include: {
        initiator: { select: { id: true, firstName: true, lastName: true, avatar: true } },
        participants: { select: { userId: true, joinedAt: true, leftAt: true } },
      },
    }).catch(() => []);

    return NextResponse.json({
      viewerId: employee.id,
      rooms: rooms.map(r => ({
        callId: r.id,
        code: r.meetingCode,
        callType: r.callType,
        hostId: r.initiatorId,
        hostName: r.initiator ? `${r.initiator.firstName} ${r.initiator.lastName}`.trim() : 'Colleague',
        hostAvatar: r.initiator ? avatarRef(r.initiator.avatar, r.initiator.id, request.url).url : null,
        createdAt: r.startedAt.toISOString(),
        activeParticipants: r.participants.filter(p => p.joinedAt && !p.leftAt).length,
        iAmHost: r.initiatorId === employee.id,
      })),
    });
  } catch (err) {
    console.error('[meetings] GET failed:', err);
    return NextResponse.json({ error: 'Failed to load meetings' }, { status: 500 });
  }
}
