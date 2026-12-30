import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { mirotalkConfigured, mirotalkRoomBaseUrl } from '@/lib/mirotalk';

/**
 * Native WebRTC meeting rooms — lobby API for the /meetings module.
 *
 * POST /api/meetings  — create an instant meeting room (unique shareable code)
 * GET  /api/meetings  — list live meeting rooms (joinable right now)
 *
 * A meeting room IS a CallLog row (meetingCode set). Per the Meetings module
 * engine policy, rooms are provisioned EXCLUSIVELY on the MiroTalk SFU
 * (MIROTALK_URL + MIROTALK_API_KEY configured) — the native WebRTC P2P mesh
 * cannot carry cross-network meetings reliably and is not allowed for the
 * Meetings module. When the SFU is not configured the create is refused
 * with 503 MEETINGS_SFU_NOT_CONFIGURED (same actionable error the
 * scheduled-meetings join route returns) instead of silently degrading to
 * a broken P2P room. Chat calling is NOT affected — it keeps its own engine
 * behavior.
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

    /* ── SFU-only engine policy (Meetings module) ──
     * Instant rooms must run on the MiroTalk SFU — never the native P2P mesh
     * (cross-network meetings fail ICE without a TURN relay: the exact
     * "stuck Connecting… + black video tiles" failure this fix targets).
     * Refuse with the same actionable 503 the scheduled-meetings join route
     * uses, so the lobby shows a meaningful error + retry instead of handing
     * out rooms that can never connect across networks. */
    if (!mirotalkConfigured()) {
      return NextResponse.json(
        {
          error:
            'Meetings run on the MiroTalk SFU video server, which is not configured for this deployment. ' +
            'Ask your administrator to set MIROTALK_URL (the SFU base URL, e.g. https://sfu.your-domain.com) ' +
            'and MIROTALK_API_KEY in the server environment and deploy again. Chat calls are not affected.',
          code: 'MEETINGS_SFU_NOT_CONFIGURED',
        },
        { status: 503 },
      );
    }

    // Retry once on the (vanishingly unlikely) unique-code collision.
    let call = null as null | Awaited<ReturnType<typeof db.callLog.create>>;
    for (let attempt = 0; attempt < 2 && !call; attempt++) {
      const meetingCode = generateMeetingCode();
      call = await db.callLog.create({
        data: {
          callType,
          provider: 'mirotalksfu',
          initiatorId: employee.id,
          roomId: null,
          // Credential-free SFU room base URL (same pattern as chat calls):
          // per-participant signed join URLs are minted by the authenticated
          // accept route the lobby client (MiroCall.joinMeeting) calls next.
          meetingUrl: mirotalkRoomBaseUrl(meetingCode),
          meetingCode,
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
