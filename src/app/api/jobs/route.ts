import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';

/**
 * Jobs API — backed by the real JobPosting model (the legacy `Job` model was
 * never part of the current Prisma schema; the old fabricated demo fallback
 * that used to live in the catch block has been REMOVED — GOLDEN RULE:
 * no sample data may ever be returned, callers get real tenant data or an
 * empty list / explicit error instead).
 */
export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const url = new URL(req.url);
    const status = url.searchParams.get('status');
    const department = url.searchParams.get('department');
    const companyId = url.searchParams.get('companyId');
    const search = url.searchParams.get('search');
    const page = parseInt(url.searchParams.get('page') || '1');
    const limit = Math.min(parseInt(url.searchParams.get('limit') || '20'), 100);
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (companyId) where.department = { companyId };
    if (department) where.department = { ...((where.department as object) || {}), name: { contains: department } };
    if (search) {
      where.OR = [
        { title: { contains: search } },
        { position: { contains: search } },
        { location: { contains: search } },
      ];
    }

    const [rows, total] = await Promise.all([
      db.jobPosting.findMany({
        where,
        skip,
        take: limit,
        orderBy: { postedDate: 'desc' },
        include: {
          department: { select: { id: true, name: true, companyId: true } },
          _count: { select: { applications: true } },
        },
      }),
      db.jobPosting.count({ where }),
    ]);

    return NextResponse.json({
      data: rows,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error('Jobs GET error:', error);
    // NO demo fallback — return a real error so callers never render fake data
    return NextResponse.json({ error: 'Failed to load jobs' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const db = await getDb(req);
  try {
    // Task 165: require auth for creating job postings
    const { verifyToken, getTokenFromHeaders } = await import('@/lib/auth');
    const token = getTokenFromHeaders(req as unknown as Request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const body = await req.json();
    let {
      title, description, requirements, departmentId, location,
      type, experience, salary, closingDate, vacancies, status,
      requisitionId, interviewPlan, // Task 165: link to approved requisition
    } = body;

    // Task 165 + E2E audit: when requisitionId is provided the requisition is
    // the source of truth — the posting must be created in the requisition's
    // department (auto-map) and inherit its data where the caller omitted it.
    if (requisitionId) {
      let reqRows0: any[] = [];
      try {
        reqRows0 = await db.$queryRawUnsafe(
          `SELECT * FROM "Requisition" WHERE "id" = $1 LIMIT 1`,
          requisitionId,
        ) as any[];
      } catch { /* table might not exist */ }
      if (reqRows0[0]) {
        const r0 = reqRows0[0];
        if (r0.departmentId) departmentId = r0.departmentId; // department auto-map
        if (!title && r0.positionTitle) title = r0.positionTitle;
        if (!description && (r0.reason || r0.positionTitle)) description = r0.reason || `Open position: ${r0.positionTitle}`;
        if (!experience && r0.experienceRequired) experience = r0.experienceRequired;
        if (!requirements && r0.skillsRequired) requirements = r0.skillsRequired;
        if (!salary && r0.salaryBudget != null && r0.salaryBudget !== '') salary = String(r0.salaryBudget);
        if (!vacancies && r0.numberOfOpenings) vacancies = r0.numberOfOpenings;
        if (!type && r0.employmentType) type = r0.employmentType;
      }
    }

    if (!title || !description || !departmentId) {
      return NextResponse.json(
        { error: 'Missing required fields: title, description, departmentId' },
        { status: 400 }
      );
    }

    // Resolve departmentId. Departments come ONLY from company master data
    // (Company → Departments): accept a real CUID (verified to exist) or an
    // exact case-insensitive NAME match (legacy links from old requisitions).
    // Never fuzzy-match (LIKE %…% matched "Sales" against "Pre-Sales") and
    // never fall back to "first department" — a job posting silently attached
    // to the wrong department corrupts hiring data. Reject instead.
    let resolvedDeptId: string | null = null;
    if (departmentId && !departmentId.startsWith('cm')) {
      // Legacy path: exact department NAME → ID
      try {
        const deptRows = await db.$queryRawUnsafe(
          `SELECT "id" FROM "Department" WHERE LOWER("name") = LOWER($1) LIMIT 1`,
          departmentId,
        ) as any[];
        resolvedDeptId = deptRows[0]?.id || null;
      } catch { resolvedDeptId = null; }
    } else if (departmentId) {
      // Master-data path: verify the CUID actually exists
      try {
        const deptRows = await db.$queryRawUnsafe(
          `SELECT "id" FROM "Department" WHERE "id" = $1 LIMIT 1`,
          departmentId,
        ) as any[];
        resolvedDeptId = deptRows[0]?.id || null;
      } catch { resolvedDeptId = null; }
    }
    if (!resolvedDeptId) {
      return NextResponse.json(
        { error: 'Department not found in company master data. Create it under Company → Departments first, then retry.' },
        { status: 400 },
      );
    }

    // RD-017 fix: Check for duplicate job posting (same title + same department)
    if (status === 'open') {
      try {
        const existingJobs = await db.$queryRawUnsafe(
          `SELECT "id" FROM "JobPosting" WHERE LOWER("title") = LOWER($1) AND "departmentId" = $2 AND "status" = 'open' LIMIT 1`,
          title,
          resolvedDeptId,
        ) as any[];
        if (existingJobs[0]?.id) {
          return NextResponse.json(
            { error: `A job posting with the title "${title}" already exists in this department. Please use a different title or edit the existing posting.` },
            { status: 409 }
          );
        }
      } catch { /* table might not exist — non-fatal, skip duplicate check */ }
    }

    // Task 165: if requisitionId is provided, verify it's approved.
    // FATAL gate — a missing or disapproved requisition must always stop the
    // create, so the guard returns live OUTSIDE the try (the catch must never
    // swallow a failed check and fall through to create).
    if (requisitionId) {
      let reqRows: any[] = [];
      try {
        reqRows = await db.$queryRawUnsafe(
          `SELECT "approvalStatus", "status" FROM "Requisition" WHERE "id" = $1 LIMIT 1`,
          requisitionId,
        ) as any[];
      } catch {
        // Requisition table might not exist — treated as "not found" below
      }
      if (!reqRows[0]) {
        return NextResponse.json({ error: 'Requisition not found' }, { status: 404 });
      }
      // QA 2026-12-30 (local verify): trust approvalStatus alone — legacy
      // requisitions reach budget_approved while status stays 'in_progress'
      // (mirrors the same gate fix in /api/recruitment).
      if (reqRows[0].approvalStatus !== 'budget_approved') {
        return NextResponse.json({ error: 'Requisition must be fully approved before creating a job posting' }, { status: 400 });
      }
    }

    let copiedInterviewPlan = interviewPlan || null;
    if (requisitionId && !copiedInterviewPlan) {
      try {
        const planRows = await db.$queryRawUnsafe(`SELECT "interviewPlan" FROM "Requisition" WHERE "id" = $1 LIMIT 1`, requisitionId) as any[];
        copiedInterviewPlan = planRows[0]?.interviewPlan || null;
      } catch { /* additive column may not exist on an old tenant yet */ }
    }
    try { await db.$executeRawUnsafe(`ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS "interviewPlan" TEXT`); } catch { /* already exists */ }

    // Task 165: ensure requisitionId column exists on JobPosting
    try {
      await db.$executeRawUnsafe(`ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS "requisitionId" TEXT`);
    } catch { /* already exists */ }

    const jobPosting = await db.jobPosting.create({
      data: {
        title,
        description,
        requirements: requirements || null,
        departmentId: resolvedDeptId,
        position: body.position || title,
        location: location || null,
        type: type || 'full-time',
        experience: experience || null,
        salary: salary || null,
        status: status || 'open',
        postedDate: (status || 'open') === 'open' ? new Date() : null,
        closingDate: closingDate ? new Date(closingDate) : null,
        vacancies: vacancies || 1,
        interviewPlan: copiedInterviewPlan,
      },
      include: { department: { select: { id: true, name: true, companyId: true } } },
    }).catch(async (err) => {
      // RAW SQL fallback for schema drift
      console.warn('[Jobs POST] Prisma create failed, trying RAW SQL:', err instanceof Error ? err.message : err);
      const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "JobPosting" ("id", "title", "description", "requirements", "departmentId", "position",
          "location", "type", "experience", "salary", "status", "postedDate", "closingDate", "vacancies",
          "requisitionId", "interviewPlan", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW(), NOW())`,
        id, title, description, requirements || null, resolvedDeptId, body.position || title,
        location || null, type || 'full-time', experience || null, salary || null,
        status || 'open', (status || 'open') === 'open' ? new Date() : null,
        closingDate ? new Date(closingDate) : null, vacancies || 1, requisitionId || null, copiedInterviewPlan
      );
      return { id, ...body, department: { name: '' } };
    });

    // Task 165: link the requisition to this job posting (TWO-WAY).
    // BUG-REC-007 close-out: previously only Requisition.jobPostingId was
    // written — JobPosting.requisitionId stayed NULL (the prisma create above
    // has no requisitionId field), so downstream "which requisition made this
    // job" logic (fill/close sync, duplicate guard) could never match the pair.
    if (requisitionId) {
      try {
        await db.$executeRawUnsafe(
          `UPDATE "JobPosting" SET "requisitionId" = $1 WHERE "id" = $2`,
          requisitionId, (jobPosting as any).id,
        );
      } catch { /* non-fatal */ }
      try {
        await db.$executeRawUnsafe(
          `UPDATE "Requisition" SET "jobPostingId" = $1, "status" = 'in_progress' WHERE "id" = $2`,
          (jobPosting as any).id, requisitionId,
        );
      } catch { /* non-fatal */ }
    }

    await db.auditLog.create({
      data: {
        action: 'CREATE_JOB_POSTING',
        entity: 'JobPosting',
        entityId: (jobPosting as any).id,
        userId: decoded.userId,
        details: `Created job posting: ${title}${requisitionId ? ` from requisition` : ''}`,
      },
    }).catch(() => null);

    // GAP FIX #1: Auto-publish to internal_careers board so the job appears on /careers
    // immediately. Previously HR had to manually POST to /api/job-board-postings —
    // if they forgot, candidates couldn't see or apply for the job.
    if ((jobPosting as any).status === 'open') {
      try {
        const jobBoardId = `jb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        await db.$executeRawUnsafe(
          `INSERT INTO "JobBoardPosting" ("id", "jobPostingId", "board", "status", "externalUrl", "postedAt", "createdAt", "updatedAt")
           VALUES ($1, $2, 'internal_careers', 'posted', $3, NOW(), NOW(), NOW())
           ON CONFLICT DO NOTHING`,
          jobBoardId, (jobPosting as any).id, `/careers?jobId=${(jobPosting as any).id}`,
        );
        console.log(`[Jobs POST] Auto-published to internal_careers: ${(jobPosting as any).id}`);
      } catch (e) {
        // Table may not exist — create it then retry
        try {
          await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "JobBoardPosting" (
            "id" TEXT NOT NULL,
            "jobPostingId" TEXT NOT NULL,
            "board" TEXT NOT NULL,
            "status" TEXT NOT NULL DEFAULT 'pending',
            "externalUrl" TEXT,
            "externalId" TEXT,
            "postedAt" TIMESTAMP(3),
            "error" TEXT,
            "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
            "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
            CONSTRAINT "JobBoardPosting_pkey" PRIMARY KEY ("id")
          )`);
          await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "JobBoardPosting_jobPostingId_idx" ON "JobBoardPosting"("jobPostingId")`);
          const jobBoardId = `jb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          await db.$executeRawUnsafe(
            `INSERT INTO "JobBoardPosting" ("id", "jobPostingId", "board", "status", "externalUrl", "postedAt", "createdAt", "updatedAt")
             VALUES ($1, $2, 'internal_careers', 'posted', $3, NOW(), NOW(), NOW())`,
            jobBoardId, (jobPosting as any).id, `/careers?jobId=${(jobPosting as any).id}`,
          );
          console.log(`[Jobs POST] Auto-published to internal_careers (after table create): ${(jobPosting as any).id}`);
        } catch (e2) {
          console.warn('[Jobs POST] Auto-publish to careers failed (non-fatal):', e2 instanceof Error ? e2.message : e2);
        }
      }
    }

    return NextResponse.json(jobPosting, { status: 201 });
  } catch (error) {
    console.error('Jobs POST error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const db = await getDb(req);
  try {
    // Phase 2 fix: Add authentication + role check to jobs PUT
    const { verifyToken, getTokenFromHeaders } = await import('@/lib/auth');
    const token = getTokenFromHeaders(req as unknown as Request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const HR_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];
    if (!HR_ROLES.includes((decoded.role as string) || '')) {
      return NextResponse.json({ error: 'Only HR/Admin can edit job postings' }, { status: 403 });
    }

    const body = await req.json();
    const { id, ...updateData } = body;

    if (!id) {
      return NextResponse.json({ error: 'Job ID is required' }, { status: 400 });
    }

    const existing = await db.jobPosting.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 });
    }

    if (updateData.closingDate) {
      updateData.closingDate = new Date(updateData.closingDate);
    }
    if (updateData.status === 'open' && !existing.postedDate) {
      updateData.postedDate = new Date();
    }
    // Phase 15 fix: Record filledAt timestamp when job is marked 'filled'
    // BUG-REC-007 close-out (2026-12-29): filledAt is a runtime-added column
    // NOT in the Prisma schema — putting it in the update data threw
    // PrismaClientValidationError, so marking a job FILLED returned 500 and
    // the linked requisition could never reach the 'filled' state (which is
    // what un-blocks a replacement requisition). Write it via raw SQL instead.
    if (updateData.status === 'filled') {
      try {
        await db.$executeRawUnsafe(`ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS "filledAt" TIMESTAMP(3)`);
        await db.$executeRawUnsafe(`UPDATE "JobPosting" SET "filledAt" = NOW() WHERE "id" = $1`, id);
      } catch { /* non-fatal — filledAt is best-effort metadata */ }
    }
    delete updateData.companyId;
    delete updateData.department;
    delete updateData._count;

    const jobPosting = await db.jobPosting.update({
      where: { id },
      data: updateData,
      include: {
        department: { select: { id: true, name: true, companyId: true } },
        _count: { select: { applications: true } },
      },
    });

    await db.auditLog.create({
      data: {
        action: 'UPDATE_JOB_POSTING',
        entity: 'JobPosting',
        entityId: id,
        userId: decoded.userId,
        details: `Updated job posting: ${existing.title}`,
      },
    }).catch(() => null);

    // BUG-REC-007 close-out (2026-12-29): when the job posting created from a
    // requisition is FILLED or CLOSED, the linked requisition must follow —
    // otherwise the duplicate-active-requisition guard would block any new
    // requisition for that position forever (the guard treats an active
    // requisition row as a live opening). Syncing the status marks the
    // opening consumed, so the position becomes eligible for a new request
    // per company policy ("closed / filled / cancelled → allow replacement").
    // Only fully-approved requisitions (budget_approved) are synced — never
    // touch rows that are still inside the approval flow.
    if ((updateData.status === 'filled' || updateData.status === 'closed') && existing.requisitionId) {
      try {
        await db.$executeRawUnsafe(
          `UPDATE "Requisition"
             SET "status" = $1, "updatedAt" = NOW()
             WHERE "id" = $2 AND "approvalStatus" = 'budget_approved'`,
          updateData.status === 'filled' ? 'filled' : 'closed',
          existing.requisitionId,
        );
      } catch (syncErr) {
        console.warn('[Jobs PATCH] requisition status sync skipped:', (syncErr as Error).message);
      }
    }

    return NextResponse.json(jobPosting);
  } catch (error) {
    console.error('Jobs PUT error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
