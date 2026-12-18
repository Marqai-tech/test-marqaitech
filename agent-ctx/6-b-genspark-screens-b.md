# Task 6-b — Genspark Onboarding screens B (05–10)

## Scope
Created ONE file: `src/components/genspark-onboarding/screens-b.tsx` (client components, TypeScript strict, no `any`). No other file touched, no test files.

## Exported components
- `GOAssetsITScreen` — screen 05 Assets & IT (tabs: IT account provisioning / Asset allocation)
- `GOPayrollScreen` — screen 06 Payroll setup
- `GOPolicyScreen` — screen 07 Policy acknowledgement
- `GOTrainingScreen` — screen 08 Training & induction
- `GOBuddyScreen` — screen 09 Manager & buddy
- `GOReviewsScreen` — screen 10 Follow-up reviews
- Plus exported payload interfaces (`GoAssetsItPayload`, `GoPayrollPayload`, `GoPoliciesPayload`, `GoTrainingPayload`, `GoBuddyPayload`, `GoReviewsPayload`, `GoEmpRef(Payload)`, row sub-interfaces).

## Data + mutations
- All data via `useGoApi<T>('/api/genspark-onboarding/{assets-it|payroll|policies|training|buddy|reviews}')`; training + reviews additionally fetch `/api/genspark-onboarding/employees` for Assign/Schedule modals (default = first employee of that department / first employee).
- Mutations via `goPost`: `provision_request`, `manage_credentials`, `allocate_asset`; payroll `save`/`submit` (sends editable draft fields); `remind` (toast uses response.reminded), `publish`, `acknowledge` (first matrix employee); `schedule_session`, `assign_training` (toast uses response.employee); `assign_buddy`; `schedule`, `reschedule` (small modal, prefilled with current date). All followed by `ok()` toast + `reload()`; failures → `bad(err.message)`.
- ZERO hardcoded business data: employees, provisions, allocations, activity, inventory, payroll rows/components/bank/statutory, policies/matrix, sessions, roleMatrix, progress, pairings, buddies, unassigned, managerChecklist, cadence and reviews all render from API. Inline statics only: option lists, table headers, IT "Default account bundle — Engineering" preview rows (config preview per spec), policy preview legal copy ("Northwind" → "Tech Globe"), review cadence labels come from API `cadence`.
- Allocate modal asset dropdown lists ONLY real inventory records (`assetTag · name · model`), assetId resolved by matching the selected label back to the inventory entry.

## Notes for following agents
- Layout ported 1:1 from `/tmp/obproto/ob-screens-b.jsx` (class names, texts, grid columns, card structure, modals).
- Shared internal helpers in the file: `GoGate` (loading/error card with Retry, matches screens-c pattern), `errText`, `relTime` (IT activity feed), `withCurrent` (Sel option lists derived from API values + static labels).
- Payroll screen uses a derived-draft pattern (draft keyed by employeeGoId, no useEffect) so switching employees resets fields without a stale-value flash; Gross monthly is computed from API component amounts.
- Screens wire into the module page(s) — this file only defines the components (imports from `./bits`).
- Verification: `bunx eslint src/components/genspark-onboarding/screens-b.tsx` → 0 errors/0 warnings; `bunx tsc --noEmit` → exit 0; dev.log clean.
