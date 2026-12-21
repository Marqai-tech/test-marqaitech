# Employee detail binding + missing-joiner fixes (user bug report, 2026-12-21)

## Reported symptoms
1. `/employees` → clicking Edit → "all details are not binding properly".
2. Onboarding tracker shows Mohith Kumar (TECH-055): filled all sections, HR
   approved — but his records show empty / he's not visible from the employee list.

## Root causes found (code-level, proven)
1. **Bank holder/type column mismatch.** Onboarding write-back (BUG_378), bulk
   import and My Profile all write the schema columns `accountHolderName` /
   `accountType`, but the Edit Employee form + detail view bound
   `bankAccountHolderName` / `bankAccountType` — phantom raw columns
   (EXTRA_PROFILE_KEYS) that only the old editor wrote. Result: always empty.
2. **Experience & Education never written back.** `buildEmployeeWriteBack` has
   no 'experience' case — wizard data lives only in EmployeeProfileSection JSON
   + the Experience/Qualification tables. Detail page read only the empty
   summary columns (previousCompany, highestQualification, …) → all '—'.
3. **Current address never written back** (sameAsPermanent=false case).
4. **GET /api/employees/[id] never read the section JSON**, so nothing the
   wizard captured beyond BUG_378's subset could ever reach the HR-side page.
5. **Silent 100-row cap on the list API**: the page asked `limit=500` but the
   API caps non-export responses at 100 (route.ts line ~110) and the page
   ignored pagination — employees past row 100 vanish from the list.
6. **Company-switcher context narrows the list silently**: shared `apiUrl()`
   appends `&companyId=<selected>` from localStorage for every call; the
   tracker API ignores companyId while the list API honors it → joiner visible
   in tracker, invisible in list. (Data-level: null-companyId joiners are
   hidden by ANY company filter.)

## Fixes
- **`src/lib/employee-section-hydrate.ts` (new)** — `hydrateEmployeeFromSections()`:
  merges the LATEST submission of every onboarding section onto the employee
  object, filling ONLY empty columns (HR values always win); bank holder/type
  mirrored across real+legacy columns; experience/education summaries derived
  (latest employer, total experience "X yrs Y mos", highest qualification by
  degree rank); higher-version submissions flatten last (deterministic winner
  for cross-section columns like UAN). Unit-tested via bun (20 checks PASS).
- **GET /api/employees/[id]** — loads EmployeeProfileSection rows (try/catch)
  and hydrates before responding.
- **PUT /api/employees/[id]** — accepts `accountHolderName` / `accountType`.
- **`src/lib/onboarding-validation.ts`** — new `buildEmployeeExtraWriteBack()`
  for RAW extra columns (current address, experience/education summaries,
  statutory ids); eslint file-level disable for the pre-existing any-style.
- **onboarding-portal/sections POST** — applies the raw write-back via
  $executeRawUnsafe after the Prisma write-back (ensureEmployeeProfileColumns
  self-heal, EXTRA_PROFILE_KEYS-filtered, non-fatal).
- **employees/[id]/page.tsx** — EDITABLE_KEYS + editor bindings switched to
  accountHolderName/accountType (legacy fallback); startEdit prefills
  experience/education summaries from structured rows; view mode renders
  Employment History / Education History rows and a Family & Dependents card
  (real model fields: Experience.company/designation/startDate/endDate,
  Qualification.degree/institution/year/percentage, Dependent.name/relation/
  gender/dateOfBirth).
- **employees/page.tsx** — fetches ALL pages (100/page, up to 20) instead of a
  single capped request; shows an amber hint when a company-switcher context is
  active ("joiners created without/under another legal entity are hidden —
  clear the selection").

## Verification
- bunx tsc --noEmit: 0 errors in all changed files.
- bunx eslint: new libs clean; remaining errors are pre-existing any-style
  baselines in legacy files.
- bun unit test of hydration: ALL PASS (incl. HR-value precedence + version
  winner).
- Local pages render 200; API 500s are the pre-existing sandbox Neon-DB
  credential limitation, unrelated.

## Not addressed / follow-ups
- Joiners created with companyId = null stay invisible under an active company
  filter (by-design scoping) — the new hint surfaces it; a data fix belongs to
  the Add/Invite flow's legal-entity requirement.
