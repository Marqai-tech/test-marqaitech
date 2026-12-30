/**
 * 3Boxes HRMS — Job approval chain engine (shared by job create/update and
 * the /api/recruitment/job-approval route).
 *
 * Mirrors the requisition approval engine: a tenant-configured, ordered tier
 * list (JobApprovalWorkflowConfig) decides who must approve a job posting
 * before it goes live. While pending, JobPosting.status = 'pending_approval'
 * and jobApprovalStatus tracks the tier walk:
 *   pending → tier_<n>_approved → approved | rejected
 *
 * Column-safety: all JobPosting approval columns are additive — the
 * ensureJobApprovalColumns() guard creates them at runtime (P2022 guard, same
 * pattern as the hiringTeam column) so tenants that haven't been synced yet
 * keep working.
 */
import {
  resolveJobApprovalConfig,
  canApproveAtApprovalTier,
  approvalTierIndexToStatus,
  approvalStatusToTierIndex,
  rolesForApprovalTier,
  RequisitionApprovalTier,
  JobApprovalWorkflowConfig,
} from '@/lib/recruitment-workflow';

export type { JobApprovalWorkflowConfig };

let columnsEnsured = false;
let legacyReleased = false;

/** Runtime additive-column guard (Postgres only — cheap IF NOT EXISTS). */
export async function ensureJobApprovalColumns(db: Record<string, any>): Promise<void> {
  if (columnsEnsured) return;
  const statements = [
    `ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS "jobApprovalStatus" TEXT`,
    `ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS "jobApprovalChain" TEXT`,
    `ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS "jobApprovalRemarks" TEXT`,
    `ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS "jobApprovedAt" TIMESTAMP(3)`,
    // Fix-6 (2026-12): scheduled publishing — when the recruiter picks
    // "Schedule" instead of "Right away", the posting is stored with
    // status 'scheduled' and goLiveAt = the chosen slot. This release pass
    // (run on every recruitment GET) flips it to 'open' once the slot
    // arrives, so the schedule is REAL, not cosmetic.
    `ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS "goLiveAt" TIMESTAMP(3)`,
  ];
  for (const sql of statements) {
    try {
      await db.$executeRawUnsafe(sql);
    } catch {
      /* SQLite (local dev) or already exists — non-fatal */
    }
  }
  columnsEnsured = true;
}

/**
 * Fix-6 / QA-2026-12-30 (user requirement): flip scheduled postings whose
 * go-live moment has arrived to 'open' — and NOTIFY the Hiring Manager,
 * Requester and HR Team that the job is live.
 *
 * Previously this ran at most ONCE per server instance (`scheduledReleased`
 * flag) and only from the AUTHENTICATED /api/recruitment GET — so a job
 * scheduled through the careers-facing window never went live on the
 * Career Portal: the public /api/public/jobs endpoint (the careers page's
 * only data source) never called the release pass. Now:
 *   • the gate is removed — every call is a cheap indexed UPDATE / findMany;
 *   • the pass is ALSO invoked from GET /api/public/jobs (careers portal);
 *   • each flip stamps postedDate = release moment (truthful "posted just now")
 *     and fires the go-live notification (recruitment.job.posted) to hiring
 *     manager + requester + HR team with the Job Title and Job ID.
 */
export async function releaseDueScheduledPostings(db: Record<string, any>): Promise<void> {
  let due: Array<Record<string, any>> = [];
  try {
    due = await (db as any).jobPosting.findMany({
      where: { status: 'scheduled', goLiveAt: { lte: new Date() } },
      include: {
        department: { select: { id: true, name: true } },
      },
    });
  } catch {
    // Prisma client without the goLiveAt column (pre-sync tenant) — raw fallback
    try {
      const rows = await db.$queryRawUnsafe(
        `SELECT jp."id" FROM "JobPosting" jp
          WHERE jp."status" = 'scheduled' AND jp."goLiveAt" IS NOT NULL AND jp."goLiveAt" <= NOW()`,
      ) as any[];
      due = rows.map((r) => ({ id: r.id }));
    } catch { return; }
  }
  for (const posting of due) {
    try {
      await db.jobPosting.update({
        where: { id: posting.id },
        data: { status: 'open', postedDate: new Date() },
      });
    } catch {
      try {
        await db.$executeRawUnsafe(
          `UPDATE "JobPosting" SET "status" = 'open', "postedDate" = NOW() WHERE "id" = $1 AND "status" = 'scheduled'`,
          posting.id,
        );
      } catch { continue; }
    }
    try {
      await notifyJobGoneLive(db, { ...posting, status: 'open' }, 'Automatic schedule');
    } catch { /* notification failures must never break the release */ }
  }
}

/** The human-facing Job ID shown to recruiters and candidates: JOB-<requisitionId>. */
export function resolveJobPublicCode(job: { id: string; requisitionId?: string | null; requisition?: { requisitionId?: string | null } | null }): string {
  const reqCode = job.requisition?.requisitionId || null;
  if (reqCode) return `JOB-${reqCode}`;
  return `JOB-${job.id.slice(-8).toUpperCase()}`;
}

/**
 * QA 2026-12-30 (user requirement #5): when a job posting goes live on the
 * Career Portal, automatically notify the Hiring Manager, the Requester and
 * the HR Team that the job has been successfully published — including the
 * Job Title and Job ID. Used by BOTH publish paths: the recruiter's
 * "Publish now" (PUT status → open) and the automatic scheduled release
 * (releaseDueScheduledPostings). Non-fatal by design.
 */
export async function notifyJobGoneLive(
  db: Record<string, any>,
  job: { id: string; title?: string | null; department?: { name?: string | null } | null; departmentId?: string | null; requisitionId?: string | null; requisition?: { requisitionId?: string | null } | null },
  publishedBy: string,
): Promise<void> {
  try {
    const tenantIdRow = await db.$queryRawUnsafe(
      `SELECT cg."tenantId" FROM "JobPosting" jp
         JOIN "Department" d ON d."id" = jp."departmentId"
         JOIN "Company" c ON c."id" = d."companyId"
         JOIN "CompanyGroup" cg ON cg."id" = c."companyGroupId"
        WHERE jp."id" = $1 LIMIT 1`,
      job.id,
    ).catch(() => [] as any[]) as Array<{ tenantId?: string }>;
    const tenantId = tenantIdRow[0]?.tenantId;
    if (!tenantId) return;

    // Resolve the requisition's hiring manager + assigned recruiter + requester.
    let hiringManagerId: string | null = null;
    let assignedRecruiterId: string | null = null;
    let requesterUserId: string | null = null;
    const reqId = job.requisitionId || null;
    if (reqId) {
      const reqRows = await db.$queryRawUnsafe(
        `SELECT "hiringManagerId", "assignedRecruiterId" FROM "Requisition" WHERE "id" = $1 LIMIT 1`,
        reqId,
      ).catch(() => [] as any[]) as Array<{ hiringManagerId?: string | null; assignedRecruiterId?: string | null }>;
      hiringManagerId = reqRows[0]?.hiringManagerId || null;
      assignedRecruiterId = reqRows[0]?.assignedRecruiterId || null;
      // Requester = the user who RAISED the requisition (audit-trail creator,
      // same resolution the requisitions list uses for requesterName).
      try {
        const creatorRows = await db.$queryRawUnsafe(
          `SELECT al."userId" FROM "AuditLog" al
            WHERE al."module" = 'recruitment'
              AND al."action" IN ('CREATE_REQUISITION', 'SUBMIT_REQUISITION')
              AND al."details" ILIKE '%' || (SELECT "requisitionId" FROM "Requisition" WHERE "id" = $1 LIMIT 1) || '%'
              AND al."userId" IS NOT NULL
            ORDER BY al."createdAt" ASC LIMIT 1`,
          reqId,
        ).catch(() => [] as any[]) as Array<{ userId?: string | null }>;
        requesterUserId = creatorRows[0]?.userId || null;
      } catch { /* non-fatal */ }
    }

    // HR Team = every active HR/Admin user in the tenant.
    const hrTeam = await db.user.findMany({
      where: { tenantId, role: { in: ['hr_admin', 'company_hr_admin', 'admin', 'tenant_admin', 'super_admin', 'ceo'] }, status: 'active' },
      select: { id: true },
    }).catch(() => [] as Array<{ id: string }>);

    // Candidate recipients may carry Employee ids (hiring manager) — map
    // Employee.id → User.id, keep User ids as-is, then dedupe.
    const directIds = Array.from(new Set([hiringManagerId, assignedRecruiterId, requesterUserId].filter((v): v is string => !!v)));
    const userIds = new Set<string>(hrTeam.map((u: { id: string }) => u.id));
    if (directIds.length > 0) {
      const rows = await db.$queryRawUnsafe(
        `SELECT "id", "userId" FROM "User" WHERE "id" = ANY($1::text[])`,
        directIds,
      ).catch(() => [] as any[]) as Array<{ id: string; userId?: null }>;
      const foundUserIds = new Set(rows.map((r) => r.id));
      for (const id of directIds) if (foundUserIds.has(id)) userIds.add(id);
      const missing = directIds.filter((id) => !foundUserIds.has(id));
      if (missing.length > 0) {
        const empRows = await db.$queryRawUnsafe(
          `SELECT e."id", u."id" AS "userId" FROM "Employee" e LEFT JOIN "User" u ON u."id" = e."userId" WHERE e."id" = ANY($1::text[])`,
          missing,
        ).catch(() => [] as any[]) as Array<{ id: string; userId?: string | null }>;
        for (const r of empRows) if (r.userId) userIds.add(r.userId);
      }
    }

    if (userIds.size === 0) {
      console.warn('[notifyJobGoneLive] no recipients resolved (hiringManager/recruiter/requester/hrTeam empty) for job', job.id);
      return;
    }
    const { dispatchNotification } = await import('@/lib/notification-center');
    const dispatch = await dispatchNotification({
      tenantId,
      module: 'recruitment',
      eventKey: 'recruitment.job.posted',
      recipients: Array.from(userIds).map((userId) => ({ userId })),
      vars: {
        Job_Title: job.title || 'Untitled position',
        Job_ID: resolveJobPublicCode(job as { id: string }),
        Department: job.department?.name || '—',
        Published_By: publishedBy,
      },
      entity: { type: 'job_posting', id: job.id, link: `/recruitment/${job.id}` },
    }).catch((e: Error) => ({ eventKey: 'recruitment.job.posted', module: 'recruitment', deliveries: [], skipped: `dispatch threw: ${e?.message}` }) as any);
    console.log('[notifyJobGoneLive] dispatch result:', JSON.stringify({ skipped: dispatch?.skipped, deliveries: dispatch?.deliveries }));
  } catch (e) {
    // QA 2026-12-30 (local verify): silent swallow made a broken helper
    // undiagnosable (go-live notifications silently vanished). Log, but
    // still never break the publish.
    console.error('[notifyJobGoneLive] failed (non-fatal):', (e as Error)?.message, (e as Error)?.stack?.split('\n')[1]);
  }
}

/**
 * One-time release of postings stranded by the REMOVED job-posting approval
 * flow (2026-12: job postings created from an approved requisition no longer
 * go through a second approval — the requisition's approval is their
 * authorization). Rows stuck in 'pending_approval' would otherwise sit in a
 * queue that no longer exists, so they are released as live/open postings.
 * Cheap and idempotent: a no-op when no rows match.
 */
export async function releaseLegacyPendingApprovals(db: Record<string, any>): Promise<void> {
  if (legacyReleased) return;
  legacyReleased = true;
  try {
    await db.$executeRawUnsafe(
      `UPDATE "JobPosting"
          SET "status" = 'open',
              "jobApprovalStatus" = 'approved',
              "jobApprovedAt" = COALESCE("jobApprovedAt", NOW())
        WHERE "status" = 'pending_approval'`,
    );
  } catch {
    /* non-fatal — columns may not exist on an old tenant */
  }
}

/** Resolve the job's hiring manager (first hiring_manager in the team JSON). */
export function resolveJobHiringManagerId(job: { hiringTeam?: string | null }): string | null {
  try {
    if (!job.hiringTeam) return null;
    const team = typeof job.hiringTeam === 'string' ? JSON.parse(job.hiringTeam) : job.hiringTeam;
    if (!Array.isArray(team)) return null;
    const lead = team.find((m: Record<string, unknown>) => m?.role === 'hiring_manager' && m?.id);
    return (lead?.id as string) || null;
  } catch {
    return null;
  }
}

/** Resolve a department head login user id (Department.headId → Employee → User). */
export async function resolveDepartmentHeadUserIdForJob(db: Record<string, any>, departmentId: string | null | undefined): Promise<string | null> {
  if (!departmentId) return null;
  try {
    const rows = await db.$queryRawUnsafe(
      `SELECT u."id" AS "userId" FROM "Department" d
         JOIN "Employee" e ON e."id" = d."headId"
         LEFT JOIN "User" u ON u."id" = e."userId"
        WHERE d."id" = $1 LIMIT 1`,
      departmentId,
    ) as any[];
    return rows[0]?.userId || null;
  } catch {
    return null;
  }
}

export interface JobTierContext {
  chain: RequisitionApprovalTier[];
  currentIndex: number;       // 0-based tier the job is waiting on
  currentTier: RequisitionApprovalTier | null;
}

/** Parse the job's frozen approval chain and compute the waiting tier. */
export function jobApprovalContext(job: { jobApprovalChain?: string | null; jobApprovalStatus?: string | null }): JobTierContext | null {
  let chain: RequisitionApprovalTier[] = [];
  try {
    const raw = job.jobApprovalChain ? (typeof job.jobApprovalChain === 'string' ? JSON.parse(job.jobApprovalChain) : job.jobApprovalChain) : null;
    if (Array.isArray(raw) && raw.length > 0) chain = raw;
  } catch {
    return null;
  }
  if (chain.length === 0) return null;
  const done = approvalStatusToTierIndex(job.jobApprovalStatus);
  if (done >= chain.length) return null; // already approved
  return { chain, currentIndex: done, currentTier: chain[done] };
}

/** Can this user approve the job's CURRENT tier? */
export async function canUserApproveJob(
  db: Record<string, any>,
  job: { jobApprovalChain?: string | null; jobApprovalStatus?: string | null; departmentId?: string | null; hiringTeam?: string | null },
  user: { role: string; userId: string },
): Promise<boolean> {
  const ctx = jobApprovalContext(job);
  if (!ctx || !ctx.currentTier) return false;
  const deptHeadId = ctx.currentTier.approverType === 'department_head'
    ? await resolveDepartmentHeadUserIdForJob(db, job.departmentId)
    : null;
  return canApproveAtApprovalTier(
    ctx.currentTier,
    user.role,
    user.userId,
    resolveJobHiringManagerId(job),
    deptHeadId,
  );
}

/** Notify every user who can act on the given tier (role lists / specific user / dept head). */
export async function notifyTierApprovers(
  db: Record<string, any>,
  tenantId: string,
  job: { id: string; title: string; departmentId?: string | null },
  tier: RequisitionApprovalTier,
): Promise<void> {
  try {
    const { createNotification } = await import('@/lib/notifications');
    const { roles, specificUserId } = rolesForApprovalTier(tier);
    const targets: Array<{ id: string }> = [];
    if (roles.length > 0) {
      const rows = await (db as any).user.findMany({
        where: { tenantId, role: { in: roles } },
        select: { id: true },
      });
      targets.push(...rows);
    }
    if (specificUserId) {
      const row = await (db as any).user.findUnique({ where: { id: specificUserId }, select: { id: true } });
      if (row) targets.push(row);
    }
    if (tier.approverType === 'department_head' && job.departmentId) {
      const headUserId = await resolveDepartmentHeadUserIdForJob(db, job.departmentId);
      if (headUserId && !targets.some(t => t.id === headUserId)) {
        targets.push({ id: headUserId });
      }
    }
    const tierLabel = tier.label || tier.approverType.replace(/_/g, ' ');
    for (const t of targets) {
      await createNotification({
        tenantId,
        userId: t.id,
        title: 'Job Approval Required',
        message: `Job posting "${job.title}" is waiting for your approval (${tierLabel}).`,
        type: 'info',
        category: 'recruitment',
        link: `/recruitment/${job.id}`,
      }).catch(() => null);
    }
  } catch {
    /* notification failures must never break the approval flow */
  }
}

/** Notify the job's owner (hiring manager, else HR admins) that the posting was returned. */
export async function notifyJobReturned(
  db: Record<string, any>,
  tenantId: string,
  job: { id: string; title: string; departmentId?: string | null; hiringTeam?: string | null },
  reason: string,
): Promise<void> {
  try {
    const { createNotification } = await import('@/lib/notifications');
    const targets: Array<{ id: string }> = [];
    // Hiring team ids are employee ids — map Employee.userId → User.
    const managerEmployeeId = resolveJobHiringManagerId(job);
    if (managerEmployeeId) {
      try {
        const rows = await db.$queryRawUnsafe(
          `SELECT u."id" AS "userId" FROM "Employee" e LEFT JOIN "User" u ON u."id" = e."userId" WHERE e."id" = $1 LIMIT 1`,
          managerEmployeeId,
        ) as Array<{ userId?: string | null }>;
        if (rows[0]?.userId) targets.push({ id: rows[0].userId });
      } catch { /* fall through to HR admins */ }
    }
    if (targets.length === 0) {
      const hrRows = await db.user.findMany({
        where: { tenantId, role: { in: ['super_admin', 'tenant_admin', 'admin', 'hr_admin', 'company_hr_admin'] } },
        select: { id: true },
      });
      targets.push(...hrRows);
    }
    for (const t of targets) {
      await createNotification({
        tenantId,
        userId: t.id,
        title: 'Job Posting Returned for Correction',
        message: `Job posting "${job.title}" was returned. Please review the reason, update it and resubmit. Reason: ${reason}`,
        type: 'warning',
        category: 'recruitment',
        link: `/recruitment/${job.id}`,
      }).catch(() => null);
    }
  } catch {
    /* notification failures must never break the approval flow */
  }
}

/**
 * Submit a job for approval: freeze the configured chain, set status to
 * 'pending_approval' + jobApprovalStatus 'pending', and notify Tier 1.
 * Returns the update data to persist (caller writes it).
 */
export async function submitJobForApproval(
  db: Record<string, any>,
  tenantId: string,
  job: { id: string; title: string; departmentId?: string | null },
  config: JobApprovalWorkflowConfig,
): Promise<Record<string, unknown>> {
  const tiers = config.tiers.map((t, i) => ({ ...t, tier: i + 1 }));
  const data = {
    status: 'pending_approval',
    jobApprovalStatus: 'pending',
    jobApprovalChain: JSON.stringify(tiers),
    jobApprovalRemarks: null as string | null,
    jobApprovedAt: null as Date | null,
  };
  await notifyTierApprovers(db, tenantId, job, tiers[0]);
  return data;
}

/** Apply an approve/reject/return action and return the resulting update data. */
export async function applyJobApprovalAction(
  db: Record<string, any>,
  tenantId: string,
  job: { id: string; title: string; departmentId?: string | null; jobApprovalChain?: string | null; jobApprovalStatus?: string | null },
  action: 'approve' | 'reject' | 'return',
  remarks: string | null,
  approverName: string,
): Promise<{ data: Record<string, unknown>; final: boolean }> {
  const ctx = jobApprovalContext(job);
  if (!ctx) throw new Error('Job is not awaiting approval');
  if (action === 'return') {
    // Mirrors the requisition return flow: the posting goes back to the
    // requester with a MANDATORY reason. Editing + saving it resubmits the
    // posting into the approval chain (see PUT /api/recruitment/[id]).
    await db.auditLog.create({
      data: {
        userId: null,
        action: 'JOB_APPROVAL_RETURNED',
        module: 'recruitment',
        details: `Job posting "${job.title}" returned for correction by ${approverName} — reason: ${remarks || 'N/A'}`,
      },
    }).catch(() => null);
    await notifyJobReturned(db, tenantId, job, remarks || '');
    return {
      data: {
        jobApprovalStatus: 'returned',
        jobApprovalRemarks: remarks,
      },
      final: false,
    };
  }
  const total = ctx.chain.length;
  if (action === 'reject') {
    return {
      data: {
        jobApprovalStatus: 'rejected',
        jobApprovalRemarks: remarks,
      },
      final: true,
    };
  }
  const done = ctx.currentIndex + 1;
  const tierLabel = ctx.currentTier?.label || ctx.currentTier?.approverType || '';
  if (done >= total) {
    // Final tier — publish the job
    await (db as any).auditLog.create({
      data: {
        userId: null,
        action: 'JOB_APPROVED_FINAL',
        module: 'recruitment',
        details: `Job posting "${job.title}" approved by ${approverName}${remarks ? ` — ${remarks}` : ''}`,
      },
    }).catch(() => null);
    return {
      data: {
        status: 'open',
        jobApprovalStatus: 'approved',
        jobApprovalRemarks: remarks,
        jobApprovedAt: new Date(),
      },
      final: true,
    };
  }
  const nextStatus = approvalTierIndexToStatus(done, total);
  await notifyTierApprovers(db, tenantId, job, ctx.chain[done]);
  await (db as any).auditLog.create({
    data: {
      userId: null,
      action: 'JOB_APPROVAL_TIER',
      module: 'recruitment',
      details: `Job "${job.title}": ${tierLabel} approved by ${approverName}; next tier ${ctx.chain[done]?.label || ctx.chain[done]?.approverType}`,
    },
  }).catch(() => null);
  return {
    data: {
      jobApprovalStatus: nextStatus,
      jobApprovalRemarks: remarks,
    },
    final: false,
  };
}
