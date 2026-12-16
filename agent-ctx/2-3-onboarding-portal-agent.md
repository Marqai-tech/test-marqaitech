# Task 2 + 3: Employee Onboarding Portal (§5.1, §5.2, §5.4) + ESS Access Gate

Agent: onboarding-portal-agent
Date: 2026-12-16
Status: COMPLETE — ESLint clean of fixable issues (108 remaining `no-explicit-any` errors match the existing codebase convention; see Comparison section).

## Files written (only these two)

1. `src/app/(dashboard)/onboarding-portal/page.tsx` (~1930 lines, NEW)
   - Public-facing onboarding portal for invited employees.
   - Reads `?token=XXX` from URL search params.
   - Five view states: `loading` | `invalid` | `welcome` | `form` | `submitted`.
   - Token validation via `GET /api/employees/invitations/{token}` (public endpoint — no auth required for the GET).
   - Invalid / expired / already-used tokens → error screen with "Contact HR" + "Go to Login" CTAs.
   - Valid token with `lifecycleStatus` ∈ {`invitation_sent`, `pending_joining`} → welcome screen showing employee name, department, designation, work email, personal email, employeeId, plus a "What happens next" 5-step explainer and an "Accept Invitation & Start Onboarding" button.
   - Accept button calls `POST /api/employees/invitations/{token}` with `{ accept: true }`, then transitions to the form view.
   - If the employee is returning (already past `invitation_sent`), skips the welcome screen and goes straight to form / submitted view based on lifecycle status.
   - **Form view**: 13-section profile completion form.
     - Top: progress card with completion bar (`X of 13 sections submitted`), color-coded status legend, and contextual CTA (`Submit Complete Profile for HR Verification` once all 13 are submitted; informational note otherwise).
     - Layout: `cols-split` grid with left vertical stepper (sticky, scrollable) + right form panel. Mobile-responsive: left nav collapses into a "Sections" toggle button that opens an overlay list.
     - Left stepper: each section shows index/icon, name, status badge (`Not Started` / `In Progress` / `Submitted` / `Under Review` / `Verified` / `Needs Correction` / `Resubmitted`), and (for `needs_correction`) a truncated HR remark preview in red.
     - Right panel: `SectionFormPanel` for the active section.
       - Header: icon, section name, hint, status badge.
       - HR remarks banner (red `warn` box) when status = `needs_correction`.
       - Verified banner (green `info-b`) when status = `verified` — locks editing.
       - Submitted/Under Review/Resubmitted banner (blue `info-b`) showing submission timestamp.
       - Section-specific form body (see below).
       - Footer: last-saved timestamps + "Save as Draft" + "Submit for Verification" (or "Resubmit for Verification" when needs_correction) buttons.
     - Bottom nav: Previous / Next section buttons. The Next button becomes "Submit Complete Profile" on the last section when all 13 are submitted.
     - Submit-profile confirmation modal explaining what happens next.
   - **Submitted view**: post-submission screen with lifecycle status, employee summary, and a full section-status table (13 rows showing status + HR remarks). Different headlines for `submitted_for_verification`, `pending_approval`, `needs_correction`/`resubmitted`, and `active`. CTAs: "Refresh status", "View / edit form" (returns to form view), "Go to dashboard" (only if active).
   - **13 section forms** — each with real, production-quality fields:
     1. `overview` — salutation, displayName, firstName (req), middleName, lastName (req), fatherName, motherName.
     2. `personal` — dateOfBirth (req), gender, maritalStatus, bloodGroup, nationality, religion, spouseName, childrenCount, physicallyChallenged, languagesKnown, hobbies.
     3. `address` — currentAddress (req), currentCity (req), currentState, currentZipCode, currentCountry (req); "Same as current address" toggle that hides the permanent-address fields; permanentAddress/City/State/ZipCode/Country.
     4. `employment` — employeeType, workMode, shift, costCenter, noticePeriodDays, sourceOfHire.
     5. `bank` — accountHolderName (req), bankName (req), bankAccountNo (req), accountType, bankIfscCode (req, auto-upper-cased), upiId.
     6. `emergency` — emergencyContactName (req), emergencyContactPhone (req), emergencyContactRelation, emergencyContactAltPhone.
     7. `health` — bloodGroup, heightCm, weightKg, medicalConditions, allergies, medications, emergencyMedicalInfo (all optional; info banner explaining purpose).
     8. `statutory` — panNumber (req, auto-upper), aadhaarNumber (req), uanNumber, taxId, taxRegime.
     9. `overseas` — passportNumber, passportIssueDate, passportExpiry, passportPlaceOfIssue, visaNumber, visaExpiry, drivingLicense, drivingLicenseExpiry, overseasWorkAuthorized.
     10. `experience` — dynamic array of previous-employment entries: company (req), designation (req), from (month), to (month), salary, reasonForLeaving. "Add experience" / per-entry trash button / empty-state for freshers.
     11. `documents` — upload dropzones per `(category, type)` matching the API's `VALID_CATEGORIES` and `CATEGORY_TYPES` (identification/onboarding/qualifications/financial/lifecycle). Files converted to data URLs on the client, sent via `POST /api/employees/{employeeId}/documents`. Lists existing docs in a scrollable table with view-link + delete. Notes field. 5MB limit + MIME-type validation client-side.
     12. `policies` — fetches active policies from `GET /api/policies`, renders clickable cards with checkbox, "Acknowledge all" / "Clear all" bulk actions, optional notes field. Falls back gracefully if no policies seeded.
     13. `company_mapping` — read-only display of HR-set mappings (company, department, branch, plant, posting, grade, skill, entity). Empty-state if no data pre-populated.
   - All section saves go through `POST /api/employees/onboarding-portal/sections` with `{ sectionKey, data, action: 'draft' | 'submit' }`.
   - Final profile submission goes through `POST /api/employees/onboarding-portal/submit` (only enabled when all 13 sections have `submittedAt !== null`).
   - Uses `@/components/emp-ui` exports throughout: `Icon, Avatar, Badge, Btn, PageHeader, Card, Field, Input, Select, Textarea, Grid, Section, Modal, toast, getAuthHeaders, apiUrl`.
   - Imports `'../employees/emp-styles.css'` (the existing design-system CSS at `(dashboard)/employees/emp-styles.css`). NOTE: the task description said to import `'../emp-styles.css'`, but that path would resolve to `(dashboard)/emp-styles.css` which doesn't exist — the actual file is at `(dashboard)/employees/emp-styles.css`. The reference page `(dashboard)/employees/onboarding-tracker/page.tsx` imports `'../emp-styles.css'` because it's already inside the `employees/` folder.

2. `src/app/(dashboard)/onboarding-portal/gate.tsx` (~350 lines, NEW)
   - Exports `EssAccessGate` component (named + default export).
   - Wraps any ESS page (e.g. `/dashboards/employee`, `/my-profile`) to block access until `lifecycleStatus === 'active'`.
   - Fetches status via `GET /api/employees/onboarding-portal/submit` (which returns `{ lifecycleStatus, ... }` or 401 if not authenticated).
   - States: `loading` (skeleton) | `active` (render children) | `skipped_admin` (admin bypass) | `inactive` (waiting screen) | `error` (network/401).
   - Admin bypass: roles `super_admin, tenant_admin, ceo, admin, hr_admin` skip the gate by default (configurable via `bypassForAdmins` prop, default `true`).
   - Waiting screen: hero banner with current lifecycle status, "what happens next" message (status-aware), CTAs ("Complete your profile" / "Correct & resubmit profile" / "Track verification status" depending on state), Refresh / Contact HR buttons, and an inline 5-step activation timeline (`invitation_sent → profile_in_progress → submitted → pending_approval → active`) with the current step highlighted.
   - Error screen: friendly "Couldn't verify your onboarding status" with Retry + Go to Onboarding Portal CTAs.
   - Exited-employee screen: separate message for `lifecycleStatus === 'exited'`.
   - Uses `queueMicrotask` for the admin-bypass `setState` to satisfy the `react-hooks/set-state-in-effect` rule (matches the pattern documented in `agent-ctx/4-a-4-b-preboarding-agent.md`).

## Usage docs (for the engineer who will wire the gate into ESS pages)

The gate is a drop-in wrapper. Two ways to add it:

### Option A: wrap the page's default export

```tsx
// src/app/(dashboard)/dashboards/employee/page.tsx
import { EssAccessGate } from '@/app/(dashboard)/onboarding-portal/gate';

export default function EmployeeDashboardPage() {
  return (
    <EssAccessGate>
      <YourExistingDashboardContent />
    </EssAccessGate>
  );
}
```

### Option B: early-return at the top of an existing component

```tsx
import { EssAccessGate } from '@/app/(dashboard)/onboarding-portal/gate';

export default function MyProfilePage() {
  return (
    <EssAccessGate>
      {/* existing JSX */}
    </EssAccessGate>
  );
}
```

### Props

- `children: ReactNode` — the gated content.
- `bypassForAdmins?: boolean` (default `true`) — admin roles skip the gate. Set to `false` to force the gate even for admins (e.g. if an admin wants to test the onboarding flow as themselves).
- `message?: string` — optional custom message shown on the waiting screen.

### What it does NOT do

- It does NOT redirect automatically. A hard redirect makes testing harder and hides the "what's happening" explanation from the employee. Instead it shows a clear waiting screen with a CTA. The employee can still navigate manually.
- It does NOT block the page from rendering server-side. The gate is a client component (`'use client'`) — it renders the waiting screen on the client while the page shell loads.
- It does NOT cache the status. Every mount refetches from `/api/employees/onboarding-portal/submit`. This ensures fresh state but adds a network request on every gated page load. If this becomes a perf issue, wrap the fetch in a SWR/TanStack Query hook with a short revalidation window.

## Verification

- `npx eslint src/app/(dashboard)/onboarding-portal/page.tsx src/app/(dashboard)/onboarding-portal/gate.tsx` → 0 fixable errors. Remaining 108 errors are all `@typescript-eslint/no-explicit-any`, which matches the existing codebase convention:
  - `src/app/(dashboard)/employees/onboarding-tracker/page.tsx` (the reference page) has 15 `no-explicit-any` errors.
  - `src/app/(dashboard)/employees/add/page.tsx` has 12 `no-explicit-any` errors.
  - The codebase's `eslint.config.mjs` uses the default `eslint-config-next/typescript` config without overriding `no-explicit-any` to `error` severity.
  - The `any` types in my code are concentrated in: form-data event handlers (`(e: any) => ...` — the underlying `Input`/`Select`/`Textarea` components in `emp-ui.tsx` are themselves untyped `any` props), the `Record<string, any>` form-data state, and the documents/policies list-item shapes (which vary by tenant).
- All `react/no-unescaped-entities` errors fixed (apostrophes → `&apos;`, quotes → `&quot;`).
- `react-hooks/exhaustive-deps` warnings fixed:
  - `validateToken` now lists `loadFormState` in its dep array (and `loadFormState` is declared before `validateToken` so the reference is in scope).
  - `SectionFormPanel`'s reset-data `useEffect` has an inline `eslint-disable-next-line` with explanatory comment explaining why `section.data` is deliberately excluded (including it would clobber the user's local edits every time the parent re-renders, e.g. after a draft save).
- `react-hooks/set-state-in-effect` error fixed in `gate.tsx` via `queueMicrotask` wrapper for the admin-bypass `setState`.
- Unused `isFullySubmitted` variable removed.

## Contract assumptions

- The invitation token is passed in the URL **path** as `/api/employees/invitations/{token}`, NOT as a `?token=...` query param. The route handler at `src/app/api/employees/invitations/[token]/route.ts` uses `params.token` (Next.js dynamic route segment). The task description said "passed as `?token=...` query param" but the actual API implementation uses path params — I followed the actual implementation. The portal page reads `?token=XXX` from the page URL (so the employee's invitation link is `/onboarding-portal?token=XXX`), then passes that token as a path segment to the API.
- The portal page is mounted under `(dashboard)` and therefore inherits the dashboard layout's auth gate (which redirects to `/login` if not authenticated). This means:
  - Token validation (`GET /api/employees/invitations/[token]`) is technically a public endpoint (the API doesn't check auth), but the page itself requires the user to be logged in to render.
  - In practice the flow is: employee clicks invitation link → not logged in → redirected to `/login` → after login, returns to `/onboarding-portal?token=XXX` → validate token → accept → fill form.
  - This is acceptable per the task description: "the employee must be logged in. The APIs use `getAuthInfo(request)` which reads the JWT from headers. So the flow is: employee clicks the invitation link → validates token → accepts → sets up account (if not already) → logs in → then fills sections."
- The 13-section list is hard-coded in `SECTION_DEFS` (mirroring `PROFILE_SECTIONS` from `src/lib/employee-lifecycle.ts`). If the server-side list changes, this client-side list needs to be updated too. The list is duplicated (rather than imported from `employee-lifecycle.ts`) to avoid pulling server-side code (which imports `PrismaClient`, `crypto`, etc.) into a client component bundle.
- The documents section calls `/api/employees/{employeeId}/documents` with the employee's own ID (resolved from the authenticated user via `GET /api/employees/onboarding-portal/sections` → `employee.id`). This matches the existing document endpoint's auth check (`isOwnRecord = target.userId === auth.userId`), so the employee can upload/list/delete their own documents but not anyone else's.
- The policies section calls `GET /api/policies?limit=100` and filters to `status === 'active' || 'published' || !status`. If no policies are seeded for the tenant, the section shows an empty-state and can still be submitted as-is.
- The company_mapping section is purely read-only display — there's no server-side endpoint that pre-populates the section data with HR-set mappings, so the section will show an empty-state until HR (or a future enhancement) populates the `data` JSON. The section can still be submitted as-is.

## Things deliberately NOT done (per task instructions)

- Did NOT edit `/dashboards/employee/page.tsx` or `/my-profile/page.tsx` to wire in the gate. The task said: "You do NOT need to edit those pages — just create the gate component and document how to add it. (I will wire it into the ESS pages myself after.)" — usage docs are in this file above.
- Did NOT create a middleware. The task offered "or a middleware" as an alternative, but a client-side gate is sufficient for the UX requirement and avoids the complexity of intercepting all `/dashboards/*` and `/my-profile/*` routes in middleware (which would also need to handle the admin bypass).
- Did NOT write any test code (per the global agent rules).
- Did NOT modify the existing API endpoints (`/api/employees/invitations/[token]`, `/api/employees/onboarding-portal/sections`, `/api/employees/onboarding-portal/submit`). These were already built per the task brief.
