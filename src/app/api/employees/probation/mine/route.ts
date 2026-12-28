/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle and review JSON payloads are consumed as any (same pattern as the sibling probation routes) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { parseProbationData, sanitizeProbationRatings, averageProbationRating, PROBATION_RATING_CRITERIA } from '@/lib/probation-workflow';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/**
 * GET /api/employees/probation/mine
 *
 * BUG_492 — the logged-in employee's own probation record:
 *
 *   outcome   — the FINALIZED review (confirm / extend / rejected /
 *               terminated): decision, effective date, per-criterion ratings,
 *               strengths, areas of improvement, reviewer remarks and the
 *               confirmation-letter document id. Only completed reviews are
 *               exposed — a review still moving through the approval chain is
 *               never shown as an outcome.
 *   current   — the review still in the approval chain (if any): status,
 *               stage, dates — never the ratings/remarks of a pending review.
 *   history   — earlier finalized reviews (brief).
 *
 * Consumed by My Profile → Probation (the /api/my-profile payload carries
 * the same `outcome` shape). The Employee access matrix row does not grant
 * the Probation module, so this route deliberately skips the module rule:
 * it only ever returns the caller's OWN employee record.
 */
export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const employee = await db.employee.findFirst({
      where: { userId: String((decoded as any).userId || '') },
      select: { id: true, employeeId: true, firstName: true, lastName: true, employeeStatus: true, dateOfJoining: true },
    });
    if (!employee) {
      return NextResponse.json({ error: 'Employee record not found for this account' }, { status: 404, headers: corsHeaders() });
    }

    const reviews = await db.performanceReview.findMany({
      where: { employeeId: employee.id, reviewCycle: 'Probation' },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    const startIsoOf = (pd: Record<string, any>) =>
      pd.probationStartDate || (employee.dateOfJoining ? new Date(employee.dateOfJoining).toISOString() : null);
    const endIsoOf = (pd: Record<string, any>) => {
      const startIso = startIsoOf(pd);
      const period = Number(pd.probationPeriod) || 0;
      if (!startIso || period <= 0) return null;
      try {
        const end = new Date(startIso);
        end.setMonth(end.getMonth() + period + Number(pd.extensionPeriod || 0));
        return end.toISOString();
      } catch { return null; }
    };
    const isFinalized = (r: any) =>
      ['completed', 'approved', 'rejected'].includes(String(r.status))
      || String(parseProbationData(r.comments)?.workflowStage || '').toLowerCase() === 'completed';
    const decisionOf = (status: string, pd: Record<string, any>): string => {
      if (status === 'rejected') return String(pd.decision || 'rejected').toLowerCase() === 'terminate' ? 'terminate' : 'rejected';
      const d = String(pd.decision || '').toLowerCase();
      return d || (status === 'completed' ? 'confirm' : 'pending');
    };
    const OUTCOME_LABEL: Record<string, string> = {
      confirm: 'Confirmed', extend: 'Probation extended', terminate: 'Employment terminated',
      terminated: 'Employment terminated', rejected: 'Review rejected', pending: 'Pending',
    };

    const shapeOutcome = (r: any) => {
      const pd = parseProbationData(r.comments);
      const ratings = sanitizeProbationRatings(pd.ratings);
      const decision = decisionOf(String(r.status), pd);
      const plainComments = r.comments && !String(r.comments).startsWith('{') ? String(r.comments) : null;
      return {
        reviewId: r.id,
        status: r.status,
        outcome: decision,
        outcomeLabel: OUTCOME_LABEL[decision] || decision,
        effectiveDate: pd.effectiveDate || (r.reviewDate ? new Date(r.reviewDate).toISOString() : null),
        decidedOn: pd.finalActionDate || (r.reviewDate ? new Date(r.reviewDate).toISOString() : null),
        probationStart: startIsoOf(pd),
        probationEnd: pd.revisedEndDate || endIsoOf(pd),
        probationPeriod: Number(pd.probationPeriod) || 0,
        extensionPeriod: Number(pd.extensionPeriod) || 0,
        ratings: PROBATION_RATING_CRITERIA.map(criterion => ({
          criterion,
          score: Number(ratings.find(x => x.criterion === criterion)?.score) || 0,
        })).filter(x => x.score > 0),
        averageScore: averageProbationRating(ratings) || Number(r.overallRating) || 0,
        strengths: r.strengths || pd.strengths || null,
        improvements: r.improvements || pd.improvements || null,
        remarks: pd.finalComments || pd.reviewComments || plainComments || null,
        confirmationLetterDocumentId: pd.confirmationLetter || null,
        employeeStatus: employee.employeeStatus || null,
      };
    };

    const outcomeRow = reviews.find(isFinalized);
    const currentRow = reviews.find((r: any) => !isFinalized(r) && ['pending', 'in_progress'].includes(String(r.status)));

    const outcome = outcomeRow ? shapeOutcome(outcomeRow) : null;
    const history = reviews
      .filter((r: any) => isFinalized(r) && r.id !== outcomeRow?.id)
      .map((r: any) => {
        const o = shapeOutcome(r);
        return { reviewId: o.reviewId, outcome: o.outcome, outcomeLabel: o.outcomeLabel, effectiveDate: o.effectiveDate, averageScore: o.averageScore };
      });

    let current: Record<string, unknown> | null = null;
    if (currentRow) {
      const pd = parseProbationData(currentRow.comments);
      const tierIndex = Number(pd.tierIndex) || 1;
      current = {
        reviewId: currentRow.id,
        status: currentRow.status,
        stage: String(pd.workflowStage || 'hr_review'),
        stageLabel: `In review — approval level ${tierIndex}`,
        submittedOn: currentRow.createdAt ? new Date(currentRow.createdAt).toISOString() : null,
        probationStart: startIsoOf(pd),
        probationEnd: pd.revisedEndDate || endIsoOf(pd),
        extensionPeriod: Number(pd.extensionPeriod) || 0,
      };
    }

    return NextResponse.json({
      employee: {
        id: employee.id,
        employeeId: employee.employeeId,
        name: `${employee.firstName || ''} ${employee.lastName || ''}`.trim(),
        employeeStatus: employee.employeeStatus || null,
      },
      outcome,
      current,
      history,
      hasOutcome: !!outcome,
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('GET /api/employees/probation/mine error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
