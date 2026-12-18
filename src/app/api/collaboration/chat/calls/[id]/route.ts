import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';

/**
 * GET /api/collaboration/chat/calls/[id]
 *
 * Polling endpoint for the CALLER while a call is ringing: returns the
 * authoritative DB status (initiated → answered / rejected / ended / missed)
 * plus who accepted, so the caller learns about an acceptance even without a
 * live socket connection (multi-instance Vercel-safe).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const { id } = await params;

    const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const call = await db.callLog.findUnique({
      where: { id },
      include: {
        participants: {
          select: { userId: true, joinedAt: true, leftAt: true },
        },
      },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

    // Only call participants may observe the call.
    const isParticipant = call.participants.some(p => p.userId === employee.id);
    if (!isParticipant) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const acceptedBy = call.participants
      .filter(p => p.joinedAt && p.userId !== call.initiatorId)
      .map(p => p.userId);

    return NextResponse.json({
      call: {
        id: call.id,
        status: call.status,
        callType: call.callType,
        meetingUrl: call.meetingUrl,
        acceptedBy,
        endedAt: call.endedAt ? call.endedAt.toISOString() : null,
      },
      viewerId: employee.id,
    });
  } catch (err) {
    console.error('[chat/calls/[id]] GET failed:', err);
    return NextResponse.json({ error: 'Failed to load call' }, { status: 500 });
  }
}
