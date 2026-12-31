# Task 12 — Login Activity report (worktree `.wt/login`, branch `fix/login-issues`)

Agent: Login Activity agent
Commit: `f9763b4e feat(reports): Login Activity — login history table + real events in the report (HRMS QA)`

## Problem
`/employees/reports` → "Login Activity" only bucketed `User.lastLogin` (never / 7d / 31d / 90d+), so with few
logins the table looked empty. There was no login history: `/api/auth/login` wrote a bare Prisma
`loginActivity` row (userId/action/ip) into whatever DB authenticated — often a DB where the table does not
exist (tenant DBs) — and nothing read it.

## What changed
1. **`src/lib/login-activity.ts` (new)** — runtime table `"LoginActivity"`:
   `CREATE TABLE IF NOT EXISTS` (id TEXT PK, userId TEXT NOT NULL, employeeId, email, userName, at TIMESTAMP(3),
   ip, userAgent, method, outcome, reason, action, location, createdAt TIMESTAMP(3) NOT NULL DEFAULT NOW())
   + `ALTER TABLE … ADD COLUMN IF NOT EXISTS` for the new columns on older copies of the table (Prisma model
   / seed-tenant-db variant) + index on createdAt. DDL runs once per client per process (WeakSet).
   `recordLoginEvent(db, event)` = best-effort raw INSERT with params (`$executeRawUnsafe`), always writes the
   legacy `action` ('login'|'logout'|'failed_login') too. `loginRequestMeta(request)` → first IP + UA.
2. **Auth routes** (all writes inside `after()` + try/catch — never break sign-in):
   - `src/app/api/auth/login/route.ts`: history DB = the tenant DB that authenticated the user, else the
     user's tenant data DB (`getDbForTenantById`), platform DB for super admins. Success row (method
     'password') replaces the old `authDb.loginActivity.create`; failed rows with reasons
     `invalid_password` (both 401s), `account_deactivated`, `separated_employee`, `wrong_domain` (rules 0/1),
     `wrong_tenant` (rule 2), `trial_expired`.
   - `src/app/api/auth/logout/route.ts`: method 'logout' (employeeId from the JWT claim, else lookup).
   - `src/app/api/auth/otp/route.ts`: method 'otp' success + `otp_mismatch` failure.
3. **`src/app/api/employees/reports/route.ts`**: `fetchLoginHistory()` (only for `type=login_activity`) —
   detects the table/columns via information_schema, then 3 guarded queries scoped by department/branch/
   manager visibility: latest 100 events (LEFT JOIN Employee by employeeId or userId, LEFT JOIN User for
   role), per-IST-day counts by action+method (exact), totals (events, failed, uniqueUsers). Null when the
   table is missing. Passed to the builder as `ReportSource.loginHistory`.
4. **`src/lib/employee-reports.ts`** (`buildLoginActivity`): `rows` = events (date/time IST, employee/user,
   code, department, role, method, outcome, reason, IP); `series` = zero-filled daily logins (a) + failed (b)
   for the last 30 days of the period, `seriesKind:'stacked'`; `breakdown` = per_day (chartOnly, exported),
   by_method, recency buckets (kept), per-employee recency (kept as a section); `summary` adds `events`,
   `uniqueLogins`, `failedAttempts` (+ existing buckets). Fallback (no table / no events in period): one row
   per employee from `User.lastLogin` in the period (method 'Password'), disclosed in `notes`; `tableTitle`
   / `emptyText` new payload fields. Legacy rows derive method/outcome from `action`.
5. **`src/app/(dashboard)/employees/reports/page.tsx` + `emp-styles.css`**: 8 stat cards, daily stacked bar
   chart (new `'stacked'` kind; dense series use narrow columns + thinned labels; aria-label unit), events
   table with title/empty state, `chartOnly` sections skipped in favour of the chart, Success/Failed badges.

## Verification
- eslint on all 7 changed files: 10 errors / 3 warnings — identical to the HEAD baseline (`no-explicit-any`
  on pre-existing lines); 0 new.
- Targeted tsc (`tsconfig.agentcheck.json`, deleted after): 0 errors in changed files (55 pre-existing in
  imported modules — generated Prisma client not resolvable in the isolated check).
- Bun unit check (`/home/z/tmp-checks/login-activity-check.ts`): 70 assertions pass — events → rows (sort,
  dedupe, legacy rows, IST day keys, first IP), daily buckets (zero-fill, logout excluded), by-method, full
  payload shape, CSV export, fallback in 3 variants, other reports unchanged.
- Live check NOT run: Postgres 127.0.0.1:5433 is down and no dev server on 3100 (TCP connect refused).

## QA must check
- Sign in as tenantadmin@3boxeshrms.com (any password), open Employees → Reports → Login Activity: the sign-in
  appears under "Recent login events" with method Password / Success, IP and IST time; sign out and refresh →
  a Logout row; a wrong-password attempt → Failed · Wrong password row + "Failed attempts" stat.
- Daily chart shows bars for the days with sign-ins; Sign-ins by method and both recency tables render.
- Fresh tenant DB before any sign-in since deploy: report shows "Last login per employee (no event history
  yet)" with the explanatory note (never blank).
- Department / branch filters narrow the events; a manager sees only their team's events.
- CSV / Excel export includes "Logins per day", events, by-method, buckets and per-employee sheets.
