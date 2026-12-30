/**
 * GET /api/interviews/feedback-approval
 *
 * Dynamic interview-feedback approval queue (recruiter decisions routed for
 * approval). Query params:
 *   ?interviewId=<id>   — requests for one interview (decision page banner)
 *   ?status=pending|approved|rejected|all  — filter (default: all)
 *   ?mine=1             — only requests I can currently act on (approver queue)
 *
 * Each row includes `canDecide` (can the CALLER sign at the current tier?)
 * plus the parsed tier chain and tier history.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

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

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const token = getTokenFromHeaders(req as unknown as Request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    // Ensure table (self-healing runtime table)
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "InterviewFeedbackApproval" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT,
      "interviewId" TEXT NOT NULL,
      "jobApplicationId" TEXT,
      "action" TEXT NOT NULL,
      "reason" TEXT,
      "nextRound" TEXT,
      "sendHoldEmail" TEXT,
      "tiers" TEXT NOT NULL,
      "currentTier" INT NOT NULL DEFAULT 1,
      "status" TEXT NOT NULL DEFAULT 'pending',
      "requestedById" TEXT,
      "requestedByName" TEXT,
      "requestedAt" TIMESTAMP(3) DEFAULT NOW(),
      "tierHistory" TEXT,
      "decidedById" TEXT,
      "decidedByName" TEXT,
      "decidedAt" TIMESTAMP(3),
      "decisionReason" TEXT,
      "executedAt" TIMESTAMP(3),
      "updatedAt" TIMESTAMP(3) DEFAULT NOW()
    )`).catch(() => null);

    const url = new URL(req.url);
    const interviewId = url.searchParams.get('interviewId');
    const statusFilter = url.searchParams.get('status') || 'all';
    const mineOnly = url.searchParams.get('mine') === '1';

    const where: string[] = [`("tenantId" = $1 OR "tenantId" IS NULL)`];
    const params: unknown[] = [String(decoded.tenantId || '')];
    if (interviewId) { where.push(`"interviewId" = $${params.length + 1}`); params.push(interviewId); }
    if (statusFilter !== 'all') { where.push(`"status" = $${params.length + 1}`); params.push(statusFilter); }
    // Requesters see their own requests; recruiters cannot see other recruiters' queues
    const role = String(decoded.role || '');
    if (role === 'recruiter' || role === 'recruiter_admin') {
      where.push(`"requestedById" = $${params.length + 1}`); params.push(String(decoded.userId || ''));
    }

    const rows = await db.$queryRawUnsafe(
      `SELECT r.*, i."round" AS "ivRound", i."status" AS "ivStatus", i."date" AS "ivDate",
              ja."candidateName" AS "ivCandidateName", ja."candidateEmail", jp."title" AS "jobTitle"
         FROM "InterviewFeedbackApproval" r
         LEFT JOIN "Interview" i ON i."id" = r."interviewId"
         LEFT JOIN "JobApplication" ja ON ja."id" = i."jobApplicationId"
         LEFT JOIN "JobPosting" jp ON jp."id" = ja."jobPostingId"
         WHERE ${where.join(' AND ')}
         ORDER BY r."requestedAt" DESC LIMIT 100`,
      ...params,
    ).catch(() => [] as any[]) as any[];

    const userRole = String(decoded.role || '');
    const userId = String(decoded.userId || '');
    const { rolesForApprovalTier } = await import('@/lib/recruitment-workflow');

    const enriched = (rows || []).map((r: any) => {
      let tiers: any[] = []; let history: any[] = [];
      try { tiers = JSON.parse(r.tiers || '[]'); } catch {}
      try { history = JSON.parse(r.tierHistory || '[]'); } catch {}
      const tier = (tiers || []).find((t: any) => Number(t.tier) === Number(r.currentTier || 1));
      let canDecide = false;
      if (r.status === 'pending' && tier) {
        if (tier.approverType === 'specific_user') canDecide = String(tier.approverUserId || '') === userId;
        else if (tier.approverType === 'department_head') canDecide = ['super_admin', 'tenant_admin', 'admin', 'hr_admin'].includes(userRole);
        else if (tier.approverType === 'reporting_manager') canDecide = false;
        else canDecide = rolesForApprovalTier(tier).roles.includes(userRole) || ['super_admin', 'tenant_admin'].includes(userRole);
      }
      return {
        ...r,
        tiers,
        tierHistory: history,
        currentTierLabel: tier?.label || tier?.approverType || `Tier ${r.currentTier}`,
        canDecide,
      };
    });

    const filtered = mineOnly ? enriched.filter(r => r.canDecide) : enriched;
    return NextResponse.json({ success: true, requests: filtered, count: filtered.length }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[feedback-approval GET] error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
