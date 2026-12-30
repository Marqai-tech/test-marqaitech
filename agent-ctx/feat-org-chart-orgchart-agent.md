# feat/org-chart — Org Chart rebuild (hierarchy + department SVG tree) — agent record

Worktree: `.wt/orgchart` (branch `feat/org-chart`). No dev server / browser / new dependencies, per instructions.

## What was built
- `src/app/api/employees/org-chart/route.ts` — `GET /api/employees/org-chart`. 401 without/with invalid token
  (`getTokenFromHeaders` / `verifyToken`), `corsHeaders()` + `OPTIONS`, `getDb(request)`. Scope gate mirrors
  `/api/employees` GET: `resolveCompanyScope(request)` → `scope` ('self' = own record + department colleagues,
  'team' = own + direct reports via `reportingManagerId`, 'admin' role hides super_admin login records via
  `NOT: { user: { role: 'super_admin' } }`), fallback `getDataScope(jwtRole)` if scope resolution returns null.
  Returns only `status IN ('active','on_leave')` employees (employees without a login included) as
  `{ nodes: [{ id, employeeId, name, firstName, lastName, designation, department, branch, avatarUrl,
  reportingManagerId, status }], count, scope, role }`. `avatarUrl` = `/api/employees/{id}/photo?token=…` only for
  employees with a stored photo (`employeeIdsWithStoredPhoto` + `employeePhotoApiPath`).
- `src/lib/org-chart-layout.ts` — pure helpers: `buildOrgTree` (roots = null / unknown / self manager; cycles broken
  by promoting the first loop member in input order; depth cap 60; DFS visited guard), `layoutOrgTree` (post-order
  subtree widths, pre-order placement, parent centred over children, rows 150px, sibling gap 24, root gap 60),
  `collapseTree`, `filterTree` (keeps ancestors), `searchContext` (matches + ancestors + direct reports),
  `layoutByDepartment` (one column per department with header, wraps past 1560px), avatar palette / initials /
  truncation / zoom helpers.
- `src/app/(dashboard)/org-chart/page.tsx` + `org-chart.css` — full redesign per the screenshot: header (org icon,
  24px "Org Chart", grey subtitle, Hierarchy/Department segmented toggle, Export PNG), filter card (search,
  department + branch selects, zoom −/100%/+, 50–150% step 10, centre-anchored), dot-grid canvas (drag-to-pan,
  Ctrl/Cmd+wheel zoom), pure-SVG cards (270×70, pastel initials avatar, clipped photo when present, name 15 bold,
  designation 13 grey, department 12 green), green count badge 10px under the card ("+n" when collapsed), elbow
  connectors (#cbd5e1 1.5px, 24px stub to the bus), click card with reports = collapse/expand + select, leaf card =
  select, badge = collapse only, floating details panel (employee ID, designation, department, branch, manager,
  status, direct reports list with scroll-into-view), search (≥2 chars prunes to matches + ancestors + reports,
  others dimmed to .35; 1 char only dims), department view (SVG sections name + count, cards stacked), Export PNG
  in both views (SVG clone → inline avatar photos as data URLs → Image → canvas 2x capped → `org-chart.png`).
  Only `Icon` / `getAuthHeaders` from `emp-ui.tsx` are reused (PageHeader/Card/Field need `emp-styles.css`, which is
  not loaded on this route and styles `body` globally).

## Verification
- Bun unit check (`/home/z/.agent-tmp/orgchart-check.ts`, outside the repo): 48 checks — subtree widths, centring,
  level assignment/rows, 3 roots on the top row, orphan manager, self-manager, A→B→A cycle (+ chain into a cycle),
  filterTree ancestors, searchContext, collapseTree, department layout (sorting, stacking, wrapping), helpers,
  500-employee tree + layout ≈ 3 ms. ALL PASSED.
- Route smoke test in-process (Bun, transient copy of the generated Prisma client, removed afterwards): no token →
  401 `{"error":"Unauthorized"}`, garbage token → 401 `{"error":"Invalid token"}`, OPTIONS → 200 + CORS `*`.
  DB-backed run NOT possible (no `.env` / DB credentials in the sandbox) — the Prisma `where` shapes copy the
  existing `/api/employees` GET gate.
- `bunx eslint --no-color` on the three changed TS/TSX files: 0 errors / 0 warnings (the old page had a
  `react-hooks/set-state-in-effect` error; the new page loads data inside an async IIFE so it is clean).
- Targeted tsc (`tsconfig.agentcheck.json`, strict, deleted afterwards): no errors in changed files; remaining
  errors are pre-existing in untouched files (`emp-ui.tsx` duplicate icon keys, `companyScope.ts`, `managerScope.ts`,
  missing `@/generated/prisma/client` in the sandbox).
- `tsconfig.agentcheck.json` deleted before commit.

## Notes for QA / follow-ups
- `/org-chart` nav entry (`src/lib/navData.tsx`) lists roles super_admin/tenant_admin/admin/manager only; employees can
  open the route directly (roleAccess allow-list) and the API self-scopes for them — not changed (out of scope).
- `src/app/(dashboard)/employees/org-chart/page.tsx` (a different, older page) has a syntax error at HEAD
  (`ode, setMode`) — untouched, worth a separate fix.
