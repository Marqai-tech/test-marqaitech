import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { getEmployeeDisplayName } from '@/lib/display-name';
import { broadcastCallEvent } from '@/lib/call-broadcast';
import { sendIncomingCallPush } from '@/lib/web-push';
import { mintCallToken, callJoinUrl } from '@/lib/call-token';
import {
  mirotalkConfigured,
  roomNameForCall,
  roomNameFromMiroTalkUrl,
} from '@/lib/mirotalk';

/**
 * POST /api/collaboration/chat/calls/[id]/invite — "Add Teammates" dispatcher.
 *
 * Called from the LIVE call screen's slide-over drawer: rings additional
 * HRMS employees into an ongoing call with the CURRENT active roomId /
 * callType. Every invitee receives:
 *   1. an instant in-app incoming-call modal (socket `call:incoming`
 *      broadcast — same shape the initiate flow uses), AND
 *   2. a Windows Web Push notification whose payload carries THEIR OWN
 *      3-minute callToken joinUrl (/meetings/room/<room>?callToken=…),
 *      so a one-click "Accept" lands them straight in the live meeting —
 *      zero login, zero stuck loading (POST /api/meetings/fast-join).
 *
 * Server-side checks mirror the initiate route:
 *   - identity from the tb_token JWT (never the body);
 *   - the inviter must be a participant of this call;
 *   - the call must still be live (initiated / answered);
 *   - invitees already in the call are skipped; blocked pairs never ring;
 *   - invitees are recorded as CallParticipant rows (joinedAt = null until
 *     they actually join via accept / fast-join — the mesh roster + history
 *     stay accurate).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const { id } = await params;

    const inviter = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!inviter) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const body = await request.json().catch(() => ({}));
    const rawIds = (body as { employeeIds?: unknown }).employeeIds;
    const employeeIds = Array.isArray(rawIds)
      ? rawIds.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, 25)
      : [];
    if (employeeIds.length === 0) {
      return NextResponse.json({ error: 'employeeIds is required' }, { status: 400 });
    }

    const call = await db.callLog.findUnique({
      where: { id },
      include: { participants: { select: { userId: true } } },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });
    if (!['initiated', 'answered'].includes(call.status)) {
      return NextResponse.json({ error: 'This call has already ended' }, { status: 409 });
    }

    // Only someone IN the call can pull more people in.
    const participantIds = call.participants.map(p => p.userId);
    if (!participantIds.includes(inviter.id)) {
      return NextResponse.json({ error: 'You are not a participant of this call' }, { status: 403 });
    }

    /* ── Resolve invitees ── */
    const candidates = await db.employee.findMany({
      where: { id: { in: employeeIds } },
      select: { id: true, userId: true, firstName: true, lastName: true, email: true, avatar: true },
    }).catch(() => []);

    // Blocked pairs (relative to the inviter) can never be rung in.
    const blocks = await db.chatBlock.findMany({
      where: {
        OR: [
          { blockerId: inviter.id, blockedId: { in: candidates.map(c => c.id) } },
          { blockerId: { in: candidates.map(c => c.id) }, blockedId: inviter.id },
        ],
      },
    }).catch(() => [] as Array<{ blockerId: string; blockedId: string }>);

    const invitees = candidates.filter(c =>
      !participantIds.includes(c.id) &&
      !blocks.some(b =>
        (b.blockerId === inviter.id && b.blockedId === c.id) ||
        (b.blockerId === c.id && b.blockedId === inviter.id)));
    const skipped = candidates
      .filter(c => participantIds.includes(c.id) || blocks.some(b =>
        (b.blockerId === inviter.id && b.blockedId === c.id) ||
        (b.blockerId === c.id && b.blockedId === inviter.id)))
      .map(c => c.id);
    if (invitees.length === 0) {
      return NextResponse.json({ invited: [], skipped });
    }

    /* ── Record them on the call (joinedAt stays null until they join) ── */
    await db.callParticipant.createMany({
      data: invitees.map(c => ({ callId: call.id, userId: c.id })),
    }).catch(() => null);

    /* ── Shared room name — EXACTLY the room the call is live in ── */
    const room = call.roomId
      ? await db.chatRoom.findUnique({ where: { id: call.roomId }, select: { roomType: true } }).catch(() => null)
      : null;
    const isGroupish = room ? room.roomType !== 'direct' : true;
    const sharedRoomName = call.provider === 'mirotalksfu'
      ? (roomNameFromMiroTalkUrl(call.meetingUrl) || roomNameForCall(call.id, isGroupish))
      : null;

    // ISSUE-4 — canonical display names for ring modal + push title.
    const inviterName = getEmployeeDisplayName(inviter) || 'Colleague';
    const inviterAvatar = avatarRef(inviter.avatar, inviter.id, request.url).url;
    const nowIso = new Date().toISOString();

    /* ── Per-invitee zero-login call tokens (3 minutes, presenter: false) ── */
    const joinUrlByEmployee = new Map<string, string>();
    if (call.provider === 'mirotalksfu' && sharedRoomName && mirotalkConfigured()) {
      await Promise.all(invitees.map(async (invitee) => {
        try {
          const callToken = await mintCallToken({
            userId: invitee.userId,
            employeeId: invitee.id,
            userName: getEmployeeDisplayName(invitee) || 'Colleague',
            userEmail: invitee.email,
            avatar: avatarRef(invitee.avatar, invitee.id, request.url).url,
            callId: call.id,
            roomId: call.roomId || '',
            roomName: sharedRoomName,
            callType: call.callType === 'audio' ? 'audio' : 'video',
            presenter: false,
            tenantId: (decoded.tenantId as string | undefined) || undefined,
          });
          joinUrlByEmployee.set(
            invitee.id,
            callJoinUrl({
              roomName: sharedRoomName,
              callToken,
              callType: call.callType === 'audio' ? 'audio' : 'video',
            }),
          );
        } catch (err) {
          console.warn('[chat/calls/[id]/invite] callToken mint failed for an invitee', err);
        }
      }));
    }

    const basePayload = {
      callId: call.id,
      callerId: inviter.id,
      callerName: inviterName,
      callerAvatar: inviterAvatar,
      callType: call.callType === 'audio' ? 'audio' as const : 'video' as const,
      roomId: call.roomId || '',
      provider: call.provider,
      roomName: sharedRoomName,
      createdAt: nowIso,
    };

    /* ── Instant in-app ring (modal on every open HRMS window) ── */
    broadcastCallEvent({
      event: 'call:incoming',
      recipientIds: invitees.map(c => c.id),
      payload: basePayload,
    });

    /* ── Windows Web Push with each invitee's OWN joinUrl ── */
    void sendIncomingCallPush({
      db,
      userIds: invitees.map(c => c.id),
      payload: { type: 'incoming-call', ...basePayload, roomName: sharedRoomName || `call-${call.id}` },
      payloadFor: (recipientEmployeeId) => ({
        type: 'incoming-call' as const,
        ...basePayload,
        roomName: sharedRoomName || `call-${call.id}`,
        joinUrl: joinUrlByEmployee.get(recipientEmployeeId),
      }),
    });

    return NextResponse.json({
      invited: invitees.map(c => c.id),
      skipped,
      call: {
        id: call.id,
        callType: call.callType,
        provider: call.provider,
        roomName: sharedRoomName,
        status: call.status,
      },
      viewerId: inviter.id,
    });
  } catch (err) {
    console.error('[chat/calls/[id]/invite] POST failed:', err);
    return NextResponse.json({ error: 'Failed to invite teammates' }, { status: 500 });
  }
}
