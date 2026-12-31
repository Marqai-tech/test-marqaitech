# Task: reports — DB-driven Employee Reports (branch `feat/employee-reports`)

Worktree: `/home/z/my-project/repos/test-marqaitech/.wt/reports`
Commit: `feat(employees): DB-driven Reports — 8 report types computed from Employee/Termination/Resignation/PerformanceReview/User, period + department/branch filters, click-to-scroll details, CSV/Excel/PDF export`

## What was done

### 1. `src/lib/employee-reports.ts` (NEW, pure module — no server imports, also used by the client page)
- Calendar helpers on `YYYY-MM-DD` keys (UTC): `todayIst`, `addMonthsKey` (day clamped), `monthEndKey`, `daysBetween`, `fmtKey`…
- Period: `resolveReportPeriod(from,to)` (default = last 6 months ending today, reversed ranges swapped, future end clamped to today), `periodForPreset` (this_month / last_month / this_quarter / this_year / custom), `monthBuckets` (year-boundary safe, capped at 36 months).
- Exits: `collectExits` (resignations approved/notice_period/completed by lastWorkingDate; terminations approved/completed by terminationDate/lastWorkingDate; one event per employee = earliest record), `exitDatesByEmployee` (exited Employee rows without a record → last update, returned as inferred `record` events + `approximated` count so the page can disclose it), `headcountAt`, `turnoverRate` (÷0 guard), `resolveProbationEnd` (probationEndDate column → DOJ + probationDays → review period/extension → configured months), `loginBucket`.
- `buildReport(type, source, period, options)` → `{ type, from, to, periodLabel, generatedAt, filters, summary, columns, rows, series?, seriesLabels?, seriesKind?, breakdown?, notes }` for the 8 types.
- Export helpers: `exportSheets`, `toCsv` (BOM, percent columns with `%`), `toSpreadsheetXml` (Excel 2003 SpreadsheetML workbook, numeric cells + percent style).

### 2. `src/app/api/employees/reports/route.ts` (NEW)
- `GET /api/employees/reports?type=&from=&to=&departmentId=&branchId=`.
- Auth like org-stats (verifyToken/getTokenFromHeaders, corsHeaders, 401 without token — token checked BEFORE the DB so an anonymous call never resolves a tenant DB; 503 if the tenant DB is unavailable).
- Scope like `/api/employees` GET via `resolveCompanyScope`: `all` → tenant-wide, `team` → `id = ANY(visible ids)` (empty list matches nothing), `self` → 403 "Reports are available to HR and administrators only."
- Parameterised SQL only (`$1..$n`); optional tables (`Termination`, `Resignation`, `PerformanceReview`, `User`) wrapped in `safeQuery` → empty rows + `console.warn`, never 500. Optional Employee columns `probationEndDate` / `probationDays` detected through `information_schema.columns`. Probation fallback months from `loadProbationNoticeSettings`.
- 400 for unknown `type` or a window longer than 36 months.

### 3. `src/app/(dashboard)/employees/reports/page.tsx` (REBUILT)
- 8 report cards (button elements, `aria-pressed`) — click selects AND `scrollIntoView({ behavior: 'smooth', block: 'start' })` on the details card (`scroll-margin-top: 84px`).
- `useReport(type, from, to, dept, branch)`: AbortController cancellation, one automatic retry after 10 s on network/5xx errors (dev compile reset) with a "Server is warming up" notice, skeleton while loading, error state with Retry.
- Period select (This Month / Last Month / This Quarter / This Year / Custom + two date inputs) and department/branch selects (ids) are sent to the API; subtitle + card title show the resolved period.
- Per-type rendering: stat cards (`STAT_CARDS`), CSS bar chart for `series` (pair = green/red bars + net, single = headcount bars + net change), primary table, breakdown tables (sticky header, 420px scroll area, inline share bars, "Not available" row when empty), notes, footnote "Generated just now · DB: live · <time> · Scope: …".
- Export: CSV (Blob download, BOM), Excel (.xls SpreadsheetML workbook, one sheet per table), PDF (`window.print()` with print CSS showing only the report card).

### 4. `src/app/(dashboard)/employees/emp-styles.css` (APPENDED, scoped under `.rep-page` / `.rep-*`)
Button resets for `.rcard`/`.exp`, filters, sticky table header + custom scrollbar, chart legend/net labels, skeleton shimmer, error/notice blocks, responsive grid (4 → 2 → 1 columns), print rules.

## Verification
- Bun unit check (79 assertions, `/home/z/.agent-checks/reports-unit-check.ts`, outside the repo): month bucketing across year boundary + leap day, period presets/clamping, turnover ÷0 guard, headcount series cumulative math with clamping to today, exit status rules + dedupe (earliest record wins), turnover breakdowns, joiners/leavers, probation end resolution order + days remaining/overdue, login buckets, demographics bands, department report, CSV/SpreadsheetML output. **ALL PASSED.**
- `bunx eslint --no-color` on the 3 TS/TSX files: **0 errors, 0 warnings.**
- Targeted `tsc -p tsconfig.agentcheck.json`: no errors in the changed files (53 pre-existing errors in transitively imported modules — missing `src/generated/prisma/client`, nodemailer/jspdf types, etc.). Config deleted.
- Real GET handler against Postgres: **skipped** — nothing listens on 127.0.0.1:5433 and no dev server on :3100; the handler cannot be imported in-process either because `@/generated/prisma/client` is not generated in this worktree (`@/lib/tenant-db` import fails).

## Notes / decisions for QA and reviewers
- Reports are tenant-wide for admins/HR (same decision as BUG_515 for the employee list — the company switcher's `companyId` is NOT applied; `tenantId` still routes super admins to the right tenant DB). Department/branch selects narrow every type.
- Future-dated hires (DOJ > today) are excluded from headcount and shown as "Not joined yet"; exited employees without a Termination/Resignation record use the Employee row's last update as the exit date and the report prints a note with that count.
- Default page preset is "This Month" (as before); the API's own default (no dates) is the last 6 months.
