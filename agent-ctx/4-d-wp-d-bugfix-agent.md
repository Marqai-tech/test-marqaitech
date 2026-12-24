# WP-D (Task 4-d) — HRMS bugs 506 / 513 / 514 / 515 + ESS masters wiring

Agent: WP-D implementation agent. Repo: /home/z/test-marqaitech. No tsc/eslint/git commit/push run (per task constraints); syntax of all 24 touched files verified with a Bun.Transpiler parse check only.

## Files changed (exclusive list respected)
| File | Change |
|---|---|
| src/app/(dashboard)/employees/approval-config/page.tsx | BUG_514 description; Active/Draft badge honors cfg.isActive; TierEditor initializes Active toggle from the saved row |
| src/app/api/employees/workflow-config/route.ts | hr_head added to VALID_APPROVER_TYPES; POST accepts+persists isActive (update sets it, create defaults true); upsert lookup no longer filters isActive so a Draft row is re-saved instead of duplicated; GET already returned raw rows (isActive included) |
| src/lib/approverResolve.ts | ApproverType + 'hr_head'; APPROVER_TYPE_LABELS.hr_head; resolveTierApprovers treats hr_head as hr_admin alias (same HR role audience) |
| src/lib/approvalScopes.ts | tierMatchesUser: hr_head case = hr_admin audience. (loadActiveWorkflowTiers already filtered isActive: true — verified, no change needed) |
| src/app/api/employees/termination/route.ts | POST: ensureWorkflowConfig (auto-seed) replaced by loadActiveWorkflowTiers('termination') + 409 when unconfigured; tiers snapshotted into approvalTiers JSONB; notifications target resolved tier-1 approvers (role fallback only when resolution empty) |
| src/app/api/employees/resignation/route.ts | POST: honest 409 gate; approvalTiers JSONB column added to both inline schema-sync lists; INSERT persists tier snapshot; tier-1 resolved approvers notified (config approvalRoles fallback). GET ?scope=mine workflowTiers = row snapshot → live config → ['Approver'] |
| src/app/api/employees/resignation/[id]/route.ts | Row snapshot tiers → config; [{approverType:'hr_admin'}] silent fallback removed; approve/reject 409 when unconfigured; `|| isAdmin` finalize bypass removed (override audience already gated) |
| src/app/api/employees/transfer/route.ts | POST: 409 gate for regular transfers (promotions exempt), approvalTiers JSONB column + snapshot in the dynamic INSERT, tier-1 notifications w/ role fallback. PATCH: row snapshot tiers → live config → legacy role fallback; pjT() string-JSONB tolerance for approvalHistory/approvalTiers |
| src/lib/employee-lifecycle.ts | createActivationApprovalChain returns boolean; hardcoded hr_admin tier fallback removed (returns false when unconfigured) |
| src/app/api/employees/section-verification/route.ts | maybeMoveToApproval returns error string; verify + verify_all call sites return 409 'Activation workflow is not configured...' and keep the employee in its current state |
| src/app/api/employees/activation/[id]/route.ts | PATCH: chain creation 409 when unconfigured; per-tier assignment gate (resolveTierApprovers on the pending tier row OR super_admin/tenant_admin/ceo override) |
| src/app/api/employees/onboarding-tracker/route.ts | activate: legacy admin/HR role shortcut replaced with 409 when the employee_activation workflow is unconfigured; configured-path audience gate + MD/super_admin override bypass kept |
| src/app/api/employees/my-approvals/route.ts | New `activations` queue (pending current-tier rows in resolved audience, override sees all, rows I decided included for Completed); jsonbArray() string tolerance for decidedByMe/currentTierOf |
| src/app/(dashboard)/employees/my-approvals/page.tsx | Employee Activation section (type meta, chips, rows w/ chain timeline); decide() case 'activation' → PATCH /api/employees/activation/[employeeId] { tier, action, comments }; intermediate approve (activated:false) bumps curLevel |
| src/app/(dashboard)/employees/page.tsx | BUG_515: 'company' EXTRA_LIST_COL, fmtCompany, _company meta, default '["company"]' localStorage, company-context state/effect + banner all removed |
| src/app/(dashboard)/onboarding-portal/page.tsx | BUG_506 mobile field on Personal Basic Details (req, numeric inputMode, prefilled from emp.phone) and removed from Address Contact Details; nationality select from country master (fallback Indian/Other); bank select from bank master with "Other (type manually)" free-text fallback; pin lookup switched to /api/geo/pincode (found flag; no clearing on miss) |
| src/app/api/employees/onboarding-portal/sections/route.ts | employee select + response now include phone (prefill source) |
| src/lib/onboarding-validation.ts | personal: req mobile + isValidMobile; address: mobile req removed; write-back: personal → phone, address no longer writes phone |
| src/components/emp-ui.tsx | Appended only: EmployeeMasterItem + useEmployeeMasters(type) → { items, names, loaded } fetching /api/employee-masters?type=…&limit=500 (active-status filter) |
| src/app/(dashboard)/employees/[id]/page.tsx | Employment Type select from employment_type master (label→enum inverse of employmentTypeLabel, current value always selectable); Salary Currency from currency master (code parsed from name/code, old list fallback); Grade/Sub Department/Cost Centre from masters + Plant from /api/plants (current-value fallback each); Bank Name bank-master select w/ free-text fallback; PIN auto-fill via /api/geo/pincode on 6 digits/blur filling city/state/country only when empty or previously auto-filled |
| src/app/(dashboard)/employees/rejoin/page.tsx | Employment Type select from employment_type master w/ ['Full-time','Part-time','Contract'] fallback |
| src/app/(dashboard)/employees/termination/page.tsx | Termination Type list from exit_reason master w/ previous list fallback |
| src/app/(dashboard)/employees/resignation/page.tsx | Exit-survey Q1 chips from exit_reason master w/ fallback |
| src/app/(dashboard)/employees/_empui/sections-config.tsx | Series "Applies To" from employment_type master (EMPLOYMENT_TYPE_OPTIONS fallback; 'All employees' wildcard always kept selectable) |

## Key contracts
- POST /api/employees/workflow-config: body may include `isActive: boolean` (persisted; create default true). GET rows carry `isActive`.
- Start-time gates (409, message '<Process> workflow is not configured - set it up in Approval Workflow Settings'): termination POST, resignation POST, transfer POST (non-promotion), section-verification verify/verify_all (when all verified), onboarding-tracker activate (unconfigured), activation PATCH (chain creation), resignation PATCH approve/reject.
- Row snapshots: Termination/Resignation/Transfer gained/kept `approvalTiers` JSONB; decisions prefer row snapshot → live config.
- PATCH /api/employees/activation/[employeeId] body { tier, action: approve|reject|send_back, comments? } → { ok, activated, message }; 403 when the actor is not in the current tier's resolved audience (override roles exempt); 409 when workflow unconfigured.
- GET /api/employees/my-approvals adds `activations: [{ id, employeeId, tier, approverType, approverName, status, createdAt, employeeName, employeeCode, employee{...}, currentTierIndex, chain:[{tier,approverName,status}] }]`.
- Masters hook: useEmployeeMasters(type) → { items, names, loaded } from GET /api/employee-masters?type=X&limit=500.

## Risks / notes
- Legacy pending rows without a snapshot fall back to the live config; if that is also unconfigured, resignation decisions now 409 (intended honest behavior) — HR must configure the workflow.
- Transfer POST 409 deliberately exempts promotions (applied on submit, no approval chain).
- Resignation GET ?scope=mine minimal fallback is ['Approver'] (was ['Reporting Manager','HR Review']).
- 'All employees' retained in the series Applies-To options (pickSeries wildcard) even when the employment_type master is loaded.
- Bank master: joiners on tenants with an empty bank master still get the free-text input; "Other" reveals it explicitly.
- Dev.log belongs to the /home/z/my-project dev server (different checkout); validation here was static parse-only per constraints.
