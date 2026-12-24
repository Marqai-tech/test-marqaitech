# T-B — Approval Workflow / My Approvals bugs (HRMS_BUG_523-527)

Repo: /home/z/test-marqaitech. Engine at src/lib/approvalEngine.ts was read and NOT modified.
Verification: `bunx eslint --no-warn-ignored <7 owned files>` -> 0 problems. Scoped `tsc -p <tmp>` over the 7 files only (global tsc avoided, OOM risk): no NEW type errors; 3 pre-existing ones remain in my-approvals/route.ts (loadUserApprovalScopes PrismaClient->DbLike at L147, pendingIds/decidedIds unknown[] at L199-200 — all identical to HEAD, untouched).

## Files touched (all within the owned set)
- src/app/api/employees/workflow-config/route.ts (edit)
- src/app/(dashboard)/employees/approval-config/page.tsx (edit)
- src/app/api/employees/my-approvals/route.ts (edit)
- src/app/(dashboard)/employees/my-approvals/page.tsx (edit)
- src/app/api/employees/proxies/route.ts (NEW)
- src/app/api/employees/approval-requests/route.ts (NEW)
- src/app/(dashboard)/employees/proxy-management/page.tsx (rewritten to emp-ui)

## BUG_523 — sequential approval reaches Level 2 only after Level 1 approves
- my-approvals GET now merges `engine.listPendingForApprover(db, tenantId, auth.userId)` into `payload.engineRequests` (tenantId-guarded, try/catch — existing update-request / lifecycle inbox behaviour untouched). Each entry enriched with human-readable subject (Transfer row via raw-SQL join -> "Name (CODE)"; EmployeeUpdateRequest via refId -> employee name; else meta.label else type label) plus requesterName; never raw ids/JSON.
- NEW POST /api/employees/my-approvals (mirror of the canonical route below) and NEW /api/employees/approval-requests POST { action:'decide', requestNo, decision:'approved'|'rejected', comments }:
  - loads the engine request (getRequestByNo), pre-checks status/current pending step,
  - authorises caller as current-level member / active ApprovalProxy proxy (mirrors engine activeProxiesFor semantics incl. requestTypes window) / override admin (super_admin|tenant_admin|ceo only),
  - then calls engine.decideApprovalStep — approve advances the next waiting level to pending + notifies, reject stops the chain; returns the updated request with `message` ("moved to level X of Y" / "chain stopped" / "all levels complete").
- Page: inbox rows from engineRequests get apiType 'engine'; Approve/Reject call POST /api/employees/approval-requests (legacy rows keep their legacy PATCH endpoints byte-for-byte). On success the inbox is refetched (extracted loadInbox useCallback) so advanced/completed rows leave the queue; History reloads if opened.
- listPendingForApprover rows always land in "Assigned to me" (they are, by definition, the caller's current turn).

## BUG_524 — Proxy Management
- NEW /api/employees/proxies: GET (tenant list + resolved principal/proxy names + tenant `users` picker source; lazy-creates ApprovalProxy with the engine's exact DDL), POST (create or partial update by id: principalUserId/proxyUserId/fromDate/toDate/requestTypes/active; validates principal != proxy, both tenant users, toDate >= fromDate; audit rows PROXY_ASSIGNED/PROXY_UPDATED), DELETE ?id= (tenant-scoped, PROXY_DELETED audit).
- proxy-management page rewritten on the emp-ui design language (Card/Field/Input/Btn/Badge/Section + local controlled OptToggle because emp-ui Toggle is uncontrolled): create form (principal, proxy filtered to exclude principal, optional from/to dates, request-type chips — empty = all types, Active toggle), list with names + date bounds + type badges, per-row Activate/Deactivate (POST {id, active}) and Delete (confirm), green hint box: while active the proxy receives the principal's pending approvals in My Approvals and decisions are logged "via proxy".
- Removed the old wiring to the leave module's ProxyManagementTab (/api/leave/proxy-delegations) which never had an employee-module backend.

## BUG_525 — workflow options + Active toggle
- workflow-config POST now normalises and persists `options` {skipIfRequester, allowDelegation, notifyEmail, notifyInApp, proxyTimeoutHours} into the config JSON next to tiers, MERGED over the pre-existing parsed config (fieldSensitivity / probation actionRules+extension no longer wiped by an update). GET already returns the full parsed JSON as parsedConfig, so options reload. Engine getActiveWorkflow reads parsed.options from the same row.
- approval-config page: Options panel with 4 controlled toggles + numeric "Proxy timeout (hours)" (default 48 = engine DEFAULT_OPTIONS), Active toggle now actually controlled (emp-ui Toggle ignored onChange — the old Active switch never reached the POST body), and the required note when isActive=false: "Inactive workflow — new requests for this type will not start an approval chain".

## BUG_526 — Save persists, reloads, audits
- Same-row upsert preserved; WORKFLOW_SAVED auditLog row: `Workflow <type> saved — <n> levels, active: <bool>` (userId, module employees; try/catch non-critical). Response parsedConfig now includes options.
- Page: save body sends options; failure toasts show the real error text (`d.error`, else `Failed to save workflow (HTTP <status>)`); successful save triggers onSaved -> loadConfigs so the left-nav badges ("N levels" / Active/Draft) and the reloaded editor reflect persisted state.

## BUG_527 — Approval History
- approval-requests GET ?view=history (gated by loadUserApprovalScopes isApprover) -> engine.listRequestHistory with requestType/status/limit filters; ?view=inbox for the pure engine inbox; ?view=request&requestNo= for a single request. Steps carry decidedByName (user names resolved server-side; approverLabel only — no userIds printed).
- my-approvals page gains a "History" tab (inside the page — no sidebar change): left list (REQ-xxx, type badge, status chip, "Level x of y", start date, subject), type + status filters (All/in_progress/approved/rejected/cancelled) + refresh; right detail = "Approval trail" per-step rows: L-badge, approverLabel, status label, decidedAt, "by <name>", comments, and a "via proxy" badge on proxy decisions. Status map: in_progress->Pending, approved, rejected, cancelled.
- The old "Approval History" header button to /employees/approval-history is preserved (legacy page untouched).

## Engine contract gaps found (reported only, engine NOT modified)
1. listPendingForApprover resolves the caller's proxy principals with activeProxiesFor(db, tenantId, [userId], '*'). Because '*' is passed as the requestType, a proxy row scoped to specific requestTypes (requestTypes: ['transfer', ...]) fails the types.includes('*') check and is dropped — a type-scoped proxy does NOT see the principal's requests in the inbox, although decideApprovalStep (which calls activeProxiesFor with the real requestType) would still authorise them. Empty requestTypes (= all types) works everywhere.
2. decideApprovalStep mutates its args object (args.viaProxy = true) — harmless for current callers but a side-effecting API.
3. ensureTables is module-private, so consumers must duplicate DDL for early access (proxies route duplicates the ApprovalProxy DDL; engine creates it on first engine call anyway).
4. startApprovalRequest has no producer in the repo yet (no lifecycle route calls it) — the History tab is populated only once flows start requests through the engine; the legacy queues continue to work independently (by design, regression-safe).
5. listPendingForApprover's per-row permission re-check also allows a proxy of ANY principal on the step even when the requestTypes window expired between queries — negligible, decideApprovalStep re-checks.

## Concurrent-work note
Other agents' diffs (T-C/T-D/T-E: edit-log, notice-period, transfer, credentials, emp-ui, etc.) are present in the working tree; I touched nothing outside my owned set. git stash list is clean.
