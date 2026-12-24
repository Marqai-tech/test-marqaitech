# Task 4-c (WP-C) — Bulk Employee Import bugfixes 507–512 — work record

Agent: WP-C import-fix agent
Date: 2026-02
Repo: /home/z/test-marqaitech

## Files changed (all inside the assigned exclusive list)

1. `src/lib/import-schema.ts`
2. `src/app/api/import/validate/route.ts`
3. `src/app/api/import/bulk/route.ts`
4. `src/app/api/import/template/route.ts`
5. `src/app/api/import/existing/route.ts`
6. `src/app/api/import/batch/route.ts` — inspected, NO change needed (exports readBatches / recordBatch / nextBatchId already sufficient)
7. `src/app/api/import/schema/route.ts` — inspected, NO change needed (masters lists still emitted from BASE_SECTIONS + DEFAULT_MASTERS)
8. `src/app/(dashboard)/employees/bulk-import/page.tsx`
9. `src/lib/onboarding-cascade.ts`

## Per-bug summary

### BUG_507 — update-mode validate passes for an unmodified exported file
`validate/route.ts`:
- Per-field loop is now mode-aware. In `update` mode any blank cell `continue`s immediately (blank = "keep current value"): no `Mandatory`, no `Conditional` errors for blanks. Only provided non-blank values reach the format / date / number / master / employee-ref checks (both modes).
- Employee ID in update mode is skipped entirely in the field loop (no FORMAT.empid, no mandatory) — it is only the match key handled by the update-matching block below (blank → "Employee ID is required in update mode — it identifies the record to update" [kept]; unknown → "Employee not found in HRMS" [kept]).
- Contract End Date conditional now applies to `mode === 'new'` only.
- Duplicate handling: `Already exists in HRMS` remains new-mode-only (unchanged); in-file dup checks for Employee ID / email / mobile kept for both modes (ambiguous rows still flagged); DB email/mobile duplicate matching remains new-mode-only (update mode matches by Employee ID only — already the case, verified).
- `FORMAT.empid` regex relaxed to `/^[A-Z0-9][A-Z0-9._-]{1,18}$/i` (accepts MARQ-001, RQA001, TECH-078, EMP-MXMXU70J) — used only for manual IDs in NEW mode after the update-mode skip.
- Designation↔department relationship error already fires only when BOTH are provided and genuinely conflict; designation-with-blank-department is accepted (verified, unchanged).

### BUG_508 — exported/created IDs must be series-format
`onboarding-cascade.ts` L143: `EMP-${Date.now()...}` junk code replaced with
`nextEmployeeCode(db, String(input.tenantId || ''), { employmentType: undefined })`
(employment type unavailable in the cascade). Legacy timestamp code kept as fallback when no series is configured or the generator throws. Import added: `import { nextEmployeeCode } from '@/lib/employee-module-rules';` (matches the file's `@/lib/...` alias style).
`existing/route.ts` still emits the raw stored `employeeId` (unchanged, correct).
`src/app/api/employees/route.ts` NOT touched (other agent owns it).

### BUG_509 — update import writes audit rows
`bulk/route.ts` (JSON flow):
- `nextBatchId` moved BEFORE the row loop (batch id exists when audit rows are written); `recordBatch` still runs after the loop with the same id.
- New local helper `writeImportAudit()` builds a structured AuditLog payload and hands it to **`safeAuditLog` from `src/lib/audit-safe.ts`** (the FK-safe helper — chosen over `writeAuditLog`; audit-safe.ts NOT modified). Payload is built as a typed local variable (not a fresh literal) so the structured §15 fields (targetEmployeeId / section / fieldName / oldValue / newValue / requestId) ride along `safeAuditLog`'s `AuditData` contract under structural typing. Values: `action: 'bulk_import'` (renders as "Bulk Import" via SOURCE_OF_ACTION in `/api/employees/audit-log/route.ts` L45), `module: 'employees'`, `userId` = JWT user id (safeAuditLog retries with null on P2003), `requestId` = batchId. Each call is `void safeAuditLog(...).catch(...)` inside try/catch — never blocks or fails the import.
- UPDATE mode: `changeStart = changes.length` captured before the diff loop; after `db.employee.update` succeeds, one audit row per applied change (`section = FIELD_TO_DB section label || 'Import'`, `fieldName = field label`, old/new values). Rows that fail never write audit rows.
- NEW mode: one audit row per created employee — section 'Profile', fieldName 'Employee Created', oldValue '', newValue = assigned employeeId, targetEmployeeId = created Employee DB id.

### BUG_510 — new import persists (hardened)
- Unresolved `Department "X"` / `Designation "X"` now THROW with the clear message (row fails fast) instead of pushing a soft error and then dying with a raw Prisma FK error (departmentId/designationId are NOT NULL).
- Per-row catch maps Prisma errors via `friendlyRowError()`: P2003 / "foreign key constraint" → "Required master data is missing for this row — check that the Department, Designation and Work Location named in the file exist in the Company module"; P2002 / unique → duplicate message; otherwise the original message.
- `recordBatch` is called unconditionally after the loop (including success === 0 → status 'Failed') with `mode` passed through — verified/kept, commented.

### BUG_511 — honest result screen + history for all imports
- Legacy multipart path now writes a batch history row (recordBatch) with mode from `formData.get('mode')` fallback 'new', file name, importedBy resolution, invites = credentials actually emailed, status Completed / Completed with errors / Failed. Wrapped in try/catch (non-fatal).
- Page `renderStep4`: when `total > 0 && success === 0` renders a FAILED state — red icon (`.big-ic` with inline `background:#fef2f2;color:#dc2626`; emp-styles.css NOT edited — not in the exclusive list), heading "Import failed", subtext "No records were imported. Fix the validation errors and re-import.", red banner + scrollable per-row error table (bulkResult.errors, capped `max-h` via 256px overflow-y). "Back to Validate" button instead of "View Employees".
- Partial failures keep the existing red banner; "Import complete" only when success > 0.
- Invitation note now renders only when `(created + updated) > 0` and never claims "Login accounts were still created": "Invitation emails were not sent — Auto invite is OFF in Employee Settings → Bulk Operations." with the share-credentials hint only when `credentials` is non-empty.
- Failed stat = `total - success` (client-computed); banner error count uses `bulkResult.errors.length` when present (fallback failedCount) so it matches the validation report entries. `BulkIssue` interface + `errors?: BulkIssue[]` added to `BulkResponse` (additive only).

### BUG_512 — banned columns removed everywhere
- `import-schema.ts`: removed `displayName` ('Alias / Display Name'), `legalEntity` ('Legal Entity'), `employmentStatus` ('Employment Status') from BASE_SECTIONS; removed `displayName` and `employmentStatus` from FIELD_TO_DB (no legalEntity entry existed). `DEFAULT_MASTERS.employmentStatus` master list kept (unused by any field; harmless — masters route still works). FORMAT.empid untouched beyond the BUG_507 relaxation.
- `template/route.ts`: `legalEntity` removed from SAMPLE_ROW_2_KEYS; `DEMO_LOOKUPS.legalEntities` removed; Instructions "Lookup columns (…)" line no longer mentions Legal Entity. Workbook shrinks automatically via hrFields().
- `existing/route.ts`: EXPORT_COLS drops displayName + employeeStatus; STATUS_OF removed; 'Legal Entity' output column removed together with the company / EmployeeCompanyMapping lookups (became unused); unused `tenantId` local removed. Raw `employeeId` emission kept.
- `bulk/route.ts`: per-row `rec.legalEntity` company override removed — all rows use the default company resolution (body.companyId → admin's employee company → tenant's first). NEW mode writes `empData.companyId = default company`; UPDATE mode no longer reassigns company at all (file no longer carries company data — employee keeps its current company; the now-dead mapping-sync block removed). `rec.employmentStatus` read + STATUS_NORM removed — employeeStatus always derived server-side (probation config → 'probation' else 'confirmed') in new mode only.
- Page: Legal Entity selector removed from renderStep1 (Import Mode + locked Employee ID info line kept); `companyId`/`companies`/`companiesLoading` state, `loadCompanies`, `CompanyRow` and `selectedCompany` removed; `runImport` body no longer sends `companyId`; `canProceed(0)` only requires a file. Company name on screen is display-only (`companyName` from useCompanyInfo).
- `/api/import/schema` masters route untouched — still works.

## Assumptions / risks

1. **Audit helper signature (important)**: `safeAuditLog(db, payload)` from `src/lib/audit-safe.ts` was preferred per spec. Its public `AuditData` type declares only `{userId?, action, module, details?, ip?, userAgent?}`; the structured §15 columns (targetEmployeeId, section, fieldName, oldValue, newValue, requestId) are passed by building the payload as a typed local variable so TS structural typing (non-fresh object) admits the extra props — audit-safe.ts forwards `data` verbatim to `auditLog.create`, and every extra key is a real AuditLog column. `action: 'bulk_import'` + `module: 'employees'` render as source "Bulk Import" in `/api/employees/audit-log/route.ts` (SOURCE_OF_ACTION map L45, `where.module = 'employees'` L114). targetEmployeeId is a plain string column (no FK) → safe. userId FK risk handled inside safeAuditLog (P2003 retry with null).
2. **Update mode no longer touches company**: since 'Legal Entity' is banned, update-mode rows cannot express a company change; forcing the default company would have silently reassigned every updated employee, so update mode keeps the employee's current company. New employees land in the default company (spec).
3. **employeeStatus derivation**: with the column banned, new-mode imports always derive status from Probation & Notice config ('probation' or 'confirmed'); a file can no longer set 'Pending Joining'/'Contract' explicitly (column is gone — same as Add Employee behavior).
4. Unresolved reporting-manager cell stays a non-fatal pushed error (manager column is nullable; validate already errors it so such rows normally never reach import).
5. Unresolvable manager errors can make `errors.length` slightly exceed the failed count in pathological direct-API use; the page prefers `errors.length` only for the banner/table display while the Failed stat stays exactly `total - success` per spec.
6. Legacy multipart batch rows store `errors` as `{row, message}` (legacy shape) — the history table only renders `errors.length`, so display is unaffected.
7. `batch/route.ts` and `schema/route.ts` were in the exclusive list but needed no edits (verified).
8. Did NOT run tsc/eslint/git per instructions. Ran only Bun-transpiler parse checks (syntax-only) on the 9 files — all pass; bracket balance verified; grep sweep confirms no leftover `legalEntity` / field-key `employmentStatus` / `Alias / Display Name` / "Login accounts were still created" references outside comments.
