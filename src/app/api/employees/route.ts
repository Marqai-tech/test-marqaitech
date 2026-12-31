import { NextResponse } from 'next/server';
import { getDb, getPlatformDb, getDbForTenant } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureDisplayPasswordColumn, storeDisplayPassword } from '@/lib/display-password';
import { getDataScope } from '@/lib/roleAccess';
import { resolveCompanyScope } from '@/lib/companyScope';
import { checkTenantStatusOrBlock } from '@/lib/tenant-guard';
import { validateEmail, validatePhone, validateAadhaar, validatePAN, validateIFSC, validateBankAccount, validateOfficialEmail, validateUAN, validatePFNumber, validateNomineeName, validateLWFNumber } from '@/lib/validators';
import { profilePhotoPayloadError, employeeIdsWithStoredPhoto, employeePhotoApiPath } from '@/lib/profile-photo';
import { ensureEmployeeWriteColumns } from '@/lib/employee-profile-columns';
import { computeExperienceYearsFromRows } from '@/lib/employee-experience';
import { replaceEmployeeExperience, replaceEmployeeSkills, replaceEmployeeDependents, replaceEmployeeAchievements } from '@/lib/employee-row-collections';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { summarizeInvitationDelivery } from '@/lib/invitation-delivery';
import type { InvitationDeliveryCode } from '@/lib/invitation-delivery';
import {
  getEmpModuleRules,
  empDenyReason,
  nextEmployeeCode,
  missingRequiredAtCreation,
  missingMapCompanyLevels,
  probationForType,
  // BUG_505 — the Login & Security password policy produces / validates the
  // temporary password (auto-generated or HR-entered) on Add Employee.
  generatePolicyPassword,
  checkPasswordPolicy,
} from '@/lib/employee-module-rules';
// BUG_401 — Add Employee "ESS Login Access" + "Profile Completion Due" are
// persisted (no JSON column on Employee) and feed the invitation email.
import { saveEmployeeCreationPrefs, profileCompletionDueDate, resolveEmployeeRole } from '@/lib/employee-creation-prefs';
// BUG_554 — PF Member ID composed from the selected plant's PF sub code.
import { pfMemberIdParts, composePfMemberId } from '@/lib/employee-id-format';
// BUG_318 (CTC capture at Add Employee) — the form's Annual CTC (+ default
// component breakdown) is persisted through the shared compensation lib, which
// writes the EmployeeCompensation row and keeps the legacy Employee.salary
// column (read by Transfer / Promotion and the employee list) in sync.
import { upsertCompensation } from '@/lib/employee-compensation';

function generateRandomPassword(length = 12): string {
  const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const lower = 'abcdefghijklmnopqrstuvwxyz';
  const digits = '0123456789';
  const special = '!@#$%&*';
  const all = upper + lower + digits + special;
  let pwd = '';
  pwd += upper[Math.floor(Math.random() * upper.length)];
  pwd += lower[Math.floor(Math.random() * lower.length)];
  pwd += digits[Math.floor(Math.random() * digits.length)];
  pwd += special[Math.floor(Math.random() * special.length)];
  for (let i = pwd.length; i < length; i++) {
    pwd += all[Math.floor(Math.random() * all.length)];
  }
  return pwd.split('').sort(() => Math.random() - 0.5).join('');
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

async function attachListPhotoUrls<T extends { id: string; user?: { id: string; email: string; role: string } | null }>(
  queryDb: { $queryRawUnsafe: (sql: string, ...values: unknown[]) => Promise<unknown> },
  employees: T[],
  requestUrl: string,
  token?: string | null,
): Promise<Array<T & { avatar: string | null; user: T['user'] & { avatar: string | null } | null }>> {
  if (employees.length === 0) return [];
  const hasPhoto = await employeeIdsWithStoredPhoto(queryDb, employees.map((e) => e.id));
  return employees.map((e) => {
    const photo = hasPhoto.has(e.id) ? employeePhotoApiPath(e.id, requestUrl, token) : null;
    return {
      ...e,
      avatar: photo,
      user: e.user ? { ...e.user, avatar: photo } : null,
    };
  });
}

export async function GET(request: Request) {
  const db = await getDb(request);

  try {
    // Task 110 SECURITY: this route previously served the full employee
    // directory (names, emails, phones, salary-adjacent fields) with NO
    // token, a garbage token, or even a cross-tenant token. Every other
    // module route 401s — this one must too. The web app always attaches
    // its Bearer token via the shared fetch wrapper, and the mobile app
    // sends Authorization on every call, so this is transparent to both.
    const __gateToken = getTokenFromHeaders(request);
    const __gateDecoded = __gateToken ? await verifyToken(__gateToken).catch(() => null) : null;
    if (!__gateDecoded) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }

    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get('page') || '1');
    const rawLimit = parseInt(searchParams.get('limit') || '20');
    const exportMode = searchParams.get('export') === '1';
    const includeStats = searchParams.get('includeStats') === '1';

    // Bug sheet issue 6 — opportunistically flush scheduled invitations whose
    // date has passed (fire-and-forget, never blocks the list response). The
    // pre-check is one cheap indexed COUNT; the sweep only runs when an
    // invitation is actually due.
    try {
      const dueCount = await db.employeeInvitation.count({
        where: { status: 'pending', scheduledFor: { not: null, lte: new Date() }, scheduledPwdEnc: { not: null } },
      }).catch(() => 0);
      if (dueCount > 0) {
        const { processScheduledInvitations } = await import('@/lib/scheduled-invitations');
        void processScheduledInvitations(db).catch((e) =>
          console.warn('[Employees GET] scheduled invitation sweep failed (non-fatal):', e)
        );
      }
    } catch { /* non-fatal */ }
    const limit = exportMode
      ? Math.min(Math.max(rawLimit || 20, 1), 500)
      : Math.min(Math.max(rawLimit || 20, 1), 100);
    const departmentId = searchParams.get('departmentId');
    const designationId = searchParams.get('designationId');
    const status = searchParams.get('status');
    const search = searchParams.get('search');
    // 2026-12: ?role=<role> narrows to employees whose login User has that
    // role (recruiter-assignment dropdown in Requisitions). Applied AFTER the
    // self/team scope enforcement so it can only narrow, never widen, scope.
    const roleParam = searchParams.get('role');
    // Task 81: Employee List page asks to hide management-list members (the
    // Management List module is their directory). Same membership definition as
    // the Management List page: designated (isManagement), management-level
    // user role, or currently-employed direct reports. Only the list sends
    // this — pickers, attendance, payroll etc. still see everyone.
    const excludeManagement = searchParams.get('excludeManagement') === '1';
    // Task 80: "Inactive" must mean "not currently employed" — the same
    // definition the Inactive stats card uses. Employees separated via the
    // Termination / Resignation flows get status 'terminated' / 'resigned'
    // (NOT 'inactive'), so an exact match made the Inactive filter return 0
    // rows on tenants whose separated staff are terminated/resigned, and the
    // export then reported "No data to export". on_leave keeps its own filter
    // option and is deliberately NOT part of this set.
    const INACTIVE_STATUSES = ['inactive', 'terminated', 'resigned'];
    // Task 120: pickers/directories in the Leave / Attendance / Projects / Chat
    // modules pass ?excludeInactive=true so separated employees (terminated,
    // resigned, inactive) never appear as selectable people. The Employees
    // module itself does NOT send this — HR still manages separated staff
    // there. Explicit ?status= always wins when both are provided.
    const excludeInactive = searchParams.get('excludeInactive') === 'true';
    // Task 140: selected-row export — the Employee List sends its checkbox
    // selection as ?ids=<csv of employee ids>. When present, ONLY those
    // employees are returned (still tenant/company scoped below): the user
    // explicitly picked exact rows, so list filters (search / department /
    // status) are deliberately ignored — previously clicking Export with one
    // employee ticked downloaded the whole filtered list instead.
    const idsParam = searchParams.get('ids') || '';
    const selectedExportIds = idsParam
      ? Array.from(new Set(idsParam.split(',').map((s) => s.trim()).filter(Boolean))).slice(0, 500)
      : [];
    // Tenant scope — only meaningful for super_admin (tenant_admin is already
    // scoped to their own tenantId in the JWT).
    const tenantId = searchParams.get('tenantId');
    const queryCompanyId = searchParams.get('companyId');

    // ─── Decode JWT FIRST (before resolveCompanyScope) ───
    // This is the most reliable way to get the user's role — resolveCompanyScope
    // can fail if the employee lookup query throws.
    let jwtRole = 'employee';
    let jwtUserId: string | undefined;
    try {
      const token = getTokenFromHeaders(request);
      if (token) {
        const decoded = await verifyToken(token);
        if (decoded) {
          jwtRole = (decoded.role as string) || 'employee';
          jwtUserId = decoded.userId as string;
        }
      }
    } catch {
      // ignore
    }

    // Home Super Admin uses limit=1&includeStats=1. Returning employee rows +
    // nested includes for a count-only call was extra Neon work (~2.6s).
    if (includeStats && !exportMode && limit <= 1 && !search && !departmentId) {
      const where: Record<string, unknown> = {};
      if (status) {
        where.status = status === 'inactive' ? { in: INACTIVE_STATUSES } : status;
      } else if (excludeInactive) {
        where.status = { notIn: INACTIVE_STATUSES };
      }
      if (queryCompanyId) where.companyId = queryCompanyId;
      const monthAgo = new Date();
      monthAgo.setMonth(monthAgo.getMonth() - 1);
      const tQ = Date.now();
      const [total, active, inactive, newJoiners] = await Promise.all([
        db.employee.count({ where }),
        db.employee.count({ where: { ...where, status: 'active' } }),
        // Card must agree with the Inactive filter: separated staff only
        db.employee.count({ where: { ...where, status: { in: INACTIVE_STATUSES } } }),
        db.employee.count({ where: { ...where, dateOfJoining: { gte: monthAgo } } }),
      ]);
      return NextResponse.json(
        {
          employees: [],
          pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 0 },
          stats: { total, active, inactive, newJoiners },
          dataScope: jwtRole === 'super_admin' || (jwtRole === 'tenant_admin' || jwtRole === 'ceo') ? 'all' : 'self',
        },
        { headers: { ...corsHeaders(), 'Server-Timing': `counts;dur=${Date.now() - tQ}` } },
      );
    }

    // ─── GOLDEN RULE: Aggregation for super_admin without a company selected ───
    // When super_admin has NO company selected (companyId is null), aggregate
    // employee counts. If tenantId is provided, aggregate from that specific
    // tenant DB. If tenantId is also null, aggregate across ALL visible tenants.
    // Production loads one tenant DB via getDb(?tenantId=). Do not fan out
    // across every sample tenant on tester Super Admin — that is the 13s path.
    if (jwtRole === 'super_admin' && !queryCompanyId && false) {
      try {
        const { getServerHiddenSlugs, PLATFORM_PLACEHOLDER_NAME } = await import('@/lib/tenant-filter');
        const hiddenSlugs = getServerHiddenSlugs(request);

        // Determine which tenants to aggregate from
        let visibleTenants: { id: string; slug: string; name: string }[];
        if (tenantId) {
          const tenant = await getPlatformDb().tenant.findUnique({
            where: { id: tenantId },
            select: { id: true, slug: true, name: true },
          });
          visibleTenants = tenant ? [tenant] : [];
        } else {
          visibleTenants = await getPlatformDb().tenant.findMany({
            where: {
              slug: { notIn: hiddenSlugs },
              NOT: { name: { contains: PLATFORM_PLACEHOLDER_NAME } },
            },
            select: { id: true, slug: true, name: true },
          });
        }
        console.log('[employees] Visible tenants:', visibleTenants.map(t => ({ id: t.id, slug: t.slug, name: t.name })));

        let totalEmployees = 0;
        let activeEmployees = 0;
        let onLeaveEmployees = 0;
        let inactiveEmployees = 0;
        // Aggregated rows are enriched with display-only keys (tenantName,
        // grade, experienceYears) that are not on the Employee model.
        const employees: Array<Record<string, unknown>> = [];
        const tenantDebug: Array<Record<string, unknown>> = [];

        for (const tenant of visibleTenants) {
          if (!tenant.slug) continue;
          try {
            // Use getDbForTenant which handles both dedicated DBs and
            // platform-DB-with-tenantId-filtering fallback
            const tenantDb = await getDbForTenant(tenant.slug);
            // Check if this tenant has a dedicated DB or is using platform DB (shared mode)
            const hasDedicatedDb = await getPlatformDb().tenantDatabase.findFirst({
              where: { tenant: { slug: tenant.slug }, isActive: true },
              select: { id: true },
            });
            console.log(`[employees] Tenant "${tenant.slug}": hasDedicatedDb=`, !!hasDedicatedDb);

            // If no dedicated DB (shared mode), filter by company IDs belonging to this tenant
            // Employee has companyId -> Company -> CompanyGroup -> Tenant
            let empFilter: Record<string, unknown> = {};
            if (!hasDedicatedDb) {
              // Find all company groups for this tenant
              const groups = await tenantDb.companyGroup.findMany({
                where: { tenantId: tenant.id },
                select: { id: true, name: true },
              });
              const groupIds = groups.map(g => g.id);
              console.log(`[employees] Tenant "${tenant.slug}": groups=`, groups.map(g => ({ id: g.id, name: g.name })));
              if (groupIds.length > 0) {
                // Find all companies in those groups
                const companies = await tenantDb.company.findMany({
                  where: { companyGroupId: { in: groupIds } },
                  select: { id: true, name: true },
                });
                const companyIds = companies.map(c => c.id);
                console.log(`[employees] Tenant "${tenant.slug}": companies=`, companies.map(c => ({ id: c.id, name: c.name })));
                if (companyIds.length > 0) {
                  empFilter = { companyId: { in: companyIds } };
                } else {
                  // No companies for this tenant — skip
                  console.log(`[employees] Tenant "${tenant.slug}": no companies, skipping`);
                  continue;
                }
              } else {
                // No groups — skip this tenant
                console.log(`[employees] Tenant "${tenant.slug}": no groups, skipping`);
                continue;
              }
            }

            const tenantEmps = await tenantDb.employee.findMany({
              where: empFilter,
              include: {
                department: { select: { id: true, name: true } },
                designation: { select: { id: true, title: true } },
                branch: { select: { id: true, name: true } },
                reportingManager: { select: { id: true, firstName: true, lastName: true, employeeId: true } },
                // BUG_452 — Company / Legal Entity is an HR-entered list column
                company: { select: { id: true, name: true } },
              },
              take: 500,
            });
            // BUG_452 — grade lives in a raw (non-Prisma) column; merge it in
            try {
              const ids = tenantEmps.map(e => e.id).filter(Boolean);
              if (ids.length) {
                const gradeRows = await tenantDb.$queryRawUnsafe<Array<{ id: string; grade: string | null }>>(
                  `SELECT id, "grade" FROM "Employee" WHERE id = ANY($1::text[])`,
                  ids,
                );
                const gm = new Map(gradeRows.map((g) => [g.id, g.grade]));
                for (const e of tenantEmps) { if (gm.get(e.id)) (e as Record<string, unknown>).grade = gm.get(e.id); }
              }
            } catch { /* grade column may not exist yet — harmless */ }
            totalEmployees += tenantEmps.length;
            activeEmployees += tenantEmps.filter(e => e.status === 'active').length;
            onLeaveEmployees += tenantEmps.filter(e => e.status === 'on_leave').length;
            inactiveEmployees += tenantEmps.filter(e => e.status !== 'active' && e.status !== 'on_leave').length;
            // Add tenant info to each employee for display
            // Task 137 — EXP column support in the cross-tenant aggregation path
            // (experience rows are not included on this path, so it resolves to 0)
            const tenantEmpsWithExp = tenantEmps.map(e => ({
              ...e,
              experienceYears: computeExperienceYearsFromRows(undefined),
              experiences: undefined,
            }));
            employees.push(...tenantEmpsWithExp.map(e => ({ ...e, tenantName: tenant.name, tenantSlug: tenant.slug })));
            console.log(`[employees] Tenant "${tenant.slug}": found ${tenantEmps.length} employees`);
            tenantDebug.push({ slug: tenant.slug, name: tenant.name, hasDedicatedDb: !!hasDedicatedDb, empCount: tenantEmps.length, filter: empFilter });
          } catch (e) {
            console.error(`[employees] Failed to aggregate for tenant ${tenant.slug}:`, e);
            tenantDebug.push({ slug: tenant.slug, name: tenant.name, error: String(e) });
          }
        }

        console.log('[employees] Aggregation complete:', { totalEmployees, activeEmployees, onLeaveEmployees, inactiveEmployees, totalRecords: employees.length });

        return NextResponse.json({
          employees: employees.slice((page - 1) * limit, page * limit),
          pagination: { page, limit, total: employees.length, totalPages: Math.ceil(employees.length / limit) },
          dataScope: 'all-tenants',
          aggregateStats: { totalEmployees, activeEmployees, onLeaveEmployees, inactiveEmployees },
          _debug: { visibleTenantCount: visibleTenants.length, tenants: tenantDebug },
        }, { headers: corsHeaders() });
      } catch (aggError) {
        console.error('[employees] Aggregation error:', aggError);
        return NextResponse.json({
          employees: [],
          pagination: { page, limit, total: 0, totalPages: 0 },
          dataScope: 'all',
          _debug: { error: String(aggError) },
        }, { headers: corsHeaders() });
      }
    }

    // ─── Resolve company scope (for the normal query path) ───
    const scopeResult = await resolveCompanyScope(request);
    const isAuthed = scopeResult !== null;
    const userRole = scopeResult?.role || jwtRole;
    const userId = scopeResult?.userId || jwtUserId;
    const scope = scopeResult?.scope || 'all';

    // ─── For super_admin with companyId, resolve tenant DB from company ───
    // The company belongs to a CompanyGroup which belongs to a Tenant.
    // We need the tenant DB because employees live there, not in platform DB.
    // Try db first (might already be tenant DB if tenantId was sent),
    // then fall back to platform DB lookup.
    let queryDb = db;
    if (jwtRole === 'super_admin' && queryCompanyId) {
      // Check if db already has the company (it's the tenant DB)
      let company = await db.company.findUnique({
        where: { id: queryCompanyId },
        select: { companyGroupId: true },
      }).catch(() => null);

      // If not found in db, try platform DB
      if (!company) {
        company = await getPlatformDb().company.findUnique({
          where: { id: queryCompanyId },
          select: { companyGroupId: true },
        }).catch(() => null);
      }

      if (company?.companyGroupId) {
        // Find the group's tenant — try db first, then platform DB
        let group = await db.companyGroup.findUnique({
          where: { id: company.companyGroupId },
          select: { tenantId: true },
        }).catch(() => null);

        if (!group) {
          group = await getPlatformDb().companyGroup.findUnique({
            where: { id: company.companyGroupId },
            select: { tenantId: true },
          }).catch(() => null);
        }

        if (group?.tenantId) {
          // Only switch to tenant DB if we're not already on it
          // Check if db is already the tenant DB by seeing if it has the tenant
          const tenant = await getPlatformDb().tenant.findUnique({
            where: { id: group.tenantId },
            select: { slug: true },
          });
          if (tenant?.slug) {
            queryDb = await getDbForTenant(tenant.slug);
          }
        }
      }
    }

    // Try database query
    try {
      const where: Record<string, unknown> = {};
      // Task 140: an explicit ?ids= selection wins over every list filter —
      // the user picked exact rows to export. Scoping (company / tenant /
      // self / management-exclusion) below still applies, so hand-crafted
      // ids can never widen what the caller is allowed to see.
      if (selectedExportIds.length > 0) {
        where.id = { in: selectedExportIds };
      } else {
        if (departmentId) where.departmentId = departmentId;
        if (designationId) where.designationId = designationId;
        // 2026-12: ?role=<role> narrows to employees whose login User has that
        // role (recruiter-assignment dropdown in Requisitions). The scope
        // enforcement block below still applies after this, so it can only
        // ever narrow what the caller may see.
        if (roleParam) {
          where.user = { ...(typeof where.user === 'object' && where.user ? where.user : {}), role: roleParam };
        }
        if (status) {
          where.status = status === 'inactive' ? { in: INACTIVE_STATUSES } : status;
        } else if (excludeInactive) {
          where.status = { notIn: INACTIVE_STATUSES };
        }
        if (search) {
          // Multi-word search (e.g. "Priya Nair" or full "Thummala Manoj"):
          // a single `contains` on each field can never match a full name, so
          // the Employee List showed "No employees found" for every View
          // Employee link that passes the candidate's full name. Tokenize:
          // every token must match (AND) any of the searchable fields (OR).
          const tokens = search.trim().split(/\s+/).filter(Boolean).slice(0, 5);
          if (tokens.length > 0) {
            const tokenGroups = tokens.map((token) => ({
              OR: [
                { firstName: { contains: token, mode: 'insensitive' } },
                { lastName: { contains: token, mode: 'insensitive' } },
                { email: { contains: token, mode: 'insensitive' } },
                { employeeId: { contains: token, mode: 'insensitive' } },
              ],
            }));
            where.AND = [...(Array.isArray(where.AND) ? where.AND : []), ...tokenGroups];
          }
        }
      }
      // The Employee List explicitly excludes management members for every
      // caller. This keeps management in its dedicated directory even when
      // the current account is itself a management/HR account.
      if (excludeManagement) {
        where.NOT = {
          OR: [
            { user: { role: { in: ['manager', 'admin', 'tenant_admin', 'ceo', 'hr_admin', 'super_admin'] } } },
            { directReports: { some: { status: { in: ['active', 'on_leave'] } } } },
          ],
        };
      }

      // ─── BUG_515 — employee list is ALWAYS tenant-wide ───
      // The old per-company filter (resolveCompanyScope / ?companyId= with a
      // stale-company guard) silently hid employees whenever a company was
      // selected in the switcher or a stale companyId lingered in the URL.
      // The Employee List no longer carries the Company column or banner, so
      // the list must return every employee of the tenant — no companyId
      // where-condition is applied here. Department / status / type filters
      // above are untouched. (POST still resolves a company for record
      // creation; resolveCompanyScope keeps its other uses.)

      // ─── Tenant scope filter (super_admin only) ───
      // For super_admin with no companyId selected, allow narrowing to a
      // specific tenant's companies. Employee has no `company` relation —
      // only a bare companyId field, so we must resolve company IDs first.
      // Dedicated tenant DB from getDb(?tenantId=) is already scoped. Extra
      // group/company ID filters only add sequential hops on that same DB.
      if (!scopeResult?.companyId && tenantId && userRole === 'super_admin') {
        const platformDb = getPlatformDb();
        if (queryDb === platformDb) {
        const tenantGroups = await db.companyGroup.findMany({
          where: { tenantId },
          select: { id: true },
        });
        const groupIds = tenantGroups.map(g => g.id);
        if (groupIds.length > 0) {
          const tenantCompanies = await db.company.findMany({
            where: { companyGroupId: { in: groupIds } },
            select: { id: true },
          });
          const companyIds = tenantCompanies.map(c => c.id);
          if (companyIds.length > 0) {
            where.companyId = { in: companyIds };
          } else {
            where.id = '__never__';
          }
        } else {
          where.id = '__never__';
        }
        }
      }

      // ─── Self / team / admin scope enforcement ───
      if (isAuthed) {
        // BUG FIX: When own=1 is passed, ALWAYS pin to the logged-in user's
        // own employee record — regardless of role/scope. Tenant admins,
        // HR admins, etc. are also employees and need to see their own record
        // on /leave/apply and other self-service pages. Previously own=1 was
        // only handled inside the scope==='self' block, so admins never got
        // their own employee record → leavePolicyId was never read → all leave
        // types showed instead of just the assigned policy's types.
        const ownParam = searchParams.get('own');
        if (ownParam === '1' && userId) {
          where.userId = userId;
        } else if (scope === 'self' && userId) {
          // Employee directory scope: self + department colleagues
          // (own=1 is already handled above for ALL roles)
          const ownEmp = await db.employee.findFirst({
            where: { userId, status: 'active' },
            select: { id: true, departmentId: true },
          }).catch(() => null);
          if (ownEmp?.departmentId) {
            where.OR = [
              { userId },
              { departmentId: ownEmp.departmentId, status: 'active' },
            ];
          } else {
            where.userId = userId;
          }
        } else if (scope === 'team' && userId) {
          // Manager: see own + direct reports (resolved via reportingManagerId + DottedLineManager)
          const ownEmp = await db.employee.findFirst({
            where: { userId, status: 'active' },
            select: { id: true },
          });
          if (ownEmp) {
            // 1. Direct reports via Employee.reportingManagerId
            const directReports = await db.employee.findMany({
              where: { reportingManagerId: ownEmp.id, status: 'active' },
              select: { id: true },
            });
            const directIds = directReports.map(e => e.id);

            // 2. Dotted-line reports via DottedLineManager (if table exists)
            let dottedIds: string[] = [];
            try {
              const dotted = await db.dottedLineManager.findMany({
                where: {
                  managerId: ownEmp.id,
                  OR: [{ endDate: null }, { endDate: { gt: new Date() } }],
                },
                select: { employeeId: true },
              });
              if (Array.isArray(dotted)) {
                dottedIds = dotted.map(d => d.employeeId);
              }
            } catch { /* DottedLineManager table might not exist */ }

            // Combine: own ID + direct + dotted (deduplicated)
            const visibleIds = Array.from(new Set([ownEmp.id, ...directIds, ...dottedIds]));
            if (visibleIds.length > 0) {
              where.id = { in: visibleIds };
            } else {
              // No reportees — fall back to own record only
              where.id = ownEmp.id;
            }
          } else {
            // No employee record — return nothing
            where.id = '__never__';
          }
        } else if (userRole === 'admin') {
          // 2026-12: merge — never clobber a ?role= filter set above
          const prevUser = (typeof where.user === 'object' && where.user) ? where.user as Record<string, unknown> : {};
          where.user = { ...prevUser, ...(prevUser.role ? {} : { role: { not: 'super_admin' } }) };
        }
      }

      // ─── 2026-12: intended-role self-heal + loginPending surfacing ───
      // Recruiters created BEFORE the credentials-role fix deployed have their
      // login role stuck at 'employee' (the intended role was recorded only in
      // the EMPLOYEE_ROLE_SET audit entry). Left that way, the ?role= filter
      // misses them and the Assign-Recruiter dropdown looks EMPTY even though
      // the recruiters exist. Heal the login role from the audit record, and
      // also surface employees whose login hasn't been created yet at all
      // (returned as loginPending: true so the UI can explain the missing
      // credential instead of silently hiding the person).
      let loginPendingRows: Array<Record<string, unknown>> = [];
      if (roleParam && isAuthed) {
        try {
          await queryDb.$executeRawUnsafe(
            `UPDATE "User" u SET "role" = $1, "updatedAt" = NOW()
              WHERE u."role" <> $1
                AND EXISTS (
                  SELECT 1 FROM "Employee" e
                  WHERE e."userId" = u."id"
                    AND EXISTS (
                      SELECT 1 FROM "AuditLog" a
                      WHERE a."action" = 'EMPLOYEE_ROLE_SET'
                        AND a."details" LIKE '%Employee ' || e."employeeId" || ' -%'
                        AND a."details" LIKE '%intended role: ' || $1 || '%'
                    )
                )`,
            roleParam,
          );
        } catch { /* old tenant DB without the audit table — ignore */ }
        try {
          loginPendingRows = await queryDb.$queryRawUnsafe(
            `SELECT e."id", e."employeeId", e."firstName", e."lastName", e."email",
                    e."departmentId", e."designationId", e."companyId", e."status"
               FROM "Employee" e
              WHERE e."userId" IS NULL
                AND EXISTS (
                  SELECT 1 FROM "AuditLog" a
                  WHERE a."action" = 'EMPLOYEE_ROLE_SET'
                    AND a."details" LIKE '%Employee ' || e."employeeId" || ' -%'
                    AND a."details" LIKE '%intended role: ' || $1 || '%'
                )`,
            roleParam,
          ) as Array<Record<string, unknown>>;
        } catch { loginPendingRows = []; }
      }

      const [employeesRaw, total] = await Promise.all([
        queryDb.employee.findMany({
          where,
          select: {
            id: true, employeeId: true, firstName: true, lastName: true, email: true,
            userId: true, departmentId: true, designationId: true, branchId: true,
            companyId: true, phone: true, status: true, employeeStatus: true,
            employeeType: true, dateOfJoining: true, reportingManagerId: true,
            onboardingStatus: true,
            createdAt: true, updatedAt: true,
            gender: true, maritalStatus: true,
            leavePolicyId: true,
            // Profile DNA fields — needed by the Employee Dashboard to compute
            // which profile sections (Overview, Personal, Address, Employment,
            // Bank, Emergency, Health, Statutory, etc.) are filled.
            address: true, bloodGroup: true,
            emergencyContactName: true, emergencyContactPhone: true, emergencyContactRelation: true,
            bankName: true, bankAccountNo: true, bankIfscCode: true,
            panNumber: true, aadhaarNumber: true,
            passportNumber: true, passportExpiry: true,
            // Add Employee form fields
            middleName: true, displayName: true, salutation: true,
            religion: true, fatherName: true, motherName: true, spouseName: true,
            languagesKnown: true, hobbies: true,
            alternatePhone: true, workPhone: true, linkedinUrl: true,
            costCenter: true, shift: true, noticePeriodDays: true, sourceOfHire: true,
            accountHolderName: true, accountType: true, upiId: true,
            drivingLicense: true, taxRegime: true,
            joiningBonus: true, retentionBonus: true, variablePayPercentage: true,
            workMode: true,
            lifecycleStatus: true,
            activatedAt: true,
            onboardingCompletedAt: true,
            credentialsStatus: true,
            credentialsInvitedAt: true,
            department: { select: { id: true, name: true } },
            designation: { select: { id: true, title: true } },
            branch: { select: { id: true, name: true } },
            user: { select: { id: true, email: true, role: true } }, isManagement: true,
            reportingManager: { select: { id: true, firstName: true, lastName: true, employeeId: true } },
            // Task 137 — spans only (stripped after experienceYears is computed)
            experiences: { select: { startDate: true, endDate: true, isCurrent: true } },
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        queryDb.employee.count({ where }),
      ]);
      // BUG_452 / live fix — Company / Legal Entity list column.
      // Employee.companyId is a BARE string in the Prisma schema (no `company`
      // relation), so a nested relation select throws "Unknown field `company`"
      // and the whole list API 503s. Resolve the names with a second query and
      // attach a { id, name } object — the exact shape the list column reads.
      try {
        const cIds = Array.from(new Set(employeesRaw.map(e => e.companyId).filter(Boolean))) as string[];
        if (cIds.length) {
          const companyRows = await queryDb.company.findMany({
            where: { id: { in: cIds } },
            select: { id: true, name: true },
          }).catch(() => [] as Array<{ id: string; name: string }>);
          const cm = new Map(companyRows.map((c) => [c.id, c]));
          for (const e of employeesRaw) {
            (e as Record<string, unknown>).company = (e.companyId && cm.get(e.companyId)) || null;
          }
        }
      } catch { /* company lookup must never break the list */ }
      // BUG_452 — grade is a raw (non-Prisma) column; merge it into the rows
      try {
        const gIds = employeesRaw.map(e => e.id).filter(Boolean);
        if (gIds.length) {
          const gradeRows = await queryDb.$queryRawUnsafe<Array<{ id: string; grade: string | null }>>(
            `SELECT id, "grade" FROM "Employee" WHERE id = ANY($1::text[])`,
            gIds,
          );
          const gm = new Map(gradeRows.map((g) => [g.id, g.grade]));
          for (const e of employeesRaw) { if (gm.get(e.id)) (e as Record<string, unknown>).grade = gm.get(e.id); }
        }
      } catch { /* grade column may not exist yet — harmless */ }
      // BUG_452 — Skill and Employee Sub Type (Add Employee "Set by HR" fields) are
      // raw columns too; each is merged on its own so a tenant without the column
      // never hides the others (the column selector offers them).
      const listIds = employeesRaw.map((e) => e.id).filter(Boolean);
      for (const col of ['skill', 'employeeSubType', 'subDept'] as const) {
        try {
          if (!listIds.length) continue;
          const extraRows = await queryDb.$queryRawUnsafe<Array<Record<string, string | null>>>(
            `SELECT id, "${col}" FROM "Employee" WHERE id = ANY($1::text[])`,
            listIds,
          );
          const em = new Map(extraRows.map((r) => [r.id, r[col]]));
          for (const e of employeesRaw) {
            const v = em.get(e.id);
            if (v !== undefined && v !== null && String(v).trim() && !(e as Record<string, unknown>)[col]) {
              (e as Record<string, unknown>)[col] = String(v);
            }
          }
        } catch { /* column may not exist yet — harmless */ }
      }
      // BUG_477/478 — the ESS dashboard reads the signed-in employee's own row
      // (?own=1): attach the REAL asset assignments so the "Assets with me"
      // widget shows issued items (empty array = honest empty state) instead
      // of demo content.
      if (searchParams.get('own') === '1' && employeesRaw.length > 0 && employeesRaw.length <= 5) {
        try {
          const ownIds = employeesRaw.map((e) => e.id);
          const assignments = await queryDb.assetAssignment.findMany({
            where: { employeeId: { in: ownIds }, status: { not: 'returned' } },
            include: { asset: { select: { id: true, name: true, assetTag: true, category: true } } },
            orderBy: { assignedDate: 'desc' },
          });
          for (const e of employeesRaw) {
            (e as Record<string, unknown>).assets = assignments
              .filter((a) => a.employeeId === e.id)
              .map((a) => ({
                id: a.id,
                name: a.asset?.name || 'Asset',
                assetId: a.asset?.assetTag || null,
                category: a.asset?.category || null,
                issuedAt: a.assignedDate ? a.assignedDate.toISOString() : null,
                status: a.status || 'assigned',
                issuedByName: a.issuedByName || null,
              }));
          }
        } catch { /* assets optional */ }
      }
      const employees = await attachListPhotoUrls(queryDb, employeesRaw, request.url, getTokenFromHeaders(request));
      // 2026-12: surface recruiters whose login hasn't been created yet —
      // the Assign-Recruiter dropdown lists them with loginPending: true so
      // the UI can tell the HR exactly what's missing instead of hiding them.
      const pendingCount = roleParam ? loginPendingRows.length : 0;
      if (pendingCount > 0) {
        for (const p of loginPendingRows) {
          employees.push({
            id: String(p.id), employeeId: String(p.employeeId || ''),
            firstName: String(p.firstName || ''), lastName: String(p.lastName || ''),
            email: p.email ? String(p.email) : '',
            userId: null, departmentId: p.departmentId, designationId: p.designationId,
            companyId: p.companyId, status: p.status,
            user: null, loginPending: true,
          } as unknown as (typeof employees)[number]);
        }
      }
      // Task 137 — per-employee total experience (EXP column). Computed from
      // the Experience rows carried by the select below; the rows themselves
      // are stripped from the response to keep the payload slim.
      for (const emp of employees) {
        const spans = (emp as Record<string, unknown>).experiences as Array<{ startDate?: string | null; endDate?: string | null; isCurrent?: boolean | null }> | undefined;
        (emp as Record<string, unknown>).experienceYears = computeExperienceYearsFromRows(spans);
        delete (emp as Record<string, unknown>).experiences;
      }

      let stats: { total: number; active: number; inactive: number; newJoiners: number } | undefined;
      if (includeStats) {
        const monthAgo = new Date();
        monthAgo.setMonth(monthAgo.getMonth() - 1);
        const [active, inactive, newJoiners] = await Promise.all([
          queryDb.employee.count({ where: { ...where, status: 'active' } }),
          // Same definition as the Inactive filter (inactive+terminated+resigned)
          queryDb.employee.count({ where: { ...where, status: { in: INACTIVE_STATUSES } } }),
          queryDb.employee.count({ where: { ...where, dateOfJoining: { gte: monthAgo } } }),
        ]);
        stats = { total, active, inactive, newJoiners };
      }

      if (employees.length > 0 || total > 0 || pendingCount > 0) {
        return NextResponse.json(
          {
            employees,
            pagination: {
              page,
              limit,
              total: total + pendingCount,
              totalPages: Math.ceil((total + pendingCount) / limit),
            },
            ...(stats ? { stats } : {}),
            dataScope: isAuthed ? scope : 'all',
          },
          { headers: corsHeaders() }
        );
      }
      // DB returned 0 results — return empty list (no demo fallback)
      return NextResponse.json(
        {
          employees: [],
          pagination: { page, limit, total: 0, totalPages: 0 },
          dataScope: isAuthed ? scope : 'all',
        },
        { headers: corsHeaders() }
      );
    } catch (dbError) {
      console.error('DB employees query failed:', dbError);
      // Task 78 diagnostics: surface the underlying DB error (same pattern as
      // the [id] route) so tenant DB failures are observable from the client.
      const e = dbError as { message?: string; code?: string; meta?: unknown; cause?: { message?: string; code?: string } };
      const cause = e?.cause;
      const details = [
        e?.message,
        e?.code ? `code=${e.code}` : '',
        e?.meta ? `meta=${JSON.stringify(e.meta).slice(0, 200)}` : '',
        cause?.message ? `cause=${cause.message}` : '',
        cause?.code ? `causeCode=${cause.code}` : '',
      ].filter(Boolean).join(' | ');
      return NextResponse.json(
        { error: 'Service temporarily unavailable. Please try again.', code: 'DB_UNAVAILABLE', details: String(details).slice(0, 600) },
        { status: 503, headers: corsHeaders() }
      );
    }
  } catch (error) {
    console.error('Get employees error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    // ─── Tenant status guard: block writes for suspended/inactive tenants ───
    const tenantBlock = await checkTenantStatusOrBlock(request, corsHeaders);
    if (tenantBlock) return tenantBlock;

    try {
      await ensureEmployeeWriteColumns(db);
    } catch (syncErr) {
      console.warn('[Employees POST] schema column ensure failed (non-fatal):', syncErr);
    }
    // BUG_547 — Employee Sub Type (Company > Masters > Employee Sub Types) is a
    // runtime Employee column read by /api/employees/[id] and my-profile; make
    // sure it exists before the save below (no schema change — same
    // ADD COLUMN IF NOT EXISTS pattern as the other runtime columns).
    try {
      await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "employeeSubType" TEXT`);
    } catch { /* non-fatal — written through the extra-column map below */ }
    // My-Profile follow-up (BUG_547 family) — the tenure / contract / probation
    // / assignment fields HR enters on Add Employee are runtime Employee columns
    // too (the Prisma model has none of them): contractStartDate,
    // contractEndDate, traineeEndDate, probationDays, isHOD, employmentCategory,
    // holidayCalendar, contractor. One catalog read, then only the MISSING
    // columns are added (same ADD COLUMN IF NOT EXISTS pattern, no schema
    // change). Without this the raw UPDATE below saved none of them and every
    // HR-entered value showed "—" on the profile / tracker.
    try {
      const wanted = [
        ['contractStartDate', 'TEXT'], ['contractEndDate', 'TEXT'], ['traineeEndDate', 'TEXT'],
        ['probationDays', 'INTEGER'], ['isHOD', 'BOOLEAN NOT NULL DEFAULT false'],
        ['employmentCategory', 'TEXT'], ['holidayCalendar', 'TEXT'], ['contractor', 'TEXT'],
      ] as const;
      const present = await db.$queryRawUnsafe(
        `SELECT "column_name" FROM "information_schema"."columns" WHERE "table_name" = 'Employee' AND "column_name" IN (${wanted.map((_, i) => `$${i + 1}`).join(', ')})`,
        ...wanted.map(([c]) => c),
      ) as Array<{ column_name: string }>;
      const have = new Set((present || []).map(r => r.column_name));
      for (const [col, ddl] of wanted) {
        if (!have.has(col)) await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "${col}" ${ddl}`);
      }
    } catch (colErr) {
      console.warn('[Employees POST] runtime column ensure failed (non-fatal):', (colErr as Error)?.message);
    }

    // Try auth but allow demo mode
    let isAuthed = false;
    let decodedUserId: string | undefined;
    let decodedEmail: string | undefined;
    // FIX (login bug): capture tenantId + role from the JWT so the employee's
    // User account can be created with a VALID tenantId. Previously `auth`
    // was referenced but never declared → ReferenceError at runtime → user
    // account creation silently failed → employee could never log in.
    let decodedTenantId: string | undefined;
    let decodedRole: string | undefined;

    const token = getTokenFromHeaders(request);
    if (token) {
      try {
        const decoded = await verifyToken(token);
        if (decoded) {
          isAuthed = true;
          decodedUserId = decoded.userId as string;
          decodedEmail = (decoded.email as string) || undefined;
          decodedTenantId = (decoded.tenantId as string) || undefined;
          decodedRole = (decoded.role as string) || undefined;
          const userRole = (decoded.role as string) || 'employee';
          const scope = getDataScope(userRole);
          if (scope === 'self') {
            return NextResponse.json(
              { error: 'You do not have permission to create employees' },
              { status: 403, headers: corsHeaders() }
            );
          }
        }
      } catch {
        // Continue in demo mode
      }
    }

    const body = await request.json();
    // ─── Name → ID resolution for Department / Designation / Branch ───
    // The Add Employee form sends human-readable names (e.g. "Operations",
    // "Business Analyst", "Hyderabad HQ") because that's what the dropdowns
    // show. The schema requires UUIDs (departmentId, designationId, branchId).
    // Resolve names → IDs here so the form doesn't have to know about UUIDs.
    const resolveByName = async (
      nameValue: string | undefined,
      idValue: string | undefined,
      model: 'department' | 'designation' | 'branch',
    ): Promise<string | undefined> => {
      if (idValue) return idValue;
      if (!nameValue) return undefined;
      try {
        // BUG-01 fix: Department has `name`, Designation has `title`, Branch has `name`.
        // The previous OR query tried both fields on every model, which fails because
        // the non-existent field causes a Prisma error. Use model-specific queries.
        if (model === 'designation') {
          const row = await db.designation.findFirst({
            where: { title: nameValue },
            select: { id: true },
          });
          return row?.id;
        }
        // department and branch both use `name`
        // @ts-expect-error — Prisma client has these models at runtime
        const row = await db[model].findFirst({
          where: { name: nameValue },
          select: { id: true },
        });
        return row?.id;
      } catch (e) {
        console.warn(`[employees POST] resolveByName(${model}, "${nameValue}") failed:`, (e as Error)?.message);
        return undefined;
      }
    };
    const departmentName = body.department;
    const designationName = body.designation;
    const branchName = body.branch;
    const companyName = body.company;
    const resolvedDepartmentId = await resolveByName(departmentName, body.departmentId, 'department');
    const resolvedDesignationId = await resolveByName(designationName, body.designationId, 'designation');
    const resolvedBranchId = await resolveByName(branchName, body.branchId, 'branch');

    // ─── Company Mapping — map the Company picked in the Add Employee form ───
    // The Company Mapping card sends the company chosen from the
    // CompanySwitcher list (body.companyId UUID, body.company display name as
    // fallback). The explicit choice wins — validated to exist in THIS
    // tenant's DB — then the request scope (CompanySwitcher selection →
    // resolveCompanyScope, or the caller's own company for non-admins), then
    // the first active company of the tenant. The resolved company lands on
    // Employee.companyId AND the primary EmployeeCompanyMapping row below.
    let resolvedCompanyId: string | undefined;
    const explicitCompanyKey = String(body.companyId || body.company || '').trim();
    if (explicitCompanyKey) {
      try {
        const co = await db.company.findFirst({
          where: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(explicitCompanyKey)
            ? { id: explicitCompanyKey }
            : { name: explicitCompanyKey },
          select: { id: true },
        });
        if (co) resolvedCompanyId = co.id;
        else console.warn(`[employees POST] explicit company "${explicitCompanyKey}" not found in tenant DB — falling back to scope`);
      } catch (coErr) {
        console.warn('[employees POST] explicit company resolve failed:', coErr);
      }
    }
    if (!resolvedCompanyId) {
      try {
        const postScope = await resolveCompanyScope(request).catch(() => null);
        resolvedCompanyId = postScope?.companyId || undefined;
      } catch { /* fall through to the tenant default */ }
    }
    if (!resolvedCompanyId) {
      try {
        const firstCo = await db.company.findFirst({ where: { status: 'active' }, select: { id: true } });
        resolvedCompanyId = firstCo?.id;
      } catch {
        try {
          const anyCo = await db.company.findFirst({ select: { id: true } });
          resolvedCompanyId = anyCo?.id;
        } catch { /* leave undefined */ }
      }
    }

    // BUG-01 fix: If name resolution failed, try case-insensitive matching,
    // and as a last resort, auto-create the department/designation so employee
    // creation doesn't fail. This ensures HR can always create an employee.
    let finalDepartmentId = resolvedDepartmentId;
    let finalDesignationId = resolvedDesignationId;

    if (!finalDepartmentId && departmentName) {
      try {
        // Try case-insensitive contains match
        const dept = await db.department.findFirst({
          where: { name: { contains: departmentName, mode: 'insensitive' } },
          select: { id: true, companyId: true },
        });
        if (dept) {
          finalDepartmentId = dept.id;
        } else {
          // Auto-create the department so employee creation doesn't fail
          // Need a companyId — try to resolve from body or use first available
          let deptCompanyId = body.companyId || resolvedCompanyId;
          if (!deptCompanyId) {
            const firstCo = await db.company.findFirst({ select: { id: true } });
            deptCompanyId = firstCo?.id;
          }
          if (deptCompanyId) {
            const newDept = await db.department.create({
              data: { name: departmentName, companyId: deptCompanyId, status: 'active' },
            });
            finalDepartmentId = newDept.id;
            console.log(`[employees POST] Auto-created department "${departmentName}" (${newDept.id})`);
          }
        }
      } catch (e) {
        console.warn(`[employees POST] Department fallback resolution failed:`, (e as Error)?.message);
      }
    }

    if (!finalDesignationId && designationName) {
      try {
        // Try case-insensitive contains match
        const desig = await db.designation.findFirst({
          where: { title: { contains: designationName, mode: 'insensitive' } },
          select: { id: true, departmentId: true },
        });
        if (desig) {
          finalDesignationId = desig.id;
        } else if (finalDepartmentId) {
          // Auto-create the designation under the resolved department
          const newDesig = await db.designation.create({
            data: { title: designationName, departmentId: finalDepartmentId, level: 1, status: 'active' },
          });
          finalDesignationId = newDesig.id;
          console.log(`[employees POST] Auto-created designation "${designationName}" (${newDesig.id})`);
        }
      } catch (e) {
        console.warn(`[employees POST] Designation fallback resolution failed:`, (e as Error)?.message);
      }
    }
    // ─── Employee Module rules (Configuration & Settings — DB-backed) ───
    // Load every rule saved on /employees/configuration + /employees/settings
    // (access matrix, code format, profile fields, probation, map company …)
    // and enforce the ones that gate employee creation.
    // BUG_432 / BUG_505 — the rules are keyed exactly like the Settings page
    // saves them (GET/PUT /api/employee-module/config use `decoded.tenantId ||
    // 'shared'`), and they load even when getDb() routed the request by host /
    // header (test platform, demo domain, super-admin switcher) and the JWT
    // carries no tenantId. Previously such creates skipped EVERY DB setting
    // (series, login credentials, invite, probation) and the Employee ID fell
    // back to the legacy MARQ generator — the "MARQ-005 belongs to no series"
    // joiners of the bug report.
    const rulesTenantId = decodedTenantId || 'shared';
    let empRules: Awaited<ReturnType<typeof getEmpModuleRules>> | null = null;
    if (isAuthed) {
      try {
        empRules = await getEmpModuleRules(db, rulesTenantId);
      } catch (rulesErr) {
        console.warn('[Employees POST] employee-module rules load failed:', rulesErr);
      }
    }

    // 1) Access & Permissions matrix — "Employee Profile" → Create
    if (empRules && isAuthed) {
      const deny = empDenyReason(empRules, decodedRole, 'Employee Profile', 'Create');
      if (deny) {
        return NextResponse.json({ error: deny }, { status: 403, headers: corsHeaders() });
      }
    }

    // 2) Map Company — mandatory org levels (Company / Branch / Department …)
    if (empRules && isAuthed) {
      const missingLevels = missingMapCompanyLevels(empRules.mapCompany, {
        companyId: resolvedCompanyId,
        branchId: resolvedBranchId,
        departmentId: finalDepartmentId,
      });
      if (missingLevels.length) {
        return NextResponse.json(
          { error: `Missing mandatory organization level(s) per Map Company settings: ${missingLevels.join(', ')}` },
          { status: 400, headers: corsHeaders() }
        );
      }
    }

    // 3) Profile Fields — required at creation (At Creation (HR) + required)
    if (empRules && isAuthed) {
      const missingFields = missingRequiredAtCreation(empRules.profileFields, body);
      if (missingFields.length) {
        return NextResponse.json(
          { error: `Missing required fields per Profile Fields settings: ${missingFields.join(', ')}` },
          { status: 400, headers: corsHeaders() }
        );
      }
    }

    // BUG_432 — the Employee ID is generated AFTER every validation further
    // below (phone / email format / duplicates / name). The generation block
    // used to run here, BEFORE validation, so every rejected create burned a
    // series number. Resolved org ids are written back now because the body
    // destructuring below must pick them up.
    //
    // (Employee ID resolution: the NEW code series tables (EmployeeCodeSeries,
    // saved from the Employee Code settings screen) are authoritative; the
    // legacy §4.2 generator is the fallback. DYNAMIC ASSIGNMENT: the Add
    // Employee form's Auto mode sends `employeeIdAuto: true` and NO employeeId —
    // the SERVER generates the code from the tenant's configured series at the
    // moment of creation, matching the series assigned to the employment type.
    // Manual mode still sends the typed ID (uniqueness-checked).)
    body.departmentId = finalDepartmentId || resolvedDepartmentId;
    body.designationId = finalDesignationId || resolvedDesignationId;
    body.branchId = resolvedBranchId;
    body.companyId = resolvedCompanyId;

    // 5) Probation & Notice settings — apply the type-specific defaults
    //    (probation status + notice period) when the form did not provide them.
    if (empRules && isAuthed) {
      const empType = body.employeeType || body.employmentType || null;
      const noticeRow = probationForType(empRules.probationNotice, empType);
      if (noticeRow) {
        if (body.noticePeriodDays === undefined && noticeRow.noticeAfter > 0) {
          body.noticePeriodDays = noticeRow.noticeAfter;
        }
        // Confirmation date — dynamically assigned from the configured
        // probation months for THIS employment type (Employee Configuration →
        // Probation & Notice) when the form did not send one: DOJ + months.
        // Intern / trainee / contract / consultant types have no probation.
        const probExempt = /intern|trainee|contract|consultant/i.test(String(empType || ''));
        if (
          body.probationEndDate === undefined &&
          empRules.probationNotice.probEnabled &&
          Number(noticeRow.probationMonths) > 0 &&
          !probExempt
        ) {
          const dojV = body.dateOfJoining;
          if (dojV) {
            const d = new Date(String(dojV));
            if (!isNaN(d.getTime())) {
              d.setMonth(d.getMonth() + Number(noticeRow.probationMonths));
              body.probationEndDate = d.toISOString().split('T')[0];
            }
          }
        }
        if (body.employeeStatus === undefined || body.employeeStatus === null || body.employeeStatus === '') {
          const internish = /intern|trainee/i.test(String(empType || ''));
          if (empRules.probationNotice.probEnabled && noticeRow.probationMonths > 0 && !internish) {
            body.employeeStatus = 'probation';
          } else if (
            // QA cycle E — HR typed a "Probation Period" on Add Employee but the
            // configuration has no months row for this employment type: honour the
            // typed days (probation enabled in config wins over "no row"); when the
            // configuration disables probation entirely it still wins.
            empRules.probationNotice.probEnabled && !internish && Number(body.probationDays) > 0 &&
            body.probationEndDate === undefined
          ) {
            body.employeeStatus = 'probation';
            const d = new Date(String(body.dateOfJoining || ''));
            if (!isNaN(d.getTime())) {
              d.setDate(d.getDate() + Number(body.probationDays));
              body.probationEndDate = d.toISOString().split('T')[0];
            }
          } else {
            body.employeeStatus = 'confirmed';
          }
        }
      }
    }

    // ─── BUG-18: Resolve leave policy name to ID ───
    // The form sends the leave policy name as `leavePolicy`, but the Employee
    // schema stores `leavePolicyId`. Resolve the name to an ID here.
    const leavePolicyName = body.leavePolicy;
    let resolvedLeavePolicyId = body.leavePolicyId;
    if (!resolvedLeavePolicyId && leavePolicyName) {
      try {
        const policy = await db.leavePolicyRule.findFirst({
          where: { name: leavePolicyName },
          select: { id: true },
        });
        if (policy) {
          resolvedLeavePolicyId = policy.id;
          body.leavePolicyId = policy.id;
        }
      } catch { /* non-fatal — leavePolicyRule table may not exist */ }
    }

    // ─── Bug sheet issue 9 — resolve the attendance policy name to its ID ───
    // Same pattern as the leave policy above: the form sends the policy NAME
    // (plus the ID when available); the Employee schema stores
    // `attendancePolicyId`. Resolving here guarantees the selected policy is
    // really assigned to the employee record.
    if (!body.attendancePolicyId && body.attendancePolicy) {
      try {
        const apolicy = await db.attendancePolicyRule.findFirst({
          where: { name: body.attendancePolicy },
          select: { id: true },
        });
        if (apolicy?.id) body.attendancePolicyId = apolicy.id;
      } catch { /* non-fatal — attendancePolicyRule table may not exist */ }
    }

    // ─── FIX (details not stored): form field-name → schema field mappings ───
    // The Add Employee form sends several fields under different names than
    // the Employee schema expects. Normalize them so the details ARE stored.

    // 1) employmentType (form) → employeeType (schema). Without this mapping
    //    every employee silently fell back to the 'full_time' default.
    if (body.employmentType && !body.employeeType) {
      body.employeeType = String(body.employmentType)
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_'); // "Part-time" → "part_time", "Full time" → "full_time"
    }

    // 2) costCentre (form) → costCenter (schema column, stored via raw SQL)
    if (body.costCentre && !body.costCenter) {
      body.costCenter = body.costCentre;
    }

    // 3) subDepartment (form) → subDepartment column (if it exists in the DB,
    //    stored via the raw-SQL extra map). Normalize the spelling too.
    if (body.subDepartment && !body.subDept) {
      body.subDept = body.subDepartment;
    }

    // 4) reportingManager (form sends "Name · EMP-001" or a bare NAME) →
    //    reportingManagerId (schema). Resolve the selected manager to their
    //    Employee.id: the employee-code tail of the label first (unique, never
    //    ambiguous for duplicate names), then the first/last name fallback.
    // BUG_465 — Reporting Manager is MANDATORY: the Add Employee form used to
    //   offer its own placeholder ("Select from employee list") as a selectable
    //   option when the manager list came up empty, which counted as "filled" and
    //   created the employee with no manager. A placeholder value is rejected
    //   here with a field-level 400 the form shows inline. Only requests that carry
    //   the new Add Employee form's signature (auto ID mode / Send Invitation
    //   radio) are held to the rule — other callers keep the old optional behaviour.
    const reportingManagerName = typeof body.reportingManager === 'string' ? body.reportingManager.trim() : '';
    const PLACEHOLDER_MANAGER = /^(select( from| a)?( the)? ?employee list|select manager|-+|none|null)$/i;
    const isAddEmployeeRequest = body.employeeIdAuto === true || body.sendInvitation !== undefined;
    if (isAddEmployeeRequest && (!reportingManagerName || PLACEHOLDER_MANAGER.test(reportingManagerName))) {
      return NextResponse.json(
        { error: 'Reporting Manager is required — select the employee this joiner reports to', code: 'REPORTING_MANAGER_REQUIRED', field: 'reportingManager' },
        { status: 400, headers: corsHeaders() }
      );
    }
    if (reportingManagerName && !body.reportingManagerId) {
      try {
        const [labelName, labelTail] = reportingManagerName.split(' · ').map((s: string) => s.trim());
        const codeTail = labelTail && /^[A-Za-z0-9-_/]{2,20}$/.test(labelTail) ? labelTail : '';
        let mgr: { id: string } | null = null;
        if (codeTail) {
          mgr = await db.employee.findFirst({ where: { employeeId: codeTail }, select: { id: true } });
        }
        if (!mgr && labelName) {
          const [mgrFirst, ...mgrRest] = labelName.split(' ');
          const mgrLast = mgrRest.join(' ').trim();
          mgr = await db.employee.findFirst({
            where: {
              OR: [
                ...(mgrFirst && mgrLast ? [{ firstName: mgrFirst, lastName: mgrLast }] : []),
                ...(mgrFirst && !mgrLast ? [{ firstName: mgrFirst }] : []),
                ...(mgrFirst && !mgrLast ? [{ lastName: mgrFirst }] : []),
              ],
            },
            select: { id: true },
          });
        }
        if (mgr) {
          body.reportingManagerId = mgr.id;
        } else if (isAddEmployeeRequest) {
          return NextResponse.json(
            { error: `Reporting manager "${reportingManagerName}" was not found — pick an employee from the list`, code: 'REPORTING_MANAGER_NOT_FOUND', field: 'reportingManager' },
            { status: 400, headers: corsHeaders() }
          );
        }
      } catch { /* non-fatal */ }
    }

    // 5) shift (form sends the shift NAME) → keep as-is (raw-SQL stores it in
    //    the Employee.shift text column).

    // ─── BUG-22: Resolve approval workflow name ───
    // The form sends the workflow name — store it as-is in the audit log.
    // The actual workflow config is loaded from EmployeeWorkflowConfig when needed.

    // ─── Only pick fields that exist in the Employee schema ───
    // The employee form sends MANY extra fields (pfNumber, pfUAN, esiNumber,
    // professionalTaxNumber, lwfNumber, foreignCitizenship*, previousEmployer*,
    // healthHistory*, etc.) that are NOT in the Prisma schema. If we pass them
    // through to db.employee.create(), Prisma throws P2009: Unknown argument.
    // We explicitly whitelist the known fields to avoid this.
    const {
      // BUG_432 — the typed id only; an Auto-mode create has none yet (the
      // series number is allocated after validation, further below).
      employeeId: providedEmployeeId,
      firstName,
      lastName,
      email,
      personalEmail,
      // BUG_499/500 — the optional Company Email ID field and the "Send
      // credentials to" radio. The server NEVER fabricates an official email:
      // when no company email is provided the official column falls back to
      // the personal email (mandatory + unique-checked below).
      companyEmail,
      loginEmailChoice: loginEmailChoiceRaw,
      phone,
      departmentId,
      designationId,
      branchId,
      companyId,
      dateOfJoining,
      dateOfBirth,
      originalBirthday,
      gender,
      maritalStatus,
      nationality,
      address,
      city,
      state,
      zipCode,
      country,
      bloodGroup,
      emergencyContactName,
      emergencyContactPhone,
      emergencyContactRelation,
      currentAddress,
      currentCity,
      currentState,
      currentZipCode,
      currentCountry,
      bankName,
      bankAccountNo,
      bankIfscCode,
      panNumber,
      aadhaarNumber,
      taxId,
      salary,
      salaryCurrency,
      // HRMS_BUG_293 — optional; Add Employee no longer sends it (see below).
      paymentMode: paymentModeRaw,
      userId,
      role,
      avatar,
      // Employee Status & Type
      employeeStatus,
      employeeType,
      // Management designation (Task 76) — explicit "designated as management" flag
      isManagement,
      // Probation end date — sent from the form when employeeStatus='probation'.
      // Used to auto-create the probation review with the correct end date.
      probationEndDate,
      // Optional relationship fields (added in newer schema versions)
      reportingManagerId,
      leavePolicyId,
      attendancePolicyId,
      travelPolicyId,
      salaryStructureId,
    } = body;

    // ─── BUG_499/500 — official + login email resolution ───
    // providedOfficialEmail: a REAL company-provided email (empty when the
    // form left the field blank — never fabricated). officialEmail: what the
    // Employee.email (official) column stores — the provided company email,
    // else the personal email (which is mandatory and unique-checked below).
    const providedOfficialEmail = typeof email === 'string' ? email.trim() : '';
    const providedCompanyEmail = typeof companyEmail === 'string' ? companyEmail.trim() : '';
    const personalEmailNorm = typeof personalEmail === 'string' ? personalEmail.trim() : '';
    const officialEmail = providedOfficialEmail || personalEmailNorm;
    // Login email follows the "Send credentials to" choice — 'company' sends
    // to the company email (falling back to personal when missing, matching
    // the client-side inline validation); 'personal' sends to the personal
    // email (falling back to the company/official one).
    const loginEmailChoice: 'company' | 'personal' = loginEmailChoiceRaw === 'company' && !!providedCompanyEmail ? 'company' : 'personal';
    const loginEmail = loginEmailChoice === 'company'
      ? (providedCompanyEmail || personalEmailNorm)
      : (personalEmailNorm || providedCompanyEmail || providedOfficialEmail);

    if (!firstName || !lastName || !officialEmail || !departmentId || !designationId) {
      // Build specific list of missing fields for user-friendly error
      // (Employee ID is NOT listed: Auto-mode creates have none yet — it is
      // generated from the series after validation, BUG_432.)
      const missingFields: string[] = [];
      if (!firstName) missingFields.push('First Name');
      if (!lastName) missingFields.push('Last Name');
      if (!officialEmail) missingFields.push('Email');
      if (!departmentId) missingFields.push('Department');
      if (!designationId) missingFields.push('Designation');
      return NextResponse.json(
        { error: `Please fill in the required fields: ${missingFields.join(', ')}`, missingFields },
        { status: 400, headers: corsHeaders() }
      );
    }

    // HRMS_BUG_293 — Payment Mode was removed from the Add Employee form
    // (change request). The API keeps it OPTIONAL for other callers (bulk
    // import, API clients): a provided value must be a known mode, otherwise
    // the tenant default 'Bank Transfer' applies — the joiner fills the bank
    // details in ESS. Payroll-specific validations live in the payroll module.
    const PAYMENT_MODES = ['Bank Transfer', 'Cash', 'Cheque'];
    const paymentModeInput = typeof paymentModeRaw === 'string' ? paymentModeRaw.trim() : '';
    if (paymentModeInput && !PAYMENT_MODES.includes(paymentModeInput)) {
      return NextResponse.json(
        { error: `Payment mode must be one of: ${PAYMENT_MODES.join(', ')}`, code: 'PAYMENT_MODE_INVALID', field: 'paymentMode' },
        { status: 400, headers: corsHeaders() }
      );
    }
    const paymentMode = paymentModeInput || 'Bank Transfer';

    // ─── BUG_626 — Contract End Date validation (API side) ───
    // For tenure types that carry contract dates, the end date must be AFTER
    // the contract start date (the start falls back to the date of joining,
    // exactly like the form field defaults) and NOT in the past. Only a
    // PROVIDED end date is validated — other callers (bulk import, API
    // clients) that omit contract dates are unaffected.
    {
      const contractStartRaw = typeof body.contractStartDate === 'string' && body.contractStartDate.trim() ? body.contractStartDate.trim() : null;
      const contractEndRaw = typeof body.contractEndDate === 'string' && body.contractEndDate.trim() ? body.contractEndDate.trim() : null;
      if (contractEndRaw) {
        const endD = new Date(contractEndRaw);
        const startSource = contractStartRaw || (typeof dateOfJoining === 'string' && dateOfJoining ? dateOfJoining : null);
        const startD = startSource ? new Date(startSource) : null;
        const todayD = new Date(); todayD.setHours(0, 0, 0, 0);
        const invalidEnd = isNaN(endD.getTime())
          || (startD && !isNaN(startD.getTime()) && endD.getTime() < startD.getTime())
          || endD.getTime() < todayD.getTime();
        if (invalidEnd) {
          const why = isNaN(endD.getTime())
            ? 'is not a valid date'
            : startD && !isNaN(startD.getTime()) && endD.getTime() < startD.getTime()
              ? 'must be after the Contract Start Date'
              : 'cannot be in the past';
          return NextResponse.json(
            { error: `Contract End Date ${why}`, code: 'CONTRACT_DATE_INVALID', field: 'contractEndDate' },
            { status: 400, headers: corsHeaders() }
          );
        }
      }
    }

    const avatarError = profilePhotoPayloadError(avatar);
    if (avatarError) {
      return NextResponse.json({ error: avatarError }, { status: 400, headers: corsHeaders() });
    }

    // ─── Server-side validation ───
    // BUG_456 — Mobile number: MANDATORY, exactly 10 digits and unique in the
    // tenant (enforced here, not only on the form). A stored number is compared
    // on digits (+91 / 91 / leading-0 variants included) so a duplicate can't
    // slip through in a different format.
    if (isAddEmployeeRequest && !String(phone || '').replace(/\D/g, '')) {
      return NextResponse.json(
        { error: 'Mobile number is required (10 digits)', code: 'MOBILE_REQUIRED', field: 'phone' },
        { status: 400, headers: corsHeaders() }
      );
    }
    if (phone && typeof phone === 'string') {
      const phoneResult = validatePhone(phone);
      if (!phoneResult.valid) {
        return NextResponse.json({ error: phoneResult.error, code: 'MOBILE_INVALID', field: 'phone' }, { status: 400, headers: corsHeaders() });
      }
      const phoneDigits = phone.replace(/\D/g, '');
      const localDigits = phoneDigits.length === 12 && phoneDigits.startsWith('91') ? phoneDigits.slice(2)
        : phoneDigits.length === 11 && phoneDigits.startsWith('0') ? phoneDigits.slice(1)
          : phoneDigits;
      const variants = Array.from(new Set([phone, phoneDigits, `+91${localDigits}`, `91${localDigits}`, `0${localDigits}`, localDigits].filter(Boolean)));
      const matchingPhone = await db.employee.findFirst({
        where: { phone: { in: variants } },
        select: { id: true },
      }).catch(() => null);
      // Digits-only compare against every stored number (covers +91 / spaces /
      // dashes formats the variants above may not enumerate).
      if (!matchingPhone && localDigits) {
        const allPhones = await db.employee.findMany({ where: { phone: { not: null } }, select: { id: true, phone: true }, take: 5000 }).catch(() => []);
        const dup = (allPhones as Array<{ id: string; phone: string | null }>).find(e => String(e.phone || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '') === localDigits);
        if (dup) return NextResponse.json({ error: 'Mobile number already exists', code: 'MOBILE_EXISTS', field: 'phone' }, { status: 409, headers: corsHeaders() });
      }
      if (matchingPhone) return NextResponse.json({ error: 'Mobile number already exists', code: 'MOBILE_EXISTS', field: 'phone' }, { status: 409, headers: corsHeaders() });
    }
    // BUG_428 — duplicate joiners: the invite goes to personalEmail, but it
    // was never checked, so the same person could be added twice (QA saw
    // 'Rhea Kapoor' as MARQ-005 AND MARQ-006). Block on personalEmail too.
    if (personalEmail && typeof personalEmail === 'string') {
      const pe = personalEmail.trim().toLowerCase();
      if (pe) {
        const matchingPe = await db.employee.findFirst({ where: { personalEmail: { in: [pe, personalEmail.trim()] } }, select: { id: true, firstName: true, lastName: true, employeeId: true } }).catch(() => null);
        if (matchingPe) {
          return NextResponse.json({ error: `A duplicate employee was found: ${matchingPe.firstName || ''} ${matchingPe.lastName || ''} (${matchingPe.employeeId || 'existing record'}) already uses personal email ${pe}.` }, { status: 409, headers: corsHeaders() });
        }
      }
    }
    // BUG_428 — same-name guard (first + last, case-insensitive): the email
    // and phone checks above never caught a re-added person with a new
    // mailbox. Flag it with a 409 like the other duplicate checks.
    if (firstName && lastName) {
      const sameName = await db.employee.findFirst({
        where: {
          firstName: { equals: String(firstName).trim(), mode: 'insensitive' },
          lastName: { equals: String(lastName).trim(), mode: 'insensitive' },
        },
        select: { id: true, firstName: true, lastName: true, employeeId: true },
      }).catch(() => null);
      if (sameName) {
        return NextResponse.json(
          {
            error: `An employee with the same name already exists: ${sameName.firstName || ''} ${sameName.lastName || ''} (${sameName.employeeId || 'existing record'})`,
            code: 'SAME_NAME_EXISTS',
            duplicate: { employeeId: sameName.employeeId, dbId: sameName.id },
          },
          { status: 409, headers: corsHeaders() }
        );
      }
    }
    // HRMS_BUG_291 — the "no personal-provider domain" rule (gmail/yahoo…)
    // is scoped to the Company Email ID. The personal email gets a format
    // check only (any valid provider allowed); the `email` field, when it
    // merely carries the personal email as the official-column fallback
    // (company email left blank), is format-checked too. A distinct
    // company-provided address keeps the official-email rule (BUG_499).
    if (personalEmailNorm) {
      const personalFmt = validateEmail(personalEmailNorm);
      if (!personalFmt.valid) {
        return NextResponse.json({ error: `Personal email: ${personalFmt.error}`, code: 'PERSONAL_EMAIL_INVALID', field: 'personalEmail' }, { status: 400, headers: corsHeaders() });
      }
    }
    if (providedCompanyEmail) {
      const companyResult = validateOfficialEmail(providedCompanyEmail);
      if (!companyResult.valid) {
        return NextResponse.json({ error: `Company email: ${companyResult.error}`, code: 'COMPANY_EMAIL_INVALID', field: 'companyEmail' }, { status: 400, headers: corsHeaders() });
      }
    }
    if (providedOfficialEmail) {
      const isPersonalFallback = !!personalEmailNorm && providedOfficialEmail.toLowerCase() === personalEmailNorm.toLowerCase();
      // Validate email format AND (for a real company email) ensure it's an official email (not personal)
      const emailResult = isPersonalFallback ? validateEmail(providedOfficialEmail) : validateOfficialEmail(providedOfficialEmail);
      if (!emailResult.valid) {
        return NextResponse.json({ error: emailResult.error, ...(isPersonalFallback ? { code: 'PERSONAL_EMAIL_INVALID', field: 'personalEmail' } : {}) }, { status: 400, headers: corsHeaders() });
      }
      // BUG_432 — duplicate-email check runs BEFORE the Employee ID is generated
      // (further below), so a rejected create never burns a series number.
      const existingEmail = await db.employee.findFirst({
        where: { email: providedOfficialEmail },
        select: { id: true },
      });
      if (existingEmail) {
        return NextResponse.json(
          { error: 'Employee with this email already exists' },
          { status: 409, headers: corsHeaders() }
        );
      }
    }
    if (aadhaarNumber && typeof aadhaarNumber === 'string') {
      const aadhaarResult = validateAadhaar(aadhaarNumber);
      if (!aadhaarResult.valid) {
        return NextResponse.json({ error: aadhaarResult.error }, { status: 400, headers: corsHeaders() });
      }
    }
    if (panNumber && typeof panNumber === 'string') {
      const panResult = validatePAN(panNumber);
      if (!panResult.valid) {
        return NextResponse.json({ error: panResult.error }, { status: 400, headers: corsHeaders() });
      }
    }
    if (bankIfscCode && typeof bankIfscCode === 'string') {
      const ifscResult = validateIFSC(bankIfscCode);
      if (!ifscResult.valid) {
        return NextResponse.json({ error: ifscResult.error }, { status: 400, headers: corsHeaders() });
      }
    }
    if (bankAccountNo && typeof bankAccountNo === 'string') {
      const bankResult = validateBankAccount(bankAccountNo);
      if (!bankResult.valid) {
        return NextResponse.json({ error: bankResult.error }, { status: 400, headers: corsHeaders() });
      }
    }
    // BUG_554 — PF Number is generated from the selected PLANT's PF sub code
    // (Company → Plants → PF Sub Code) when HR did not type one: the EPFO
    // Member ID <region>/<establishment>/<member no> continues after the
    // numbers already issued for that plant. No plant / no usable sub code →
    // nothing is fabricated (the Add Employee form only offers the field while
    // the tenant has plants with a PF sub code).
    if (!body.pfNumber && body.plant && body.pfApplicable !== false) {
      try {
        const plantRows = await db.$queryRawUnsafe(
          `SELECT "pfSubCode" FROM "Plant" WHERE "name" = $1 LIMIT 1`,
          String(body.plant),
        ) as Array<{ pfSubCode: string | null }>;
        const subCode = plantRows?.[0]?.pfSubCode || null;
        const parts = pfMemberIdParts(subCode);
        if (parts && subCode) {
          const prefix = `${parts.region}/${parts.establishment}/`;
          let maxMember = 0;
          try {
            const issued = await db.$queryRawUnsafe(
              `SELECT "pfNumber" FROM "Employee" WHERE "pfNumber" LIKE $1`,
              `${prefix}%`,
            ) as Array<{ pfNumber: string | null }>;
            for (const r of issued || []) {
              const n = parseInt(String(r.pfNumber || '').slice(prefix.length).replace(/\D/g, ''), 10);
              if (Number.isFinite(n) && n > maxMember) maxMember = n;
            }
          } catch { /* pfNumber column may not exist yet — member no restarts at 1 */ }
          const composed = composePfMemberId(subCode, maxMember + 1);
          if (composed) {
            body.pfNumber = composed;
            console.log(`[Employees POST] PF Number composed from plant "${body.plant}" sub code ${subCode}: ${composed}`);
          }
        }
      } catch (pfErr) {
        console.warn('[Employees POST] PF number generation skipped:', (pfErr as Error)?.message);
      }
    }
    if (body.pfUAN) { const result = validateUAN(String(body.pfUAN)); if (!result.valid) return NextResponse.json({ error: result.error || 'Invalid UAN.' }, { status: 400, headers: corsHeaders() }); }
    if (body.pfNumber) { const result = validatePFNumber(String(body.pfNumber)); if (!result.valid) return NextResponse.json({ error: result.error || 'Invalid Member ID.' }, { status: 400, headers: corsHeaders() }); }
    if (body.pfNomineeName) { const result = validateNomineeName(String(body.pfNomineeName)); if (!result.valid) return NextResponse.json({ error: result.error }, { status: 400, headers: corsHeaders() }); }
    if (body.lwfNumber) { const result = validateLWFNumber(String(body.lwfNumber)); if (!result.valid) return NextResponse.json({ error: result.error }, { status: 400, headers: corsHeaders() }); }

    // ─── BUG_432 — Employee ID generation AFTER validation ───
    // Every check above can reject the create; running the series generator
    // after them means a rejected create never burns a running number. The
    // generator itself allocates atomically (compare-and-set on the series
    // counter), so parallel HRs can never be handed the same code.
    // BUG_497 / BUG_433 — the typed (manual) ID is honoured only while
    // Settings → Employee Code → "Allow manual override" is ON; otherwise the
    // form only offers Auto mode and the server refuses a typed ID.
    if (isAddEmployeeRequest && body.employeeIdAuto !== true && providedEmployeeId && empRules && empRules.employeeCode && empRules.employeeCode.manual === false) {
      return NextResponse.json(
        { error: 'Manual employee IDs are disabled — Employee Settings → Employee Code has "Allow manual override" OFF', code: 'MANUAL_ID_DISABLED', field: 'employeeId' },
        { status: 400, headers: corsHeaders() }
      );
    }
    let resolvedEmployeeId = providedEmployeeId;
    if (body.employeeIdAuto === true) resolvedEmployeeId = undefined;
    // BUG_466 — the running number is consumed by the create below. When a
    // later gate rejects the create (duplicate ID / strength limit / DB error)
    // the allocated number is RELEASED with a compare-and-set on the series row
    // (only when nobody issued a newer code in the meantime), so the counter
    // never shows a gap for an employee that does not exist and the Add
    // Employee preview (same generator, read-only) stays in sync.
    let allocatedSeries: { id: string; seq: number; code: string } | null = null;
    const releaseAllocatedSeriesNumber = async (): Promise<void> => {
      if (!allocatedSeries) return;
      const { id, seq, code } = allocatedSeries;
      allocatedSeries = null;
      try {
        await db.employeeCodeSeries.updateMany({
          where: { id, lastIssuedNumber: seq, lastIssuedCode: code },
          data: { lastIssuedNumber: Math.max(0, seq - 1), lastIssuedCode: null },
        });
      } catch { /* best-effort release */ }
    };
    if (!resolvedEmployeeId) {
      // 4) Employee Code settings — generate from the active series.
      // BUG_432 / BUG_466 — the series are AUTHORITATIVE: when the tenant has
      // any EmployeeCodeSeries rows the code comes from nextEmployeeCode (atomic
      // allocation, same pickSeries the Add Employee preview uses) or the create
      // fails with a clear error. It never silently switches to the legacy MARQ
      // generator — that fallback produced the "MARQ-005 belongs to no series"
      // joiners. The legacy generator only runs for tenants without series.
      let seriesCount = 0;
      try {
        seriesCount = await db.employeeCodeSeries.count({ where: { tenantId: rulesTenantId } });
      } catch { seriesCount = 0; }
      if (seriesCount > 0) {
        try {
          // The series composer uses the department CODE (e.g. "SD"), not its name.
          let deptCode: string | null = null;
          if (finalDepartmentId) {
            const dep = await db.department.findUnique({ where: { id: finalDepartmentId }, select: { code: true, name: true } }).catch(() => null);
            deptCode = dep?.code || (dep?.name ? String(dep.name).slice(0, 3).toUpperCase() : null);
          }
          const gen = await nextEmployeeCode(db, rulesTenantId, {
            employmentType: body.employeeType || body.employmentType || null,
            departmentCode: deptCode,
            manualId: body.employeeCodeManual || null,
          });
          if (!gen?.code) {
            return NextResponse.json(
              { error: 'Employee ID could not be generated from the configured series — check Employee Settings → Employee Code (series counters)', code: 'EMPLOYEE_ID_SERIES_EXHAUSTED', field: 'employeeId' },
              { status: 400, headers: corsHeaders() }
            );
          }
          resolvedEmployeeId = gen.code;
          const seqMatch = gen.code.match(/(\d+)\s*$/);
          if (gen.seriesId && seqMatch) {
            allocatedSeries = { id: gen.seriesId, seq: parseInt(seqMatch[1], 10), code: gen.code };
          }
          console.log(`[Employees POST] code from series "${gen.seriesName}": ${gen.code}`);
        } catch (codeErr) {
          return NextResponse.json(
            { error: (codeErr as Error)?.message || 'Employee code generation failed' },
            { status: 400, headers: corsHeaders() }
          );
        }
      }
    }
    if (!resolvedEmployeeId) {
      // 5) No series configured at all — legacy §4.2 generator (its own format
      // setting), then the last-resort sequential code. Only reached by tenants
      // that never opened Employee Settings (the page seeds the series).
      try {
        const { generateEmployeeId } = await import('@/lib/employee-id-format');
        resolvedEmployeeId = await generateEmployeeId(db, {
          employmentType: body.employeeType || body.employmentType || null,
          departmentName: departmentName || null,
          companyName: companyName || null,
          tenantId: decodedTenantId || null,
          manualId: null,
        });
      } catch (e) {
        console.warn('[employees POST] employee-id-format generator failed, falling back:', e);
        try {
          const existing = await db.employee.findMany({ select: { employeeId: true }, orderBy: { employeeId: 'desc' }, take: 200 });
          const nums = existing.map(e => parseInt((e.employeeId || '').replace(/\D/g, ''), 10)).filter(n => !isNaN(n));
          const nextNum = nums.length ? Math.max(...nums) + 1 : 1;
          resolvedEmployeeId = `MARQ${String(nextNum).padStart(3, '0')}`;
        } catch {
          resolvedEmployeeId = `EMP-${Date.now()}`;
        }
      }
    }
    if (!resolvedEmployeeId) {
      return NextResponse.json({ error: 'Employee ID could not be generated — check Employee Settings → Employee Code' }, { status: 400, headers: corsHeaders() });
    }
    const employeeId: string = resolvedEmployeeId;
    body.employeeId = employeeId;

    // ─── Keep the code-series pointer in sync (2026-12-18) ───
    // The Add Employee form previews the next code from the series and
    // submits it. nextEmployeeCode (server generation) already advances
    // lastIssuedNumber, but when the CLIENT supplies the series-formatted
    // ID the pointer used to stay behind — so Employee Settings' live
    // preview kept showing an already-issued code as "next". Whenever the
    // resolved code belongs to one of the tenant's series, advance that
    // series' pointer so it never falls behind the codes actually issued.
    if (rulesTenantId) {
      try {
        const seriesRows = await db.employeeCodeSeries.findMany({
          where: { tenantId: rulesTenantId },
        }).catch(() => []);
        for (const s of seriesRows || []) {
          if (!s?.prefix || !String(employeeId).startsWith(s.prefix)) continue;
          const sep = s.separator || '-';
          const rest = String(employeeId).slice(s.prefix.length);
          if (sep && !rest.startsWith(sep)) continue;
          const m = rest.match(/(\d+)\s*$/);
          if (!m) continue;
          const num = parseInt(m[1], 10);
          const cur = s.lastIssuedNumber || 0;
          if (Number.isFinite(num) && num > cur) {
            await db.employeeCodeSeries.update({
              where: { id: s.id },
              data: { lastIssuedNumber: num, lastIssuedCode: employeeId },
            }).catch(() => null);
          }
        }
      } catch { /* non-fatal pointer sync */ }
    }

    // Try to create in database
    try {
      // Check for duplicate employeeId
      const existingEmployee = await db.employee.findUnique({
        where: { employeeId },
      });
      if (existingEmployee) {
        // BUG_466 — nothing was created: hand the allocated running number back.
        await releaseAllocatedSeriesNumber();
        return NextResponse.json(
          { error: 'Employee ID already exists' },
          { status: 409, headers: corsHeaders() }
        );
      }

      // (Duplicate official email is rejected above, BEFORE the Employee ID is
      // generated — BUG_432 — so it is not re-checked here.)

      // ─── Multi-tenancy: enforce group company employee strength limit ───
      //
      // If the new employee is being attached to a company that belongs to a
      // CompanyGroup with a `maxEmployees` barrier set, we need to verify the
      // barrier won't be breached.
      //
      // Two modes (group.employeeLimitMode):
      //   - 'per_company'  -> maxEmployees applies to EACH company in the group
      //   - 'group_total'  -> maxEmployees applies to the SUM across all companies
      //
      // If the company is not provided but a branch is, we'll resolve the
      // company from the branch.
      let effectiveCompanyId: string | null = companyId || null;
      if (!effectiveCompanyId && branchId) {
        const branch = await db.branch.findUnique({
          where: { id: branchId },
          select: { companyId: true },
        });
        if (branch) effectiveCompanyId = branch.companyId;
      }

      if (effectiveCompanyId) {
        const company = await db.company.findUnique({
          where: { id: effectiveCompanyId },
          select: {
            id: true,
            name: true,
            companyGroupId: true,
            companyGroup: {
              select: {
                id: true,
                name: true,
                employeeLimitMode: true,
                maxEmployees: true,
              },
            },
          },
        });

        if (company?.companyGroup && company.companyGroup.maxEmployees !== null && company.companyGroup.maxEmployees > 0) {
          const grp = company.companyGroup;
          if (grp.employeeLimitMode === 'per_company') {
            const countInCompany = await db.employee.count({
              where: { companyId: effectiveCompanyId, status: 'active' },
            });
            if (countInCompany >= grp.maxEmployees) {
              await releaseAllocatedSeriesNumber(); // BUG_466 — no employee, no consumed number
              return NextResponse.json(
                {
                  error: `Employee strength barrier reached. Company "${company.name}" already has ${countInCompany} active employee(s); the group "${grp.name}" caps each company at ${grp.maxEmployees}. Ask the super admin to raise the limit.`,
                  code: 'EMPLOYEE_STRENGTH_LIMIT_REACHED',
                  mode: 'per_company',
                  limit: grp.maxEmployees,
                  current: countInCompany,
                  companyName: company.name,
                  groupName: grp.name,
                },
                { status: 403, headers: corsHeaders() }
              );
            }
          } else {
            // group_total mode
            const groupCompanyIds = await db.company.findMany({
              where: { companyGroupId: grp.id },
              select: { id: true },
            });
            const countInGroup = await db.employee.count({
              where: {
                companyId: { in: groupCompanyIds.map((c) => c.id) },
                status: 'active',
              },
            });
            if (countInGroup >= grp.maxEmployees) {
              await releaseAllocatedSeriesNumber(); // BUG_466 — no employee, no consumed number
              return NextResponse.json(
                {
                  error: `Employee strength barrier reached. Group company "${grp.name}" already has ${countInGroup} active employee(s) across all its companies; the cap is ${grp.maxEmployees}. Ask the super admin to raise the limit.`,
                  code: 'EMPLOYEE_STRENGTH_LIMIT_REACHED',
                  mode: 'group_total',
                  limit: grp.maxEmployees,
                  current: countInGroup,
                  groupName: grp.name,
                },
                { status: 403, headers: corsHeaders() }
              );
            }
          }
        }
      }

      // ─── Build the create payload defensively ───
      // We start with the core fields that ALWAYS exist in the Employee table,
      // then conditionally add the optional relationship fields. This way, if
      // the DB is missing a column (e.g., reportingManagerId on a DB that
      // hasn't been schema-synced yet), Prisma won't throw P2009.
      const createData: Record<string, unknown> = {
        employeeId,
        firstName,
        lastName,
        // BUG_499 — the official column stores the provided company email, or
        // falls back to the personal email; no fabricated domain ever lands here.
        email: officialEmail || null,
        personalEmail: personalEmail || null,
        phone: phone || null,
        departmentId: departmentId,
        designationId: designationId,
        branchId: branchId || null,
        companyId: companyId || null,
        dateOfJoining: dateOfJoining ? new Date(dateOfJoining) : new Date(),
        dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null,
        // Task 136 — REAL birth date for birthday celebrations (dateOfBirth
        // stays the official 'as per records' date).
        // Task 136/138 — Original Birthday (real birth date for wishes); when
        // the admin didn't fill it, take the Date of Birth automatically —
        // HR/Employee can still edit it any time later.
        originalBirthday: originalBirthday ? new Date(originalBirthday) : (dateOfBirth ? new Date(dateOfBirth) : null),
        gender: gender || null,
        maritalStatus: maritalStatus || null,
        nationality: nationality || null,
        address: address || null,
        city: city || null,
        state: state || null,
        zipCode: zipCode || null,
        country: country || null,
        bloodGroup: bloodGroup || null,
        emergencyContactName: emergencyContactName || null,
        emergencyContactPhone: emergencyContactPhone || null,
        bankName: bankName || null,
        bankAccountNo: bankAccountNo || null,
        bankIfscCode: bankIfscCode || null,
        panNumber: panNumber || null,
        aadhaarNumber: aadhaarNumber || null,
        taxId: taxId || null,
        salary: salary ? parseFloat(String(salary)) : null,
        salaryCurrency: salaryCurrency || 'INR',
        userId: userId || null,
        avatar: avatar || null,
        // Employee Status & Type
        employeeStatus: employeeStatus || 'confirmed',
        employeeType: employeeType || 'full_time',
        isManagement: isManagement === true,
        status: 'active',
        // §4.3 / §12.1 — New employees start at "Pending Joining" lifecycle status.
        // They are NOT considered active for ESS purposes until the full onboarding
        // + verification + approval chain completes and lifecycleStatus → 'active'.
        // (The legacy `status` field stays 'active' for back-compat with existing
        // employee-list filters, but `lifecycleStatus` is the authoritative gate.)
        lifecycleStatus: 'pending_joining',
      };

      // Conditionally add optional relationship fields.
      // These are nullable columns added in newer schema versions. If the
      // underlying DB column doesn't exist yet (schema-sync hasn't run), Prisma
      // will throw P2009. To be safe, we wrap the create in a try/catch and
      // retry without these fields if the first attempt fails with P2009.
      const optionalRelationFields = {
        reportingManagerId: reportingManagerId || null,
        leavePolicyId: leavePolicyId || null,
        attendancePolicyId: attendancePolicyId || null,
        travelPolicyId: travelPolicyId || null,
        salaryStructureId: salaryStructureId || null,
      };

      let employee;
      // Bug 10 fix: ensure ALL Prisma-schema columns exist BEFORE the Prisma
      // create (which fails with P2022 if any are missing). Use
      // ensureEmployeeWriteColumns (not ensureEmployeeProfileColumns) because
      // it has the full DDL list with proper types (BOOLEAN, INTEGER, etc.).
      try {
        const { ensureEmployeeWriteColumns } = await import('@/lib/employee-profile-columns');
        await ensureEmployeeWriteColumns(db);
      } catch (e) {
        console.warn('[Employees POST] ensureEmployeeWriteColumns failed (non-fatal):', e);
      }
      try {
        // First attempt: include optional relationship fields
        employee = await db.employee.create({
          data: { ...createData, ...optionalRelationFields },
          include: { department: true, designation: true, branch: true },
        });
      } catch (firstErr) {
        const firstErrObj = firstErr as { code?: string; message?: string };
        // Bug 10: also catch P2022 (column missing) and retry without isManagement
        if (
          firstErrObj.code === 'P2009' ||
          firstErrObj.code === 'P2022' ||
          (firstErrObj.message && firstErrObj.message.includes('Unknown argument')) ||
          (firstErrObj.message && firstErrObj.message.includes('does not exist'))
        ) {
          console.warn('[Employees POST] First attempt failed, retrying without optional fields:', firstErrObj.message);
          const createDataStripped: Record<string, unknown> = { ...createData };
          delete createDataStripped.isManagement;
          employee = await db.employee.create({
            data: createDataStripped,
            include: { department: true, designation: true, branch: true },
          });
          // Set isManagement via raw SQL after create
          if (isManagement === true) {
            try {
              await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "isManagement" BOOLEAN NOT NULL DEFAULT false`);
              await db.$executeRawUnsafe(`UPDATE "Employee" SET "isManagement" = true WHERE "id" = $1`, employee.id);
            } catch (e) { console.warn('[Employees POST] isManagement post-update failed:', e); }
          }
        } else {
          // Re-throw other errors
          throw firstErr;
        }
      }

      // The Employee row now holds the allocated code — the number is consumed by
      // a real employee, so it is never released by the error paths below.
      allocatedSeries = null;

      try {
        const extraSets: string[] = [];
        const extraParams: unknown[] = [];
        let ei = 1;
        const extraMap: [string, unknown][] = [
          ['currentAddress', currentAddress],
          ['currentCity', currentCity],
          ['currentState', currentState],
          ['currentZipCode', currentZipCode],
          ['currentCountry', currentCountry],
          ['emergencyContactRelation', emergencyContactRelation],
          ['hasChronicIllness', body.hasChronicIllness],
          ['chronicIllnessDetails', body.chronicIllnessDetails],
          ['hasAllergies', body.hasAllergies],
          ['allergyDetails', body.allergyDetails],
          ['hasDisability', body.hasDisability],
          ['disabilityDetails', body.disabilityDetails],
          ['isOnMedication', body.isOnMedication],
          ['medicationDetails', body.medicationDetails],
          ['hasHadSurgery', body.hasHadSurgery],
          ['surgeryDetails', body.surgeryDetails],
          ['emergencyMedicalCondition', body.emergencyMedicalCondition],
          ['primaryPhysicianName', body.primaryPhysicianName],
          ['primaryPhysicianPhone', body.primaryPhysicianPhone],
          ['healthInsuranceProvider', body.healthInsuranceProvider],
          ['healthInsurancePolicyNo', body.healthInsurancePolicyNo],
          ['previousEmployer1', body.previousEmployer1],
          ['previousDesignation1', body.previousDesignation1],
          ['previousDuration1', body.previousDuration1],
          ['previousReason1', body.previousReason1],
          ['previousEmployer1Logo', body.previousEmployer1Logo],
          ['previousEmployer2', body.previousEmployer2],
          ['previousDesignation2', body.previousDesignation2],
          ['previousDuration2', body.previousDuration2],
          ['previousReason2', body.previousReason2],
          ['previousEmployer2Logo', body.previousEmployer2Logo],
          ['previousEmployer3', body.previousEmployer3],
          ['previousDesignation3', body.previousDesignation3],
          ['previousDuration3', body.previousDuration3],
          ['previousReason3', body.previousReason3],
          ['previousEmployer3Logo', body.previousEmployer3Logo],
          ['totalExperience', body.totalExperience],
          ['pfNumber', body.pfNumber],
          ['pfUAN', body.pfUAN],
          ['pfNomineeName', body.pfNomineeName],
          ['pfNomineeRelation', body.pfNomineeRelation],
          ['pfNomineePercentage', body.pfNomineePercentage],
          ['esiNumber', body.esiNumber],
          ['esiDispensary', body.esiDispensary],
          ['esiNomineeName', body.esiNomineeName],
          ['esiNomineeRelation', body.esiNomineeRelation],
          ['professionalTaxNumber', body.professionalTaxNumber],
          ['lwfNumber', body.lwfNumber],
          ['interests', body.interests],
          ['leavePolicyIds', body.leavePolicyIds],
          // ─── Add Employee form fields — stored via raw SQL ───
          ['middleName', body.middleName],
          ['displayName', body.displayName],
          ['salutation', body.salutation],
          ['marriageAnniversary', body.marriageAnniversary],
          ['religion', body.religion],
          ['fatherName', body.fatherName],
          ['motherName', body.motherName],
          ['spouseName', body.spouseName],
          ['childrenCount', body.childrenCount],
          ['physicallyChallenged', body.physicallyChallenged],
          ['languagesKnown', body.languagesKnown],
          ['hobbies', body.hobbies],
          ['alternatePhone', body.alternatePhone],
          ['workPhone', body.workPhone],
          ['linkedinUrl', body.linkedinUrl],
          ['costCenter', body.costCenter],
          ['shift', body.shift],
          ['noticePeriodDays', body.noticePeriodDays],
          ['sourceOfHire', body.sourceOfHire],
          ['accountHolderName', body.accountHolderName],
          ['accountType', body.accountType],
          ['upiId', body.upiId],
          ['drivingLicense', body.drivingLicense],
          ['taxRegime', body.taxRegime],
          ['joiningBonus', body.joiningBonus],
          ['retentionBonus', body.retentionBonus],
          ['variablePayPercentage', body.variablePayPercentage],
          ['subDept', body.subDept],
          ['grade', body.grade],
          ['skill', body.skill],
          ['plant', body.plant],
          ['posting', body.posting],
          // BUG_547 — Employee Sub Type from Company > Masters > Employee Sub
          // Types (the active sub types of the selected Employee Type). Runtime
          // column ensured above; read back by /api/employees/[id] + my-profile.
          ['employeeSubType', body.employeeSubType],
          // My-Profile follow-up — the other HR-entered Add Employee fields the
          // form sends but the POST dropped: contract tenure, trainee end,
          // probation period (days), HOD flag, employment category, holiday
          // calendar and contractor. Runtime columns ensured at the top of the
          // handler; `false` for isHOD is a real value (not skipped) so the
          // flag is cleared explicitly.
          ['contractStartDate', body.contractStartDate],
          ['contractEndDate', body.contractEndDate],
          ['traineeEndDate', body.traineeEndDate],
          ['probationDays', body.probationDays],
          ['isHOD', typeof body.isHOD === 'boolean' ? body.isHOD : undefined],
          ['employmentCategory', body.employmentCategory],
          ['holidayCalendar', body.holidayCalendar],
          ['contractor', body.contractor],
        ];
        for (const [col, val] of extraMap) {
          if (val !== undefined && val !== '') {
            extraSets.push(`"${col}" = $${ei++}`);
            extraParams.push(val);
          }
        }
        if (extraSets.length > 0) {
          extraParams.push(employee.id);
          await db.$executeRawUnsafe(`UPDATE "Employee" SET ${extraSets.join(', ')} WHERE "id" = $${ei}`, ...extraParams);
        }
      } catch (extraErr) {
        console.warn('[Employees POST] extra profile columns update failed:', extraErr);
      }

      // Task 137 — structured row collections for the NEW employee
      try {
        if (Array.isArray(body.experiences) && body.experiences.length) {
          await replaceEmployeeExperience(db as unknown as Record<string, unknown>, employee.id, body.experiences);
        }
        if (Array.isArray(body.skills) && body.skills.length) {
          await replaceEmployeeSkills(db as unknown as Record<string, unknown>, employee.id, body.skills);
        }
        if (Array.isArray(body.dependents) && body.dependents.length) {
          await replaceEmployeeDependents(db as unknown as Record<string, unknown>, employee.id, body.dependents);
        }
        if (Array.isArray(body.achievements) && body.achievements.length) {
          await replaceEmployeeAchievements(db as unknown as Record<string, unknown>, employee.id, body.achievements);
        }
      } catch (rowsErr) {
        console.warn('[Employees POST] experience/skill/dependent/achievement rows update failed:', rowsErr);
      }

      // ─── BUG_318 (CTC capture at Add Employee) — persist the Annual CTC the
      // form now captures (HR's report: CTC was nowhere capturable, so the
      // Transfer page showed ₹0). BEST-EFFORT: a compensation failure must
      // never fail the employee creation — log it and surface a warning in the
      // response instead. upsertCompensation writes the EmployeeCompensation
      // row (source 'add_employee', effective from the joining date, with the
      // form's ctcComponents breakdown when sent) and keeps the legacy
      // Employee.salary column in sync — the column the Transfer / Promotion
      // pages and the employee list actually read.
      let compensationWarning: string | null = null;
      const addEmployeeCtc = Number(body.ctc);
      if (Number.isFinite(addEmployeeCtc) && addEmployeeCtc > 0) {
        try {
          const compRow = await upsertCompensation(db as unknown as Parameters<typeof upsertCompensation>[0], {
            employeeId: employee.id,
            ctc: addEmployeeCtc,
            components: body.ctcComponents ?? undefined,
            effectiveFrom: body.dateOfJoining || null,
            source: 'add_employee',
            createdById: decodedUserId,
          });
          // Future DOJ: the lib syncs Employee.salary only when the new row
          // starts today or earlier (that is when it closes a previous row).
          // A joiner whose DOJ is still ahead must show the real CTC on
          // Transfer / Promotion right away too, so sync the column here as
          // well (best-effort — the compensation row stays authoritative).
          const effFrom = compRow?.effectiveFrom ? new Date(compRow.effectiveFrom as string | Date) : null;
          if (effFrom && !isNaN(effFrom.getTime()) && effFrom.getTime() > Date.now()) {
            try {
              await db.employee.update({
                where: { id: employee.id },
                data: { salary: addEmployeeCtc, salaryCurrency: 'INR' },
              });
            } catch { /* salary column may not exist on a legacy tenant — non-fatal */ }
          }
        } catch (compErr) {
          compensationWarning = `Employee saved, but the Annual CTC could not be recorded: ${(compErr as Error)?.message || 'unknown error'}`;
          console.warn('[Employees POST] BUG_318 compensation upsert failed (non-fatal):', compErr);
        }
      }

      if (isAuthed && decodedUserId) {
        try {
          await db.auditLog.create({
            data: {
              userId: decodedUserId,
              action: 'CREATE_EMPLOYEE',
              module: 'employees',
              details: `Created employee ${employee.employeeId} - ${firstName} ${lastName}`,
              targetEmployeeId: employee.id,
              approvalStatus: 'pending_joining',
            },
          });
        } catch { /* non-critical */ }

        // §12.1 — Write the initial lifecycle history row (Pending Joining)
        try {
          await db.employeeLifecycleHistory.create({
            data: {
              employeeId: employee.id,
              status: 'pending_joining',
              fromStatus: null,
              reason: 'Employee record created by HR',
              actorUserId: decodedUserId,
            },
          });
        } catch { /* non-critical — schema-sync may not have run yet */ }
      }

      // ─── BUG_401 — persist the Add Employee "ESS Login Access" and "Profile
      // Completion Due" choices. The form posted them but the server dropped
      // them; they now live with the employee (one JSON row in the Setting
      // table — the Employee model has no JSON column) and drive the
      // "complete your profile by" date in the invitation email.
      if (isAuthed && decodedTenantId) {
        await saveEmployeeCreationPrefs(db, decodedTenantId, employee.id, {
          essLoginAccess: body.essLoginAccess !== false,
          profileCompletionDue: String(body.profileCompletionDue || ''),
          employeeId: employee.employeeId,
          // BUG_500 — the "Send credentials to" choice travels with the prefs
          // (login/credentials routes read it back via the prefs getter).
          loginEmailChoice,
          // BUG_550 — the Employee Role chosen on the form (Company > Masters >
          // Roles name); credentials / invite flows resolve it to an RBAC key.
          roleName: typeof role === 'string' ? role.trim() : null,
        });
      }

      // ─── Role-based User account creation ───
      // IMPORTANT: We do NOT auto-create a User account here. The employee is
      // created with userId = null. The admin must explicitly create login
      // credentials via the "Login Credentials" tab (or invite the employee)
      // to activate their login access. This ensures the "No Account" metric
      // correctly reflects employees who haven't been given login access yet.
      //
      // The role is stored on the Employee record's `role` field (if provided)
      // so it can be used when the admin later creates credentials via
      // /api/employees/credentials POST.
      //
      // If the form explicitly passes a `userId` (e.g., linking an existing
      // user), we honor that. But we don't create a new User automatically.
      if (userId) {
        // An explicit userId was provided — link the existing user to this employee
        try {
          await db.employee.update({
            where: { id: employee.id },
            data: { userId },
          });
        } catch (linkErr) {
          console.error('[Employees POST] Failed to link existing user to employee (non-critical):', linkErr);
        }
      }

      // Store the intended role on the employee record for later use when
      // credentials are created. We use a separate field or audit log.
      if (role && isAuthed && decodedUserId) {
        try {
          await db.auditLog.create({
            data: {
              userId: decodedUserId,
              action: 'EMPLOYEE_ROLE_SET',
              module: 'employees',
              details: `Employee ${employee.employeeId} - ${firstName} ${lastName} intended role: ${role} (credentials not yet created)`,
            },
          });
        } catch { /* non-critical */ }
      }

      // Create EmployeeCompanyMapping for the primary company (if companyId is provided)
      const mappingCompanyId = companyId || null;
      if (mappingCompanyId) {
        try {
          await db.employeeCompanyMapping.create({
            data: {
              employeeId: employee.id,
              companyId: mappingCompanyId,
              employeeCode: employeeId,
              departmentId: departmentId || null,
              designationId: designationId || null,
              branchId: branchId || null,
              isPrimary: true,
              status: 'active',
              dateOfJoining: dateOfJoining ? new Date(dateOfJoining) : new Date(),
            },
          });
        } catch (mappingErr) {
          console.error('Failed to create EmployeeCompanyMapping (non-critical):', mappingErr);
        }
      }

      // ─── Auto-create probation review if employeeStatus is 'probation' ───
      // When a new employee is created with employeeStatus='probation' AND
      // dateOfJoining is provided, we automatically create a PerformanceReview
      // (reviewCycle='Probation') with:
      //   - probationStartDate = dateOfJoining
      //   - probationEndDate = from the form (editable, default = joining + 6 months)
      //   - status = 'pending' (goes to HR/Admin for review)
      //
      // DYNAMIC ASSIGNMENT (Employee Configuration → Probation & Notice): a
      // freshly added joiner whose employment type the configuration puts on
      // probation (probEnabled + the type's probationMonths > 0, excluding
      // intern/trainee/contract/consultant) gets the probation assigned at
      // creation too — even though the record starts at 'pending_joining'.
      // This is the "connect" between /employees/configuration and the
      // particular employee being added.
      const pnCfg = empRules?.probationNotice || null;
      const pnTypeRaw = employeeType || body.employmentType || null;
      const pnRow = pnCfg ? probationForType(pnCfg, pnTypeRaw) : null;
      const pnExempt = /intern|trainee|contract|consultant/i.test(String(pnTypeRaw || ''));
      const willBeProbation = !!(
        pnCfg && pnCfg.probEnabled && pnRow && Number(pnRow.probationMonths) > 0 &&
        !pnExempt && employeeStatus !== 'confirmed'
      );
      if ((employeeStatus === 'probation' || willBeProbation) && dateOfJoining) {
        try {
          const onboardingConfig = await loadEmployeeSetting(db as unknown as Record<string, unknown>, request, 'employee_onboarding_config', {
            autoCreateProbationReview: true, defaultProbationMonths: 6, initialProbationStatus: 'pending',
          });
          // Calculate the probation end date — the configured probation months
          // for the type win; the form-provided date and the generic default
          // are the next fallbacks.
          // Use the form-provided probationEndDate if available, otherwise default to 6 months
          let endDate: Date;
          if (probationEndDate) {
            endDate = new Date(probationEndDate);
          } else if (willBeProbation && pnRow && Number(pnRow.probationMonths) > 0) {
            endDate = new Date(dateOfJoining);
            endDate.setMonth(endDate.getMonth() + Number(pnRow.probationMonths));
          } else if (Number(body.probationDays) > 0) {
            // HR-entered "Probation Period" on Add Employee (days) — the review
            // ends exactly then instead of falling back to the generic default.
            endDate = new Date(dateOfJoining);
            endDate.setDate(endDate.getDate() + Number(body.probationDays));
          } else {
            endDate = new Date(dateOfJoining);
            endDate.setMonth(endDate.getMonth() + Number(onboardingConfig.defaultProbationMonths));
          }

          // Calculate the probation period in months (for display)
          const startDate = new Date(dateOfJoining);
          const probPeriodMs = endDate.getTime() - startDate.getTime();
          const probPeriodMonths = Math.round(probPeriodMs / (1000 * 60 * 60 * 24 * 30));

          // Serialize probation data as JSON in comments field
          const probationData = JSON.stringify({
            probationStartDate: dateOfJoining,
            probationEndDate: endDate.toISOString().split('T')[0],
            probationPeriod: probPeriodMonths || Number(onboardingConfig.defaultProbationMonths),
            extensionPeriod: 0,
            performanceRating: 0,
            reviewComments: 'Auto-created from employee onboarding. Employee status: Probation.',
            kpiStatus: 'pending',
            decision: 'pending',
            effectiveDate: endDate.toISOString().split('T')[0],
            confirmationLetter: null,
            autoCreated: true,
            // Workflow tracking
            workflowStage: 'hr_review',
            hrActionDate: null,
            mdActionDate: null,
            // Alert tracking
            alertSent10Day: false,
            alertSent3Day: false,
            alertSent1Day: false,
            alertSentOverdue: false,
          });

          await db.performanceReview.create({
            data: {
              employeeId: employee.id,
              reviewCycle: 'Probation',
              reviewPeriod: `Probation (${probPeriodMonths || 6} months)`,
              reviewerId: decodedUserId || null,
              rating: 0,
              overallRating: 0,
              comments: probationData,
              strengths: null,
              improvements: null,
              status: 'pending',
              reviewDate: endDate,
            },
          }).catch((createErr: { code?: string; message?: string }) => {
            console.error('[Employees POST] Failed to auto-create probation review:', createErr);
          });

          console.log(`[Employees POST] Auto-created probation review for employee ${employee.employeeId} (joining: ${dateOfJoining}, end: ${endDate.toISOString().split('T')[0]})`);
        } catch (probationErr) {
          console.error('[Employees POST] Failed to auto-create probation review (non-critical):', probationErr);
        }
      }

      // ─── §4.4 — Send onboarding invitation if requested ───
      // The Add Employee form sends `sendInvitation` = 'now' | 'schedule' | 'later'.
      // When 'now': generate login credentials (username + temp password), create
      //   a User account, send the invitation email to the personal email, and
      //   create a secure expiring token for the onboarding portal.
      // When 'schedule': credentials are created but the EMAIL is queued —
      //   /api/cron/scheduled-invitations sends it on the HR-selected date.
      // When 'later' or not set: no invitation is sent.
      //
      // Bug sheet issue 6 — the HR's explicit radio choice is the source of
      // truth. An immediate invitation is sent ONLY when HR selected
      // "Send now"; settings-driven auto-sends ("Invite mode: Auto",
      // "Send credentials on employee creation") no longer upgrade a
      // "Don't send yet" / "Schedule" choice into an immediate email.
      const sendInvitationRaw = String(body.sendInvitation || body.invite || 'later').toLowerCase();
      let sendInvitation = sendInvitationRaw;
      // Scheduled date from the form ("Send On" datetime-local).
      const rawInviteDate = body.inviteDate || body.scheduleAt || null;
      const scheduledAtDate = rawInviteDate ? new Date(String(rawInviteDate)) : null;
      const hasValidSchedule = !!(scheduledAtDate && !isNaN(scheduledAtDate.getTime()) && scheduledAtDate.getTime() > Date.now() - 60000);
      if (sendInvitation === 'schedule' && !hasValidSchedule) {
        // "Schedule" without a usable date would silently never send —
        // degrade to "Don't send yet" so HR sees the real state.
        sendInvitation = 'later';
      }
      // ── BUG_338: temporary password validity from Login Credentials settings
      // ("24 hours" / "48 hours" / "7 days") — the invite/credentials link must
      // not outlive the configured temp password window.
      const validityHoursOf = (v: unknown): number | null => {
        const m = String(v || '').match(/(\d+)\s*(hour|day)/i);
        if (!m) return null;
        const n = parseInt(m[1], 10);
        return m[2].toLowerCase() === 'day' ? n * 24 : n;
      };
      const tempValidityHours = validityHoursOf(empRules?.loginCredentials?.tempValidity);
      // BUG_401 — invite settings drive the credential link validity
      const inviteExpiryDays = Number(empRules?.invite.expiryDays) || 7;
      const credentialExpiryDays =
        tempValidityHours && tempValidityHours > 0
          ? Math.max(1, Math.min(inviteExpiryDays, Math.ceil(tempValidityHours / 24)))
          : inviteExpiryDays;
      let invitationResult: { token?: string; onboardingLink?: string; loginUrl?: string; expiresAt?: Date; username?: string; password?: string; emailSent?: boolean; emailError?: string; usedFallbackFrom?: boolean; deliveryCode?: InvitationDeliveryCode; deliveryNote?: string; status?: 'sent' | 'failed' | 'scheduled' | 'not_sent'; failed?: boolean } | null = null;
      let invitationError: string | null = null;
      // BUG_505 — the username follows Settings → Login Credentials → Username
      // Format (shared by the invite and the auto-create paths below):
      // 'Employee Code' → the generated employee ID (login by Employee ID works
      // via the auth employeeId path); otherwise the login email per the "Send
      // credentials to" choice. User.email always stays a real address.
      const usernameFormat = String(empRules?.loginCredentials?.usernameFormat || '');
      const username = usernameFormat === 'Employee Code' ? employeeId : loginEmail;
      // BUG_505 — the temporary password follows Settings → Login Credentials
      // at run time: "HR sets manually" REQUIRES the password HR typed on the
      // form (validated against the Login & Security policy); "Auto-generate"
      // issues a policy-compliant random one. The old path always generated a
      // throwaway password regardless of the setting. `strict` (Send now /
      // Schedule) throws when HR typed nothing in manual mode; the auto-create
      // path passes `strict: false` and simply skips when no password is given.
      const loginCredCfg = empRules?.loginCredentials || null;
      const hrManualMode = String(loginCredCfg?.initialPassword || '').toLowerCase().includes('manual');
      const typedPassword = typeof body.password === 'string' ? body.password : '';
      const { hashPasswordFast } = await import('@/lib/auth');
      // BUG_505 — "Ask for a new password at first login" (forceChange) from settings.
      const mustChangePassword = !loginCredCfg || loginCredCfg.forceChange !== false;
      let strictPassword = sendInvitation === 'now' || sendInvitation === 'schedule';
      const issueTempPassword = async (strict: boolean): Promise<string | null> => {
        if (hrManualMode && !typedPassword) {
          if (strict) {
            throw new Error('Initial password must be entered by HR (Login Credentials setting "HR sets manually") — the employee record was saved, but no invitation was sent.');
          }
          return null;
        }
        if (typedPassword && empRules) {
          const pwdErr = checkPasswordPolicy(empRules.loginSecurity, typedPassword);
          if (pwdErr) {
            throw new Error(`Initial password rejected: ${pwdErr} — the employee record was saved, but no invitation was sent.`);
          }
        }
        return typedPassword || (empRules ? generatePolicyPassword(empRules.loginSecurity) : generateRandomPassword());
      };

      // Directory "view password" — make sure the plaintext mirror column
      // exists in both databases before the login-account paths below write
      // it (idempotent, non-fatal; the credentials routes do the same).
      await ensureDisplayPasswordColumn(db).catch(() => null);
      try { await ensureDisplayPasswordColumn(getPlatformDb()); } catch { /* best-effort */ }

      // ─── Create or update User account (BUG_550 role → RBAC key) ───
      // FIX (login bug): `auth` was referenced here but NEVER declared →
      // ReferenceError at runtime → caught as "non-fatal" → the User account
      // was never created → the employee could NEVER log in with the
      // credentials shown to HR. Use the decoded JWT values instead.
      // `plainPassword` — the temporary password the invite/auto-create path
      // issues for this account; mirrored into User.displayPassword so the
      // Directory can show/copy the exact working password.
      const ensureLoginAccount = async (hashedPwd: string, plainPassword?: string | null): Promise<{ userAccount: { id: string } | null; userCreateError: string | null }> => {
        let userAccount: { id: string } | null = null;
        let userCreateError: string | null = null;
        try {
          // Resolve a tenantId that EXISTS in this DB. The User.tenantId FK
          // references the Tenant table in the SAME database — passing the
          // JWT tenantId blindly can violate the FK when the value belongs
          // to the platform DB. Verify first, fall back to null (nullable).
          let userTenantId: string | null = decodedTenantId || null;
          if (userTenantId) {
            const tenantRow = await db.tenant.findUnique({
              where: { id: userTenantId },
              select: { id: true },
            }).catch(() => null);
            if (!tenantRow) userTenantId = null;
          }

          // Check if user already exists with this email — the account is
          // keyed by the LOGIN email (not the username, which may be the
          // employee code when usernameFormat = 'Employee Code').
          // BUG_550 — the form's "Employee Role" is a Company > Masters > Roles
          // name / RBAC key; resolveEmployeeRole maps it to the RBAC Role key
          // that controls access (Tenant Admin → tenant_admin, HR Admin →
          // hr_admin, Manager, Employee …; an unmapped master name gets its own
          // RBAC Role row).
          const roleResolution = await resolveEmployeeRole(
            db as unknown as Parameters<typeof resolveEmployeeRole>[0],
            role,
            userTenantId || decodedTenantId || null,
          );
          // Login lowercases whatever the user types, so the account MUST live
          // under the lowercase address or an email login with the credentials
          // HR sees fails with "Invalid email" (BUG_504/534 family). The emails
          // themselves keep the original casing of the address.
          const accountEmail = loginEmail.toLowerCase();
          const existingUser = await db.user.findUnique({ where: { email: accountEmail } });
          if (existingUser) {
            // Update password + reactivate. BUG_352: a temporary password
            // must be changed at first login before the app is usable
            // (BUG_505: "Ask for a new password at first login" setting).
            await db.user.update({
              where: { id: existingUser.id },
              data: {
                password: hashedPwd,
                status: 'active',
                mustChangePassword,
                ...(role ? { role: roleResolution.key } : {}),
              },
            });
            userAccount = existingUser;
          } else {
            // Create new user — role comes from the form's "Employee Role"
            // selection (resolved to an RBAC key); default to 'employee'.
            const newUser = await db.user.create({
              data: {
                // BUG_500 — User.email stays an email (loginEmail). When the
                // username is the employee code, the code still logs in via
                // the auth employeeId path.
                email: accountEmail,
                password: hashedPwd,
                name: `${firstName} ${lastName}`,
                role: role ? roleResolution.key : 'employee',
                tenantId: userTenantId,
                status: 'active',
                // BUG_340: the employee has not filled their ESS details yet —
                // gate the first login to /complete-profile so they see the
                // sections to fill (personal, address, bank, documents …).
                // /api/profile/complete flips it back to true on submit.
                profileCompleted: false,
                // BUG_352: the password below is a temporary one — force a
                // change at first login before the joiner can use the app
                // (BUG_505 forceChange setting).
                mustChangePassword,
              },
            });
            userAccount = newUser;
          }
          // BUG_550 — RBAC assignment for the exact resolved role (so the
          // Tenant Management → RBAC matrices apply to this account). Best-effort.
          if (userAccount && roleResolution.roleId) {
            try {
              // findFirst + create instead of a compound-unique upsert: the
              // compound key carries a nullable companyId, which the typed
              // unique input cannot express as null.
              const alreadyAssigned = await db.userRoleAssignment.findFirst({
                where: { userId: userAccount.id, roleId: roleResolution.roleId, companyId: null },
                select: { id: true },
              });
              if (!alreadyAssigned) {
                await db.userRoleAssignment.create({
                  data: { userId: userAccount.id, roleId: roleResolution.roleId, companyId: null, assignedBy: decodedUserId || null },
                });
              }
            } catch { /* assignment is best-effort */ }
          }
          // Link user to employee
          if (userAccount) {
            // Directory "view password" — mirror the plaintext so HR can see /
            // copy the exact password this account logs in with. Both password
            // paths (invite + auto-create) flow through here.
            if (plainPassword) {
              await storeDisplayPassword(db, getPlatformDb(), userAccount.id, plainPassword, loginEmail).catch(() => null);
            }
            await db.employee.update({
              where: { id: employee.id },
              data: { userId: userAccount.id },
            }).catch(() => { /* non-fatal */ });
          }
        } catch (userErr) {
          console.error('[Employees POST] Failed to create user account:', userErr);
          userCreateError = (userErr as Error)?.message || 'User account creation failed';
        }
        return { userAccount, userCreateError };
      };

      // BUG_401 — "ESS Login Access" OFF on the form: no login account and no
      // invitation are created at all (the radios are moot until HR enables it
      // again); the response says so instead of pretending to send.
      const essLoginAccess = body.essLoginAccess !== false;
      if (strictPassword && isAuthed && decodedUserId && !essLoginAccess) {
        invitationError = 'ESS Login Access is disabled for this employee — no login account or invitation was created. Enable it on the form (or in Directory → Login Credentials) to invite the joiner.';
        strictPassword = false;
      }
      if (strictPassword && isAuthed && decodedUserId) {
        try {
          const { createInvitation, transitionLifecycle, writeAuditLog } = await import('@/lib/employee-lifecycle');

          // ─── BUG-09: Generate secure login credentials ───
          // Module-level generateRandomPassword() issues the temporary password.
          const tempPassword = (await issueTempPassword(true)) as string;
          const hashedPwd = await hashPasswordFast(tempPassword);

          const { userAccount, userCreateError } = await ensureLoginAccount(hashedPwd, tempPassword);

          // If the User account could not be created, DO NOT pretend the
          // credentials work. Fail the invitation with a clear reason so HR
          // sees an actionable error instead of unusable credentials.
          if (!userAccount) {
            throw new Error(`Login account could not be created: ${userCreateError || 'unknown error'} — the employee record was saved, but login credentials were NOT generated.`);
          }

          // ─── Create secure invitation token ───
          const { token, expiresAt } = await createInvitation(db, employee.id, {
            sentById: decodedUserId,
            sentByName: decodedEmail || null,
            expiryDays: credentialExpiryDays,
            // BUG_500 — the invitation targets the login email (Send
            // credentials to: Company email / Personal email).
            emailTarget: loginEmail || undefined,
          });

          // Bug sheet issue 6 — the HR radio decides what happens to the invitation:
          //   'now'      → the email goes out right here; the invitation, employee
          //                and lifecycle status follow the REAL delivery result
          //                (BUG_483: a failed send is "Invite failed", never "Sent")
          //   'schedule' → queued with scheduledFor + encrypted temp password;
          //                /api/cron/scheduled-invitations emails it on the
          //                chosen date, then wipes the password column
          //   'later'    → nothing is created (the block is not entered)
          const scheduled = sendInvitation === 'schedule' && !!scheduledAtDate;
          if (scheduled) {
            const { encryptForInvitation } = await import('@/lib/invitation-crypto');
            // The onboarding link must still be alive AFTER the scheduled send:
            // expiry = scheduled date + the configured credential window.
            const schedExpires = new Date((scheduledAtDate as Date).getTime() + credentialExpiryDays * 86400000);
            await db.employeeInvitation.update({
              where: { token },
              data: {
                status: 'pending',
                sentAt: null,
                deliveryStatus: null,
                scheduledFor: scheduledAtDate as Date,
                scheduledPwdEnc: encryptForInvitation(tempPassword),
                expiresAt: schedExpires > expiresAt ? schedExpires : expiresAt,
              },
            });
            // A queued invitation counts as invited: the scheduler mails it on
            // the chosen date and reports its own delivery result then.
            await db.employee.update({
              where: { id: employee.id },
              data: { credentialsStatus: 'invited', credentialsInvitedAt: new Date(), credentialsInvitedBy: decodedUserId },
            }).catch(() => { /* non-fatal */ });
            try {
              await transitionLifecycle(db, employee.id, 'invitation_sent', {
                actorUserId: decodedUserId,
                actorName: decodedEmail || null,
                reason: 'Invitation scheduled on employee creation',
              });
            } catch { /* non-fatal — employee might already be in invitation_sent */ }
            await writeAuditLog(db, {
              userId: decodedUserId,
              action: 'EMPLOYEE_INVITATION_SCHEDULED',
              module: 'employees',
              details: `Invitation scheduled to ${loginEmail} for ${(scheduledAtDate as Date).toISOString()} — the email goes out on that date`,
              targetEmployeeId: employee.id,
              reason: `Expires at ${expiresAt.toISOString()}`,
            });
          }

          // ─── BUG-10 / BUG_483: send the invitation email ("Send now") ───
          // The OLD flow marked the invitation 'sent', moved the lifecycle to
          // invitation_sent and wrote an "Invitation sent" audit row BEFORE the
          // provider was even called, so a dead Resend key still showed
          // "Invitation Sent" on the joiner. Now nothing is marked sent until the
          // provider confirms a real (non-sandbox) hand-off; a failed send parks
          // the invitation at 'failed' / the employee at 'invite_failed', keeps the
          // lifecycle where it is, alerts HR in-app and leaves Resend available.
          let emailSent = false;
          let emailError: string | undefined;
          let usedFallbackFrom = false;
          let inviteFailed = false;
          if (sendInvitation === 'now') {
            await db.employeeInvitation.update({
              where: { token },
              data: { status: 'pending', sentAt: null, deliveryStatus: 'queued' },
            }).catch(() => { /* non-fatal */ });
            try {
              const origin = new URL(request.url).origin;
              const loginUrl = `${origin}/login`;
              const onboardingLink = `${origin}/onboarding-portal?token=${token}`;
              const tenantName = companyName
                || (decodedTenantId
                  ? (await db.tenant.findUnique({ where: { id: decodedTenantId }, select: { name: true } }).catch(() => null))?.name || ''
                  : '')
                || '3Boxes HRMS';

              const { buildInvitationEmailHtml, INVITATION_EMAIL_SUBJECT } = await import('@/lib/invitation-email');
              // BUG_401 — the joiner is told by when to complete the profile
              // (HR's "Profile Completion Due" choice) and which sections
              // Settings → Invite assigns.
              const completeBy = profileCompletionDueDate(body.profileCompletionDue, dateOfJoining)?.label || null;
              const emailHtml = buildInvitationEmailHtml({
                tenantName,
                firstName,
                lastName,
                employeeId: employee.employeeId,
                username,
                tempPassword,
                onboardingLink,
                loginUrl,
                credentialExpiryDays,
                tempValidity: empRules?.loginCredentials?.tempValidity || null,
                completeBy,
                sections: empRules?.invite?.sections ?? null,
              });
              const inviteSubject = INVITATION_EMAIL_SUBJECT(tenantName);

              // Same provider chain as every other invite path (Resend → tenant
              // SMTP fallback, Resend SANDBOX "success" counted as a failure).
              const { sendInvitationEmail, sendManagerInviteCopy } = await import('@/lib/invitation-sender');
              const delivery = await sendInvitationEmail(
                db as unknown as Parameters<typeof sendInvitationEmail>[0],
                decodedTenantId || '',
                { to: loginEmail, subject: inviteSubject, html: emailHtml },
              );
              emailSent = delivery.emailSent;
              emailError = delivery.emailError;
              usedFallbackFrom = delivery.usedFallbackFrom;

              // BUG_505 — "Send a copy to the reporting manager": after a REAL
              // delivery the manager gets a short FYI (no password). Best-effort.
              if (emailSent && empRules?.loginCredentials?.copyToManager === true) {
                try {
                  const withMgr = await db.employee.findUnique({
                    where: { id: employee.id },
                    select: { reportingManager: { select: { email: true, personalEmail: true, firstName: true, lastName: true } } },
                  }).catch(() => null);
                  if (withMgr?.reportingManager) {
                    await sendManagerInviteCopy({
                      manager: withMgr.reportingManager,
                      employee: { employeeId: employee.employeeId, firstName, lastName },
                      loginEmail,
                      username,
                      tenantName,
                      sentByName: decodedEmail || null,
                    });
                  }
                } catch { /* best-effort copy */ }
              }
            } catch (emailErr) {
              console.error('[Employees POST] Email sending failed:', emailErr);
              emailError = emailErr instanceof Error ? emailErr.message : 'Email sending failed';
            }
            inviteFailed = !emailSent;

            if (emailSent) {
              // Real delivery → invitation sent, credentials invited, lifecycle advanced.
              await db.employeeInvitation.update({
                where: { token },
                data: { status: 'sent', sentAt: new Date(), deliveryStatus: 'delivered', deliveryError: null },
              }).catch(() => { /* non-fatal */ });
              await db.employee.update({
                where: { id: employee.id },
                data: { credentialsStatus: 'invited', credentialsInvitedAt: new Date(), credentialsInvitedBy: decodedUserId },
              }).catch(() => { /* non-fatal */ });
              try {
                await transitionLifecycle(db, employee.id, 'invitation_sent', {
                  actorUserId: decodedUserId,
                  actorName: decodedEmail || null,
                  reason: 'Onboarding invitation sent on employee creation',
                });
              } catch { /* non-fatal — employee might already be in invitation_sent */ }
              await writeAuditLog(db, {
                userId: decodedUserId,
                action: 'EMPLOYEE_INVITATION_SENT',
                module: 'employees',
                details: `Invitation sent to ${loginEmail} (email delivered)`,
                targetEmployeeId: employee.id,
                reason: `Expires at ${expiresAt.toISOString()}`,
              });
            } else {
              // BUG_483 — honest failure path (same as dispatchEmployeeInvitation /
              // /api/employees/invitations): invite failed, HR alerted, Resend available.
              const prevEmp = await db.employee.findUnique({
                where: { id: employee.id },
                select: { credentialsStatus: true },
              }).catch(() => null);
              await db.employeeInvitation.update({
                where: { token },
                data: { status: 'failed', deliveryStatus: 'failed', deliveryError: emailError || null },
              }).catch(() => { /* non-fatal */ });
              await db.employee.update({
                where: { id: employee.id },
                data: { credentialsStatus: 'invite_failed' },
              }).catch(() => { /* non-fatal */ });
              await writeAuditLog(db, {
                userId: decodedUserId,
                action: 'EMPLOYEE_INVITATION_FAILED',
                module: 'employees',
                details: `Invite FAILED for ${loginEmail} — status "Invite failed" (NOT sent)${emailError ? `: ${emailError}` : ''}`,
                targetEmployeeId: employee.id,
                fieldName: 'credentialsStatus',
                oldValue: prevEmp?.credentialsStatus || null,
                newValue: 'invite_failed',
                reason: emailError || 'Email delivery failed',
              });
              // HR alert (in-app bell) — every active HR/admin account of the tenant.
              try {
                if (decodedTenantId) {
                  const { createNotification } = await import('@/lib/notifications');
                  const hrUsers = await db.user.findMany({
                    where: { role: { in: ['hr_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'company_hr_admin'] }, status: 'active' },
                    select: { id: true },
                    take: 50,
                  });
                  const empName = `${firstName || ''} ${lastName || ''}`.trim() || loginEmail;
                  for (const hrUser of hrUsers) {
                    await createNotification({
                      tenantId: String(decodedTenantId),
                      userId: hrUser.id,
                      title: 'Invitation email failed',
                      message: `The invitation email to ${empName} (${loginEmail}) could NOT be delivered${emailError ? `: ${emailError}` : ''}. Fix the sending domain / tenant SMTP, then use Resend on the employee record or New Joiners & Invites.`,
                      type: 'error',
                      category: 'alert',
                      link: '/employees/joiners',
                    });
                  }
                }
              } catch (notifyErr) {
                console.warn('[Employees POST] invite-failed HR alert failed (non-fatal):', notifyErr instanceof Error ? notifyErr.message : notifyErr);
              }
            }
          }

          const origin = new URL(request.url).origin;
          // Classified delivery reason ("No email provider configured", "Resend
          // sandbox — recipient did not receive it", provider error …) so the
          // Add Employee card can say exactly why nothing arrived and offer the
          // link + credentials to share manually.
          const deliverySummary = summarizeInvitationDelivery({ emailSent, emailError, usedFallbackFrom });
          invitationResult = {
            token,
            onboardingLink: `${origin}/onboarding-portal?token=${token}`,
            loginUrl: `${origin}/login`,
            expiresAt,
            username,
            password: tempPassword,
            emailSent,
            usedFallbackFrom,
            deliveryCode: deliverySummary.code,
            deliveryNote: deliverySummary.note,
            emailError,
            // BUG_483 — honest outcome for the UI: 'sent' | 'failed' | 'scheduled'
            status: inviteFailed ? 'failed' : emailSent ? 'sent' : 'scheduled',
            failed: inviteFailed,
          };
        } catch (invErr) {
          console.error('[Employees POST] Failed to send invitation:', invErr);
          invitationError = (invErr as Error)?.message || 'Invitation / credential generation failed';
        }
      }

      // ─── BUG_505 — "Auto-create login for every employee" (Settings → Login
      // Credentials). With "Don't send yet" the login account is still created
      // when the setting is ON (default): no email, no invitation token — HR
      // shares the credentials shown on the confirmation or sends the invite
      // later from New Joiners. OFF → nothing is created here (the invite /
      // credentials flows create it on request). The password follows the
      // Initial Password setting (HR-typed, else policy random); "HR sets
      // manually" without a typed password skips the account with a notice.
      if (sendInvitation === 'later' && isAuthed && decodedUserId && essLoginAccess && empRules && empRules.loginCredentials.autoCreate !== false) {
        try {
          const tempPassword = await issueTempPassword(false);
          if (tempPassword) {
            const hashedPwd = await hashPasswordFast(tempPassword);
            const { userAccount, userCreateError } = await ensureLoginAccount(hashedPwd, tempPassword);
            if (userAccount) {
              invitationResult = {
                username,
                password: tempPassword,
                loginUrl: `${new URL(request.url).origin}/login`,
                emailSent: false,
                // honest outcome: account created, NO email sent
                status: 'not_sent',
                failed: false,
                deliveryNote: 'No email was sent — you chose "Don\'t send yet". Share the login details below with the employee.',
              };
            } else {
              invitationError = `Login account could not be created: ${userCreateError || 'unknown error'}`;
            }
          } else {
            invitationError = 'Login account not created — Employee Settings has Initial password = "HR sets manually" and no temporary password was typed.';
          }
        } catch (autoErr) {
          console.error('[Employees POST] auto-create login failed:', autoErr);
          invitationError = (autoErr as Error)?.message || 'Login account creation failed';
        }
      }

      // Bug sheet issue 6 — opportunistically flush any scheduled invitations
      // that have become due (e.g. HR picked "Schedule" earlier, the date has
      // now passed, and the daily cron hasn't run yet). Fire-and-forget: the
      // response must never wait on it.
      try {
        const { processScheduledInvitations } = await import('@/lib/scheduled-invitations');
        void processScheduledInvitations(db).catch((e) =>
          console.warn('[Employees POST] scheduled invitation sweep failed (non-fatal):', e)
        );
      } catch { /* non-fatal */ }

      return NextResponse.json(
        {
          employee,
          employeeId: employee.employeeId, // BUG-15/16: explicitly include employeeId for the frontend
          employeeDbId: employee.id, // internal DB ID
          // BUG_318 (CTC capture at Add Employee) — present only when the
          // best-effort compensation save failed; employee creation itself
          // always succeeds at this point.
          ...(compensationWarning ? { compensationWarning } : {}),
          // HRMS_BUG_293 — the payment mode in effect (default Bank Transfer).
          paymentMode,
          ...(invitationResult ? {
            invitation: invitationResult,
            // BUG_483 — the message names the real outcome: a failed provider
            // call is "Invite failed", never "invitation sent".
            message: sendInvitation === 'now'
              ? (invitationResult.emailSent
                ? 'Employee created and invitation email sent'
                : invitationResult.failed
                  ? `Employee created — invite FAILED${invitationResult.emailError ? `: ${invitationResult.emailError}` : ''} (credentials generated — use Resend or copy the onboarding link)`
                  : invitationResult.emailError
                    ? 'Employee created — email delivery failed (credentials generated, use Resend or copy the onboarding link)'
                    : 'Employee created and invitation sent')
              : sendInvitation === 'schedule'
              ? `Employee created, invitation scheduled for ${scheduledAtDate ? scheduledAtDate.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'the selected date'}`
              // BUG_505 — auto-created login (no email): say so explicitly
              : invitationResult.status === 'not_sent'
                ? `Employee created — login account created (Employee Settings: auto-create login); no invitation sent`
                : 'Employee created',
            invitationError: invitationError || undefined,
          } : {
            message: invitationError
              ? `Employee record saved — but: ${invitationError}`
              : 'Employee created',
            invitationError: invitationError || undefined,
            // BUG_483 — an invitation that could not be generated (e.g. the
            // "HR sets manually" password missing) is surfaced as a failure too.
            invitationFailed: !!invitationError,
          }),
        },
        { status: 201, headers: corsHeaders() }
      );
    } catch (dbError) {
      console.error('[Employees POST] DB create employee failed:', JSON.stringify(dbError, Object.getOwnPropertyNames(dbError)));
      // BUG_466 — the record was not created: hand the allocated series number
      // back (compare-and-set) so the counter has no gap.
      await releaseAllocatedSeriesNumber();

      // ─── Return DETAILED error so the actual cause is visible ───
      // Previously this returned a generic "Failed to create employee" which
      // hid the real Prisma error. Now we always include the actual error
      // message + code so the user (and we) can diagnose the issue.
      const errObj = dbError as { code?: string; message?: string; meta?: unknown; stack?: string };
      const prismaCode = errObj?.code;
      const rawMessage = errObj?.message || 'Unknown error';

      // Build a user-friendly message for known Prisma codes, but ALWAYS
      // append the raw message so the actual cause is visible.
      let userFriendlyError = 'Failed to create employee.';

      if (prismaCode === 'P2002') {
        // Unique constraint violation
        const meta = errObj?.meta as { target?: string[] } | undefined;
        const targetFields = meta?.target?.join(', ') || 'unknown field';
        userFriendlyError = `A record with this ${targetFields} already exists. Please use a different value.`;
      } else if (prismaCode === 'P2003') {
        // Foreign key constraint violation — the selected Department/Designation/Branch
        // doesn't exist in this tenant DB
        const meta = errObj?.meta as { field_name?: string } | undefined;
        const fieldName = meta?.field_name || 'a related record';
        userFriendlyError = `Invalid "${fieldName}". The selected Department/Designation/Branch does not exist in this tenant database. Please refresh the page and select valid options from the dropdown.`;
      } else if (prismaCode === 'P2014') {
        userFriendlyError = 'Invalid relation in the form data.';
      } else if (prismaCode === 'P2009') {
        userFriendlyError = 'Validation error: a field in the form is not recognized by the database.';
      } else if (prismaCode === 'P2010') {
        userFriendlyError = 'Database query error (P2010).';
      } else if (prismaCode === 'P2016') {
        userFriendlyError = 'Query interpretation error (P2016).';
      } else if (prismaCode === 'P2017') {
        userFriendlyError = 'Record not found (P2017).';
      } else if (prismaCode === 'P2021') {
        userFriendlyError = 'Foreign key constraint failed (P2021).';
      } else if (prismaCode === 'P2025') {
        userFriendlyError = 'Related record not found (P2025). The selected Department/Designation/Branch may not exist.';
      } else if (rawMessage.includes('Unknown argument')) {
        // Prisma client validation — a field in the create payload doesn't exist in the schema
        userFriendlyError = 'Form contains a field the database does not recognize.';
      } else if (rawMessage.includes('does not exist')) {
        // PostgreSQL error — a column doesn't exist in the DB table
        userFriendlyError = 'A required database column is missing. The database schema may need to be synced.';
      } else if (rawMessage.includes('null value') && rawMessage.includes('violates not-null constraint')) {
        // NOT NULL constraint violation
        userFriendlyError = 'A required field is missing. Please fill in all required fields marked with *.';
      }

      // ─── ALWAYS append the raw Prisma message so the actual cause is visible ───
      // This is critical for debugging — the user can copy-paste this to us.
      const fullError = `${userFriendlyError} [Details: ${rawMessage}${prismaCode ? ` (Code: ${prismaCode})` : ''}]`;

      return NextResponse.json(
        {
          error: fullError,
          userMessage: userFriendlyError,
          details: rawMessage,
          code: prismaCode,
          meta: errObj?.meta,
        },
        { status: 500, headers: corsHeaders() }
      );
    }
  } catch (error) {
    console.error('[Employees POST] Create employee error:', error);
    return NextResponse.json(
      {
        error: `Internal server error. [Details: ${error instanceof Error ? error.message : 'Unknown'}]`,
        details: error instanceof Error ? error.message : 'Unknown',
      },
      { status: 500, headers: corsHeaders() }
    );
  }
}
