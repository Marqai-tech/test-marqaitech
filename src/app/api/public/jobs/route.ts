import { NextRequest, NextResponse } from 'next/server';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { releaseDueScheduledPostings, resolveJobPublicCode } from '@/lib/job-approval';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  // Expose the x-tenant-slug header so the client (careers page) can read it
  // and know which tenant was detected from the hostname. Without this, the
  // browser hides custom response headers from JS.
  'Access-Control-Expose-Headers': 'x-tenant-slug, x-tenant-domain',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

/**
 * GET /api/public/jobs
 *
 * Public (no-auth) endpoint that returns all OPEN job postings across the
 * whole HRMS, OR filtered to a single tenant via ?tenantSlug=xxx.
 *
 * This is the data source for the public /careers page that candidates use
 * to browse openings and apply. It is intentionally scoped to OPEN jobs only
 * — closed/on-hold/filled jobs are never exposed to the public.
 *
 * Query params:
 *   - tenantSlug: filter to a single tenant (used by per-tenant career sites)
 *   - companySlug / companyId: further filter to a specific company
 *   - search: free-text search across title/position/location
 *   - type: full-time | part-time | contract | internship
 *   - location: substring match
 *   - page / limit: pagination (default 1 / 24)
 */
export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    await db.jobPosting.updateMany({
      where: { status: 'open', closingDate: { lte: new Date() } },
      data: { status: 'closed' },
    }).catch(() => null);
    // QA-2026-12-30 (user requirement #4): the careers page is the ONLY
    // consumer that must see a scheduled job go live — so the scheduled→open
    // release pass runs HERE too (it previously ran only on the authenticated
    // /api/recruitment GET, which the public portal never calls, so jobs sat
    // in 'scheduled' forever on the Career Portal). Cheap + idempotent.
    await releaseDueScheduledPostings(db).catch(() => null);
    const url = new URL(req.url);
    // The tenantSlug can come from:
    //   1. Explicit ?tenantSlug=xxx query param (highest priority — used by /careers/[tenantSlug])
    //   2. x-tenant-slug header (set by middleware based on the request hostname —
    //      lets tenants embed the careers portal on their own subdomain without
    //      needing to know the slug)
    const tenantSlug =
      url.searchParams.get('tenantSlug') ||
      req.headers.get('x-tenant-slug') ||
      null;
    const companyId = url.searchParams.get('companyId');
    const jobId = url.searchParams.get('jobId');
    const search = url.searchParams.get('search');
    const type = url.searchParams.get('type');
    const location = url.searchParams.get('location');
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1'));
    const limit = Math.min(60, Math.max(1, parseInt(url.searchParams.get('limit') || '24')));
    const skip = (page - 1) * limit;

    // Build the where clause — only ever return OPEN jobs publicly
    // Phase 6 fix: Also exclude jobs past their closing date
    const where: Record<string, unknown> = {
      status: 'open',
      // Exclude jobs past their closing date (null closingDate = no deadline)
      OR: [
        { closingDate: null },
        { closingDate: { gte: new Date() } },
      ],
    };

    if (jobId) where.id = jobId;

    if (tenantSlug) {
      where.department = { company: { companyGroup: { tenant: { slug: tenantSlug } } } };
    }
    if (companyId) {
      where.department = {
        ...(where.department as Record<string, unknown> | undefined),
        companyId,
      };
    }
    if (type) {
      where.type = type;
    }
    if (location) {
      where.location = { contains: location, mode: 'insensitive' };
    }
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { position: { contains: search, mode: 'insensitive' } },
        { location: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [jobs, total] = await Promise.all([
      db.jobPosting.findMany({
        where,
        skip,
        take: limit,
        orderBy: { postedDate: 'desc' },
        include: {
          department: {
            select: {
              id: true,
              name: true,
              company: {
                select: {
                  id: true,
                  name: true,
                  code: true,
                  city: true,
                  country: true,
                  companyGroup: {
                    select: {
                      id: true,
                      name: true,
                      tenant: { select: { id: true, name: true, slug: true } },
                    },
                  },
                },
              },
            },
          },
          _count: { select: { applications: true } },
          requisition: { select: { requisitionId: true, salaryBudget: true } },
        },
      }),
      db.jobPosting.count({ where }),
    ]);

    // Shape the response for the public portal — strip internal fields
    const publicJobs = jobs.map((j) => ({
      id: j.id,
      title: j.title,
      position: j.position,
      location: j.location,
      type: j.type,
      experience: j.experience,
      // BUG-POS-015 / QA-2026-12-30 (user requirement #3 — "Show the pay range
      // to candidates" must WORK): when the recruiter enabled the range, the
      // candidate ALWAYS sees a range — the posting's salary text first, and
      // when that is empty / "Competitive" (e.g. the requisition budget never
      // got copied into the salary field) it falls back to the APPROVED
      // requisition budget. When the range is disabled the field stays as-is
      // and the careers page renders the "Shared at offer stage" note.
      salary: (() => {
        const wantsRange = typeof (j as { showPayRange?: boolean | null }).showPayRange === 'boolean'
          ? (j as { showPayRange?: boolean | null }).showPayRange
          : !!(j.salary && j.salary !== 'Competitive' && j.salary !== '—' && j.salary.trim() !== '');
        if (!wantsRange) return j.salary;
        const own = (j.salary || '').trim();
        if (own && own !== 'Competitive' && own !== '—') return own;
        const reqBudget = ((j as unknown as { requisition?: { salaryBudget?: string | null } }).requisition?.salaryBudget || '').trim();
        return reqBudget || own || null;
      })(),
      // BUG-POS-011 (2026-12-28): the selected work type (on-site / hybrid /
      // remote) shown as a chip on the candidate-facing posting.
      workMode: (j as { workMode?: string | null }).workMode || null,
      // BUG-POS-015 (2026-12-28): explicit pay-range visibility preference.
      // When false the careers page HIDES the configured range (candidates
      // then see the "shared at offer stage" note); when true it is shown.
      // Legacy null → derive from the salary text ("Competitive"/empty = hidden).
      showPayRange:
        typeof (j as { showPayRange?: boolean | null }).showPayRange === 'boolean'
          ? (j as { showPayRange?: boolean | null }).showPayRange
          : !!(j.salary && j.salary !== 'Competitive' && j.salary !== '—' && j.salary.trim() !== ''),
      description: j.description,
      requirements: j.requirements,
      vacancies: j.vacancies,
      // QA-2026-12-30 (user requirement #4): candidates must see the Job ID
      // on the published posting — JOB-<requisitionId> (same code the
      // recruiter's publish screen promises), with a cuid fallback.
      jobCode: resolveJobPublicCode(j as unknown as Parameters<typeof resolveJobPublicCode>[0]),
      postedDate: j.postedDate,
      closingDate: j.closingDate,
      applicants: j._count?.applications || 0,
      department: j.department
        ? {
            id: j.department.id,
            name: j.department.name,
          }
        : null,
      company: j.department?.company
        ? {
            id: j.department.company.id,
            name: j.department.company.name,
            code: j.department.company.code,
            city: j.department.company.city,
            country: j.department.company.country,
          }
        : null,
      tenant: j.department?.company?.companyGroup?.tenant
        ? {
            id: j.department.company.companyGroup.tenant.id,
            name: j.department.company.companyGroup.tenant.name,
            slug: j.department.company.companyGroup.tenant.slug,
          }
        : null,
      group: j.department?.company?.companyGroup
        ? {
            id: j.department.company.companyGroup.id,
            name: j.department.company.companyGroup.name,
          }
        : null,
    }));

    return NextResponse.json(
      {
        jobs: publicJobs,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        // Echo back the tenant slug that was applied (if any) so the client
        // can confirm whether the request was tenant-scoped.
        appliedTenantSlug: tenantSlug,
      },
      {
        headers: {
          ...corsHeaders,
          // Echo the detected tenant slug back to the client. The careers page
          // uses this to auto-filter listings when served from a tenant subdomain.
          'x-tenant-slug': tenantSlug || '',
        },
      }
    );
  } catch (error) {
    console.error('GET /api/public/jobs error:', error);
    return NextResponse.json(
      { jobs: [], pagination: { page: 1, limit: 24, total: 0, totalPages: 0 }, error: 'Failed to load jobs' },
      {
        status: 500,
        headers: {
          ...corsHeaders,
          'x-tenant-slug': (url.searchParams.get('tenantSlug') || req.headers.get('x-tenant-slug') || ''),
        },
      }
    );
  }
}
