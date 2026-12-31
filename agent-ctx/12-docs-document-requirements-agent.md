# Document Requirements must drive every employee upload surface — agent record

Worktree: `.wt/docs` (branch `fix/docs-issues`). Issue (QA): "When I add a document type in Employee Settings
(Document Requirements), that type must show to the employee when he is uploading documents."

## Findings before the fix
- The configuration pipeline was already complete on the server: Settings → `document_requirements` section
  (`src/lib/document-requirements.ts`), the onboarding portal Documents step (`GET /api/employees/onboarding-portal/documents`
  → `slots`), the sections / submit validators (`missingDocumentSlots` with `configured`), the upload API type whitelist
  (`activeDocumentTypeKeys`) and the "X of Y required" summaries of `/api/my-profile` and `/api/employees/[id]`.
- Verified: `GET /api/employees/onboarding-portal/documents` has NO activation check (it resolves the employee by
  `userId` only), so it does return `slots` for activated employees. My Profile therefore already received the raw list
  as `documentRequirements` from `/api/my-profile` — no new endpoint was needed.
- What was broken (UI): **My Profile → Documents** and **HR employee view → Documents** rendered only
  `requiredDocumentSlots(...)` (mandatory slots only) and had **no upload control at all**; their local slot matchers
  (`slotHasUpload` / `slotDocs`) ignored the shared alias rules. A custom type HR added was never offered to the
  employee outside the wizard, optional slots were invisible, HR could verify only "other" documents.
- Portal audit: `configuredFromApiSlots` returned `null` for an EMPTY slot array (→ client fell back to the built-in
  list while the server honoured "HR deactivated everything"); `DocumentsFields` had the same `slots.length ? slots : DOCUMENT_SLOTS`
  fallback; the slot list was only refreshed after an upload (a slot HR added later appeared only on a browser reload);
  `slotIsUploaded` accepted only the identity slot's default type (`passport`) although the selector stores aadhaar / pan_card.

## Fix
- `src/lib/onboarding-validation.ts`: `documentFillsSlot(row, slot)` (shared matcher: category + type/alias or any identity
  choice, requested/archived rows never count), `slotIsUploaded` now built on it, `documentSlotTag(slot, opts)`
  (red `*` + "Required" / "Optional" / "Experienced hires" / "Later — no salary account yet").
- `src/lib/document-requirements.ts`: `slotTypeOptions(configured)` — the "Add document" selector = exactly the active
  configured slots (custom rows included), identity slot expanded into Aadhaar / PAN / Passport, Voter ID as its own option.
- `src/components/employees/EmployeeDocumentsPanel.tsx` (new, client): the configured slot list with `*` / Optional chips,
  per-slot Upload / Replace / Remove / View (signed-link endpoint), identity selector, "Add document" bar, HR
  Verify / Ask re-upload / Request upload, requested-by-HR + other-documents lists, version history line.
- My Profile → Documents (`src/app/(dashboard)/my-profile/page.tsx`) and HR view → Documents
  (`src/app/(dashboard)/employees/[id]/page.tsx`, new `HrDocumentsTab`) now render that panel; their local static
  matchers were removed. Counts come from `documentProgress` (= `missingDocumentSlots(configured)`).
- `/api/my-profile` and `/api/employees/[id]`: `documentsSummary` now computed with `missingDocumentSlots(configured)`
  (same rule as the wizard / panel), so header badge, Overview profile strength and the Documents tab agree.
- `/api/employees/[id]/documents` POST `action: 'request'` keeps a configured custom slot type (was forced to `other`).
- Portal (`src/app/(dashboard)/onboarding-portal/page.tsx`): empty configured list honoured (no built-in fallback);
  slot list + missing check silently reloaded whenever the joiner (re)enters the Documents step.

## Verification
- `bunx eslint` on every changed file: 0 errors (portal page: 27 pre-existing `no-explicit-any` errors, identical to the
  HEAD baseline; 4 pre-existing warnings in the two profile pages).
- Targeted `tsc` (tsconfig.agentcheck.json, deleted afterwards): no new errors on changed lines (only pre-existing
  PrismaClient / implicit-any errors elsewhere in the two API routes and the probation line of my-profile).
- Bun unit check (temporary script, 31 assertions, all passed): custom slot → effective slot with label, deactivated slot
  absent, tags, `slotTypeOptions` (custom type offered, deactivated slot not offered, identity choices, empty list → empty),
  `documentFillsSlot` / `missingDocumentSlots` with `configured` (custom upload satisfies its slot; requested / wrong
  category / file-less rows do not; alias + identity-choice satisfaction), upload whitelist.
- Not run: dev server / browser (forbidden in this worktree). UI must be checked by QA.

## QA checklist
1. Settings → Employee Settings → Document Requirements → Add Document "Driving Licence", Mandatory on, Save.
2. Onboarding portal → Documents step (joiner): "Driving Licence *" appears (reload or re-enter the step); upload →
   the slot shows the file (v1), the mandatory warning no longer lists it, Save & Continue passes.
3. My Profile → Documents (activated employee): "Driving Licence" with red * and "Required" chip; upload → "x of y"
   count increments, Overview profile-strength documents count follows; "Add document" selector lists "Driving Licence".
4. Same with Mandatory off → "Optional" chip, not counted as missing, still uploadable.
5. HR → Employees → [employee] → Documents: same list; HR uploads "Driving Licence" via the selector on behalf of the
   employee; Verify / Ask re-upload / Request upload work; the count in the card header matches My Profile.
6. Deactivate a built-in slot in Settings → it disappears from the portal, My Profile and the HR view on the next load.
