import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

/**
 * BUG-POS-016 (2026-12-28): "Was this easy? (Give Feedback)" on the Post Jobs
 * published screen was a dead button — it only fired a toast. This endpoint
 * gives it a REAL feedback flow: the HR submits an ease rating (1-5), the step
 * that slowed them down (optional) and a free-text comment, all persisted via
 * the existing AuditLog (action 'POSTING_EXPERIENCE_FEEDBACK', module
 * 'recruitment') — no schema migration needed and the entries are queryable
 * by the product team.
 *
 *   POST /api/recruitment/posting-feedback
 *     body: { rating: 1..5 (required), slowStep?: string, comment?: string,
 *             jobTitle?: string, requisitionId?: string }
 *   GET  /api/recruitment/posting-feedback?limit=50   (HR/Admin only)
 *     → the most recent feedback entries.
 */
const FEEDBACK_ACTION = 'POSTING_EXPERIENCE_FEEDBACK';

const HR_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'recruiter'];

export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });
    const decodedRec = decoded as unknown as Record<string, unknown>;

    if (!HR_ROLES.includes(String(decodedRec.role || ''))) {
      return NextResponse.json({ error: 'Only HR / Admin / Recruiter users can submit posting feedback' }, { status: 403, headers: CORS });
    }

    const body = await request.json().catch(() => ({}));
    const rating = Number(body?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return NextResponse.json({ error: 'Rating must be a whole number from 1 (hard) to 5 (very easy)' }, { status: 400, headers: CORS });
    }
    const slowStep = String(body?.slowStep || '').trim().slice(0, 120);
    const comment = String(body?.comment || '').trim().slice(0, 2000);
    const jobTitle = String(body?.jobTitle || '').trim().slice(0, 200);
    const requisitionId = String(body?.requisitionId || '').trim().slice(0, 60);

    const entry = {
      rating,
      slowStep: slowStep || null,
      comment: comment || null,
      jobTitle: jobTitle || null,
      requisitionId: requisitionId || null,
      by: String(decodedRec.name || decodedRec.email || decodedRec.userId || 'HR'),
      at: new Date().toISOString(),
    };

    await db.auditLog.create({
      data: {
        userId: String(decodedRec.userId || ''),
        action: FEEDBACK_ACTION,
        module: 'recruitment',
        details: JSON.stringify(entry),
      },
    });

    return NextResponse.json({ ok: true, saved: entry }, { headers: CORS });
  } catch (error) {
    console.error('POST /api/recruitment/posting-feedback error:', error);
    return NextResponse.json({ error: 'Could not save the feedback — please try again' }, { status: 500, headers: CORS });
  }
}

export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });
    const decodedRec = decoded as unknown as Record<string, unknown>;

    if (!HR_ROLES.includes(String(decodedRec.role || ''))) {
      return NextResponse.json({ error: 'Only HR / Admin / Recruiter users can read posting feedback' }, { status: 403, headers: CORS });
    }

    const url = new URL(request.url);
    const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '50')));
    const rows = await db.auditLog.findMany({
      where: { action: FEEDBACK_ACTION, module: 'recruitment' },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, details: true, createdAt: true, userId: true },
    });

    const feedback = rows
      .map((r) => {
        try {
          const parsed = JSON.parse(r.details || '{}');
          return { id: r.id, ...parsed, createdAt: r.createdAt };
        } catch {
          return { id: r.id, rating: null, comment: r.details, createdAt: r.createdAt };
        }
      })
      .filter((f) => f && f.rating != null);

    return NextResponse.json({ feedback, count: feedback.length }, { headers: CORS });
  } catch (error) {
    console.error('GET /api/recruitment/posting-feedback error:', error);
    return NextResponse.json({ error: 'Could not load the feedback' }, { status: 500, headers: CORS });
  }
}
