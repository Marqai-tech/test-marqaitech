# T-A — Employee Transfer module bugs HRMS_BUG_516 … HRMS_BUG_522

Agent: T-A
Files touched (ONLY these two, as instructed):
- `src/app/(dashboard)/employees/transfer/page.tsx`
- `src/app/api/employees/transfer/route.ts`

No other source file was modified; `src/lib/approvalEngine.ts` was read/imported only.

## Changes per bug id

### BUG_516 (High) — no-op submissions accepted
- Server (`route.ts` POST): new `validateEffectiveDate()` + per-field `fieldErrors` map returned with a 400. Rules:
  - effective date required, must be a valid `yyyy-mm-dd`, must be **today or later**;
  - at least ONE changed assignment (department / designation / branch / reporting manager / cost centre) — compared against the **DB employee record**, not the client-supplied "current" values;
  - a picked manager that differs from the current one must exist;
  - the promotion path keeps its existing "at least one change" check (grade / CTC included) and the same date rule.
- Client (`page.tsx`): `validateForm()` mirrors the same rules before submit; inline errors are rendered beside the Effective Date field and under the assignment grid (`fieldErrors` state); server `fieldErrors` are merged into the same inline display; a toast carries the first message.

### BUG_517 (High) — wrong "Current" column, leave balance '—'
- `GET /api/employees/transfer?employeeId=<id>` now resolves the employee's real record via SQL joins (Department / Designation / Branch / reporting-manager Employee row) and returns a `current` block: `{ department, designation, branch, reportingManager, costCenter, leaveBalanceLabel, leavePolicyName, attendancePolicyName, ...ids }` — names resolved server-side from ids.
- Leave balance is computed from `LeaveBalance` (sum of `remaining` for the latest year present). When no rows exist it returns **"Not recorded"** — never a placeholder/wrong value.
- `POST` now snapshots the `from*` columns from the DB record (was: client-supplied values).
- Page: the Current column + Employee Snapshot (leave balance, reportee count) prefer the server `current` block; the list-API-derived values are only a fallback.

### BUG_518 (High) — reportees list + both options dead
- GET returns `reportees` = actual direct reports (`Employee.reportingManagerId = selected employee`, excluding terminated/resigned) as `[{ id, name, code, designation }]`.
- Page renders one row per server reportee with a new-manager selector (managers from the employees API + "Move with transferring manager"). Both checkboxes ("Transfer pending approvals of reportees", "Notify reportees by email") are controlled and reach the API.
- Payload: `reporteePlan[] { reporteeId, reporteeName, newManagerId|null, newManagerName }`, `movePendingApprovals`, `notifyReportees`. Stored in the engine request **meta**.
- On final approval: reportees with a chosen manager get `Employee.reportingManagerId` updated (Prisma-first + raw-SQL fallback, per reportee audit row); pending leave requests of moved reportees are re-routed from the transferring employee's userId to the new manager's userId (`LeaveRequest.currentApproverId`); reportees receive an in-app notification (type/category `transfer`) + email via `sendEmail` with the per-recipient status (sent / error text) recorded in `Transfer.notificationHistory` — failures are recorded, never thrown.

### BUG_519 (High) — on-approval options did nothing
All four "On Approval" checkboxes are now controlled and persisted in the engine meta (`options.generateLetter / notifyOldNewManager / applyPolicies / moveReportees`). On **final approval** (engine returns `status:'approved'`) a shared `finalizeTransfer()` runs:
1. **Employee record update** (dept / designation / branch / manager / cost centre) — Prisma-first + raw fallback (Task 160 pattern) + existing employee-code regeneration on department change → audit `TRANSFER_APPLIED` (readable names).
2. **Reportees moved** per BUG_518 → audits `TRANSFER_REPORTEE_REASSIGNED`, `TRANSFER_REPORTEES_MOVED`.
3. **Policies assigned** — chosen leave/attendance policy ids written to `Employee.leavePolicyId` / `attendancePolicyId` (exactly how `/api/employees/[id]/policies` stores them) → audit `TRANSFER_POLICIES_ASSIGNED`. Pending leave requests of the transferring employee are re-routed or auto-cancelled per the "Pending leave requests" choice → audits `TRANSFER_PENDING_LEAVE_REROUTED` / `_CANCELLED`.
4. **Transfer letter** — HTML built with the existing letter pipeline (`renderTemplate` + `wrapWithLetterhead` from `hr-letters-catalog`, letterhead resolved via `CompanyLetterhead`), persisted as a **`Letter` row** (`type 'transfer_letter'`, `sourceModule 'employees'`, `sourceId = transferId`) exactly like `POST /api/hr-letters/letters`, plus copied onto the new `Transfer.letterId` / `letterHtml` columns → audit `TRANSFER_LETTER_GENERATED` / `_FAILED`.
5. **Notifications** — employee + old manager + new manager: in-app `db.notification.create({ type:'transfer', category:'transfer', isRead:false, isEmailSent:false })` (with `tenantId` — required by the schema) + email via `sendEmail` (branded via `buildBrandedEmailForTenant`), statuses recorded in `notificationHistory` → audit `TRANSFER_NOTIFICATIONS_SENT`.
6. **Audit row for EVERY action** (`addAudit()`), details are readable text with names (employee, departments, branches, managers) and the REQ number — no raw ids.

### BUG_520 (Medium) — 'Ready to map' placeholder
- GET (with `employeeId`) returns the **current** mapped policy names (`Policy` row first, `LeavePolicyRule` fallback — the storage used by the app) and the masters lists (`Policy` category `leave` / `attendance`, active) with a company-matched **auto-map suggestion** for the after-transfer mapping + explanatory notes taken from the policy descriptions.
- Page section renamed **"Leave & Attendance — auto-mapped"** (the words "new company" removed). It shows Current vs After-transfer policy names, the notes, override dropdowns fed from the masters, and the three controlled balance/cut-off selects (stored in meta; re-route/cancel of pending leaves is honored on approval).

### BUG_521 (Medium) — Inter-company / Legal Entity removed
- `'Inter-company'` removed from `TRANSFER_TYPES` (default type now `Inter-branch`), the Legal Entity row, `newLegalEntity` state, the mismatch warning, and the "Inter-company transfers require HR Head approval" footer text are gone. Branch / Department / Designation / Reporting Manager / Cost Centre rows remain. The hardcoded `GRADES` / `COST_CENTRES` lists were replaced by the Employee Configuration masters API (`useEmployeeMasters('grade')` / `('cost_center')`; cost centre falls back to a free-text input when no master exists — no dummy data).

### BUG_522 (High) — hardcoded approval flow + self-approved rows
- POST now routes every regular transfer through `startApprovalRequest(db, { requestType:'transfer', refTable:'transfer', refId, requesterUserId, employeeIdForManagerTiers: employeeId, meta, label:'Employee Transfer' })`. The REQ number is stored on the new `Transfer.requestNo` column; the tier snapshot is still written for compatibility. Engine returns null → **fallback**: previous direct-apply behavior (row approved via `finalizeTransfer` + audits) so tenants without a configured workflow are not broken.
- PATCH: when an engine request exists (`getRequestByRef`), the decision goes through `decideApprovalStep` with the logged-in user; `override: true` **only** for super_admin/tenant_admin/ceo; 403 when not the current-level approver. Intermediate approval → row stays pending, next-level approvers emailed, response `{ status:'pending', message:'Pending approval — level X/Y (REQ-xxx)' }` (compatible with the My Approvals page). Side effects run **only** when the engine returns the finished `approved` state. Rejection → row rejected + employee notified + audit.
- GET list rows now carry `approval` (requestNo/status/currentLevel/totalLevels/steps) via `listRequestHistory` + a computed `statusLabel` ("Pending approval — level X/Y (REQ-xxx)" / "Approved" / "Rejected"). `?workflow=1` returns the **configured** tiers (`getActiveWorkflow`, labels from tier config / `APPROVER_TYPE_LABELS`).
- Page: Approval Flow panel renders configured tiers with "Not started" before submit and the live per-level engine status after submit; Recent Transfers show the real engine status (Badge tone by status) + a **View Letter** action (fetches `?letterOf=` and renders the letter HTML in a Modal iframe).
- Backwards compatibility: legacy rows (created before the engine, no `requestNo`) keep the previous tier-snapshot / role-gate PATCH path untouched; new columns are added lazily via `ensureTransferSchema` (requestNo, letterId, letterHtml, costCenter).

## Verification
- `bunx eslint --no-warn-ignored "src/app/(dashboard)/employees/transfer/page.tsx" src/app/api/employees/transfer/route.ts` → **exit 0 (clean)**.
- Additional scoped `tsc --noEmit` (project-shape tsconfig limited to these two files) → **0 errors in both files**. Remaining diagnostics are pre-existing in imported libs (`approvalEngine.ts`, `approvalScopes.ts`, `emp-ui.tsx`, `tenant-branding.ts`) — untouched per instructions.
- NOTE: both files carry a file-level `/* eslint-disable @typescript-eslint/no-explicit-any -- … */` matching the established repo pattern (`src/lib/approvalEngine.ts` and the other employees pages) — the pre-existing files were NOT lint-clean without it.
- No commit / add / push performed.

## Engine contract mismatches found (NOT fixed, reported only)
1. `decideApprovalStep` mutates its `args.viaProxy` input argument (side effect on the caller's object) — harmless but surprising for a contract API.
2. `startApprovalRequest` auto-completes (status `'approved'`) when **every** tier resolves empty or is requester-skipped, **without notifying the caller** — the caller must detect `request.status === 'approved'` right after start (our POST does; side effects are only wired in PATCH, so a fully auto-approved start would sit approved with no row sync until a PATCH/recovery sync — consider returning a flag or documenting it).
3. `notifyUsers` inside the engine only creates **in-app** notifications and ignores `options.notifyEmail` — no emails are ever sent by the engine itself, despite the option existing. Callers must do their own emails (we do).
4. `listRequestHistory`'s `ensureTables` runs 3 DDL statements on every call; GET calls it once per request — acceptable but heavy. Also `ApprovalStep.approverUserIds` JSONB arrives as string-or-array depending on the driver; `mapStep` handles it, but `activeProxiesFor`/`listPendingForApprover` use `@>` JSONB containment assuming the array shape.
5. `getActiveWorkflow`'s `db.employeeWorkflowConfig?.findFirst?` optional-chaining hides a missing Prisma model silently (returns defaults instead of erroring).
6. The task sheet's `db.notification.create` snippet omits `tenantId`, but the `Notification` model **requires** it (relation to Tenant) — we pass it.
