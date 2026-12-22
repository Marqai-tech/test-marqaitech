import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { ONB2_HR_ADMIN_ROLES } from '@/lib/onboarding2';
import { getEmployeeDisplayName } from '@/lib/display-name';
import {
  mintMiroTalkJoinUrl,
  mirotalkConfigured,
  roomNameFromMiroTalkUrl,
  joinUrlForClient,
  absoluteAvatarUrl,
} from '@/lib/mirotalk';

/**
 * POST /api/collaboration/chat/calls/[id]/rejoin
 *
 * ISSUE-3 FIX — seamless rejoin after a page refresh.
 *
 * The HRMS frontend persists the active call (callId, room, type, peer,
 * provider…) in sessionStorage. On page reload the useMiroCall hook finds
 * that snapshot, restores the call overlay instantly and POSTs here to pick
 * up where it left off — the meeting is NOT ended by a refresh; only the
 * explicit End button signals the server.
 *
 * Engine-aware response:
 *   - mirotalksfu → mints THIS user's own fresh signed join URL for the SAME
 *     shared room (group-call-<callId> / call-<callId>).
 *   - native_webrtc → returns the latest signal cursor so the mesh poll can
 *     resume WITHOUT replaying stale SDP/ICE; the client rebuilds its peer
 *     connections from the roster and perfect negotiation re-links media.
 *
 * Server-side checks (mirror accept):
 *   - identity from the tb_token JWT (never the body)
 *   - requester must be a recorded participant of the call
 *   - the call must still be live: `initiated` (still ringing out — the
 *     initiator refreshing mid-ring rejoins the ring) or `answered`
 *   - a callee who never actually joined (joinedAt = null) cannot force their
 *     way back in — the incoming-call poll will re-ring them instead
 *   - a participant who explicitly LEFT cannot silently sneak back in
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

    const rejoiner = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!rejoiner) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const call = await db.callLog.findUnique({
      where: { id },
      include: {
        participants: { select: { userId: true, joinedAt: true, leftAt: true } },
      },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

    const me = call.participants.find(p => p.userId === rejoiner.id);
    if (!me) return NextResponse.json({ error: 'You are not a participant of this call' }, { status: 403 });

    if (!['initiated', 'answered'].includes(call.status)) {
      return NextResponse.json({ error: 'This call has already ended' }, { status: 409 });
    }

    const isInitiator = call.initiatorId === rejoiner.id;
    const hadJoined = Boolean(me.joinedAt && !me.leftAt);
    // A callee who never accepted cannot rejoin a ring they were only offered.
    if (!isInitiator && !hadJoined) {
      return NextResponse.json({ error: 'You have not joined this call' }, { status: 409 });
    }
    // A participant who explicitly LEFT cannot silently sneak back in.
    if (!isInitiator && me.leftAt) {
      return NextResponse.json({ error: 'You already left this call' }, { status: 409 });
    }

    // Restore the joinedAt marker for a participant whose browser died before
    // it could confirm (refresh race) — they ARE back in the meeting now.
    if (!me.joinedAt && call.status === 'answered') {
      await db.callParticipant.update({
        where: { callId_userId: { callId: id, userId: rejoiner.id } },
        data: { joinedAt: new Date(), leftAt: null },
      }).catch(() => null);
    }

    /* ── MiroTalk SFU calls: mint the REJOINER's own signed join URL ── */
    let joinUrl: string | null = null;
    if (call.provider === 'mirotalksfu') {
      const miroRoom = roomNameFromMiroTalkUrl(call.meetingUrl);
      if (!mirotalkConfigured() || !miroRoom) {
        return NextResponse.json(
          { error: 'This call is no longer joinable (meeting server misconfigured or legacy call)' },
          { status: 409 },
        );
      }
      const role = String(decoded.role || '').toLowerCase();
      const isHrAdmin = ONB2_HR_ADMIN_ROLES.map(r => r.toLowerCase()).includes(role);
      // ISSUE-4 — canonical display name on every MiroTalk video tile.
      const rejoinerName = getEmployeeDisplayName(rejoiner) || 'Colleague';
      joinUrl = await mintMiroTalkJoinUrl({
        room: miroRoom,
        name: rejoinerName,
        avatar: absoluteAvatarUrl(
          avatarRef(rejoiner.avatar, rejoiner.id, request.url).url,
          new URL(request.url).origin,
        ),
        email: rejoiner.email || undefined,
        // The call's initiator (or HR/Admin tier) hosts; everyone else is a guest.
        presenter: isInitiator || isHrAdmin,
        audio: true,
        video: true,
      });
      if (!joinUrl) {
        return NextResponse.json(
          { error: 'Video meeting server did not return a join URL. Is the MiroTalk SFU running?' },
          { status: 502 },
        );
      }
    }

    /* Native mesh: resume signaling from NOW — never replay stale SDP/ICE. */
    const latestSignal = await db.callSignal.findFirst({
      where: { callId: id },
      orderBy: { id: 'desc' },
      select: { id: true },
    }).catch(() => null);

    return NextResponse.json({
      call: {
        id: call.id,
        status: call.status,
        callType: call.callType,
        provider: call.provider,
        roomId: call.roomId,
        initiatorId: call.initiatorId,
        // mirotalksfu only — relative (/join?...) when the SFU is loopback
        // (proxied by rewrites); absolute https URL in production.
        meetingUrl: joinUrl ? joinUrlForClient(joinUrl) : null,
        // native_webrtc only — the poll cursor to resume from.
        signalsCursor: latestSignal?.id ?? 0,
      },
      viewerId: rejoiner.id,
    });
  } catch (err) {
    console.error('[chat/calls/[id]/rejoin] POST failed:', err);
    return NextResponse.json({ error: 'Failed to rejoin the call' }, { status: 500 });
  }
}
