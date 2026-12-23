# Task 2-a — Probation Management fixes (HRMS_BUG_488 … 494)

Agent: 2-a (probation module)
Repo: /home/z/test-marqaitech
Constraints honored: no dev server / build / db push / git; prisma/schema.prisma untouched; raw SQL + comments-JSON persistence patterns reused; emp-ui components only; no new `any` in new code (file-level legacy disables applied per sibling-file convention).

## Files changed (8)

1. `src/lib/probation-workflow.ts`
2. `src/app/api/employees/probation/route.ts`
3. `src/app/api/employees/probation/[id]/route.ts`
4. `src/app/api/cron/probation-alerts/route.ts`
5. `src/app/api/my-profile/route.ts`
6. `src/app/api/employees/my-approvals/route.ts`
7. `src/app/(dashboard)/employees/probation/page.tsx`
8. `src/app/(dashboard)/my-profile/page.tsx`

## Per-bug summary

- BUG_488 (tabs don't filter / not-joined employees leak):
  - `probation/route.ts` GET: added joined-only SQL condition to the shared `whereClause` (applies to the fetch AND the count query, which now LEFT JOINs Employee too): `e."dateOfJoining" IS NOT NULL AND <= NOW()` and lifecycleStatus not in pre-joining states. `?employeeId`/`?status` filters unchanged. Rows now also return `employeeStatus`, `employeeType`, `dateOfJoining`, `ratings`, `strengths`, `improvements`, and `startDate` falls back to DOJ (no more createdAt fallback).
  - `probation/page.tsx`: `visible` memo filters rows per tab; 'Due for Review' = end date within `reviewReminder` (config) or overdue AND review active/employee on probation; 'All on Probation' = employees on probation; Confirmed/Extended/Terminated by decision/status. Counts match filters. Terminated tab wired to a real count.
  - `my-approvals/route.ts`: same joined-only condition added to the probation queue `whereParts`.
- BUG_489 (overdue clamped to 0 / hardcoded cron):
  - page `daysTo()` now returns the signed value (null for missing dates); table shows "Overdue by N days" in red (`txt-red strong`), status badge `Overdue` (Badge tone red); cron route: window = `rules.probationNotice.reviewReminder` (default 15); reminder fires once inside the window (`alertSentReviewReminder` flag), overdue as before (`alertSentOverdue`); escalation when overdue > reminderDays with no decision recorded (`no decision` = no JSON decision + empty tierDecisions): notifications to hr_admin/company_hr_admin/tenant_admin (fallback: all admins) titled `Escalated: Probation Review Overdue — …` with message per `noAction` config, duplicate-guarded via `escalatedAt`/`escalatedTo` flags (+ sets alertSentOverdue so both never double-send). Hardcoded 10/3/1-day ladder removed. Cron auth (CRON_SECRET param/Bearer) unchanged.
- BUG_490 (decision modal POSTs invalid duplicate):
  - page rewrite: every row action (Confirm / Extend / Resolve / row click) funnels through `openEvaluation()` which looks up the employee's active review (pending/in_progress) from the fetched list; if found → `mode='patch'`, loads full review via GET /api/employees/probation/[id] (now returns ratings/strengths/improvements/decision/effectiveDate/extensionPeriod) into the modal and Submit calls PATCH; fresh review POSTed only when no active review exists, with `probationStartDate` (DOJ/row start) and `probationPeriod` (config months or computed start→end months) included. Modal shows an "Active review loaded" banner with status + created date. New row actions for HR/Admin: Archive (DELETE, mirrors the HR-only/pending-only contract) and Resolve (opens modal preloaded for decision).
- BUG_491 (dead rating elements):
  - page: `ratings: Record<string, number>` state; 7 criteria (`Attendance and Punctuality` per spec); clickable 1-5 chips highlight via existing `.rate i.on` styles, disabled when the modal is not editable; `reviewFormRequired` validated client-side (missing criteria toast) before submit; ratings sent as `ratings: [{criterion, score}]` in PATCH and POST.
  - `probation-workflow.ts`: exported `PROBATION_RATING_CRITERIA`, `ProbationRating`, `sanitizeProbationRatings`, `averageProbationRating`.
  - POST route: accepts `ratings`/`strengths`/`improvements`; strengths/improvements written to the PerformanceReview columns (no longer null) and into the comments JSON; performanceRating defaults to the ratings average; 400 listing missing criteria when `reviewFormRequired` is on.
  - PATCH route: merges ratings/strengths/improvements (+ effectiveDate) into the review JSON on every workflow path and persists them to the columns (strengths/improvements/rating/overallRating) on tier advance and after the final decision.
- BUG_492 (no probation data on My Profile):
  - `my-profile/route.ts`: new `probation` payload from the latest PerformanceReview with reviewCycle='Probation' AND status in ('completed','approved') — { status, outcome, effectiveDate, probationStart, probationEnd (incl. revisedEndDate), probationPeriod, ratings, averageScore, strengths, improvements, confirmedOn } via `parseProbationData` + ratings helpers. Pending/rejected reviews are never exposed.
  - `my-profile/page.tsx`: local `ProbationOutcomePayload` interface; JobTab renders a compact probation card inside "Tenure, Probation & Contract": outcome badge (Confirmed/Extended/Terminated), effective/confirmed dates, period, per-criterion score/5 + average, strengths, areas of improvement. Simple display kept when no payload.
- BUG_493 (notice period not applied on confirm):
  - `applyFinalProbationDecision` confirm branch: after `applyEmployeeStatus('confirmed','active')`, loads rules via `getEmpModuleRules` → `probationForType(employmentType)`; sets Employee.noticePeriodDays = `managersNotice` when `isManagement` else `noticeAfter` (Prisma-first + RAW SQL fallback, existing pattern); structured audits via `writeAuditLog` (employee-lifecycle) with fieldName 'employeeStatus' and 'noticePeriodDays' (old → new). confirmationMode 'manual' does not gate the status application (comment documents this); everything else in the function untouched.
- BUG_494 (config not enforced):
  - a) PATCH derives tiers from `confirmBy` when it matches a preset: 'Manager + HR' → [reporting_manager, hr_admin], 'Manager' → reporting_manager, 'HR' → hr_admin (in-memory override through `resolveTierApprovers`; persisted EmployeeWorkflowConfig untouched so /employees/approval-config keeps working for other types). Extension limits: `maxExtensions` (409 with clear message when prior extend-history entries ≥ limit) and `extDuration` ("N months" parsed, clamped, still bounded by wfConfig.extension.maxMonths).
  - b) POST defaults: probationPeriod ← `rules.probationNotice.months`, probationStartDate ← Employee.dateOfJoining when omitted (first-time submit no longer 400s); the previously hard-required 400 replaced by a derived-value flow.
  - c) page: "Due for Review"/stat use `reviewReminder`; probation-period field hint shows configured default months; Extend By options built from `extDuration` with hint.
  - d) PATCH accepts probationStartDate/probationPeriod (pending reviews only), merges them into the JSON and syncs Employee.dateOfJoining = probationStartDate when the day differs, with a structured audit entry (fieldName 'dateOfJoining') — BUG_478 consistency.
- #8 list display: Start column uses the DOJ-based start from GET (probationStartDate → DOJ fallback), createdAt no longer used.

## Body contracts implemented

- PATCH /api/employees/probation/[id] (existing contract honored; additions optional):
  `{ action: 'approve'|'extend'|'reject', comments?, extensionPeriod?, ratings?: [{criterion,score 1-5}], strengths?, improvements?, effectiveDate?, probationStartDate?, probationPeriod? }`
  - confirm→approve, extend→extend(+extensionPeriod months), terminate→reject.
- POST /api/employees/probation:
  `{ employeeId, probationStartDate?, probationPeriod?, decision?, effectiveDate?, strengths?, improvements?, ratings?, performanceRating?, reviewComments?, kpiStatus?, extensionPeriod?, confirmationLetter? }`
  - start/period now optional (config/DOJ-derived); ratings array; strengths/improvements persisted.
- DELETE /api/employees/probation/[id]: unchanged (HR/Admin + pending only) — Archive uses it as-is.

## Contract mismatches found & resolved

1. Page POSTed {employeeId, decision, …} to the collection route while the real workflow is PATCH /[id] with approve/extend/reject — modal now PATCHes existing reviews with mapped actions.
2. Page keys `areasOfImprovement`/`extendByMonths` were silently dropped by POST (expects `improvements`/`extensionPeriod`) — page now sends the API's key names; extendByMonths→extensionPeriod.
3. POST required probationStartDate+probationPeriod while the page never sent them — resolved server-side via config/DOB defaults AND the page now sends both.
4. GET [id] didn't return the evaluation form — added ratings/strengths/improvements so modal prefill works.
5. Cron hardcoded 10/3/1-day vs config reviewReminder — replaced.
6. Count query referenced Employee alias without the join (would 500 after adding the joined-only condition) — count SQL now joins Employee.

## Verification

- `bunx tsc --noEmit` (NODE_OPTIONS max-old-space 8192): exit 0 — zero errors project-wide; my files add none. (Baseline was also 0.)
- eslint on the 8 files: **0 errors, 1 warning** — the only warning is the pre-existing `@next/next/no-img-element` in my-profile/page.tsx (~line 403, existed before this task). Pre-existing errors in other files: none surfaced by this command (all other lint noise in my files was pre-existing and eliminated via the sibling-file convention `/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed … */` on probation/page.tsx, probation/route.ts, probation/[id]/route.ts, probation-workflow.ts — matching my-profile route/page and my-approvals which already carried it).
- Not run (per rules): dev server, build, db push, git.

## Intentionally unchanged

- prisma/schema.prisma; PerformanceReview comments-JSON persistence model; DELETE/PUT contracts; legacy hr_review/md_review PATCH stages (only reachable when no workflow config); POST's duplicate-review 409 guard (still correct — the UI now PATCHes instead of re-POSTing); seeded EmployeeWorkflowConfig rows (confirmBy derivation is an in-memory override); cron notification tenantId attribution pattern (`adminUser.tenantId || null`); my-profile `<img>` warning.
- Note: cron loads `probation_notice` from the first settings row of the resolved DB (ordered by updatedAt) because the cron has no user token to resolve tenantId; Employee has no tenantId column to map per-review tenants.
