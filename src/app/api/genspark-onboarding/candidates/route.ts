/**
 * /api/genspark-onboarding/candidates — LIVE WIRING for the Ready-to-Onboard
 * queue actions that previously lived only in browser localStorage:
 *
 *   POST  → persist a manually added joiner ("Add Joiner Manually") as a
 *           PreboardingCandidate (status offer_accepted). It then flows
 *           through the standard preboarding → onboarding cascade and shows
 *           up in /api/genspark-onboarding/state candidates[] for everyone.
 *   PATCH → persist a queue status change (defer / withdraw / move back),
 *           mapped onto the PreboardingCandidate status state machine:
 *             Deferred  → 'deferred'  (stays in the queue, flagged)
 *             Withdrawn → 'withdrawn' (excluded from the live queue)
 *             Offer Accepted → 'offer_accepted'
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db, userId } = scope;

  try {
    const body = await request.json().catch(() => ({} as Record<string, unknown>));
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim();
    if (!name || !email) return goErr('name and email are required');

    // Department by name (optional — manual joiners may not map to a master)
    let departmentId: string | null = null;
    if (body.dept) {
      const rows = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Department" WHERE LOWER("name") = LOWER($1) LIMIT 1`,
        String(body.dept),
      ).catch(() => [])) as Array<{ id: string }>;
      departmentId = rows[0]?.id || null;
    }

    const meRows = (await db.$queryRawUnsafe(
      `SELECT ("firstName" || ' ' || "lastName") AS name FROM "Employee" WHERE "userId" = $1 LIMIT 1`,
      userId,
    ).catch(() => [])) as Array<{ name?: string }>;
    const by = meRows[0]?.name || 'HR';

    const id = `pbc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await db.$queryRawUnsafe(
      `INSERT INTO "PreboardingCandidate"
         ("id","candidateName","candidateEmail","candidatePhone","jobTitle",
          "departmentId","offeredSalary","currency","offerDate","joiningDate",
          "status","notes","backgroundCheckStatus","hrVerified","accountProvisioned",
          "itProvisioningStatus","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,'INR',NOW(),$8,
               'offer_accepted',$9,'pending',false,false,
               'pending',NOW(),NOW())`,
      id, name, email, String(body.phone || '') || null,
      String(body.title || '') || null, departmentId,
      Number(body.ctc) || null,
      body.doj ? new Date(String(body.doj)) : null,
      `Added manually by ${by}${body.recruiter ? ` (recruiter: ${body.recruiter})` : ''}${body.company ? ` · Company: ${body.company}` : ''}`,
    ).catch((e: Error & { message?: string }) => { throw new Error(`Candidate create failed: ${e.message}`); });

    return Response.json({ ok: true, id }, { headers: GO_CORS });
  } catch (err) {
    const e = err as Error & { message?: string };
    console.error('[genspark-onboarding/candidates POST]', e);
    return goErr(e.message || 'Failed to add joiner', 500);
  }
}

export async function PATCH(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;

  try {
    const body = await request.json().catch(() => ({} as Record<string, unknown>));
    const id = String(body.id || '');
    const status = String(body.status || '');
    if (!id) return goErr('id is required');

    // store status → PreboardingCandidate status state machine
    const map: Record<string, string> = {
      'Deferred': 'deferred',
      'Withdrawn': 'withdrawn',
      'Offer Accepted': 'offer_accepted',
    };
    const dbStatus = map[status];
    if (!dbStatus) return goErr(`Unsupported queue status: ${status}`);

    await db.$executeRawUnsafe(
      `UPDATE "PreboardingCandidate" SET "status" = $1, "notes" = COALESCE(NULLIF($2, ''), "notes"), "updatedAt" = NOW() WHERE "id" = $3`,
      dbStatus, String(body.reason || ''), id,
    ).catch((e: Error & { message?: string }) => { throw new Error(`Candidate update failed: ${e.message}`); });

    return Response.json({ ok: true }, { headers: GO_CORS });
  } catch (err) {
    const e = err as Error & { message?: string };
    console.error('[genspark-onboarding/candidates PATCH]', e);
    return goErr(e.message || 'Failed to update joiner status', 500);
  }
}
