import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';

/**
 * DB-relayed WebRTC signaling for a call / meeting room.
 *
 * POST /api/collaboration/chat/calls/[id]/signals  — push signaling messages
 * GET  /api/collaboration/chat/calls/[id]/signals?since=<id> — pull new messages
 *
 * WHY POSTGRES (and not sockets):
 *   Vercel functions are stateless and cannot hold WebSocket sessions, so the
 *   signaling channel is the CallSignal table itself. Every client long-polls
 *   (~1s) with a cursor; the response carries (a) signaling messages addressed
 *   to this user or broadcast, (b) the live participant roster (joined/left),
 *   and (c) the authoritative call status. That single response drives the
 *   whole mesh — peer creation, renegotiation, hang-ups — with no in-memory
 *   state, no sticky sessions, and no external SFU.
 *
 * MESSAGE KINDS
 *   sdp   — RTCSessionDescriptionInit (offer/answer, perfect-negotiation)
 *   ice   — RTCIceCandidateInit
 *   media — { micOn, camOn, screenOn } tile state broadcast
 *   bye   — participant left abruptly (tab close / crash); broadcast
 */

const ALLOWED_KINDS = new Set(['sdp', 'ice', 'media', 'bye']);
const MAX_BATCH = 40;
const MAX_SIGNALS_RETURNED = 250;
/** Single signal payload cap (JSONB column). SDP offers are ~2-6 KB. */
const MAX_PAYLOAD_CHARS = 64_000;

interface IncomingSignal {
  toUserId?: string | null;
  kind?: string;
  payload?: unknown;
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const { id } = await params;
    const sender = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true },
    });
    if (!sender) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const call = await db.callLog.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        participants: { select: { userId: true } },
      },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

    const participantIds = new Set(call.participants.map(p => p.userId));
    if (!participantIds.has(sender.id)) {
      return NextResponse.json({ error: 'You are not a participant of this call' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const incoming = Array.isArray((body as { signals?: IncomingSignal[] }).signals)
      ? (body as { signals: IncomingSignal[] }).signals.slice(0, MAX_BATCH)
      : [];
    if (incoming.length === 0) {
      return NextResponse.json({ error: 'signals[] is required' }, { status: 400 });
    }

    // Validate every signal BEFORE writing any row.
    const rows: Array<{ callId: string; fromUserId: string; toUserId: string | null; kind: string; payload: { [key: string]: unknown } }> = [];
    for (const s of incoming) {
      const kind = typeof s?.kind === 'string' ? s.kind : '';
      if (!ALLOWED_KINDS.has(kind)) {
        return NextResponse.json({ error: `Unknown signal kind: ${kind || '(missing)'}` }, { status: 400 });
      }
      if (s.toUserId && !participantIds.has(s.toUserId)) {
        return NextResponse.json({ error: 'toUserId is not a participant of this call' }, { status: 400 });
      }
      if (s.payload === undefined || s.payload === null) {
        return NextResponse.json({ error: `Signal ${kind} is missing its payload` }, { status: 400 });
      }
      const payloadJson = JSON.stringify(s.payload);
      if (payloadJson.length > MAX_PAYLOAD_CHARS) {
        return NextResponse.json({ error: `Signal ${kind} payload too large` }, { status: 413 });
      }
      // Store the PARSED object — a raw string would be double-encoded in the
      // Json column and arrive as a string on the receiving client.
      rows.push({
        callId: id,
        fromUserId: sender.id,
        toUserId: s.toUserId || null,
        kind,
        payload: JSON.parse(payloadJson) as { [key: string]: unknown },
      });
    }

    await db.$transaction(
      rows.map(r => db.callSignal.create({
        data: {
          callId: r.callId,
          fromUserId: r.fromUserId,
          toUserId: r.toUserId,
          kind: r.kind,
          payload: r.payload,
        },
      })),
    ).catch(() => null);

    return NextResponse.json({ ok: true, delivered: rows.length });
  } catch (err) {
    console.error('[chat/calls/[id]/signals] POST failed:', err);
    return NextResponse.json({ error: 'Failed to deliver signal' }, { status: 500 });
  }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const { id } = await params;
    const me = await db.employee.findFirst({
      where: { userId: decoded.userId as string },
      select: { id: true },
    });
    if (!me) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const call = await db.callLog.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        callType: true,
        initiatorId: true,
        meetingCode: true,
        participants: {
          select: { userId: true, joinedAt: true, leftAt: true },
        },
      },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

    const participantIds = new Set(call.participants.map(p => p.userId));
    if (!participantIds.has(me.id)) {
      return NextResponse.json({ error: 'You are not a participant of this call' }, { status: 403 });
    }

    const url = new URL(request.url);
    const sinceRaw = Number(url.searchParams.get('since') || '0');
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : 0;

    // Signals addressed to me OR broadcast — never other people's private SDP.
    const signals = await db.callSignal.findMany({
      where: {
        callId: id,
        id: { gt: since },
        OR: [{ toUserId: me.id }, { toUserId: null }],
      },
      orderBy: { id: 'asc' },
      take: MAX_SIGNALS_RETURNED,
      select: { id: true, fromUserId: true, toUserId: true, kind: true, payload: true, createdAt: true },
    }).catch(() => []);

    // Live roster — names/avatars so every client can label tiles without a
    // separate people lookup.
    const employees = await db.employee.findMany({
      where: { id: { in: call.participants.map(p => p.userId) } },
      select: { id: true, firstName: true, lastName: true, avatar: true },
    }).catch(() => []);
    const nameById = new Map(employees.map(e => [
      e.id,
      { name: `${e.firstName} ${e.lastName}`.trim() || 'Colleague', avatar: avatarRef(e.avatar, e.id, request.url).url },
    ]));

    return NextResponse.json({
      viewerId: me.id,
      call: {
        id: call.id,
        status: call.status,
        callType: call.callType,
        initiatorId: call.initiatorId,
        meetingCode: call.meetingCode,
      },
      cursor: signals.length ? signals[signals.length - 1].id : since,
      signals: signals.map(s => ({
        id: s.id,
        from: s.fromUserId,
        to: s.toUserId,
        kind: s.kind,
        payload: s.payload,
      })),
      participants: call.participants.map(p => ({
        userId: p.userId,
        joinedAt: p.joinedAt ? p.joinedAt.toISOString() : null,
        leftAt: p.leftAt ? p.leftAt.toISOString() : null,
        name: nameById.get(p.userId)?.name || 'Colleague',
        avatar: nameById.get(p.userId)?.avatar || null,
      })),
    });
  } catch (err) {
    console.error('[chat/calls/[id]/signals] GET failed:', err);
    return NextResponse.json({ error: 'Failed to load signals' }, { status: 500 });
  }
}
