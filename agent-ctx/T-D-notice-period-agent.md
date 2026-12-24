# T-D — HRMS_BUG_532 / BUG_533 — Notice Period Tracker rebuild + data correctness

Agent: T-D notice-period agent. Repo: /home/z/test-marqaitech. No tsc (global), no git commit/push.
Verification: `bunx eslint --no-warn-ignored` on both touched files → exit 0, no findings; `Bun.Transpiler` parse check on both → OK. (The only dev server running in this sandbox belongs to /home/z/my-project — a different checkout — so validation was static, same as WP-D.)

## Files changed (exclusive list respected)

| File | Change |
|---|---|
| `src/app/api/employees/resignation/route.ts` (GET only — this is the API the page fetches; NOT the [id] route, NOT transfer/approval/edit-log/credentials) | BUG_533: (1) `resignationDate` output now falls back to the row's real stored `createdAt` when the `resignationDate` cell is NULL (the Resignation table has no `requestDate` column — checked inline schema-sync DDL — so createdAt is the actual stored request date; fixes the '—' dates). (2) One batched `db.employee.findMany` (id, employeeType, employeeStatus, isManagement, noticePeriodDays) + per-row `computeNoticeDays({ ..., config: getEmpModuleRules(db, tenantId).probationNotice })` — the SAME pure helper the POST route uses — exposed as `configNoticeDays`; `projectedLastWorkingDate` = resignationDate(+fallback) + configNoticeDays via `addUtcDays`; `lwdAuthoritative` = status==='approved' && stored LWD valid. All existing response fields unchanged (additive only — ESS `?scope=mine`, resignation page, approval-history consumers unaffected). |
| `src/app/(dashboard)/employees/notice-period/page.tsx` | Full rebuild (was 541 lines of custom Panel/StatCard table). Now on the shared employee-module design language: `PageHeader` + `stats4` Stat tiles ('Under Notice Period', 'Pending Approvals', 'Released This Month', 'Avg Notice Days'), `Tabs` status filters with live counts + `SearchBox`, one `Card pad={false}` with a clean `.tbl` table, `.bar` progress bars, `Badge` status chips, `EmpCell` employee cell. BUG_485 clearance checklist + BUG_486 buyout/early-release kept but moved into a per-row `Modal` (checklist toggles keyboard-accessible with role=checkbox). Mobile: page-scoped `<style>` stacks `.stats4` to 2 cols ≤760px (same pattern as onboarding-tracker); `.tbl-wrap` gives horizontal scroll. |

## BUG_533 rules now enforced (single derivation in `deriveRow`)

- **LWD authoritative only when APPROVED**: displayed LWD = stored `lastWorkingDate` only for `status==='approved'`; pending rows always show the **projected** LWD (resignation date + config notice days) tagged `pending approval` (amber Badge). Approved rows missing a stored LWD show the projection tagged `projected`.
- **Progress never 100% while pending**: progress = elapsed(resignation date→today) / notice days clamped; approved rows clamp to 100, pending rows hard-cap at 99. Rejected/cancelled rows show '—'.
- **Days remaining** = displayed LWD − today, floored at 0 (red "0 days" when approved+past, amber when pending+projected LWD passed).
- **'Under Notice Period' tile** = approved separations with LWD ≥ today (spec-literal; waived rows included per the explicit formula).
- **Notice days** displayed from the Probation & Notice config per employee type + probation status (`configNoticeDays`), not the stale stored value (fixes the "60 days" tenant-admin row).
- **Status chips**: Pending Approval (amber) / Serving Notice (green) / Released (gray) / Early release (blue) / Notice Waived (purple) / Rejected (red) / Cancelled (gray).
- Every row shows: employee name + Employee ID (EmpCell), department, resignation date, notice days (+buyout tag), last working day (+pending-approval tag), days remaining, progress bar, status chip.
- Sorting: serving notice first (by days remaining), then pending, early release, waived, released, rejected/cancelled last.

## Key contracts (additive to GET /api/employees/resignation)

Each resignation row now additionally carries:
- `resignationDate` — falls back to `createdAt` when the stored cell is NULL
- `configNoticeDays: number` — computeNoticeDays(Probation & Notice config + employee type/probation/management/override)
- `projectedLastWorkingDate: string|null` — ISO of resignationDate(+fallback) + configNoticeDays
- `lwdAuthoritative: boolean` — true only when status==='approved' AND stored lastWorkingDate parses

PATCH contract (checklist / buyout / early_release) unchanged — the page still calls `/api/employees/resignation/[id]` exactly as before.

## Risks / notes

- Other GET consumers (ESS resignation page, approval-history) also receive the createdAt-fallback resignation date and the extra fields — additive, display-only improvement for their '—' dates too.
- Employee lookup is one batched `findMany` per GET (≤ page-size ids); `.catch(() => [])` keeps rows renderable if the Employee table hiccups (projection then falls back to the legacy 30-day default inside computeNoticeDays).
- Page keeps the same data-fetch pattern (`queueMicrotask` effect + `getAuthHeaders` + Bearer token) and the same role gating lists as the old page.
- No hardcoded employee/policy lists; the only constant is the display fallback for the exit checklist which mirrors the server's own `DEFAULT_EXIT_CHECKLIST` (server seeds the same items on first toggle, so toggles persist).
- Tenant DB is remote (Neon) and not reachable from this sandbox — bug-report data (8 rows) could not be queried directly; the fix is rule-driven per the acceptance criteria rather than data-patched.
