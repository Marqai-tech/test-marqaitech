import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { broadcastCallEvent } from '@/lib/call-broadcast';

/**
 * POST /api/collaboration/chat/captions — relay live voice subtitles.
 *
 * Each speaker's browser runs the Web Speech API locally (see
 * src/lib/call-captions.ts) and POSTs lightweight caption fragments here.
 * The route authenticates the sender from the JWT, verifies they are a
 * participant of the call, then fans the caption out over the unified
 * realtime service (`call:caption`) to every OTHER participant of the call.
 *
 * Captions are EPHEMERAL — nothing is persisted. Payload:
 *   { callId, roomId?, senderName?, text, isFinal }
 * Response: { ok, delivered }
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
    const callId = typeof body?.callId === 'string' ? body.callId : '';
    const roomId = typeof body?.roomId === 'string' ? body.roomId : null;
    const clientSenderName = typeof body?.senderName === 'string' ? body.senderName.slice(0, 80) : '';
    const text = typeof body?.text === 'string' ? body.text.slice(0, 600).trim() : '';
    const isFinal = body?.isFinal === true;
    if (!callId || !text) {
      return NextResponse.json({ error: 'callId and text are required' }, { status: 400 });
    }

    const sender = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true, firstName: true, lastName: true },
    });
    if (!sender) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const call = await db.callLog.findUnique({
      where: { id: callId },
      select: { id: true, participants: { select: { userId: true } } },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

    // Only a recorded participant may speak into this call's caption channel.
    const isParticipant = call.participants.some(p => p.userId === sender.id);
    if (!isParticipant) {
      return NextResponse.json({ error: 'You are not a participant of this call' }, { status: 403 });
    }

    const senderName = clientSenderName
      || `${sender.firstName} ${sender.lastName}`.trim()
      || 'Colleague';
    const recipientIds = call.participants.map(p => p.userId).filter(id => id !== sender.id);

    const result = broadcastCallEvent({
      event: 'call:caption',
      recipientIds,
      payload: {
        callId,
        roomId,
        senderId: sender.id,
        senderName,
        text,
        isFinal,
        at: Date.now(),
      },
    });

    return NextResponse.json({ ok: true, delivered: result.delivered, recipients: recipientIds.length });
  } catch (err) {
    console.error('[chat/captions] POST failed:', err);
    return NextResponse.json({ error: 'Failed to relay the caption' }, { status: 500 });
  }
}
