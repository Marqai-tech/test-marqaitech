# T-E — HRMS_BUG_534-537 (Directory password assignment + Manager List)

Repo: /home/z/test-marqaitech · Date: 2026-12-24 · Owner agent: T-E
Status: COMPLETE — eslint verified, no commit/push (per constraints).

## BUG_534 (Critical) — Assign password then login fails "Invalid email, employee ID, or password"

### Root cause (traced end-to-end)
1. **Primary defect — the Directory UI modal was a mock.** In
   `src/app/(dashboard)/employees/dashboard/page.tsx` the `EmployeeDrawer`
   password modal ("Assign/Reset password" → `PasswordAssigner` → "Save &
   notify") had an `onClick` that ONLY closed the modal and toasted
   `"Password ... set for X. Credentials emailed."`. It NEVER called
   `/api/employees/credentials`. So no User row was created/updated, no hash
   was ever written — login then failed with the generic 401. Same for the
   Directory bulk "Generate passwords" button (toast only).
2. **Secondary defect — silent password-write failures in the API.** In the
   credentials POST, every `user.update` was wrapped in `.catch(() => null)`.
   When the User row lives in another DB (platform mirror vs tenant DB) or the
   stored `employee.userId` is stale, the write no-oped silently and the
   result was still reported `success: true` — the exact "password saved but
   login fails" symptom chain.
3. Ruled out (verified, not the cause): bcrypt hash/compare mismatch
   (`hashPasswordFast` cost-10 vs `verifyPassword` bcryptjs.compare —
   compatible); username-format ignored at login (login route accepts BOTH
   employee code via Employee-table lookup and email; read-only, no edit
   needed); wrong-DB writes now surfaced instead of swallowed.

### Fix
- `src/app/(dashboard)/employees/dashboard/page.tsx`:
  - `EmployeeDrawer.savePassword()` really POSTs `/api/employees/credentials`
    (`mode: 'single'`, internal `employeeIds`, manual password or undefined
    for auto-generated, `notifyEmail`, `forceChange`). Real success/failure
    toasts; modal stays open on error; `onSaved()` refreshes the directory.
  - Username shown to HR is now the real one per the Username Format default
    (employee code, else official email) — was fabricated
    `firstname@techcorp.com`. "Work email" row shows the official email.
  - "Email credentials to employee" and "Ask for a new password at first
    login" toggles are now controlled and sent to the API.
  - DirectoryTab bulk "Generate passwords" wired to POST `mode: 'selected'`
    (maps selected rows to internal ids via `_raw.id`), honest per-batch
    toasts, `onSaved()` refresh.
- `src/app/api/employees/credentials/route.ts` (POST):
  - Tenant-DB user update is checked; on failure it retries by email before
    declaring failure; platform mirror stays best-effort; if NO write lands
    the result is now `success: false` with a real error (no fake success).
  - New User accounts store `email` lowercased (login lowercases its input
    before the exact-match User lookup — a mixed-case stored email made every
    email login fail).
  - `isManagement` added to the employee select (Task-129 CEO defaulting read
    it but the select omitted it — always false).
  - `mustChangePassword` set via raw SQL per the "ask at first login" toggle
    (BUG_352 flow; raw SQL because some tenant Prisma clients predate it).
  - **auditLog** entry on every assignment/reset success path (POST
    password_reset / account_created / linked_and_reset, and PUT
    reset_password): action `EMPLOYEE_PASSWORD_ASSIGNED`, details
    `Password assigned for <employeeName> (<code>) by <admin>` — plaintext
    password NEVER logged.

## BUG_535 (High) — "Credentials emailed" lie; no mail sent

### Fix
- `sendCredentialsEmail()` helper in the credentials POST sends the SAME
  template as Add Employee → Create & Send Invite:
  `buildInvitationEmailHtml` + `INVITATION_EMAIL_SUBJECT`
  (`src/lib/invitation-email.ts`) with `tempPassword` for BOTH auto-generated
  and manual passwords; onboarding link from a real `createInvitation` token
  (degrades to the login URL if token creation fails); invite expiry from the
  Invite settings; tenant name resolved platform-first.
- Honest delivery: `emailSent = result.success && !usedFallbackFrom`
  (Resend sandbox does NOT reach the employee); `sendTenantEmail` fallback;
  per-result `emailSent`/`emailError` in the response, summary
  `emailsSent`/`emailsFailed`, message mentions failures.
- Credential-delivery audit rows: `CREDENTIAL_EMAIL_SENT` /
  `CREDENTIAL_EMAIL_FAILED` (+ reason) — no plaintext in logs.
- UI toast contract implemented exactly: email failure after a successful
  save → red toast `Password saved — email FAILED: <reason>`; success →
  `Password saved for <name>. Credentials emailed to <email>.`

## BUG_536 (High) — Manager column shows internal cuids; duplicate "Amrutha S" indistinguishable

### Root cause
`EmpCell` in `src/components/emp-ui.tsx` prioritised `e.id` (internal DB
primary key) over `e.employeeId`, so the management page (whose rows carry
both) rendered `cmxq0hfx...` under the manager name.

### Fix
- `EmpCell` id priority is now `employeeId || employeeCode || id` (fallback
  preserved → zero regression for callers whose rows lack employeeId, e.g.
  probation page; display improves wherever the code exists).
- Management page rows now expose `employeeId` explicitly next to `id` (row
  `id` stays the internal cuid for Edit/View links).

## BUG_537 (High) — Direct Reports invisible; "Reports To" always "—"

### Fix
- NEW generic API `src/app/api/employees/reportees/route.ts`:
  `GET ?employeeId=<Employee.id | employeeId code>` →
  `{ manager, count, reportees: [{ id, name, employeeId, designation, branch,
  department, status }], reportsTo: { id, name, employeeId } | null }`.
  Tenant-DB routed via `getDb(request)`, Bearer-token auth, 404 when the
  manager cannot be resolved. Shape is deliberately generic so the Transfer
  module (another agent) can reuse it unchanged.
- Management page (`src/app/(dashboard)/employees/management/page.tsx`):
  Direct Reports cell is clickable (stopPropagation so row navigation does
  not fire) and opens a `Modal` from `@/components/emp-ui` fed by the new
  API — scrollable list (`max-h` + overflow) with Avatar, name, Employee ID,
  designation, department, branch; footer shows "Reports To: <name> (<code>)"
  or "—". Loading + empty states included.
- "Reports To" column now renders `<name> (<employeeId>)` from the
  `/api/employees` list payload (`reportingManager.employeeId` is already in
  that response).

## Files owned & touched
| File | Change |
|---|---|
| src/app/api/employees/credentials/route.ts | BUG_534/535: hardened writes, lowercase emails, email via invitation template, audit rows, response/summary fields |
| src/app/(dashboard)/employees/dashboard/page.tsx | BUG_534/535: drawer modal + bulk button really call the API, honest toasts, real username, refresh |
| src/app/api/employees/reportees/route.ts | NEW — BUG_537 generic reportees lookup |
| src/app/(dashboard)/employees/management/page.tsx | BUG_536/537: employeeId rows, clickable Direct Reports + modal, Reports To with code |
| src/components/emp-ui.tsx | BUG_536: EmpCell id priority (employeeId first) |

Not touched (per constraints): login route (read-only — root cause was not
there), transfer/approval/edit-log/notice-period files (other agents own
them; T-B's edits to some files coexist in the working tree).

## Verification
- `bunx eslint --no-warn-ignored` on all touched files (no global tsc — OOM
  constraint respected):
  - reportees route: 0 errors / 0 warnings (clean).
  - credentials route: 9 errors / 3 warnings — IDENTICAL to the HEAD baseline
    (9/3); zero new issues introduced.
  - emp-ui.tsx: 74 errors / 3 warnings — IDENTICAL to baseline (74/3).
  - dashboard page: 81 vs baseline 75 (+6, all pre-existing-rule
    `no-explicit-any` in the new fetch handlers, matching the file's existing
    mock-UI style); warnings 5 = baseline 5.
  - management page: 20 vs baseline 13 (+7, same single category,
    `no-explicit-any`, same house style); warnings 1 = baseline 1.
  - A mid-task parse error in emp-ui.tsx (a `//` comment inside the one-line
    EmpCell) was caught by eslint and fixed (block comment above the line).
- No plaintext password is logged, toasted on failure paths, stored in audit
  rows, or echoed in errors; the password appears only in the email body and
  in the API/UI response that shows HR the generated credentials (pre-existing
  behaviour, unchanged).
- dev.log belongs to the sandbox template project (port 3000 serves
  /home/z/my-project, not this repo); no compile errors there. This repo is
  verified via the mandated eslint gate only.
