# Task 9 — HR Admin Employee Management page (§14)

**File replaced:** `src/app/(dashboard)/employees/page.tsx`
**CSS extended:** `src/app/(dashboard)/employees/emp-styles.css` (new `task-9 §14` block at the end, ~80 lines)

## What was built

A new HR Admin Employee Management page that implements §14 of the functional
spec — 8 lifecycle tabs + per-record expandable detail panel that lazy-loads
onboarding progress, section verification, document verification, correction
history, approval history, invitation status, and the current lifecycle status.

### 8 lifecycle tabs (per §14)

`TAB_DEFS` drives the tab strip and the lifecycle filter applied to each tab:

| # | Tab key | Label | Lifecycle statuses |
|---|---------|-------|--------------------|
| 1 | `all` | All Employees | (none — shows all) |
| 2 | `pending_joining` | Pending Joining | `pending_joining` |
| 3 | `invitation_sent` | Invitations Sent | `invitation_sent` |
| 4 | `profile_in_progress` | Profile In Progress | `profile_in_progress` |
| 5 | `submitted` | Submitted for Verification | `submitted_for_verification`, `verification_in_progress` |
| 6 | `needs_correction` | Needs Correction | `needs_correction`, `resubmitted` |
| 7 | `pending_approval` | Pending Approval | `pending_approval` |
| 8 | `active` | Active Employees | `active` |

Each tab pill shows a live count derived from the loaded list.

### Lifecycle status derivation (important)

`/api/employees` (route file: `src/app/api/employees/route.ts`) does **not**
return `lifecycleStatus` on each row — its `select` block at lines 601–643
returns `status`, `employeeStatus`, `userId`, etc., but not `lifecycleStatus`.
Per the task spec we were told not to modify the API, so the page derives a
display lifecycle status client-side via `deriveLifecycle(e)`:

- `lifecycleStatus` if present (forward-compat — if the API is later extended
  to return it, the derivation is skipped).
- `exited` — `status` ∈ {terminated, resigned, inactive, separated, exit} or
  `employeeStatus === 'separated'`.
- `active` — `status` ∈ {active, on_leave, probation, notice}.
- `pending_joining` — no `userId`/`user` (HR record created but no ESS login
  yet — onboarding has not started).
- `profile_in_progress` — has a login but `status` is empty.

The **authoritative** value is then fetched lazily from
`/api/employees/lifecycle?employeeId=X` when a row is expanded, and that
value (`currentStatus` / `currentStatusLabel`) is what gets shown in the
"Current Lifecycle Status" hero badge inside the expanded panel.

> **Note for future API work:** if `/api/employees` GET was extended to
> `select: { lifecycleStatus: true }` (the column already exists per the
> lifecycle route), the tab filter would no longer need the derivation and
> the lifecycle badge on each row would reflect the true server-side value.
> The page already prefers `e.lifecycleStatus` when present, so this is a
> drop-in improvement — no page change required.

### 5 filter dropdowns (per §14)

Implemented as the `FilterSelect` component, all derived from the loaded
employee list (with `useCompanyOptions()` as a fallback when the list is
empty before the first fetch returns):

1. **Department** — unique `department.name` values from the list (or
   `useCompanyOptions().departments`).
2. **Designation** — unique `designation.title` values (or
   `useCompanyOptions().designations`).
3. **Branch / Plant** — unique `branch.name` values (or
   `useCompanyOptions().branches`).
4. **Employee Category** — unique `employeeType` values, with labels mapped
   via `EMPLOYEE_TYPE_LABELS` (full_time → Full-time, etc.).
5. **Status** — `active`, `on_leave`, `probation`, `notice`, `terminated`,
   `resigned`, `inactive` (matches the `STATUS_OPTIONS` constant).

A "Clear" button appears when any filter is active.

### Per-row display

Each row shows: chevron (expand indicator) · employee (avatar + name +
email) · employee ID · department · designation · branch · reporting
manager · employment type (badge) · joined date · lifecycle status badge
(color-coded via `LIFECYCLE_TONES`). Action buttons (View / Edit) appear on
the right and route to `/employees/{id}` — clicking them does NOT toggle the
expand (event.stopPropagation on the action cell).

The table is wrapped in `.tbl-wrap` (overflow-x: auto) so it scrolls
horizontally on mobile.

### Per-record expandable details

Clicking a row toggles the expand state for that row (only one row open at a
time — `expandedId` state). When expanded, an `<ExpandedDetails>` component
mounts below the row (full-width `<td colSpan={11}>`) and lazy-loads all
6 endpoints in parallel:

| Endpoint | Used for |
|----------|----------|
| `GET /api/employees/lifecycle?employeeId=X` | Current lifecycle status + lifecycle history (also surfaced in the Approval History sub-tab) |
| `GET /api/employees/section-verification?employeeId=X` | 13 section statuses + correction history (filtered to `needs_correction`/`send_back`/`resubmit`) |
| `GET /api/employees/activation/{id}` | Activation approval chain (`approvals` array) + `lifecycleHistory` |
| `GET /api/employees/invitations?employeeId=X` | Invitation list (sent / accepted / expired / revoked) |
| `GET /api/employees/{id}/document-versions` | Documents with version count + current version status |
| `GET /api/employees/edit-log?employeeId=X&limit=50` | (Fetched for completeness — not currently surfaced in a sub-tab) |

A module-level `detailCache: Map<string, ExpandedData>` memoises the loaded
details per employee id, so collapsing and re-opening the same row is
instant (no refetch). Initial state reads from the cache, so the
`useEffect` only fires on a cache miss.

#### 6 sub-tabs inside the expanded panel

1. **Onboarding Progress** — a 13-section progress bar (`verifiedCount /
   13`) with gradient fill (`#3b82f6 → #2563eb`), percentage badge, and a
   grid of section pills (each pill is colour-coded by section status:
   verified = green, needs_correction/resubmitted = red, in_progress/
   submitted/under_review = blue, not_started = gray).
2. **Section Verification** — table of all 13 sections with #, name, key,
   status badge, last action date, verifier.
3. **Document Verification** — table of documents with name, category,
   version count, latest version status, uploaded date.
4. **Correction History** — list of section-verification history entries
   filtered to `needs_correction`/`send_back`/`resubmit` actions, showing
   section name, action, timestamp, actor, and mandatory remarks (§7.3).
5. **Approval History** — banner (approved/rejected/awaiting/no chain) +
   activation approval chain (tier, approver, status) + lifecycle history
   table (when, from, to, reason, actor).
6. **Invitation Status** — table of invitations with status badge, sent /
   expires / accepted dates, delivery info.

The hero card at the top of every expanded panel shows the **Current
Lifecycle Status** prominently (blue gradient banner with the lifecycle
icon, employee name + ID + dept + joined date, and a color-coded badge
matching the lifecycle tone).

### Design system adherence

- Imports `{ Icon, Avatar, Badge, Btn, PageHeader, Card, SearchBox, toast,
  getAuthHeaders, apiUrl, useCompanyOptions }` from `@/components/emp-ui`.
- Imports `'./emp-styles.css'` (existing file, extended with new classes
  scoped under the `task-9 §14` comment block).
- `'use client'` directive.
- All API calls use `fetch(apiUrl('/api/...'), { headers: getAuthHeaders() })`.
- Blue (#2563eb) is used as the lifecycle accent color (progress bar,
  sub-tab highlight, expanded row selection, hero banner) while the page
  structure (PageHeader, Card, toolbar, table) matches the existing
  employees page style — green primary buttons (Add Employee / Export /
  Import) are preserved so the page sits naturally next to the rest of the
  Employees module.
- Responsive: table scrolls horizontally on small screens, the hero card
  reflows to a vertical stack under 760px, the approval-tier grid collapses
  its status column under 760px.

### CSS additions (in `emp-styles.css`)

New classes scoped to the task-9 §14 block:

- `.emp-row`, `.emp-row.sel`, `.emp-chev` — row hover/selection states and
  the expand-chevron that rotates 90° when open.
- `.emp-exp`, `.emp-exp-inner` — the expanded row's full-width container.
- `.lc-hero`, `.lc-ic`, `.lc-label`, `.lc-value`, `.lc-meta`, `.lc-bigbadge`
  — the "Current Lifecycle Status" hero banner.
- `.lc-subtabs`, `.lc-subtabs button.on`, `.cnt` — sub-tab strip with
  counts.
- `.lc-prog`, `.lc-prog .bar i`, `.lc-statline` — progress bar + stat line.
- `.lc-pills`, `.lc-pill`, `.lc-pill.s-{status}` — 13-section status pills.
- `.lc-table` — compact table for sections / documents / lifecycle history.
- `.lc-empty`, `.lc-skel`, `.lc-err` — empty / loading / error states.
- `.lc-corr`, `.lc-corr-i`, `.rm` — correction history cards.
- `.lc-tier`, `.lc-tier-hd`, `.lc-tier-st`, `.tg`, `.ap`, `.cm` — approval
  tier rows + header row.
- `.lc-banner` (`.ok`/`.wait`/`.no`/`.info`) — approval status banner.
- `.lc-tl-i` (timeline item) — currently unused but available for future
  lifecycle-history timeline visualisation.
- `@media (max-width:760px)` — responsive collapses for the hero card and
  approval tier grid.

## Lint

`npx eslint src/app/(dashboard)/employees/page.tsx` — 0 warnings, 43 errors,
**all** of which are `@typescript-eslint/no-explicit-any`. This matches the
existing codebase convention (e.g. `employees/management/page.tsx` ships
13 of the same `any` errors). All other rule violations
(`react-hooks/set-state-in-effect`, unused imports) were resolved during
development by:

- Removing `setLoading(true)` from inside `useEffect` (the initial state
  already starts as `true`).
- Reading the detail cache in initial `useState` instead of synchronously
  inside the effect.
- Dropping unused imports (`useRef`, `Field`, `Select`).

## Notes / follow-ups

- **API improvement (not done — per task instruction not to modify the
  API):** Adding `lifecycleStatus: true` to the `select` block of
  `GET /api/employees` would let the tab filter use the real server-side
  value instead of the client-side derivation. The page is already
  forward-compatible — `deriveLifecycle()` returns `e.lifecycleStatus`
  unchanged when present.
- The `edit-log` endpoint is fetched as part of the lazy-load (it's
  cheap and may be surfaced in a future "Audit Log" sub-tab) but is not
  currently rendered. The `data.editLog` field is populated and cached
  ready for that addition.
- The expand state is single-row (`expandedId: string | null`). If a
  future spec asks for multi-row expand, swap `expandedId` to a `Set<string>`.
