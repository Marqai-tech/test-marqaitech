import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { ONB2_HR_ADMIN_ROLES } from '@/lib/onboarding2';
import { getEmployeeDisplayName } from '@/lib/display-name';

/**
 * POST /api/meetings/join — resolve a native WebRTC meeting room by code.
 *
 * Request body: { room?: string; meetingId?: string }
 *   - room        join an existing room by its shareable meeting code
 *   - meetingId   reuse an existing Onboarding2Meeting → code = mtg-<id>
 *
 * Flow (per spec):
 *   1. Authenticate the logged-in HRMS user (tb_token JWT — identity is
 *      resolved server-side, never from the body).
 *   2. Resolve the room: live CallLog row (provider native_webrtc,
 *      meetingCode set, status initiated/answered).
 *   3. Ensure the joiner is a recorded participant (join-by-code adds them).
 *   4. presenter = true when the user is the meeting host OR holds an
 *      HR/Admin-tier role (drives UI flags only — WebRTC mesh is symmetric).
 *
 * Response: { room, callId, callType, presenter, name }
 * The actual join happens through …/chat/calls/[id]/accept + …/signals.
 */
export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const { room, meetingId } = body as { room?: string; meetingId?: string };

    const employee = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    /* ── Resolve the meeting room ── */
    let targetCode = '';
    let isHost = false;
    let onboardingCreatorUserId: string | null = null;

    if (meetingId) {
      // Reuse an existing onboarding meeting — its code is deterministic.
      const meeting = await db.onboarding2Meeting.findUnique({
        where: { id: meetingId },
        select: { id: true, createdById: true, employeeId: true },
      }).catch(() => null);
      if (!meeting) return NextResponse.json({ error: 'Meeting not found' }, { status: 404 });
      targetCode = `mtg-${meeting.id}`;
      isHost = Boolean(meeting.createdById && meeting.createdById === employee.id);
      onboardingCreatorUserId = meeting.createdById || null;
    } else if (room && typeof room === 'string') {
      // Client-supplied room codes are strictly validated (no URL tricks).
      if (!/^[A-Za-z0-9_-]{3,64}$/.test(room)) {
        return NextResponse.json({ error: 'Invalid room code' }, { status: 400 });
      }
      targetCode = room;
    } else {
      return NextResponse.json({ error: 'Provide a room code or meetingId' }, { status: 400 });
    }

    /* ── Find the live room ── */
    let call = await db.callLog.findFirst({
      where: {
        meetingCode: targetCode,
        status: { in: ['initiated', 'answered'] },
      },
      include: { participants: { select: { userId: true } } },
    }).catch(() => null);

    if (!call && meetingId) {
      // Onboarding meetings are lazily provisioned on first join.
      const hostEmployee = onboardingCreatorUserId
        ? await db.employee.findFirst({
            where: { userId: onboardingCreatorUserId },
            select: { id: true },
          }).catch(() => null)
        : null;
      call = await db.callLog.create({
        data: {
          callType: 'video',
          provider: 'native_webrtc',
          initiatorId: hostEmployee?.id || employee.id,
          roomId: null,
          meetingUrl: null,
          meetingCode: targetCode,
          status: 'answered',
          participants: { create: [{ userId: employee.id, joinedAt: new Date() }] },
        },
        include: { participants: { select: { userId: true } } },
      }).catch(() => null);
    }

    if (!call) {
      return NextResponse.json(
        { error: 'No live meeting with that code — check the code or start a new meeting' },
        { status: 404 },
      );
    }

    isHost = isHost || call.initiatorId === employee.id;

    /* ── Presenter: meeting host OR HR/Admin-tier role ── */
    const role = String(decoded.role || '').toLowerCase();
    const isHrAdmin = ONB2_HR_ADMIN_ROLES.map(r => r.toLowerCase()).includes(role);
    const presenter = isHost || isHrAdmin;

    /* ── Ensure the joiner is a recorded participant (join-by-code) ── */
    if (!call.participants.some(p => p.userId === employee.id)) {
      await db.callParticipant.create({
        data: { callId: call.id, userId: employee.id },
      }).catch(() => null);
    }

    return NextResponse.json({
      room: call.meetingCode,
      callId: call.id,
      callType: call.callType,
      presenter,
      // ISSUE-4 — canonical display name (never "Colleague"/email/raw id).
      name: getEmployeeDisplayName(employee) || 'Colleague',
      email: employee.email || null,
    });
  } catch (err) {
    console.error('[api/meetings/join] POST failed:', err);
    return NextResponse.json({ error: 'Failed to join the meeting' }, { status: 500 });
  }
}
