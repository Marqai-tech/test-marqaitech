# Task 6-d — Genspark Onboarding · Configuration Settings screens

(Note: root-level /agent-ctx is not writable in this sandbox, so the record
lives at project-level agent-ctx/ — same content convention.)

## Scope
Created ONE file: `src/components/genspark-onboarding/config-screens.tsx`
(exports 3 client components). No other file was modified.

## Exported components
1. `GOConfigPolicyScreen` — Policy Configuration
   - PH + "+ Create custom policy" modal (name*, version, applies to, source
     module Sel Custom/Leave/Attendance/HR, one custom field name/value pair)
     -> POST `create_policy`, toast "Custom policy created".
   - KPI row (leave/attendance/custom fields/sync status) incl. live-rule
     counts from `kpis.leaveRulesLive` / `attendanceRulesLive` when > 0.
   - "Policy folders by module" cards (.g + sm:grid-cols-3) -> module filter
     + "All modules" reset chip.
   - Policies table: policy+version, source tag, applies to, custom fields
     (count + first name), acknowledgement ProgCell (ack/assigned), status
     Badge, fmtS(updated), Toggle (Active/Inactive) -> POST `set_status`.
     Tabs = status filter (All/Active/Draft/Inactive w/ counts), Filters +
     SearchInp = name search; module chip + reset inside the Filters row.
   - "Employee policy setup" card: employee Sel (needsAssignment sorted
     first, label `name · goId · needs assignment`), quick-pick Avatar
     buttons for needs-assignment employees, Emp banner + StageCell stage +
     assigned/acknowledged tags + Prog, "Available to assign" checkbox list
     (all policies, none pre-checked — see Deviations), "Assign selected
     policies" -> POST `assign_policies`, toast `{n} policies assigned to
     {name}`.
2. `GOConfigTemplateScreen` — Template Configuration (3-step wizard)
   - KPI chips row + "+ Create another template" (resets wizard).
   - Left: "Saved templates" card (Chips filter All/Published/Draft,
     list-rows `n tasks · n days · n active` + Badge) -> select for review;
     "Template contents" card (kv rows: name, scope, policies tags w/ source
     module, trainings tags, saved fmtD) + Publish / New from this / Delete.
   - Right: wizard card "Onboarding setup — Onboarding templates":
     step 1 fields (name*, department Sel [departments + Any], designation,
     employment type, duration Sel 90/60/30/180 days, priority Sel 10/20/30
     hint "Higher wins on overlap", company Sel [companies + 'Tech Globe
     (all)']); step 2 select-all + groups by sourceModule (Leave, Attendance,
     then custom/HR; checkbox + name + version + source tag); step 3
     select-all + training checkbox grid + "+ Create training item" mini
     modal -> POST create_training to the TRAINING endpoint, reloads
     template data; footer "Save template" -> POST `save_template`
     (durationDays/priority parsed to numbers) toast `Template "{name}"
     saved` + reset.
   - "How selection works" explainer card (4 numbered steps + example copy).
3. `GOConfigTrainingScreen` — layered training model
   - 5 KPIs + helper line; "+ Create training" modal (name*, category Sel,
     duration, material doc name, video URL) -> POST `create_training`.
   - Block 1 library table (name/category tag/duration/material mono/video
     link "Video ↗"/status Badge) + Seg category filter (data-driven).
   - Block 2 department trainings: Sel from tree[].name (live company
     departments), standard trainings tags with × remove, "Add standard
     training…" Sel from unassigned library items -> assign/remove
     dept training.
   - Block 3 roles: role chips (name + n trainings + × remove), "+ Add role"
     input/button, selected role shows role-specific training tags + add
     Sel -> assign/remove role training, add_role, remove_role.
   - Block 4 auto-fetch preview: department + role Sels -> second `useGoApi`
     with state-built URL `?departmentId=..&roleId=..` (base URL when either
     is empty), renders `selection.standardTrainings` +
     `selection.roleTrainings` rows with kind badge (Standard b-info /
     Role-specific b-vio) + total count header.

## Data / API
All business data via `useGoApi` GET + `goPost` mutations with `ok`/`bad`
toasts + `reload()`. Interfaces defined for every payload (no `any`).
Backend routes already existed at
`src/app/api/genspark-onboarding/config/{policies,templates,training}` and
match the task contracts (verified by reading them first).

## Quality checks
- `bunx eslint src/components/genspark-onboarding/config-screens.tsx` -> 0
  problems.
- Scoped `tsc --noEmit` on bits.tsx + config-screens.tsx -> 0 errors.
- Fixed during review: Kpi `v` prop only accepts string|number, so the sync
  status Badge moved into the Kpi footer; escaped quotes as &quot; for
  react/no-unescaped-entities.
- dev.log: no errors related to this file (routes /genspark-onboarding/*
  compile fine).

## Deviations / notes for the next agent
- Employee "Available to assign" list shows ALL policies unchecked: the
  config/policies GET has no per-employee policy IDs, so "not yet assigned /
  checked=assigned" pre-selection isn't computable (task allowed the "or
  all" fallback).
- 'Tech Globe (all)' company option kept exactly as the task specified
  (acts as the "all companies" pseudo-option beside live company names).
- "New from this" prefills the wizard with name + " (Copy)" (ported
  duplicate behavior); policy IDs are re-mapped by name against
  availablePolicies, training IDs reused when present.
- Small extras beyond the strict spec, all from the ported HTML or provided
  payload: acknowledgement ProgCell column in the policies table, employee
  quick-pick avatars, Seg category filter on the training library, Chips
  filter on saved templates, Tabs status filter (ported the HTML's status
  filter select).
- Tailwind grid utilities (`grid-cols-…`, `col-span-…`) are combined with
  go.css `.g/.col` for responsive layouts (module CSS provides no media
  queries for grids).
- Screens are not wired into a page in this task (integration is a later
  task); they render standalone wrapped in GoScope. A sibling
  screens-b.tsx from a parallel task exists in the same folder and has its
  own type errors — not touched.
