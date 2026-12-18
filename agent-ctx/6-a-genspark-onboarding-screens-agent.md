# Task 6-a — Genspark Onboarding screens A (01–04)

## Scope
Created ONE file: `src/components/genspark-onboarding/screens-a.tsx` (client components,
TS strict, ported 1:1 from the approved prototype `/tmp/obproto/ob-screens-a.jsx`).

## Exported components
- `GODashboardScreen` — screen 01: PH + UI-only company/period Sel filters + "+ Start onboarding"
  (router.push /genspark-onboarding/start), 5 KPI cards, 1.55fr/1fr grid (risk-sorted employee
  table with row-click profile drawer; workstream hbars; status split bar + legend), bottom c3
  (overdue tasks / due this week / joining pipeline + turnaround stats). Data:
  GET /api/genspark-onboarding/dashboard.
- `GOStartScreen` — screen 02: candidates table (selectable, started indicator) + onboarding
  process form (Employment + Onboarding plan sections, plan preview chips, 3 checkboxes),
  "Import from ATS" toast, "Save draft" toast, POST /api/genspark-onboarding/start →
  `Onboarding started for {name} — {tasksCreated} tasks created` + reload; button disabled
  once candidate.started. Form field defaults reset per candidate via a keyed `StartForm`
  sub-component (no setState-in-effect; required by the react-hooks lint rules).
- `GOEmployeesScreen` — screen 03: search/dept/status filters, 13-column table with 7 centered
  StageCells + ProgCell + Badge, stage legend, CSV export via Blob, row-click opens drawer.
- `GOTrackerScreen` — screen 04: Board/List Seg, category chips + owner Sel, 5-column board
  (gray #eceef1 containers, task cards with red due when Overdue), list table, New task Modal
  (all prototype fields) → POST /api/genspark-onboarding/tasks → toast + reload.

## Internal (non-exported)
- `ProfileDrawer` — shared by screens 01 + 03; fetches
  /api/genspark-onboarding/employees/{goId}; Overview / Activities (count) / Details tabs;
  Activities checkboxes PATCH /api/genspark-onboarding/tasks/{goTaskId}
  {status: 'Completed' | 'Not started'} via fetch + getAuthHeaders (goPost is POST-only),
  then reload drawer data. Foot: Send reminder / Add task toasts.
- Helpers: `hueOf`/`avEmp` (deterministic avatar hues from names), `probationEnd`
  (join + 6 months), `GoLoading`, `GoErrorCard` (.empty error card).
- Static UI label arrays only: WS/STAGE_COLS/STAGE_LEGEND, SPLIT_COLORS, Seg/Chips/Sel options.

## Verification
- `bunx tsc --noEmit` (strict, project compiler options) → 0 errors.
- `bunx eslint src/components/genspark-onboarding/screens-a.tsx` → 0 problems.
- Read back the full file after writing — no syntax issues. dev.log clean.

## Notes for downstream agents (task 6-b pages)
Pages should import these from `@/components/genspark-onboarding/screens-a` and wrap per-tab
in GoScope is already handled inside each component. Expected routes:
`/genspark-onboarding` (dashboard), `/start`, `/employees`, `/tracker`.

## Deliberate minimal deviations from the prototype
1. KPI footers drop the hardcoded "▲ 3" / "▲ 2" deltas (no such data in the API contract).
2. New task modal starts empty (prototype pre-filled demo title/description/due date — would
   be hardcoded mock data); placeholder text kept instead.
3. Activities tab with zero tasks shows an empty state instead of the prototype's unrelated
   mock-task fallback.
4. Avatars derive a deterministic hue from the name (prototype had hardcoded per-person hues).
5. Company labels: Northwind → Tech Globe ("Tech Globe India/UK/EU", "Tech Globe (all)").
6. Drawer "HR coordinator" stays the literal "Olivia Grant" (profile API does not return it;
   task spec explicitly specifies that value).
