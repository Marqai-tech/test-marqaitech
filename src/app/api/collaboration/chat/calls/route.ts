import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { broadcastCallEvent } from '@/lib/call-broadcast';
import {
  mintMiroTalkJoinUrl,
  mirotalkConfigured,
  mirotalkRoomBaseUrl,
  joinUrlForClient,
} from '@/lib/mirotalk';

/**
 * MiroTalk SFU call signaling — REST, DB-authoritative.
 *
 * POST /api/collaboration/chat/calls    — initiate a call (1:1 or group)
 * GET  /api/collaboration/chat/calls    — call history for a room (?roomId=&limit=)
 *
 * SECURITY:
 *   - Every request carries the tb_token JWT; identity is resolved from the
 *     token server-side (never trusted from the body).
 *   - The caller must be a member of the chat room; blocked pairs cannot call.
 *   - The MiroTalk room name is generated server-side from crypto.randomBytes
 *     (unguessable). CallLog stores the credential-free room base URL; every
 *     participant's join URL — carrying a signed 2h token with presenter
 *     flags — is minted ONLY through these authenticated, membership-checked
 *     endpoints (initiate → caller URL, accept → callee URL).
 *   - Call state lives in CallLog/CallParticipant (Postgres). Nothing here
 *     depends on in-memory state, so signaling works across stateless Vercel
 *     function instances. The socket broadcast is best-effort instant ring;
 *     clients poll /calls/incoming as a fallback when no socket is available.
 */

/** Ringing calls older than this are considered dead (no auto-answer). */
export const RINGING_TTL_MS = 45_000;

function generateMiroTalkRoomName(): string {
  // 24 random bytes → 32 base64url chars ≈ 192 bits of entropy. Unpredictable,
  // URL-safe, and collision-free for any practical volume of calls.
  return `tb3x-${randomBytes(24).toString('base64url')}`;
}

export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const { roomId, callType } = body as { roomId?: string; callType?: string };
    if (!roomId) return NextResponse.json({ error: 'roomId is required' }, { status: 400 });
    if (callType !== 'audio' && callType !== 'video') {
      return NextResponse.json({ error: 'callType must be audio or video' }, { status: 400 });
    }

    if (!mirotalkConfigured()) {
      return NextResponse.json({ error: 'Video meetings server is not configured' }, { status: 503 });
    }

    const caller = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!caller) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const room = await db.chatRoom.findUnique({
      where: { id: roomId },
      include: {
        members: {
          select: { userId: true },
        },
      },
    }).catch(() => null);
    if (!room || !room.isActive) return NextResponse.json({ error: 'Chat room not found' }, { status: 404 });

    // Phase 5 — caller must be a member of the room they are calling from.
    const membership = await db.chatRoomMember.findUnique({
      where: { roomId_userId: { roomId, userId: caller.id } },
    }).catch(() => null);
    if (!membership) {
      return NextResponse.json({ error: 'You are not a member of this conversation' }, { status: 403 });
    }

    const calleeIds = room.members.map(m => m.userId).filter(id => id !== caller.id);
    if (calleeIds.length === 0) {
      return NextResponse.json({ error: 'There is nobody to call in this conversation' }, { status: 400 });
    }

    // Blocked employees cannot call each other (mirrors message blocking).
    const blocks = await db.chatBlock.findMany({
      where: {
        OR: [
          { blockerId: caller.id, blockedId: { in: calleeIds } },
          { blockerId: { in: calleeIds }, blockedId: caller.id },
        ],
      },
    }).catch(() => [] as Array<{ blockerId: string; blockedId: string }>);
    const reachableIds = calleeIds.filter(id => !blocks.some(b =>
      (b.blockerId === caller.id && b.blockedId === id) || (b.blockerId === id && b.blockedId === caller.id)));
    if (reachableIds.length === 0) {
      return NextResponse.json({ error: 'You cannot call this person' }, { status: 403 });
    }

    // One live call per caller per room at a time — finalize any stale
    // ringing call first (covers tab reloads / abandoned ring sessions).
    await db.callLog.updateMany({
      where: {
        initiatorId: caller.id,
        roomId,
        status: 'initiated',
        startedAt: { lt: new Date(Date.now() - RINGING_TTL_MS) },
      },
      data: { status: 'missed', endedAt: new Date() },
    }).catch(() => null);

    const roomName = generateMiroTalkRoomName();
    // Credential-free base URL persisted on CallLog — per-participant tokens
    // are minted fresh at initiate (below) and accept time.
    const meetingBaseUrl = mirotalkRoomBaseUrl(roomName);

    const callerName = `${caller.firstName} ${caller.lastName}`.trim() || 'Colleague';
    const callerAvatar = avatarRef(caller.avatar, caller.id, request.url).url;

    // Mint the CALLER's authenticated join URL (host/presenter of the call).
    const callerJoinUrl = await mintMiroTalkJoinUrl({
      room: roomName,
      name: callerName,
      avatar: callerAvatar,
      email: caller.email || undefined,
      presenter: true,
      audio: true,
      video: callType === 'video',
    });
    if (!callerJoinUrl) {
      return NextResponse.json({ error: 'Video meeting server did not return a join URL' }, { status: 502 });
    }

    const call = await db.callLog.create({
      data: {
        callType,
        provider: 'mirotalksfu',
        initiatorId: caller.id,
        roomId,
        meetingUrl: meetingBaseUrl,
        status: 'initiated',
        participants: {
          create: [
            { userId: caller.id },
            ...reachableIds.map(id => ({ userId: id })),
          ],
        },
      },
      include: { participants: true },
    });

    // Best-effort instant ring — REST + polling remains the reliable path.
    broadcastCallEvent({
      event: 'call:incoming',
      recipientIds: reachableIds,
      payload: {
        callId: call.id,
        callerId: caller.id,
        callerName,
        callerAvatar,
        callType,
        roomId,
        meetingUrl: meetingBaseUrl,
        createdAt: call.startedAt.toISOString(),
      },
    });

    return NextResponse.json({
      call: {
        id: call.id,
        roomId,
        callType,
        status: call.status,
        // Relative (/join?...) when the SFU is loopback (proxied by rewrites);
        // absolute https URL in production where the SFU has a public host.
        meetingUrl: joinUrlForClient(callerJoinUrl),
        roomName,
        initiatorId: caller.id,
        calleeIds: reachableIds,
        createdAt: call.startedAt.toISOString(),
      },
      viewerId: caller.id,
    });
  } catch (err) {
    console.error('[chat/calls] POST failed:', err);
    return NextResponse.json({ error: 'Failed to start call' }, { status: 500 });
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

    const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const url = new URL(request.url);
    const roomId = url.searchParams.get('roomId');
    const limit = Math.min(Number(url.searchParams.get('limit') || 30) || 30, 100);
    if (!roomId) return NextResponse.json({ error: 'roomId is required' }, { status: 400 });

    const membership = await db.chatRoomMember.findUnique({
      where: { roomId_userId: { roomId, userId: employee.id } },
    }).catch(() => null);
    if (!membership) {
      return NextResponse.json({ error: 'You are not a member of this conversation' }, { status: 403 });
    }

    const calls = await db.callLog.findMany({
      where: { roomId },
      orderBy: { startedAt: 'desc' },
      take: limit,
      include: {
        initiator: { select: { id: true, firstName: true, lastName: true, avatar: true } },
        participants: { select: { userId: true, joinedAt: true, leftAt: true } },
      },
    }).catch(() => []);

    return NextResponse.json({
      viewerId: employee.id,
      calls: calls.map(c => ({
        id: c.id,
        roomId: c.roomId,
        callType: c.callType,
        provider: c.provider,
        status: c.status,
        initiatorId: c.initiatorId,
        initiator: c.initiator ? {
          id: c.initiator.id,
          firstName: c.initiator.firstName,
          lastName: c.initiator.lastName,
          avatar: avatarRef(c.initiator.avatar, c.initiator.id, request.url).url,
        } : null,
        meetingUrl: c.meetingUrl,
        startedAt: c.startedAt.toISOString(),
        endedAt: c.endedAt ? c.endedAt.toISOString() : null,
        durationSec: c.durationSec,
        participants: c.participants.map(p => ({
          userId: p.userId,
          joinedAt: p.joinedAt ? p.joinedAt.toISOString() : null,
          leftAt: p.leftAt ? p.leftAt.toISOString() : null,
        })),
      })),
    });
  } catch (err) {
    console.error('[chat/calls] GET failed:', err);
    return NextResponse.json({ error: 'Failed to load call history' }, { status: 500 });
  }
}
