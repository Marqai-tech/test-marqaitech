import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { ONB2_HR_ADMIN_ROLES } from '@/lib/onboarding2';
import { getEmployeeDisplayName } from '@/lib/display-name';
import {
  MEETINGS_ADMIN_ROLES,
  scheduledMeetingCode,
  scheduledMeetingIdFromCode,
  isMeetingId,
} from '@/lib/meetings/join-link';
import { mirotalkConfigured, mirotalkRoomBaseUrl } from '@/lib/mirotalk';

/**
 * POST /api/meetings/join — resolve a meeting room by code.
 *
 * Request body: { room?: string; meetingId?: string; scheduledMeetingId?: string }
 *   - room                join by shareable meeting code:
 *                           · mtgm-<meetingId> → SCHEDULED meeting room (Meetings
 *                             module — deterministic, stable across reschedules)
 *                           · mtg-<id>        → Onboarding2Meeting (legacy path)
 *                           · anything else   → live lobby/instant room
 *   - scheduledMeetingId  same as the mtgm- code, by bare meeting id
 *   - meetingId           Onboarding2Meeting id (existing behavior, untouched)
 *
 * Scheduled-meeting branch (per spec):
 *   1. Authenticate the logged-in user (JWT — identity resolved server-side).
 *   2. Meeting checks: cancelled → 403 · completed → 403 · in-person → 403.
 *   3. Authorization: organizer OR invited participant OR Meetings admin
 *      (same admin-tier role list that gates the admin Meetings sidebar).
 *   4. ENGINE POLICY — scheduled meetings run EXCLUSIVELY on the MiroTalk SFU
 *      (MIROTALK_URL + MIROTALK_API_KEY configured). When the SFU is NOT
 *      configured, the join is refused with 503 + code
 *      MEETINGS_SFU_NOT_CONFIGURED — a meaningful, actionable error instead
 *      of a silent fallback to the native WebRTC P2P mesh, which cannot carry
 *      cross-network meetings reliably and is not allowed for the Meetings
 *      module. Chat calls, onboarding meetings and lobby instant rooms are
 *      NOT affected — they keep their existing engine behavior.
 *   5. Room = the EXISTING calling engine (CallLog row, code mtgm-<meetingId>)
 *      — lazily provisioned on first join and REUSED forever; a room whose
 *      previous session ended is REOPENED (same row, same code — never a
 *      duplicate), and a room provisioned BEFORE the SFU was configured
 *      (legacy native_webrtc row) is MIGRATED to the SFU on the next join.
 *
 * Response: { room, callId, callType, presenter, name, email, title? }
 */

const TERMINAL_CALL_STATUSES = ['missed', 'completed', 'failed', 'rejected', 'ended'];

export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const { room, meetingId, scheduledMeetingId } = body as {
      room?: string;
      meetingId?: string;
      scheduledMeetingId?: string;
    };

    const employee = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    /* ── Resolve the target room code ── */
    let targetCode = '';
    let isHost = false;
    let onboardingCreatorUserId: string | null = null;
    let scheduledMeetingTitle: string | null = null;
    const role = String(decoded.role || '').toLowerCase();

    /* Scheduled meetings (Meetings module) — mtgm- code or explicit id. */
    const scheduledId =
      scheduledMeetingIdFromCode(typeof room === 'string' ? room : null) ||
      (isMeetingId(scheduledMeetingId) ? (scheduledMeetingId as string) : null);

    if (scheduledId) {
      const meeting = await db.meeting
        .findUnique({
          where: { id: scheduledId },
          select: { id: true, title: true, type: true, status: true, organizerId: true, participants: true },
        })
        .catch(() => null);
      if (!meeting) return NextResponse.json({ error: 'Meeting not found' }, { status: 404 });

      if (String(meeting.type) === 'in-person') {
        return NextResponse.json(
          { error: 'This is an in-person meeting — there is no online room to join' },
          { status: 403 },
        );
      }
      if (String(meeting.status) === 'cancelled') {
        return NextResponse.json({ error: 'This meeting was cancelled — the room is closed' }, { status: 403 });
      }
      if (String(meeting.status) === 'completed') {
        return NextResponse.json({ error: 'This meeting has already ended' }, { status: 403 });
      }

      /* Authorization: organizer OR invited participant OR Meetings admin. */
      let participantIds: string[] = [];
      try {
        const raw = meeting.participants ? JSON.parse(String(meeting.participants)) : [];
        if (Array.isArray(raw)) participantIds = raw.map(String).filter(Boolean);
      } catch {
        participantIds = [];
      }
      const isOrganizer = Boolean(meeting.organizerId && meeting.organizerId === employee.id);
      const isParticipant = participantIds.includes(employee.id);
      const isMeetingsAdmin = MEETINGS_ADMIN_ROLES.map(r => r.toLowerCase()).includes(role);
      if (!isOrganizer && !isParticipant && !isMeetingsAdmin) {
        return NextResponse.json({ error: 'You are not invited to this meeting' }, { status: 403 });
      }

      /* SFU-only engine policy (see route docblock). Authorized participant,
       * but no SFU configured → refuse with an actionable error rather than
       * silently degrading to the native P2P mesh. */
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

      targetCode = scheduledMeetingCode(meeting.id);
      isHost = isOrganizer || isMeetingsAdmin;
      scheduledMeetingTitle = String(meeting.title);
    } else if (meetingId) {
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
      /* SFU-only engine policy for LOBBY room codes (Meetings module — no
       * native P2P fallback). Onboarding meeting rooms (mtg-…) keep their
       * existing engine behavior and are exempt from this check. */
      if (!mirotalkConfigured() && !room.startsWith('mtg-')) {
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
      targetCode = room;
    } else {
      return NextResponse.json({ error: 'Provide a room code or meetingId' }, { status: 400 });
    }

    /* ── Engine for this deployment (mirrors the chat-calls provisioning) ── */
    const useMiroTalk = mirotalkConfigured();

    /* ── Find the live room ── */
    let call = await db.callLog.findFirst({
      where: {
        meetingCode: targetCode,
        status: { in: ['initiated', 'answered'] },
      },
      include: { participants: { select: { userId: true } } },
    }).catch(() => null);

    if (!call && scheduledId) {
      /* Scheduled-meeting rooms are deterministic — REOPEN the room after a
       * previous session ended (same row, same code: never a duplicate). */
      const terminal = await db.callLog.findUnique({
        where: { meetingCode: targetCode },
        include: { participants: { select: { userId: true } } },
      }).catch(() => null);
      if (terminal && TERMINAL_CALL_STATUSES.includes(terminal.status)) {
        call = await db.callLog.update({
          where: { id: terminal.id },
          data: {
            status: 'answered',
            endedAt: null,
            ...(useMiroTalk
              ? { provider: 'mirotalksfu', meetingUrl: mirotalkRoomBaseUrl(targetCode) }
              : { provider: 'native_webrtc' }),
          },
          include: { participants: { select: { userId: true } } },
        }).catch(() => null);
        isHost = isHost || call.initiatorId === employee.id;
      }
    }

    if (!call && !scheduledId) {
      if (meetingId) {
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
            provider: useMiroTalk ? 'mirotalksfu' : 'native_webrtc',
            meetingUrl: useMiroTalk ? mirotalkRoomBaseUrl(targetCode) : null,
            initiatorId: hostEmployee?.id || employee.id,
            roomId: null,
            meetingCode: targetCode,
            status: 'answered',
            participants: { create: [{ userId: employee.id, joinedAt: new Date() }] },
          },
          include: { participants: { select: { userId: true } } },
        }).catch(() => null);
      }
    }

    if (!call && scheduledId) {
      /* Lazily provision the scheduled-meeting room on first join. The
       * organizer hosts; the engine follows the deployment configuration. */
      const meetingRow = await db.meeting
        .findUnique({ where: { id: scheduledId }, select: { organizerId: true } })
        .catch(() => null);
      call = await db.callLog.create({
        data: {
          callType: 'video',
          provider: useMiroTalk ? 'mirotalksfu' : 'native_webrtc',
          meetingUrl: useMiroTalk ? mirotalkRoomBaseUrl(targetCode) : null,
          initiatorId: meetingRow?.organizerId || employee.id,
          roomId: null,
          meetingCode: targetCode,
          status: 'answered',
          participants: { create: [{ userId: employee.id, joinedAt: new Date() }] },
        },
        include: { participants: { select: { userId: true } } },
      }).catch(() => null);
      isHost = isHost || call.initiatorId === employee.id;
    }

    if (!call) {
      return NextResponse.json(
        { error: 'No live meeting with that code — check the code or start a new meeting' },
        { status: 404 },
      );
    }

    isHost = isHost || call.initiatorId === employee.id;

    /* Engine migration (scheduled meetings only): a room provisioned BEFORE
     * the SFU was configured (legacy native_webrtc row) is switched to the
     * SFU now — the deterministic room name (mtgm-<meetingId>) stays the same,
     * so everyone still lands in the same meeting and the accept route mints
     * each participant's signed SFU join URL. */
    if (scheduledId && useMiroTalk && call.provider === 'native_webrtc') {
      call = await db.callLog
        .update({
          where: { id: call.id },
          data: { provider: 'mirotalksfu', meetingUrl: mirotalkRoomBaseUrl(targetCode) },
          include: { participants: { select: { userId: true } } },
        })
        .catch(() => call);
    }

    /* Engine migration (lobby rooms): a room provisioned BEFORE the SFU-only
     * policy existed (legacy native_webrtc row joined by code) is switched to
     * the SFU now — same healing pattern as scheduled rooms, so re-joined
     * lobby rooms move onto the SFU engine. Onboarding rooms (mtg-…) keep
     * their existing engine behavior. */
    if (
      !scheduledId &&
      useMiroTalk &&
      call.provider === 'native_webrtc' &&
      !targetCode.startsWith('mtg-')
    ) {
      call = await db.callLog
        .update({
          where: { id: call.id },
          data: { provider: 'mirotalksfu', meetingUrl: mirotalkRoomBaseUrl(targetCode) },
          include: { participants: { select: { userId: true } } },
        })
        .catch(() => call);
    }

    /* ── Presenter: meeting host OR HR/Admin-tier role ── */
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
      ...(scheduledMeetingTitle ? { title: scheduledMeetingTitle } : {}),
    });
  } catch (err) {
    console.error('[api/meetings/join] POST failed:', err);
    return NextResponse.json({ error: 'Failed to join the meeting' }, { status: 500 });
  }
}
