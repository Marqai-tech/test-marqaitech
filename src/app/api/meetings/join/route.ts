import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { avatarRef } from '@/lib/chat-avatar';
import { ONB2_HR_ADMIN_ROLES } from '@/lib/onboarding2';
import {
  mintMiroTalkJoinUrl,
  mirotalkConfigured,
  absoluteAvatarUrl,
  joinUrlForClient,
} from '@/lib/mirotalk';

/**
 * POST /api/meetings/join — mint an authenticated MiroTalk SFU join URL.
 *
 * Request body: { room?: string; meetingId?: string; roomPassword?: string }
 *   - room        join/create this MiroTalk room (server validates format)
 *   - meetingId   reuse an existing Onboarding2Meeting → room = mtg-<id>
 *   - roomPassword optional room password passed into the SFU token
 *
 * Flow (per spec):
 *   1. Authenticate the logged-in HRMS user (tb_token JWT — identity is
 *      resolved server-side, never from the body).
 *   2. Fetch the employee's name, email and avatar; role from the JWT.
 *   3. presenter = true when the user is the meeting host (createdById) OR
 *      holds an HR/Admin-tier role; otherwise presenter = false.
 *   4. Server-side POST to ${MIROTALK_URL}/api/v1/join with the
 *      authorization header + participant payload (room/name/avatar/audio/
 *      video/screen/hide/notify/token{username,password,presenter,expire}).
 *   5. Return the `join` URL from MiroTalk's response to the frontend.
 *
 * Response: { joinUrl, room, presenter, name, email }
 */
export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    if (!mirotalkConfigured()) {
      return NextResponse.json(
        { error: 'Video meetings server is not configured (MIROTALK_URL / MIROTALK_API_KEY missing)' },
        { status: 503 },
      );
    }

    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const { room, meetingId, roomPassword } = body as {
      room?: string;
      meetingId?: string;
      roomPassword?: string;
    };

    const employee = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true, firstName: true, lastName: true, email: true, avatar: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    /* ── Resolve the meeting room ── */
    let targetRoom = '';
    let isHost = false;

    if (meetingId) {
      // Reuse an existing meeting record — the host (creator) gets presenter.
      const meeting = await db.onboarding2Meeting.findUnique({
        where: { id: meetingId },
        select: { id: true, createdById: true, employeeId: true },
      }).catch(() => null);
      if (!meeting) return NextResponse.json({ error: 'Meeting not found' }, { status: 404 });
      targetRoom = `mtg-${meeting.id}`;
      isHost = Boolean(meeting.createdById && meeting.createdById === employee.id);
    } else if (room && typeof room === 'string') {
      // Client-supplied room names are strictly validated (no URL tricks).
      if (!/^[A-Za-z0-9_-]{3,64}$/.test(room)) {
        return NextResponse.json({ error: 'Invalid room name' }, { status: 400 });
      }
      targetRoom = room;
    } else {
      // No room given → instant meeting with server-generated entropy.
      targetRoom = `mtg-${randomBytes(18).toString('base64url')}`;
    }

    /* ── Presenter: meeting host OR HR/Admin-tier role ── */
    const role = String(decoded.role || '').toLowerCase();
    const isHrAdmin = ONB2_HR_ADMIN_ROLES.map(r => r.toLowerCase()).includes(role);
    const presenter = isHost || isHrAdmin;

    /* ── Participant identity (server-derived, per spec) ── */
    const fullName = `${employee.firstName} ${employee.lastName}`.trim() || 'Colleague';
    const avatarUrl = absoluteAvatarUrl(
      avatarRef(employee.avatar, employee.id, request.url).url,
      new URL(request.url).origin,
    );

    /* ── Server-side POST to the MiroTalk SFU ── */
    const joinUrl = await mintMiroTalkJoinUrl({
      room: targetRoom,
      name: fullName,
      avatar: avatarUrl,
      email: employee.email || undefined,
      roomPassword: roomPassword || undefined,
      presenter,
      audio: true,
      video: true,
    });
    if (!joinUrl) {
      return NextResponse.json(
        { error: 'Video meeting server did not return a join URL. Is the MiroTalk SFU running?' },
        { status: 502 },
      );
    }

    return NextResponse.json({
      // Relative (/join?...) when the SFU is loopback (proxied by rewrites);
      // absolute https URL in production where the SFU has a public host.
      joinUrl: joinUrlForClient(joinUrl),
      room: targetRoom,
      presenter,
      name: fullName,
      email: employee.email || null,
    });
  } catch (err) {
    console.error('[api/meetings/join] POST failed:', err);
    return NextResponse.json({ error: 'Failed to join the meeting' }, { status: 500 });
  }
}
