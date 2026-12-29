# Proxy Management bug batch (HRMS_BUG_267-278) — agent record

Worktree: `.wt/proxy` (branch `fix/proxy-bugs`). Live stack: dev server :3100 (main checkout), Postgres :5433.

## Root cause found (HRMS_BUG_267)
Two proxy stores never met: `/api/employees/proxies` (Proxy Management page) writes `ApprovalProxy`, read only by
the employee approval engine; the leave workflow (`src/lib/leave-workflow.ts`) and `/api/leave/my-proxy-status` read
only `LeaveProxyDelegation`. Reproduced live: delegation manager→hr_admin via the page API, manager on approved leave,
employee applied leave → `LeaveRequest.currentApproverId` = manager (not the proxy).

Secondary defect: `my-proxy-status` and the old leave resolver compared DATE cells with `String(date).slice(0,10)`
("Sat Nov 28") → every delegation was treated as "before activation".

## Fix
- New `src/lib/proxy-delegations.ts`: shared resolver over both stores (Activation when: on_leave / always / sla_timeout),
  bidirectional mirrors (`approvalProxyId` link), `listOverdueLeaveRequests` (Awaiting action), `routeLeaveToProxy`
  (Route button + lazy SLA escalation), `listOnBehalfLeaveRequests` (proxy inbox).
- `leave-workflow.ts`: resolver wired; first/next level may be routed to the proxy (`proxyForApproverId` stamped on the
  request); approve/reject steps record `onBehalfOfUserId` + `viaProxy`; `actingProxyDelegation()` for permission checks.
- Routes: leave POST notifies the proxy "on behalf of X" with link `/employees/my-approvals?tab=on-behalf`;
  leave PATCH `route_to_proxy` uses the shared router (history + audit + notification), enforces proxy permissions;
  my-proxy-status uses the shared availability check; proxies API persists activation/SLA/day-limit/permissions/reason,
  mirrors into the leave store, returns `awaiting`, supports `{action:'route'}` and `?summary=1`.
- My Approvals: "On behalf of others" tab (leave + engine rows) with Approve / Reject / Send back; proxy-only access.
- Proxy Management page rebuilt as `ProxyManagementPanel` (shared with the Leave > Approval Workflows "Proxy Management" tab).

## Verification
- Live (before the dev server was OOM-killed at 11:51 UTC by the sandbox, not restarted per instructions): routing to the
  proxy at submission, `proxyForApproverId`, notification title/link, `my-proxy-status` active with pendingRequests=1.
- Direct library checks against the tenant DB (`bun .agent-tmp/pv*.ts` with the generated Prisma client): manager cannot
  approve, proxy can; decision recorded on behalf of Priya Sharma (viaProxy); manual routing (incl. self-routing guard);
  SLA escalation moved a 30h-stuck request to the proxy; on-behalf list returns the request for the proxy only.
- Lint: no new errors in changed files (compared per file with HEAD); targeted tsc: no new errors on changed lines.

## Session 2 (verification + finishing, dev server :3100 was down — OOM-killed before the session, not restarted per instructions)
Verification ran the real route handlers in-process (`bun .agent-tmp/*.ts`: `Request` → `POST/GET/PATCH` of the route modules,
`next/server.after` mocked, `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/postgres`) plus `pg` for DB evidence.

- HRMS_BUG_267 REPRODUCED at HEAD (git stash): page API POST /api/employees/proxies → `ApprovalProxy` row only (no leave-store row);
  delegations API POST → `LeaveProxyDelegation` (on_leave); manager `Employee.status='on_leave'` + approved leave covering today;
  employee POST /api/leave → `LeaveRequest.currentApproverId = manager`, `proxyForApproverId = null`; `/api/employees/my-approvals`
  for manager and hr_admin → `allowed:false`. WITH FIX: page API returns `mirrored: lpd-…`; apply → `currentApproverId = hr_admin`,
  `proxyForApproverId = manager`; manager PATCH approve → 403; proxy PATCH approve → 200, `LeaveApprovalStep.onBehalfOfUserId = manager`,
  `viaProxy = true`; approval-history → "Sarah Johnson on behalf of Priya Sharma".
- HRMS_BUG_268: proxy `GET /api/employees/my-approvals` → `proxyOnly:true`, `onBehalf.leave[]` (employee, type, days, approverName,
  permissions); notification link `/employees/my-approvals?tab=on-behalf`; `my-proxy-status.onBehalfLink`; delegation with
  canReject/canReturnForClarification=false → PATCH rejected 403 / on_hold 403, approved 200 (recorded on behalf).
- HRMS_BUG_269/270/271: `GET /api/employees/proxies` awaiting entry {requestNo, employeeName/Code, leaveTypeName, days, approverName,
  hoursWaiting 30, slaHours 24, overdue true, proxyUserId}; route to current approver → 400; route → 200, request moved
  (`proxyForApproverId` kept), `LeaveApprovalStep` 'routed' row, notification + audit `LEAVE_ROUTED_TO_PROXY`, `counts.overdue` 2→1,
  entry now 0h/not overdue (panel lists overdue rows only). `sla_timeout` delegation (1h) moved a 30h-stuck request on the proxy-status read.
- HRMS_BUG_271-276: `activationCondition` ('on_leave' | 'always' | 'sla_timeout'), `slaHours`, `maxLeaveDays`, `leaveTypeIds`,
  `permissions`, `reason` persisted via POST/update and mirrored; Enabled toggle disables both stores; DELETE API kept (UI has no delete icon).
- Fixes added this session: (1) mirror dedupe — delegations-API rows are linked to their `apx_<id>` mirror
  (`LeaveProxyDelegation.approvalProxyId`) so the back-fill no longer creates a second `lpd-apx_<id>` leave-store copy (existing duplicates removed);
  (2) Awaiting-action panel lists only overdue rows (routed request leaves the panel); (3) my-approvals deep-link tab derived from
  `useSearchParams` without a setState-in-effect; (4) `tenantId` nullability on the new notification calls.
- Lint: no new errors in changed files (per-file before/after JSON compare). tsc (tsconfig.agentcheck.json, generated client present):
  103 pre-existing → 101, 0 new.
- Not verified live: HTTP against :3100 (server down). All changed files were copied to the main checkout so they are live on the next start.
- Test data created by both sessions (delegations, test leave requests, steps, deliveries, notifications) was removed; manager status restored to 'active'.
