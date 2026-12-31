import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { resolveCompanyScope } from '@/lib/companyScope';
import { loadProbationNoticeSettings } from '@/lib/probation-workflow';
import {
  REPORT_TYPES,
  buildReport,
  isReportType,
  resolveReportPeriod,
  todayIst,
  MAX_PERIOD_MONTHS,
  type EmployeeRow,
  type ExitRecordRow,
  type ProbationReviewRow,
  type UserRow,
  type NameRow,
  type ReportSource,
  type LoginEventRow,
  type LoginDayCountRow,
  type LoginTotalsRow,
  type LoginHistorySource,
  type ReportPeriod,
} from '@/lib/employee-reports';

/**
 * GET /api/employees/reports — DB-driven Employee Reports.
 *
 *   ?type=headcount|department|demographics|turnover|attrition|joiners_leavers|probation|login_activity
 *   &from=YYYY-MM-DD&to=YYYY-MM-DD          (default: last 6 months ending today)
 *   &departmentId=<id>&branchId=<id>         (optional narrowing — applied to EVERY type)
 *
 * Every number on Employees → Reports is computed here from the tenant DB
 * (Employee / Department / Branch / Designation / Termination / Resignation /
 * PerformanceReview / User). The route only FETCHES rows — with parameterised
 * SQL ($1..$n, never string-interpolated user input) — and the maths lives in
 * the pure module `@/lib/employee-reports` (unit-testable without a DB).
 *
 * Auth follows /api/employees/org-stats (verifyToken / getTokenFromHeaders,
 * tenant DB via getDb(request), corsHeaders, 401 without a token) plus the
 * resolveCompanyScope gating of /api/employees GET: admins / HR (scope 'all')
 * get tenant-wide numbers, managers (scope 'team') get own + direct reports,
 * employees (scope 'self') get 403 — reports are an HR/admin tool, and a
 * one-person "report" would only leak a misleading dataset.
 *
 * Fresh tenant DBs may lack the raw Termination / Resignation tables (they are
 * created lazily by their first POST). Every optional-table query is wrapped
 * and degrades to empty rows + a console warning — never a 500.
 */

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

type Db = Awaited<ReturnType<typeof getDb>>;

async function safeQuery<T>(db: Db, label: string, sql: string, params: unknown[], fallback: T): Promise<T> {
  try {
    return (await db.$queryRawUnsafe(sql, ...params)) as T;
  } catch (error) {
    const err = error as { code?: string; message?: string };
    console.warn(`[employee-reports] ${label} query failed (${err.code || 'no-code'}) — returning ${Array.isArray(fallback) ? 'no rows' : 'default'}:`, err.message);
    return fallback;
  }
}

/** Department / branch / manager-visible filters, always as bound parameters. */
interface EmployeeScope {
  params: unknown[];
  where: (extraConds?: string[]) => string;
}

function employeeScope(departmentId: string | null, branchId: string | null, visibleIds: string[] | null): EmployeeScope {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (departmentId) {
    params.push(departmentId);
    conds.push(`e."departmentId" = $${params.length}`);
  }
  if (branchId) {
    params.push(branchId);
    conds.push(`e."branchId" = $${params.length}`);
  }
  if (visibleIds) {
    params.push(visibleIds);
    conds.push(`e."id" = ANY($${params.length}::text[])`);
  }
  return {
    params,
    where: (extraConds: string[] = []) => {
      const all = [...extraConds, ...conds];
      return all.length ? `WHERE ${all.join(' AND ')}` : '';
    },
  };
}

function monthsSpanned(from: string, to: string): number {
  const y1 = Number(from.slice(0, 4));
  const m1 = Number(from.slice(5, 7));
  const y2 = Number(to.slice(0, 4));
  const m2 = Number(to.slice(5, 7));
  return (y2 - y1) * 12 + (m2 - m1) + 1;
}

/**
 * HRMS QA — Login Activity: the real sign-in history. Rows live in the runtime
 * table "LoginActivity", written best-effort by /api/auth/login|logout|otp and
 * created on the first sign-in after the upgrade — until then a tenant DB has no
 * table (or an older copy without the method / outcome columns, see
 * lib/login-activity.ts). Every query is guarded and the builder then falls back
 * to one row per employee from User.lastLogin, so the report is never blank.
 *
 * The Employee join resolves the employee by the stored employeeId, else by
 * userId (older rows / OTP sign-ins). The department / branch / manager scope
 * applies to that employee — a login without an employee record (tenant admin)
 * is therefore only visible in the unfiltered tenant-wide report.
 * Returns null when the history cannot be read at all.
 */
async function fetchLoginHistory(db: Db, scope: EmployeeScope, period: ReportPeriod): Promise<LoginHistorySource | null> {
  try {
    const columns = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'LoginActivity'`,
    );
    if (!columns.length) return { events: null, dayCounts: [], totals: null };
    const has = (name: string) => columns.some((c: { column_name: string }) => c.column_name === name);
    const joinEmployee = has('employeeId')
      ? `((la."employeeId" IS NOT NULL AND e."id" = la."employeeId") OR (la."employeeId" IS NULL AND e."userId" = la."userId"))`
      : `e."userId" = la."userId"`;
    const methodExpr = has('method') ? `COALESCE(la."method", 'password')` : `'password'`;
    // Period bounds come after the scope parameters (numbered from $1 by employeeScope).
    const n = scope.params.length;
    const scopeSql = scope.where().replace(/^WHERE/, 'AND');
    const base = `FROM "LoginActivity" la
       LEFT JOIN "Employee" e ON ${joinEmployee}
       LEFT JOIN "User" u ON u."id" = la."userId"
       WHERE la."createdAt" >= $${n + 1}::date AND la."createdAt" < ($${n + 2}::date + 1) ${scopeSql}`;
    const args: unknown[] = [...scope.params, period.from, period.to];
    const events = await db.$queryRawUnsafe<LoginEventRow[]>(
      `SELECT la.*, e."id" AS "empId", e."employeeId" AS "code", e."firstName", e."lastName", e."departmentId",
              u."role", u."email" AS "userEmail"
       ${base}
       ORDER BY la."createdAt" DESC LIMIT 100`,
      ...args,
    );
    // Aggregates cover EVERY event of the period (the list above is capped at 100).
    const dayCounts = await db.$queryRawUnsafe<LoginDayCountRow[]>(
      `SELECT to_char(la."createdAt" + interval '5 hours 30 minutes', 'YYYY-MM-DD') AS "day",
              COALESCE(la."action", 'login') AS "action", ${methodExpr} AS "method", COUNT(*)::int AS "count"
       ${base}
       GROUP BY 1, 2, 3`,
      ...args,
    );
    const totals = await db.$queryRawUnsafe<LoginTotalsRow[]>(
      `SELECT COUNT(*)::int AS "events",
              COUNT(*) FILTER (WHERE COALESCE(la."action", 'login') = 'failed_login')::int AS "failed",
              COUNT(DISTINCT la."userId") FILTER (WHERE COALESCE(la."action", 'login') = 'login')::int AS "uniqueUsers"
       ${base}`,
      ...args,
    );
    return {
      events: Array.isArray(events) ? events : [],
      dayCounts: Array.isArray(dayCounts) ? dayCounts : [],
      totals: totals?.[0] ?? null,
    };
  } catch (error) {
    const err = error as { code?: string; message?: string };
    console.warn(`[employee-reports] login activity history unreadable (${err.code || 'no-code'}) — falling back to User.lastLogin:`, err.message);
    return null;
  }
}

export async function GET(request: Request) {
  // Token first (401 without touching the DB), then the tenant DB (503 if unavailable).
  let token: string | null;
  try {
    token = getTokenFromHeaders(request);
  } catch {
    token = null;
  }
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
  let decoded: Awaited<ReturnType<typeof verifyToken>> = null;
  try {
    decoded = await verifyToken(token);
  } catch {
    decoded = null;
  }
  if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

  let db: Db;
  try {
    db = await getDb(request);
  } catch (error) {
    console.error('[employee-reports] tenant DB unavailable:', (error as Error).message);
    return NextResponse.json({ error: 'Database unavailable' }, { status: 503, headers: corsHeaders() });
  }

  try {
    // Same scope resolution as /api/employees GET: the employee role ('self')
    // must never receive tenant-wide people analytics.
    const scope = await resolveCompanyScope(request);
    if (!scope) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (scope.scope === 'self') {
      return NextResponse.json({ error: 'Reports are available to HR and administrators only.' }, { status: 403, headers: corsHeaders() });
    }
    // Managers: own + direct reports only. An empty list must match nothing.
    const visibleIds = scope.scope === 'team' ? (scope.visibleEmployeeIds.length ? scope.visibleEmployeeIds : ['__no_visible_employees__']) : null;

    const { searchParams } = new URL(request.url);
    const typeParam = searchParams.get('type') || 'headcount';
    if (!isReportType(typeParam)) {
      return NextResponse.json({ error: `Unknown report type "${typeParam}". Supported: ${REPORT_TYPES.join(', ')}` }, { status: 400, headers: corsHeaders() });
    }
    const period = resolveReportPeriod(searchParams.get('from'), searchParams.get('to'));
    if (monthsSpanned(period.from, period.to) > MAX_PERIOD_MONTHS) {
      return NextResponse.json({ error: `Period too long — pick a range of at most ${MAX_PERIOD_MONTHS} months.` }, { status: 400, headers: corsHeaders() });
    }
    const departmentId = searchParams.get('departmentId')?.trim() || null;
    const branchId = searchParams.get('branchId')?.trim() || null;
    const empScope = employeeScope(departmentId, branchId, visibleIds);

    // Optional Employee columns (probationEndDate / probationDays) exist only on
    // some tenant tables — detect once, never assume.
    const colRows = await safeQuery<Array<{ column_name: string }>>(
      db,
      'employee columns',
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'Employee'
         AND column_name IN ('probationEndDate', 'probationDays')`,
      [],
      [],
    );
    const hasEndCol = colRows.some((c) => c.column_name === 'probationEndDate');
    const hasDaysCol = colRows.some((c) => c.column_name === 'probationDays');
    const extraCols = [
      hasEndCol ? `e."probationEndDate"` : null,
      hasDaysCol ? `e."probationDays"` : null,
    ]
      .filter(Boolean)
      .join(', ');

    const employees = await safeQuery<EmployeeRow[]>(
      db,
      'employees',
      `SELECT e."id", e."employeeId", e."firstName", e."lastName", e."status", e."employeeStatus", e."lifecycleStatus",
              e."dateOfJoining", e."dateOfBirth", e."gender", e."maritalStatus", e."departmentId", e."branchId",
              e."designationId", e."reportingManagerId", e."userId", e."updatedAt"${extraCols ? `, ${extraCols}` : ''}
       FROM "Employee" e ${empScope.where()}`,
      empScope.params,
      [],
    );

    const departments = await safeQuery<NameRow[]>(db, 'departments', `SELECT "id", "name" FROM "Department"`, [], []);
    const branches = await safeQuery<NameRow[]>(db, 'branches', `SELECT "id", "name" FROM "Branch"`, [], []);
    const designations = await safeQuery<NameRow[]>(db, 'designations', `SELECT "id", "title" AS "name" FROM "Designation"`, [], []);

    const terminations = await safeQuery<ExitRecordRow[]>(
      db,
      'terminations',
      `SELECT t."employeeId", t."status", t."terminationDate" AS "date", t."lastWorkingDate", t."reasonCategory", t."terminationType"
       FROM "Termination" t JOIN "Employee" e ON e."id" = t."employeeId" ${empScope.where()}`,
      empScope.params,
      [],
    );
    const resignations = await safeQuery<ExitRecordRow[]>(
      db,
      'resignations',
      `SELECT r."employeeId", r."status", r."resignationDate" AS "date", r."lastWorkingDate", r."reasonCategory"
       FROM "Resignation" r JOIN "Employee" e ON e."id" = r."employeeId" ${empScope.where()}`,
      empScope.params,
      [],
    );
    const probationReviews = await safeQuery<ProbationReviewRow[]>(
      db,
      'probation reviews',
      `SELECT pr."employeeId", pr."status", pr."comments", pr."reviewDate", pr."updatedAt", pr."createdAt"
       FROM "PerformanceReview" pr JOIN "Employee" e ON e."id" = pr."employeeId"
       ${empScope.where([`pr."reviewCycle" = 'Probation'`])}`,
      empScope.params,
      [],
    );
    const users = await safeQuery<UserRow[]>(
      db,
      'users',
      `SELECT u."id", u."lastLogin", u."mustChangePassword", u."status", u."role"
       FROM "User" u JOIN "Employee" e ON e."userId" = u."id" ${empScope.where()}`,
      empScope.params,
      [],
    );

    // HRMS QA — only the Login Activity report reads the optional history table.
    const loginHistory = typeParam === 'login_activity' ? await fetchLoginHistory(db, empScope, period) : null;

    let probationMonths = 6;
    try {
      const settings = await loadProbationNoticeSettings(db as unknown as Record<string, unknown>, scope.tenantId);
      probationMonths = Number(settings?.months) || 6;
    } catch {
      console.warn('[employee-reports] probation settings unavailable — defaulting to 6 months');
    }

    const source: ReportSource = { employees, departments, branches, designations, resignations, terminations, probationReviews, users, loginHistory };
    const report = buildReport(typeParam, source, period, {
      generatedAt: new Date().toISOString(),
      filters: { departmentId, branchId },
      today: todayIst(),
      probationMonths,
    });

    return NextResponse.json({ ...report, scope: scope.scope === 'team' ? 'team' : 'tenant' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[employee-reports GET] error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
