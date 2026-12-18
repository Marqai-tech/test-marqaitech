# Task 6-c — Genspark Onboarding screens C (Reports + My)

Agent: 6-c implementation agent
File created (only this one file, no other files touched):

`src/components/genspark-onboarding/screens-c.tsx` (client components, TS strict)

## What was built

1. **`GOReportsScreen`** — Genspark screen 13 "Onboarding reports" (route
   `/genspark-onboarding/reports`, page file already existed and imports it).
   - Data: `useGoApi<GoReportsPayload>('/api/genspark-onboarding/reports')`.
   - 1:1 prototype layout (ob-reports.jsx): PH + grid `260px minmax(0,1fr)`.
   - LEFT sidebar card (padding 8): groups from payload → `.section-t` label +
     inline-styled nav buttons (go.css has no `.nav-item`, so buttons are styled
     inline with accent-soft selected look; global index `01…15` in mono faint).
   - RIGHT: header card (name/desc + Schedule toast + **real CSV export** built
     from cols+rows via Blob download `${name}.csv` + toast), 4 UI-only Sel
     filters (Northwind → Tech Globe), `g c3` Kpi cards, "Completions per month"
     `.cols` chart (height = count*11), hbars Card (TAT vs dept), "Data" table
     Card (np, sub `{n} rows`, empty-state row when 0 rows).
   - Client-side selected report state, default = first report key.
   - Generic table cells reproduce prototype rendering via data-driven
     heuristics: ISO dates → `fmtS`, stage codes → `StageCell`, `Employee`
     header → `Emp`, `Status`/`SLA` → `Badge`, `Category` → `.tag`, `NN%` →
     `ProgCell`, numeric strings/ratios → mono (Variance/Days overdue colored),
     `* ID` headers → mono muted.

2. **`GOMyScreen`** — Genspark screen 14 "My onboarding" (route
   `/genspark-onboarding/my`; EmployeeView prototype in ob-screens-c.jsx).
   - Data: `useGoApi<GoMyResponse>('/api/genspark-onboarding/my')` — handles
     `{ notOnboarding: true }` with `.empty` card.
   - Dark hero card (var(--side)): Avatar 60, "Day N at Tech Globe",
     `Welcome, {first}. You're {progress}%…`, sub with pendingCount / overdue /
     next session, 200px progress block (#2a2f37 track, oklch(0.72 0.13 258) fill).
   - Grid 1.5fr/1fr: pending tasks (checkbox → POST `/api/genspark-onboarding/my`
     `{goTaskId, completed}` → toast 'Nice — task completed' + reload; uncheck →
     POST only; local done-set drives line-through/opacity + "N remaining"),
     journey timeline (StageCell + 2px connector + Badge), people (Emp + Message
     toast), coming up (mono date w82 via fmtS + title + time), setup (StageCell).
   - Loading skeleton uses `.stripe-ph`; error state with Retry (renders only
     when no data yet, so background reloads don't flash).

## Verification

- `bunx eslint src/components/genspark-onboarding/screens-c.tsx` → clean.
- `bunx tsc --noEmit` → no errors in this file.
- `GET /genspark-onboarding/reports` and `/genspark-onboarding/my` → 200,
  compiled with no errors (dev.log).

## Notes / deviations

- Sidebar nav styled inline (go.css has no `.nav-item` rule) — per task fallback spec.
- TAT hbar bar width is scaled to the max of value/target in the payload
  (prototype used a fixed /35 scale); dept hbars use value%.
- Hero sub shows "N overdue" when `employee.overdue > 0` (uses API field)
  instead of literal "nothing overdue".
- CSV export writes raw col/row values (unformatted), per task spec.
