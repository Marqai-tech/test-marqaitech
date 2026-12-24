/**
 * Public Offer Acceptance API — candidate self-service (token-based, no auth)
 *
 *   GET  /api/offers/accept/[token]   — fetch offer details for the acceptance page
 *   POST /api/offers/accept/[token]   — accept or decline
 *        body: { action: 'accept' | 'decline', signatureName?, comments? }
 *
 * The token (Offer.accessToken) is minted when HR marks the offer as 'sent'.
 * Accepting records the candidate's typed full name as an e-signature and
 * notifies tenant admins.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { sendConfiguredEmail } from '@/lib/configured-email';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { sanitizeSignatureImage, SIGNATURE_SCHEMA_STATEMENTS } from '@/lib/signature';
import { ensureSchemaSynced } from '@/lib/schema-sync';

const PUBLIC_SELECT = {
  id: true,
  candidateName: true,
  candidateEmail: true,
  position: true,
  department: true,
  offeredSalary: true,
  offeredCurrency: true,
  offeredCTC: true,
  joiningDate: true,
  probationPeriod: true,
  reportingTo: true,
  status: true,
  generatedPdfUrl: true,
  sentAt: true,
  respondedAt: true,
  candidateSignature: true,
  candidateSignedAt: true,
  responseNotes: true,
  signatureData: true,
};

/**
 * C-21: After loading the offer via Prisma, fetch the runtime-added
 * `offerLetterUrl` column (HR-uploaded softcopy PDF) via RAW SQL. The column
 * is added with ALTER TABLE IF NOT EXISTS at runtime, so it's not in the
 * Prisma schema. The candidate-portal offers page and this public acceptance
 * page both use this field to render a Download button when HR has uploaded
 * a softcopy.
 */
async function fetchOfferLetterUrl(db: unknown, offerId: string): Promise<string | null> {
  try {
    const rows = await (db as { $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<Array<{ offerLetterUrl?: string | null }>> }).$queryRawUnsafe(
      `SELECT "offerLetterUrl" FROM "Offer" WHERE "id" = $1 LIMIT 1`,
      offerId,
    );
    return rows[0]?.offerLetterUrl || null;
  } catch {
    return null; // column may not exist yet
  }
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const db = await getDb(_req);
  try {
    const { token } = await params;
    const offer = await (db as any).offer?.findUnique({ where: { accessToken: token }, select: PUBLIC_SELECT });
    if (!offer) return NextResponse.json({ error: 'Offer link is invalid or has expired' }, { status: 404, headers: corsHeaders() });

    if (offer.status === 'sent' && offer.sentAt && Date.now() - new Date(offer.sentAt).getTime() >= 7 * 86400000) {
      await (db as any).offer.update({ where: { id: offer.id }, data: { status: 'expired' } }).catch(() => null);
      return NextResponse.json({ error: 'This offer has expired' }, { status: 410, headers: corsHeaders() });
    }

    // Tenant branding
    let companyName: string | null = null;
    try {
      const company = await (db as any).company?.findFirst({ select: { name: true } });
      companyName = company?.name || null;
    } catch { /* ignore */ }

    // C-21: surface the HR-uploaded offer-letter softcopy URL (if any) so the
    // public acceptance page can render a Download button.
    const offerLetterUrl = await fetchOfferLetterUrl(db, offer.id);
    if (offerLetterUrl) {
      (offer as { offerLetterUrl?: string | null }).offerLetterUrl = offerLetterUrl;
    }

    return NextResponse.json({ offer, companyName }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Offer accept GET error:', error);
    return NextResponse.json({ error: 'Failed to load offer' }, { status: 500, headers: corsHeaders() });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const db = await getDb(req);
  try {
    const { token } = await params;
    const body = await req.json();
    const action = String(body.action || '');
    if (!['accept', 'decline'].includes(action)) {
      return NextResponse.json({ error: 'action must be accept or decline' }, { status: 400, headers: corsHeaders() });
    }

    const offer = await (db as any).offer?.findUnique({ where: { accessToken: token } });
    if (!offer) return NextResponse.json({ error: 'Offer link is invalid or has expired' }, { status: 404, headers: corsHeaders() });
    if (offer.status === 'sent' && offer.sentAt && Date.now() - new Date(offer.sentAt).getTime() >= 7 * 86400000) {
      await (db as any).offer.update({ where: { id: offer.id }, data: { status: 'expired' } }).catch(() => null);
      if (offer.jobApplicationId) {
        await db.$executeRawUnsafe(`UPDATE "JobApplication" SET "status"='offer_expired', "updatedAt"=NOW() WHERE "id"=$1`, offer.jobApplicationId).catch(() => null);
      }
      return NextResponse.json({ error: 'This offer has expired' }, { status: 410, headers: corsHeaders() });
    }
    if (!['sent', 'approved'].includes(offer.status)) {
      return NextResponse.json({ error: `This offer can no longer be responded to (current status: ${offer.status})` }, { status: 400, headers: corsHeaders() });
    }
    if (action === 'accept' && !String(body.signatureName || '').trim()) {
      return NextResponse.json({ error: 'Please type your full name to sign the offer' }, { status: 400, headers: corsHeaders() });
    }
    // Hand-drawn pen signature from the SignaturePad — REQUIRED to accept.
    const signatureData = sanitizeSignatureImage(body.signatureData);
    if (action === 'accept' && !signatureData) {
      return NextResponse.json({ error: 'Please draw your signature in the signature pad to accept the offer' }, { status: 400, headers: corsHeaders() });
    }
    if (body.signatureData && !signatureData) {
      return NextResponse.json({ error: 'Invalid signature image — please draw your signature again' }, { status: 400, headers: corsHeaders() });
    }
    if (signatureData) await ensureSchemaSynced({ statements: SIGNATURE_SCHEMA_STATEMENTS });

    // C-014 fix: Require a decline reason when declining
    if (action === 'decline' && !String(body.comments || '').trim()) {
      return NextResponse.json({ error: 'A decline reason is required. Please tell us why you are declining this offer.' }, { status: 400, headers: corsHeaders() });
    }

    // C-010 fix: Concurrency-safe update — only update if status is still 'sent' or 'approved'
    const comments = body.comments ? sanitizeMultiLineText(String(body.comments), 500) : null;
    const newStatus = action === 'accept' ? 'accepted' : 'rejected';
    const updateData: Record<string, unknown> = {
      status: newStatus,
      respondedAt: new Date(),
    };
    if (comments) updateData.responseNotes = comments;
    if (action === 'accept' || action === 'decline') {
      updateData.candidateSignature = sanitizeMultiLineText(String(body.signatureName).trim(), 120);
      updateData.candidateSignedAt = new Date();
      updateData.esignProvider = 'internal_self_service';
      if (signatureData) updateData.signatureData = signatureData;
    }

    // C-010 fix: Atomic conditional update — reject if someone else already responded
    let updated;
    try {
      updated = await (db as any).offer?.updateMany({
        where: { id: offer.id, status: { in: ['sent', 'approved'] } },
        data: updateData,
      });
      if (!updated || updated.count === 0) {
        return NextResponse.json({ error: 'This offer has already been responded to. Please refresh the page.' }, { status: 409, headers: corsHeaders() });
      }
    } catch {
      // Fallback to unconditional update if updateMany not supported
      updated = await (db as any).offer.update({ where: { id: offer.id }, data: updateData });
    }

    // Offer acceptance is not employment activation. Keep the candidate in the
    // preboarding gate until HR initiates preboarding and BGV is passed.
    // C-22 fix: if the Offer has no jobApplicationId linked (e.g. it was created
    // manually from /offers without coming through the "Extend Offer" button),
    // fall back to finding the JobApplication by candidateEmail. This ensures
    // the candidate's status moves to 'offer_accepted' on accept, regardless of
    // how the offer was created.
    if (action === 'accept') {
      try {
        const offerRows = await db.$queryRawUnsafe(
          `SELECT "jobApplicationId", "candidateEmail" FROM "Offer" WHERE "id" = $1 LIMIT 1`,
          offer.id,
        ) as unknown as Array<{ jobApplicationId: string | null; candidateEmail: string | null }>;
        let jobAppId = offerRows[0]?.jobApplicationId;

        // Fallback: if no jobApplicationId linked, find the JobApplication by email
        if (!jobAppId && offerRows[0]?.candidateEmail) {
          try {
            const appRows = await db.$queryRawUnsafe(
              `SELECT "id" FROM "JobApplication" WHERE LOWER("candidateEmail") = LOWER($1) ORDER BY "updatedAt" DESC LIMIT 1`,
              offerRows[0].candidateEmail,
            ) as unknown as Array<{ id: string }>;
            if (appRows[0]?.id) {
              jobAppId = appRows[0].id;
              // Backfill the link on the Offer row so future lookups are direct
              await db.$executeRawUnsafe(
                `UPDATE "Offer" SET "jobApplicationId" = $1 WHERE "id" = $2`,
                jobAppId, offer.id,
              ).catch(() => null);
              console.log(`[Offer Accept] Backfilled jobApplicationId=${jobAppId} on offer ${offer.id} via email lookup`);
            }
          } catch (e) {
            console.warn('[Offer Accept] Email-based JobApplication lookup failed:', e instanceof Error ? e.message : e);
          }
        }

        if (jobAppId) {
          await db.$executeRawUnsafe(
            `UPDATE "JobApplication" SET "status" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
            action === 'accept' ? 'offer_accepted' : 'offer_declined',
            jobAppId,
          );
          console.log(`[Offer Accept] JobApplication ${jobAppId} status set to '${action === 'accept' ? 'offer_accepted' : 'offer_declined'}'`);
        } else {
          console.warn(`[Offer Accept] No JobApplication found for offer ${offer.id} (candidateEmail=${offerRows[0]?.candidateEmail || 'N/A'}) — auto-hire skipped`);
        }
      } catch (e) {
        console.warn('[Offer Accept] Failed to update JobApplication status to hired (non-fatal):', e instanceof Error ? e.message : e);
      }

      // C-23: Sync referral status (candidate hired → referral hired + bonus ₹5000).
      // Use the offer's candidateEmail directly (already loaded above at line 107).
      const syncCandidateEmail = (offer as Record<string, unknown>).candidateEmail as string || '';
      if (syncCandidateEmail) {
        try {
          const { syncReferralStatus } = await import('@/lib/referral-sync');
          const origin = (() => { try { return new URL(req.url).origin; } catch { return ''; } })();
          await syncReferralStatus(db, '', syncCandidateEmail, 'hired', (offer as Record<string, unknown>).position as string || 'the position', { origin });
        } catch (e) {
          console.warn('[Offer Accept] Referral sync failed (non-fatal):', e instanceof Error ? e.message : e);
        }
      }
    }

    // Notify tenant admins + HR
    try {
      // Tenant resolution (same pattern as the Notification Center block below)
      const { getPlatformDb } = await import('@/lib/tenant-db');
      const slugAcc0 = req.headers.get('x-tenant-slug') || new URL(req.url).searchParams.get('tenant') || '';
      const tenantAcc0 = slugAcc0 ? await getPlatformDb().tenant.findUnique({ where: { slug: slugAcc0 }, select: { id: true } }) : null;
      const tenantIdAcc = tenantAcc0?.id || '';
      const admins = await (db as any).user.findMany({
        where: { role: { in: ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin'] }, status: 'active' },
        select: { id: true, email: true },
        take: 20,
      });
      const label = action === 'accept' ? 'accepted' : 'declined';
      // C-27 FIX: use `offer` (the original findUnique result) instead of `updated`
      // (which is a {count:N} object from updateMany — all fields are undefined)
      const candidateName = offer.candidateName || 'Candidate';
      const position = offer.position || 'the position';
      for (const a of admins) {
        try {
          await (db as any).notification.create({
            data: {
              userId: a.id,
              title: `Offer ${label} — ${candidateName}`,
              message: `${candidateName} has ${label} the offer for the ${position} position.${comments ? `\n\nCandidate comments: ${comments}` : ''}`,
              type: action === 'accept' ? 'success' : 'warning',
              category: 'recruitment',
              link: '/offers',
              isRead: false,
              isEmailSent: false,
            },
          }).catch(() => null);
          // Also send email to HR/admin — template-driven (Notification Center)
          if (a.email) {
            try {
              await sendConfiguredEmail({
                db, tenantId: tenantIdAcc,
                module: 'recruitment',
                eventKey: action === 'accept' ? 'recruitment.offer.accepted' : 'recruitment.offer.declined',
                to: a.email,
                vars: {
                  Candidate_Name: candidateName,
                  Position: position,
                  Reason: comments || '',
                },
                entityType: 'offer', entityId: offer.id, entityLink: '/offers',
                status: action === 'accept' ? 'approved' : 'warning',
              }).catch(() => null);
            } catch { /* non-fatal */ }
          }
        } catch { /* non-critical */ }
      }
    } catch { /* non-critical */ }

    // ─── Notification Center (Task 36): offer accepted → recruiter/HR + IT provisioning ───
    try {
      const { getPlatformDb } = await import('@/lib/tenant-db');
      const platformDbAcc = getPlatformDb();
      // C-27 FIX: use `req` (the function parameter) not `_req` (the old GET handler param name)
      const slugAcc = req.headers.get('x-tenant-slug') || new URL(req.url).searchParams.get('tenant') || '';
      const tenantAcc = slugAcc ? await platformDbAcc.tenant.findUnique({ where: { slug: slugAcc }, select: { id: true } }) : null;
      if (tenantAcc?.id) {
        const { dispatchNotification, resolveRoleRecipients } = await import('@/lib/notification-center');
        // C-27 FIX: use `offer` object (not `updated` which is {count:N})
        const candidateName = offer.candidateName || '';
        const position = offer.position || '';
        const department = (offer as Record<string, unknown>).department as string || '—';
        const joiningDate = offer.joiningDate ? new Date(offer.joiningDate as string).toLocaleDateString('en-IN') : 'TBD';
        if (action === 'accept') {
          const hrIds = await resolveRoleRecipients(db, ['admin', 'hr_admin', 'company_hr_admin', 'hr_manager', 'tenant_admin', 'ceo'], 10);
          const itIds = await resolveRoleRecipients(db, ['it_admin', 'it_support', 'admin', 'system_admin'], 10);
          await dispatchNotification({
            tenantId: tenantAcc.id,
            module: 'recruitment',
            eventKey: 'recruitment.offer.accepted',
            recipients: Array.from(new Set([...hrIds, ...itIds])).map((uid) => ({ userId: uid })),
            vars: {
              Candidate_Name: candidateName,
              Position: position,
              Department: department,
              Joining_Date: joiningDate,
            },
            entity: { type: 'offer', id: offer.id, link: '/offers' },
            origin: new URL(req.url).origin,
          });
        } else {
          const hrIds = await resolveRoleRecipients(db, ['admin', 'hr_admin', 'company_hr_admin', 'hr_manager', 'tenant_admin', 'ceo'], 10);
          await dispatchNotification({
            tenantId: tenantAcc.id,
            module: 'recruitment',
            eventKey: 'recruitment.offer.declined',
            recipients: hrIds.map((uid) => ({ userId: uid })),
            vars: {
              Candidate_Name: candidateName,
              Position: position,
              Reason: comments || '—',
            },
            entity: { type: 'offer', id: offer.id, link: '/offers' },
            origin: new URL(req.url).origin,
          });
        }
      }
    } catch { /* non-critical */ }

    return NextResponse.json({
      message: action === 'accept' ? 'Offer accepted. Welcome aboard!' : 'Offer declined. Thank you for your response.',
      offer: {
        id: updated.id, status: updated.status, respondedAt: updated.respondedAt,
        candidateSignature: updated.candidateSignature, candidateSignedAt: updated.candidateSignedAt,
        signatureData: updated.signatureData || null,
      },
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Offer accept POST error:', error);
    return NextResponse.json({ error: 'Failed to record your response' }, { status: 500, headers: corsHeaders() });
  }
}
