# WP-A (Task 5-a) — HRMS bugs 495-500, 502, 503, 515(server) + masters wiring

Repo: /home/z/test-marqaitech. Surgical edits only; no tsc/eslint/git run (central verification later).

## Files changed
1. `src/app/api/employees/drafts/route.ts` — NEW (GET list + POST upsert)
2. `src/app/api/employees/drafts/[id]/route.ts` — NEW (GET single for Resume + DELETE creator/admin)
3. `src/lib/employee-creation-prefs.ts` — `EmployeeCreationPrefs` gains optional `loginEmailChoice?: 'personal' | 'company' | null` (getter/save unchanged otherwise; save() spreads prefs so the field persists automatically)
4. `src/app/api/employees/route.ts` — POST (BUG_495/496/499/500) + GET list (BUG_515)
5. `src/components/emp-ui.tsx` — APPENDED ONLY: `PlantItem` + `usePlants()` (existing code untouched)
6. `src/app/(dashboard)/employees/add/page.tsx` — client fixes + masters wiring

## Per-bug summary
- BUG_495: Suffix/Alias/Employee Status fields removed from Basic Information; `suffix`/`alias` INIT keys + payload fields dropped; payload `employeeStatus`/`status` overrides dropped (server still defaults 'probation'/'confirmed' via Probation & Notice settings at route L1065-1072, lifecycleStatus 'pending_joining' server-set).
- BUG_496: Company/Legal Entity field + hint + ID-prefix hint removed; `entity` INIT key + REQ_KEYS entry + payload `company`/`companyId` removed; right-rail Company row removed. Server: `resolvedCompanyId` now resolved from resolveCompanyScope (switcher/own-company) → first active company of tenant (plain findFirst fallback); `body.company`/`body.companyId` ignored for resolution. missingMapCompanyLevels gets the resolved companyId → Company level auto-satisfied. EmployeeCompanyMapping still created with the resolved company. Invitation email tenantName now falls back to the DB tenant name (body.company no longer sent).
- BUG_497: empId memo drops `!f.entity` gate (keeps type + dept-code gates); "ID is generated once these are selected" list no longer shows Company.
- BUG_498: Optional Details card removed entirely (workEmail/salaryEmail INIT + payload gone); Company Email ID moved to Basic Information (BUG_500).
- BUG_499: client fabrication `firstname.l@<company>.com` deleted; `officialEmail = companyEmail.trim() || personalEmail`. Server: official column = provided company email else personalEmail; validateOfficialEmail + official-duplicate check run only for a provided company email; personal email stays mandatory + unique-checked.
- BUG_500: Basic Information gains "Send credentials to" radio (Company/Personal, default Personal) + Company Email ID input (generic placeholder `name@company-domain.com`); inline error + submit block when choice=company and blank (`companyEmailMissing` folded into `valid`). Payload sends `loginEmailChoice` + `companyEmail` (only when non-empty). Server: `loginEmail` per choice (company→companyEmail||personal; personal→personal||company||official); username rule `usernameFormat === 'Employee Code' ? employeeId : loginEmail`; User created/looked-up by `email: loginEmail` (username=code still logs in via employeeId auth path); invitation emailTarget, all sendEmail/sendTenantEmail `to:`, audit details use loginEmail; username passed to the email template; preview modal username mirrors the same rule (empId or 'Employee ID (generated on send)' when Employee Code format, else login email per choice); prefs save now includes loginEmailChoice.
- BUG_502: Save & Add Another keeps POST-then-reset; on success calls `discardActiveDraft()` (clears draftId + fire-and-forget DELETE /api/employees/drafts/<id> + refresh list) and toasts "Employee saved · <ID> — now in Employee Management". Regular create path discards the resumed draft too. Consecutive adds can't crash on duplicate official email (official=personal fallback, personal is unique-checked).
- BUG_503: submit('draft') moved BEFORE validation (skips setTried/valid), POSTs { id?, payload } to /api/employees/drafts (payload = INIT keys only, avatar excluded), sets draftId from response, toast 'Draft saved'. Drafts card (visible when drafts.length > 0, fetched on mount) with name/email, created time, creator, Resume + Delete; Resume fetches GET /drafts/[id], guarded merge (INIT keys only), sets draftId, scrolls top. Delete → DELETE then refresh.
- BUG_515 (server): the resolveCompanyScope/queryCompanyId company-filter block (was L466-490) removed from GET — no companyId where-condition on the list; department/status/type/self/team filters kept; resolveCompanyScope kept for its other uses (GET scope/roles + POST).

## Masters wiring (add/page.tsx + emp-ui.tsx)
- `useEmployeeMasters` used for employment_type, employee_sub_type, sub_department, contractor, cost_center, currency. New `usePlants()` hook fetches /api/plants → { plants, names, loaded }.
- Employment Type: options = master names mapped through `empTypeValueFromMaster()` (label→enum inverse of employmentTypeLabel built client-side from EMPLOYMENT_TYPE_OPTIONS; canonical names identity-matched, 'Intern'/'Trainee' share the Intern series label with identity-first) — f.type keeps storing the canonical value; current value always appended.
- Employee Sub Type: master items whose `extra` contains the selected type's employmentTypeLabel (case-insensitive); fallback SUB_TYPES map; current value appended.
- Sub Department: union(useSubDepartments, sub_department master); 'General' fallback removed.
- Contractor: contractor master, fallback useVendors(); CONTRACTORS dummy removed. Cost Centre: cost_center master; COST_CENTRES removed. Plant: usePlants names; hardcoded plants removed.
- Payroll Currency: display item.name, value = code || name; INIT 'INR — Indian Rupee' → 'INR'; current value appended (old drafts with the display string keep rendering).
- Employment Category (EMP_CATEGORIES) unchanged.

## Drafts API contract
- Storage: Setting table, category 'employee_draft', companyId null, key `employee_draft:<id>` (id `ED-<ts>-<rand>`), value JSON { id, payload, createdBy, createdByName, createdAt, updatedAt }.
- `GET /api/employees/drafts` → { drafts: [{ id, name, createdBy, createdByName, createdAt, updatedAt }] } (updatedAt desc; name from payload first/last else email). Auth: Bearer JWT (401), tenantId from JWT or ?tenantId=.
- `POST /api/employees/drafts` body { id?, payload } → { id } (201 on create). Upsert: update bumps updatedAt, preserves original createdBy.
- `GET /api/employees/drafts/[id]` → { draft: { id, payload, createdBy, createdByName, createdAt, updatedAt } } (404 if missing) — used by Resume.
- `DELETE /api/employees/drafts/[id]` → { ok, id } (404 missing; 403 unless creator or super_admin/tenant_admin/admin/hr_admin/ceo).

## Prefs shape change
`EmployeeCreationPrefs` = { essLoginAccess, profileCompletionDue, employeeId?, loginEmailChoice?: 'personal' | 'company' | null } — saved JSON gains loginEmailChoice; WP-B reads via loadEmployeeCreationPrefs with fallback to 'personal'.

## Risks / notes
- Old drafts (pre-change) with `entity`/`suffix` keys: guarded merge drops unknown keys — harmless.
- validateOfficialEmail now only runs for provided company emails; a personal-domain "company email" (e.g. gmail) will be rejected as non-official (existing server rule).
- Super_admin cross-tenant: GET narrowing by ?tenantId= (platform-DB shared mode) kept; only the per-company filter is gone.
- Stats path (?includeStats=1&limit=1) still honors ?companyId= — outside the assigned block, untouched.
- EMPLOYMENT_TYPE 'Full-time' label has no canonical option (default branch) → unmappable master names fall back to identity storage.
