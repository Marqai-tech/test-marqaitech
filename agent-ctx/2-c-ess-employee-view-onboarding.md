# Task 2-c — Employee Dashboard / Tenant-Admin Employee View / Onboarding Portal fixes (BUG_475–479, BUG_481 sections part)

Agent: 2-c
Date: 2026-12-23
Repo: /home/z/test-marqaitech

## Files changed (owned scope only)

1. `src/lib/onboarding-validation.ts`
2. `src/app/api/employees/onboarding-portal/sections/route.ts`
3. `src/app/(dashboard)/dashboards/employee/page.tsx`
4. `src/app/(dashboard)/employees/[id]/page.tsx`
5. `src/app/(dashboard)/onboarding-portal/page.tsx`
6. (verification artefact, safe to delete) `tsconfig.task2c.json` — scoped strict-tsc config for the 5 owned files; the project-wide `bunx tsc --noEmit` OOMs (node heap) so per-agent scoped configs are the established pattern here.

`prisma/schema.prisma` NOT touched. No dev server / build / db push / git run.

## Per-bug summary

### BUG_476 + BUG_477 — ESS Dashboard fabricated data → real data
`src/app/(dashboard)/dashboards/employee/page.tsx` reworked (typed, `any`-free; eslint went 16 errors → 0):
- Fetches `GET /api/my-profile` alongside the existing `/api/employees?own=1&limit=1` and update-requests calls. Defensive `asMyProfile()` normaliser; server-computed `profileStrength` (BUG_377 payload) is consumed, never invented.
- **Documents widget**: "X/Y uploaded" via the shared `summarizeRequiredDocumentSlots()` (new export, see mapping below) using `profile.documents` + `experiencedFromSectionData(experience section JSON)` + `bankSalaryAccountNotCreated(bank section JSON)`. Y=0 → "No required documents yet"; missing > 0 → "N to upload"; else "All required documents uploaded". The fabricated "11/12 · 1 needs re-upload" is gone.
- **Profile strength**: `profile.profileStrength.pct` when numeric, sub-label "N items to finish" / "Profile complete" derived from `total - complete`; shows '—' when the payload is unavailable.
- **Tasks**: static array replaced with derived tasks: one per missing required document slot (icon file/red, CTA → `/onboarding-portal`, capped at 6), one per profile section with status `needs_correction` ("Fix {section}", remarks as sub-line, → `/onboarding-portal`), plus "Track your update requests" when `pendingReqs.length > 0` (→ `/my-profile/update-requests`). CTAs navigate (no local state flip); empty state renders "No pending tasks / You're all caught up." in the existing `.td.done` style.
- **Journey**: only real events — Joined (`dateOfJoining`), Onboarding completed (`onboardingCompletedAt`), plus a current-status marker for `employeeStatus === 'probation'` ("On probation", no date) / `'confirmed'` ("Confirmed", no date). DOJ+6-month confirmation, next-review-cycle and anniversary fabrications removed.
- **Assets**: demo fallback removed; widget renders `me.assets` rows only, else the empty state "No assets assigned yet — anything IT issues to you will appear here." (kept visible per spec choice; `/api/my-profile` exposes no assets payload today and `/api/employees?own=1` selects no assets relation).
- **Celebrations**: hardcoded colleague list + wish buttons removed; empty state "No celebrations today." (no API invented).
- DOJ "since {doj}" from `me.dateOfJoining` kept (BUG_478 record source already correct on this page).

### BUG_475 — Tenant-admin Employee View completeness
`src/app/(dashboard)/employees/[id]/page.tsx`:
- **Contact & Address**: now renders BOTH rows — "Permanent Address" → `emp.address` and "Current Address" → `emp.currentAddress`, each '—' when empty. Permanent City/State/PIN (`emp.city/state/zipCode`) and Current City/State/PIN (`emp.currentCity/currentState/currentZipCode`) split the formerly merged `current || permanent` fallbacks. Edit modal untouched.
- **Family & Dependents**: builds the list from `emp.dependents` (Dependent table) first, else falls back to the onboarding family section JSON (`profileSections['family'].data.dependents`, wizard keys `name/gender/relation/occupation/dob`). Renders Name, Relationship (· gender · occupation) and DOB per dependent; empty result renders the "No dependents added" info block. The "Dependent 1 —" placeholder is gone.
- **Overseas**: Employee columns and section JSON already merged; added `!!emp.passportExpiry` to the `holds` condition so an HR-entered passport expiry alone also renders the detail fields. Empty state kept.
- **Documents tab**: Card sub-line now reads "… · Required X · Uploaded Y" using the same shared slot helper as the dashboard (imported from `@/lib/onboarding-validation`, not duplicated), driven by `emp.documents` + experience/bank section JSON flags. No Driving Licence anywhere.

### BUG_479 — Onboarding portal gating for `active` lifecycle
`src/app/(dashboard)/onboarding-portal/page.tsx`:
- `loadFormState()`: `lifecycleStatus === 'active'` no longer falls through to the wizard. Employees get a new `activated_redirect` view ("Profile activated — taking you to your dashboard") and an effect calls `router.replace('/dashboards/employee')` after ~900 ms (manual "Go to dashboard now" button too).
- Admin/HR bypass — same rule as `EssAccessGate` (`ADMIN_BYPASS_ROLES = super_admin, tenant_admin, ceo, admin, hr_admin`, role read via `useAuthStore.getState()` at decision time): admins keep the portal viewable instead of redirecting.

### BUG_481 (sections part) — field-level audit on section submit
`src/app/api/employees/onboarding-portal/sections/route.ts` + `src/lib/onboarding-validation.ts`:
- Previous submitted version's JSON is captured from `existing.data` BEFORE the upsert overwrites it.
- After the existing section-level `EMPLOYEE_PROFILE_SECTION_SUBMITTED` row (kept as-is), one `EMPLOYEE_PROFILE_FIELD_UPDATED` audit row is written per top-level field whose normalised value changed vs the previous submitted version: `section`, `fieldName` (raw key), humanized details, `oldValue` / `newValue` (primitives as-is, empty/missing → null, objects/arrays JSON-stringified), `targetEmployeeId`, `changedBy` = acting user (`userId`), `module: 'employees'` — the action name another agent can map in the audit-log `sourceOf` table.
- Capped at 40 field rows per submission (`collectSectionFieldChanges(..., 40)`); hitting the cap writes one extra summary row "40+ fields changed … field rows capped". Audit failure is non-fatal (warn + continue).
- First submission (no previous version) records every provided field with oldValue null.

### BUG_475 (write-back half) — Family → Dependent table sync
- `buildEmployeeWriteBack` gained a `'family'` case returning a special op `{ dependents: DependentWriteRow[] }` (name/relation required, `dob` → `dateOfBirth` Date, `gender` passthrough). Blank/junk rows are filtered; the op is OMITTED entirely when no filled rows remain, so a blank "no dependents" submission can never wipe HR-added rows (delete-then-recreate would otherwise destroy them).
- The sections route strips the op before `db.employee.update` (Prisma P2009 guard) and, for `sectionKey === 'family'` with a non-empty op, runs `db.dependent.deleteMany({ employeeId })` + `db.dependent.createMany(...)` — the same delete-existing-then-recreate pattern `replaceEmployeeDependents` uses, executed inside the existing (non-fatal) write-back try-block. Dependent model verified: `{ employeeId, name, relation, dateOfBirth: DateTime?, gender: String? }`.
- Note: the *verified-side* trigger ("OR the section is being verified") lives in the HR verification route, which is outside my file scope; the employee-submit path in my scope is fully wired, and future verification flows calling `buildEmployeeWriteBack('family', …)` get the same op for free.

## Document-slot mapping used

Shared export `summarizeRequiredDocumentSlots(docs, { experienced, salaryAccountNotCreated })` in `onboarding-validation.ts` (slots from the existing `DOCUMENT_SLOT_SPECS`: pan_card, aadhaar_front, aadhaar_back, cancelled_cheque [needsSalaryAccount], degree_certificate, photo [id_proof], offer_letter [contract], relieving_letter + payslips [experiencedOnly] — NO driving_licence). Tolerant doc-type aliases (case-insensitive, archived/requested rows ignored, no fileUrl requirement because `/api/my-profile` returns summaries without fileUrl):

| Slot key | Accepted document `type` aliases |
|---|---|
| pan_card | pan_card, pancard, pan |
| aadhaar_front | aadhaar_front, aadhaar |
| aadhaar_back | aadhaar_back, aadhaar (single combined 'aadhaar' upload satisfies both sides) |
| cancelled_cheque | bank_proof, cancelled_cheque, bank_details, passbook |
| degree_certificate | education, education_certificate, degree_certificate, degree, qualification |
| photo | id_proof, photo, passport_photo, photograph |
| offer_letter | contract, offer_letter, offer |
| relieving_letter | relieving_letter, relieving, experience |
| payslips | payslips, payslip, salary_slip |

## Verification

- `bunx tsc --noEmit` full project: OOMs (pre-existing, heap limit) — used scoped `NODE_OPTIONS=--max-old-space-size=6144 bunx tsc --noEmit -p tsconfig.task2c.json` over the 5 owned files + transitive imports.
  - Owned files: **0 errors**. (Two latent pre-existing `unknown → string|null|undefined` errors at the wizard's overseas/bank `YesNo value={data.*}` were fixed with narrow casts while there, so the portal page is now tsc-clean too.)
  - Pre-existing errors in OTHER (transitively checked) files, unchanged by me: `src/components/emp-ui.tsx` TS1117 duplicate object keys, `src/lib/employee-lifecycle.ts` + `src/lib/employee-profile-columns.ts` TS2305 ('@prisma/client' PrismaClient), `src/lib/schema-sync.ts` TS2322/TS2339.
- `bunx eslint` per owned file:
  - dashboards/employee/page.tsx: **0 problems** (baseline 16 errors).
  - onboarding-portal/page.tsx: 29 problems — identical to baseline (28 errors + 1 warning, all pre-existing `no-explicit-any` / set-state-in-effect / img-element in untouched code); none of my added lines flagged, zero added.
  - sections/route.ts, onboarding-validation.ts, employees/[id]/page.tsx: **0 problems**.
- Behaviour spot-checked by executing the pure helpers with bun (family op filtering + Date mapping, empty-submission no-op, alias doc counting incl. archived-exclusion and experienced/salary variants, field-diff normalisation + humanized labels).

## Intentionally left unchanged
- `prisma/schema.prisma`, `src/app/api/my-profile/route.ts` (another agent owns it; consumed defensively via optional chaining), `src/app/(dashboard)/onboarding-portal/gate.tsx`, `src/app/api/employees/audit-log/route.ts` (`sourceOf` mapping — other agent), the HR verification route, the edit modal / EDITABLE_KEYS, Employment History / Education History / Verification & Remarks tabs, and the pre-existing `any`-heavy legacy blocks in the onboarding portal page outside my surgical edits.
- Celebrations remain an honest empty state until a social/celebrations API exists; Assets widget stays with an empty state until the module feeds `me.assets`.
