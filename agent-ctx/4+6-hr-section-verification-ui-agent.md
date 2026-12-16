# Task 4+6 — HR Section Verification + Activation Approval UI (§6, §7, §9)

## Summary
Reworked `/employees/onboarding-tracker` page to use the persistent section
verification system. The previous implementation used local React state for
section verification; the new implementation calls the real
`/api/employees/section-verification` and `/api/employees/activation/[id]`
endpoints so every verify / needs-correction / approval action is persisted to
the database and audited.

## Files Modified
- `src/app/(dashboard)/employees/onboarding-tracker/page.tsx` — full rewrite
  (replaced the 228-line legacy version with a 1703-line production-ready
  implementation that wires up all four APIs).

## APIs Used (no API changes — only the page)
- `GET /api/employees/onboarding-tracker` — list of joiners (kept as the source
  of the employee list, per task instructions).
- `GET /api/employees/section-verification?employeeId=XXX` — fetches the 13
  profile sections + their status + the full action history for the sidebar.
- `PATCH /api/employees/section-verification` — applies `verify`,
  `needs_correction`, `verify_all`, `return_all` actions. Remarks are validated
  in the UI before submission (the API also enforces §7.3).
- `GET /api/employees/activation/{id}` — fetches the activation approval chain
  + lifecycle history.
- `PATCH /api/employees/activation/{id}` — `approve`, `reject`, `send_back` a
  pending approval tier.
- `GET /api/employees/{id}/document-versions` — fetches documents + their full
  version history for the "View Document Versions" modal.
- `POST /api/employees/invitations` — resend the onboarding invitation
  (only shown when lifecycleStatus is `pending_joining` or `invitation_sent`).

## Key Features Implemented
1. **List view** — joiners table with:
   - 6-card stats row (Pending Joining, In Progress, Awaiting HR Verification,
     Needs Correction, Pending Approval, Activated).
   - High-level bucket tabs (All / Awaiting Verification / Needs Correction /
     In Approval / Activated) using the `Tabs` component.
   - Detailed lifecycle filter using the `Select` component (All + 9 lifecycle
     statuses).
   - Free-text search input (by name or employee ID).
2. **LEFT column — 13 profile sections as cards**, each showing:
   - Section name + colored status icon + status badge (Not Started / In
     Progress / Submitted / Under Review / Verified / Needs Correction /
     Resubmitted).
   - Submission/verification/resubmission timestamps + version number.
   - Expandable "View Details" panel that recursively renders the section's
     JSON `data` payload (handles nested objects + arrays).
   - HR remarks shown in a red warning box when status is `needs_correction`.
   - Verifier name + timestamp shown in a green info box when verified.
   - Action buttons: "Verify" (green) and "Needs Correction" (red, opens a
     remarks modal — remarks MANDATORY with client-side validation).
3. **Top-of-card action buttons**:
   - **Verify All Sections** — calls PATCH with `action=verify_all`.
   - **Return Entire Profile** — opens a remarks modal (MANDATORY), calls
     PATCH with `action=return_all`.
   - **Document Versions** — opens a modal showing all documents + their
     version history (version #, filename, uploader, date, status, remarks,
     View link).
4. **RIGHT sidebar**:
   - Employee summary card with avatar, name, ID, lifecycle badge, dept,
     designation, manager, email, joining date, and "Open Employee View" /
     "Resend Invitation" buttons (the latter only shown for
     `pending_joining` / `invitation_sent`).
   - Activation banner — green "Employee Activated" when `allApproved`, red
     "Activation rejected" when `anyRejected`.
   - Activation approval chain card — each tier shows approver type, name,
     status badge, comments, acted timestamp, SLA. When
     `currentTierPending > 0` and not all approved / rejected, shows
     "Send Back", "Reject", "Approve" buttons (each opens a comments modal).
   - Lifecycle timeline — uses the `Timeline` component to render
     `lifecycleHistory` events (most recent first, marked as current).
5. **Mandatory remarks validation** (UI + API):
   - "Needs Correction" modal blocks submit when remarks are empty, showing
     a clear red error message citing §7.3.
   - "Return Entire Profile" modal does the same.
6. **Responsive design**:
   - 2-column grid (`minmax(0,1fr) 340px`) on desktop, stacks to 1 column
     below 1024px viewport width.
   - Stats grid collapses to 2 columns on mobile.
   - Section card headers and footers stack vertically on mobile.
7. **Page-specific CSS** — added a scoped `<style>` block with `.ot-*` classes
   for the section card layout, status icon colors per section status, and
   approval tier color-coding. Does not pollute the global emp-styles.css.

## Type Safety
- Defined TypeScript interfaces for all API responses: `Joiner`, `SectionRow`,
  `ApprovalRow`, `LifecycleHistoryRow`, `EmployeeSummary`,
  `SectionVerificationResponse`, `ActivationResponse`, `DocumentRow`,
  `DocumentVersionRow`, `DocumentVersionsResponse`.
- All `any` types eliminated — replaced with proper types or `unknown` with
  type narrowing.
- React event handlers typed as `ChangeEvent<HTMLSelectElement>`,
  `ChangeEvent<HTMLTextAreaElement>`, `ChangeEvent<HTMLInputElement>`.
- Zero ESLint errors. Zero TypeScript errors when verified with the project's
  `tsconfig.json`.

## Imports
All required `emp-ui` imports are used:
`Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Select,
Textarea, Grid, Section, Tabs, Timeline, Modal, toast, getAuthHeaders, apiUrl`.

## Behavior Notes
- After every successful PATCH (section or activation), the detail data is
  cleared via `setDetail(null)` / `setActivation(null)`, which triggers a
  re-fetch via a `useEffect` watching those values. This ensures the UI always
  shows the latest DB state without requiring a full page reload.
- The legacy `stage` field from `/api/employees/onboarding-tracker` is mapped
  to a `LifecycleStatus` via `stageToLifecycle()` for the list filter, since
  the existing API doesn't return `lifecycleStatus` directly. The actual
  lifecycle status from the DB (returned by the section-verification +
  activation endpoints) is used as the source of truth in the detail sidebar.
- The `actorName` is best-effort fetched from `localStorage.tb_company_ctx_v3`
  and passed to the PATCH endpoints; the API falls back to the auth email when
  not provided.
- For `return_all`, the API requires a `sectionKey` anchor; the UI passes the
  first non-verified section (or the first section as a fallback). The API
  then fans the action out to all other sections.

## Verification
- `npx eslint src/app/(dashboard)/employees/onboarding-tracker/page.tsx` → 0
  errors, 0 warnings.
- `npx tsc --noEmit --project tsconfig.verify.json` (with the project's
  tsconfig) → 0 errors.
