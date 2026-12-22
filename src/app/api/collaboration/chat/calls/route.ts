import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { broadcastCallEvent } from '@/lib/call-broadcast';
import { sendIncomingCallPush } from '@/lib/web-push';
import { getEmployeeDisplayName } from '@/lib/display-name';
import { mintCallToken, callJoinUrl } from '@/lib/call-token';
import {
  mintMiroTalkJoinUrl,
  mirotalkConfigured,
  mirotalkRoomBaseUrl,
  roomNameForCall,
  joinUrlForClient,
  absoluteAvatarUrl,
} from '@/lib/mirotalk';

/**
 * Native WebRTC call signaling — REST, DB-authoritative.
 *
 * POST /api/collaboration/chat/calls    — initiate a call (1:1 or group)
 * GET  /api/collaboration/chat/calls    — call history for a room (?roomId=&limit=)
 *
 * ARCHITECTURE — no external meeting server:
 *   Media flows peer-to-peer (WebRTC mesh) directly between participants'
 *   browsers. Signaling (offer/answer/ICE) is relayed through the CallSignal
 *   table via /api/collaboration/chat/calls/[id]/signals — DB-authoritative,
 *   so it works identically across stateless Vercel function instances.
 *   The call row (CallLog) IS the meeting room; its id is the room key.
 *
 * SECURITY:
 *   - Every request carries the tb_token JWT; identity is resolved from the
 *     token server-side (never trusted from the body).
 *   - The caller must be a member of the chat room; blocked pairs cannot call.
 *   - Call state lives in CallLog/CallParticipant (Postgres). Nothing here
 *     depends on in-memory state, so signaling works across stateless Vercel
 *     function instances. The socket broadcast is best-effort instant ring;
 *     clients poll /calls/incoming as a fallback when no socket is available.
 */

/** Ringing calls older than this are considered dead (no auto-answer).
 *  30s — matches the client ring timeout (Issue 2 spec) and the incoming
 *  poll window: accepted, declined, missed or cancelled must resolve fast. */
export const RINGING_TTL_MS = 30_000;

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

    // ISSUE-4 — one canonical display-name helper everywhere (MiroTalk
    // tiles, callToken payloads, push titles, modals). Never an email,
    // raw id or "Guest".
    const callerName = getEmployeeDisplayName(caller) || 'Colleague';
    const callerAvatar = avatarRef(caller.avatar, caller.id, request.url).url;

    /* ── Engine selection ──
     * MiroTalk SFU (self-hosted; MIROTALK_URL + MIROTALK_API_KEY set): media
     * relays through the customer's own server — robust across networks,
     * no TURN needed, nothing leaves their infrastructure. Native WebRTC
     * mesh (default): P2P, zero-config.
     */
    const useMiroTalk = mirotalkConfigured();
    const isGroupCall = room.roomType !== 'direct';

    /* ISSUE-1 FIX — create the CallLog FIRST, then derive the MiroTalk room
     * name from its id. Everyone invited to this call reads the same row →
     * the SAME shared room name (`group-call-<callId>` / `call-<callId>`) →
     * one group video grid — never per-pair or per-user rooms. */
    const call = await db.callLog.create({
      data: {
        callType,
        provider: useMiroTalk ? 'mirotalksfu' : 'native_webrtc',
        initiatorId: caller.id,
        roomId,
        // Credential-free room base URL — set right below once the room name
        // is derived from the call id; per-participant signed join URLs are
        // minted only through these authenticated routes.
        meetingUrl: null,
        status: 'initiated',
        participants: {
          create: [
            // The caller is IN the room from the moment the call is created —
            // joinedAt is what the mesh roster (GET …/signals) keys off.
            { userId: caller.id, joinedAt: new Date() },
            ...reachableIds.map(id => ({ userId: id })),
          ],
        },
      },
      include: { participants: true },
    });

    let callerJoinUrl: string | null = null;
    if (useMiroTalk) {
      const miroRoom = roomNameForCall(call.id, isGroupCall);
      await db.callLog.update({
        where: { id: call.id },
        data: { meetingUrl: mirotalkRoomBaseUrl(miroRoom) },
      }).catch(() => null);
      callerJoinUrl = await mintMiroTalkJoinUrl({
        room: miroRoom,
        name: callerName,
        avatar: absoluteAvatarUrl(callerAvatar, new URL(request.url).origin),
        email: caller.email || undefined,
        presenter: true, // the initiator hosts the room
        audio: true,
        video: true,
      });
      if (!callerJoinUrl) {
        // SFU unreachable — remove the dangling call row (no ghost history).
        await db.callLog.delete({ where: { id: call.id } }).catch(() => null);
        return NextResponse.json(
          { error: 'Video meeting server did not return a join URL. Is the MiroTalk SFU running?' },
          { status: 502 },
        );
      }
    }

    /* ── Pre-mint per-recipient zero-login call tokens ──
     * Every invited member gets THEIR OWN 3-minute signed callToken; the
     * push payload below embeds joinUrl = /meetings/room/<room>?callToken=…
     * so clicking "Accept" on the Windows notification lands straight in
     * the live MiroTalk meeting — no login prompt, no stuck loading — and
     * the HRMS session is silently restored by /api/meetings/fast-join.
     * Best-effort: a signing failure simply omits that recipient's joinUrl
     * and the classic authenticated deep link takes over. */
    const sharedRoomName = useMiroTalk ? roomNameForCall(call.id, isGroupCall) : null;
    const callees = useMiroTalk && sharedRoomName
      ? await db.employee.findMany({
          where: { id: { in: reachableIds } },
          select: { id: true, userId: true, firstName: true, lastName: true, email: true, avatar: true },
        }).catch(() => [])
      : [];
    const joinUrlByEmployee = new Map<string, string>();
    if (useMiroTalk && sharedRoomName) {
      await Promise.all(callees.map(async (callee) => {
        try {
          const callToken = await mintCallToken({
            userId: callee.userId,
            employeeId: callee.id,
            userName: getEmployeeDisplayName(callee) || 'Colleague',
            userEmail: callee.email,
            avatar: avatarRef(callee.avatar, callee.id, request.url).url,
            callId: call.id,
            roomId,
            roomName: sharedRoomName,
            callType,
            presenter: false,
            tenantId: (decoded.tenantId as string | undefined) || undefined,
          });
          joinUrlByEmployee.set(callee.id, callJoinUrl({ roomName: sharedRoomName, callToken, callType }));
        } catch (err) {
          console.warn('[chat/calls] callToken mint failed for a recipient — falling back to authenticated link', err);
        }
      }));
    }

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
        provider: call.provider,
        // ISSUE-1 — the SHARED room name every invited member will join.
        roomName: sharedRoomName,
        createdAt: call.startedAt.toISOString(),
      },
    });

    // Web Push — ring callees whose HRMS tab is CLOSED or minimized (Issue 2,
    // Teams-style). Each recipient's payload carries their OWN joinUrl (3m
    // callToken) — /sw.js opens it on Accept and the room page fast-joins
    // with zero login. Fire-and-forget with an internal time budget — never
    // slows the initiate response.
    void sendIncomingCallPush({
      db,
      userIds: reachableIds,
      payload: {
        type: 'incoming-call',
        callId: call.id,
        roomName: sharedRoomName || `call-${call.id}`,
        roomId,
        callerId: caller.id,
        callerName,
        callerAvatar,
        callType,
        createdAt: call.startedAt.toISOString(),
      },
      payloadFor: (recipientEmployeeId) => ({
        type: 'incoming-call' as const,
        callId: call.id,
        roomName: sharedRoomName || `call-${call.id}`,
        roomId,
        callerId: caller.id,
        callerName,
        callerAvatar,
        callType,
        createdAt: call.startedAt.toISOString(),
        joinUrl: joinUrlByEmployee.get(recipientEmployeeId),
      }),
    });

    return NextResponse.json({
      call: {
        id: call.id,
        roomId,
        callType,
        status: call.status,
        provider: call.provider,
        meetingUrl: callerJoinUrl ? joinUrlForClient(callerJoinUrl) : null,
        // ISSUE-1 — deterministic shared room name (group-call-<id>/call-<id>).
        roomName: useMiroTalk ? roomNameForCall(call.id, isGroupCall) : null,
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
