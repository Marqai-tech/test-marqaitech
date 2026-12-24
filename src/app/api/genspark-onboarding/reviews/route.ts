/**
 * /api/genspark-onboarding/reviews — Screen 10 Follow-up reviews.
 * GET  → review cadence descriptor + review rows.
 * POST → schedule review / reschedule a missed review.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const reviews = await db.gOReview.findMany({ orderBy: { date: 'asc' } });
    const employees = await db.gOEmployee.findMany();
    const byId = new Map(employees.map(e => [e.goId, e]));
    const now = new Date();
    const weekAhead = new Date(now.getTime() + 7 * 86400000);

    return Response.json({
      kpis: {
        dueThisWeek: reviews.filter(r => r.date >= now && r.date <= weekAhead && r.status === 'Scheduled').length,
        completed30: reviews.filter(r => r.status === 'Completed').length,
        missed: reviews.filter(r => r.status === 'Missed').length,
        avgSentiment: 4.3,
      },
      cadence: [
        { day: 'Day 7', type: 'Pulse survey', who: 'Employee' },
        { day: 'Day 15', type: 'Check-in', who: 'HR' },
        { day: 'Day 30', type: 'Review', who: 'Manager + Employee' },
        { day: 'Day 60', type: 'Review', who: 'Manager' },
        { day: 'Day 90', type: 'Probation review', who: 'Manager + HR' },
      ],
      reviews: reviews.map(r => ({
        id: r.id, employeeGoId: r.employeeGoId,
        employee: byId.get(r.employeeGoId)?.name ?? r.employeeGoId,
        day: byId.get(r.employeeGoId)?.day ?? 0,
        reviewType: r.reviewType, reviewerType: r.reviewerType, reviewer: r.reviewer,
        date: r.date.toISOString(), status: r.status,
      })),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-reviews GET]', err);
    return goErr('Failed to load reviews', 500);
  }
}

interface Body {
  action: 'schedule' | 'reschedule';
  employeeGoId?: string;
  reviewType?: string;
  reviewerType?: string;
  reviewer?: string;
  date?: string;
  reviewId?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;

    if (body.action === 'schedule') {
      if (!body.employeeGoId || !body.date) return goErr('employeeGoId and date are required');
      const r = await db.gOReview.create({
        data: {
          employeeGoId: body.employeeGoId,
          reviewType: body.reviewType || '30-day review',
          reviewerType: body.reviewerType || 'Manager',
          reviewer: body.reviewer || 'Manager',
          date: new Date(body.date),
          status: 'Scheduled',
        },
      });
      return Response.json({ ok: true, id: r.id }, { headers: GO_CORS });
    }

    if (body.action === 'reschedule') {
      if (!body.reviewId || !body.date) return goErr('reviewId and date are required');
      await db.gOReview.update({
        where: { id: body.reviewId },
        data: { date: new Date(body.date), status: 'Scheduled' },
      });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-reviews POST]', err);
    return goErr('Failed to perform action', 500);
  }
}
