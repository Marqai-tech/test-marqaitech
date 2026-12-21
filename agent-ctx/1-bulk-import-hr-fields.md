# Task 1 — Bulk Employee Import: HR-owned fields only (BUG_390–399)

Date: 2026-12-21 · Project: /home/z/test-marqaitech (Next.js 16 App Router)

## What was done

1. **`src/lib/import-schema.ts`**
   - Added `owner?: 'hr' | 'employee'` to `ImportField`.
   - Tagged every `BASE_SECTIONS` field at module load: 55 employee-owned keys (DOB, gender,
     marital/anniversary, nationality, religion, father/mother/spouse, languages, all cur/perm
     address fields, bank details, emergency contacts, dependents, passport/visa,
     experience & education, documents/ID proofs) → `'employee'`; the remaining 48
     Add-Employee fields → `'hr'`. Employee-owned fields stay in the registry (validate/bulk
     still accept them) — only tagged.
   - `mobile` req 1 → 0 (BUG_397: only HR-mandatory Add-Employee fields are required in import).
   - New exports `hrSections()` (deep-copied, like `baseSections()`) and `hrFields()` (flat, section set).

2. **`/api/import/template/route.ts`** (module=employees only; departments/designations/branches/etc. untouched)
   - Replaced the legacy 27-col MODULE_TEMPLATES output with a registry-driven workbook from `hrFields()`:
     - Sheet 1 "Employee Import Template": 48 HR headers (req marked `*`), sample row 1 filled from
       `field.example` / first `DEFAULT_MASTERS[src]` / demo lookups (legalEntity/department/designation),
       Employee ID blank (auto-generation demo); row 2 partial (firstName, lastName, personalEmail,
       officialEmail, doj, employmentType, legalEntity, department, designation) with Employee ID `MARQ-001`.
     - Sheet 2 "Instructions": Column|Required|Type|Description|Example + the 4 mandated global notes.
     - Sheet 3 "Dropdown Values": every HR select field with a DEFAULT_MASTERS src (11 masters).
   - `&sample=1` → filename `Employee_Import_Sample.xlsx` (else `Employee_Import_Template.xlsx`).
   - Auth/cors behavior unchanged (route intentionally has no token check — same as before).

3. **`/api/import/existing/route.ts`**
   - `EXPORT_COLS` reduced to 22 HR-editable DB columns (employeeId…taxRegime); DOB, gender, family,
     addresses, bank, UPI, emergency, passport, PAN, Aadhaar removed.
   - `flat` (header driver) switched from full `BASE_SECTIONS` to `hrFields()` so the workbook has
     exactly the HR-editable columns + the existing joined Department/Designation/Work Location/
     Reporting Manager/Legal Entity columns. DB `select` shrinks automatically (it spreads EXPORT_COLS keys).
   - Instructions sheet kept; updated counts wording + added the employee-owned-exclusion note.

4. **`/api/import/schema/route.ts`**
   - Now also computes `hrCounts` (same shape as `counts`, over `owner==='hr'` fields only) and returns
     `{ version, sections, counts, hrCounts, masters }`. Every returned field carries `owner` (spread from tagged registry).

5. **`/employees/bulk-import/page.tsx`** — rewritten from static mock to a real 4-step wizard
   (emp-ui kit + `emp-styles.css`, same `.steps/.stp` visual language):
   - Header: Download Template / Download Sample / Update Existing Employees (blob downloads) / Refresh.
   - Step 1 Upload: mode Select (Add New | Update Existing), Legal Entity from `/api/import/companies`
     (required, default preselected), Dropzone + hidden input (.xlsx/.csv/.xls), client-side `xlsx` parse
     (first sheet, `header:1`, raw rows keyed by header), file chip (name/rows/columns) + Remove;
     >5000 rows or >10 MB rejected with toast. Employee ID shown as locked "Auto-generate from series".
   - Step 2 Map Fields: `/api/import/schema` fetched once (cached); candidates = HR-owner fields only,
     grouped by section in an optgroup select with `-- Skip column --`; auto-match exact label/key →
     "Exact field name", alias → "Known alias", token-overlap (Jaccard) ≥0.6 → amber
     "Closest match (N%) — please confirm", else unmapped; already-taken fields produce
     "Also looks like … already mapped to another column". Table: File Column | Sample | HRMS Field |
     badge + helper row (guarded, never renders `undefined`). Footer "N of M columns mapped" +
     amber warning listing unmapped HR-required fields (employeeId annotated as auto-generated in new mode).
   - Step 3 Validate: POST `/api/import/validate` `{ mode, records, schema: schema.sections, masters }`;
     Stat cards Total/Valid/Warnings/Errors (errors include duplicates); issues table
     (Row/Employee/Field/Error+type+value/Expected-Fix) in max-h-256 scroll; Download Validation Report
     (client-side xlsx: Row|Employee ID|Name|Field|Value|Error|Fix → `Employee_Import_Validation_Report.xlsx`);
     "Import valid rows only" Check (default checked).
   - Step 4 Import: confirmation line "N rows will be imported into {company}; invitations follow
     Employee Settings → Invite", Import Now → POST `/api/import/bulk`
     `{ mode, fileName, records, selected: validRowNumbers|null, companyId }`; renders created/updated/failed
     stats, credentials table (Name|Email|Employee ID|Invitation Sent/Failed), batch id, done state with
     View Employees (router.push('/employees')). Back/Continue gated per step.
   - Import History card: GET `/api/import/batch?limit=20` → File | Type (New/Update) | Uploaded By | Date |
     Result success/total | Invites | Errors | Status badge; loading/empty states with spinners;
     all long lists max-height + overflow-y-auto.
   - Strict typing (Schema/Field/Validate/Bulk/Batch interfaces), no `any` in new code, no unused imports.

## Exact response keys used
- **validate** request `{ mode, records, schema, masters? }` → response `{ mode, results, sum, existingCount }`;
  result row `{ row, employeeId, name, status, issues[], changes[], include }`; issue `{ field?, type?, sev?, value?, error, expected?, fix? }`;
  sum `{ total, valid, errors, warnings, duplicates, unchanged? }`.
- **bulk** request `{ mode, fileName, records, selected, companyId }` → response
  `{ batchId, mode, success, created, updated, failed, total, errors, credentials, invitations, changes, companyId, companyName }`;
  credential `{ row, employeeId, name, email, role, password, emailSent, emailError? }`.
- **batch** GET → `{ imports: BatchRow[], total }`; BatchRow `{ id, file, mode, by, at, total, success, failed,
  updated, skipped, warnings, duplicates, invites, status, errors[], changes[], invitations[] }`.
- **companies** GET → `{ companies[{id,name,code,status,employeeCount,isPrimary}], defaultCompanyId, source, userCompany, multiCompany }`.

## Verification
- `bunx eslint` on all 5 changed files → **0 problems** (repo-wide `bun run lint` still fails on
  6,035 pre-existing errors in unrelated files, unchanged by this task).
- `tsc --noEmit` → no errors in changed files.
- `GET /employees/bulk-import` → **200** (no compile errors in dev.log).
- `GET /api/import/template?module=employees` → 200, `Content-Disposition: Employee_Import_Template.xlsx`;
  `&sample=1` → 200, `Employee_Import_Sample.xlsx`, verified genuine xlsx: 3 sheets, 48 HR-only
  headers, zero employee-owned leaks, row1 Employee ID blank, row2 `MARQ-001`.
- `GET /api/import/existing` / `schema` / `batch` (no auth) → **401 JSON** (compile proof).
- `GET /api/import/companies` (no auth) → 500: pre-existing pattern — that route calls `getDb(req)`
  BEFORE the auth check, and the sandbox platform DB is currently refusing connections
  (`POST /api/auth/login` also 500s with ECONNREFUSED). Environmental, not caused by this task;
  untouched per instructions.

## Assumptions / deviations
- Template route has no auth today — kept identical (per "auth behavior identical to current route").
- Sample rows for DB-backed lookup columns (legalEntity/department/designation) use the legacy demo
  values ("Marq AI Tech Pvt Ltd", "Engineering", "Software Engineer") since DEFAULT_MASTERS cannot
  carry live DB values; other DB masters (branches/shifts/policies) are left blank in row 1 and
  excluded from the Dropdown Values sheet.
- Validate POST also sends `masters` (optional key the route already reads) so static dropdown
  validation matches the screen.
- Step 4 shows an explicit "Import Now" trigger (mock's ffoot Continue label array extended with
  "Import Now") so the confirmation line is visible before the POST fires.
