# Task 2-d: Audit-log read side + invite-failure fixes (BUG_480/481/482/483)

Agent: 2-d (audit-log read side / invite failure / update-request guard)
Date: 2026-12-23
Status: COMPLETE — `tsc` scoped check: zero errors in owned files; `eslint` on owned files: 0 errors, 4 pre-existing `<img>` warnings in update-requests page.

## Files changed (only these)

1. `src/app/(dashboard)/employees/update-requests/page.tsx`
   - BUG_480: reviewer page role guard. `PRIVILEGED_ROLES = ['super_admin','tenant_admin','ceo','admin','hr_admin','company_hr_admin','hrhead','manager']` (repo pattern: update-requests API admin list + notice-period manager entry). Non-privileged users get `router.replace('/my-profile/update-requests')` once the auth store resolves the role (`isLoading` guard prevents bouncing a privileged user before fetchUser completes) and a neutral "Redirecting to your requests…" placeholder (no reviewer copy). Photo Approve/Reject buttons now render only for `PHOTO_REVIEWER_ROLES` (= canEditEmployeeRecords list) because the scoped photo queue can show a manager their own pending photo and POST would 403.
2. `src/app/api/employees/avatar-approvals/route.ts`
   - BUG_480: GET `pending` list scoped — privileged (canEditEmployeeRecords) callers keep the tenant-wide queue; non-privileged callers get only their own row (`WHERE e."userId" = $1`); no userId → empty list. Fixes "All 0 but Photos 1" for employees. `mine` block unchanged; POST unchanged.
3. `src/app/api/employees/audit-log/route.ts`
   - BUG_481: SOURCE_OF_ACTION extended (see mapping table in report), lifecycle workflow verbs (resignation/termination/probation/rejoin/transfer + PROBATION_*) → 'Lifecycle' via regex, fallback changed 'Manual' → 'System'. GET query contract unchanged.
4. `src/app/(dashboard)/my-profile/edit-log/page.tsx` + `src/app/(dashboard)/employees/edit-log/page.tsx`
   - SRC_TONE entries added for new source values: 'Onboarding' amber, 'Employee' green, 'HR' blue, 'Lifecycle' purple ('System' gray existed). Pages print raw source, so no label change needed.
5. `src/app/api/users/profile/route.ts`
   - BUG_482: bank self-fill audit row now structured (section 'financial', fieldName, oldValue null, newValue, approvalStatus 'applied', details use the human label); employee-path Original Birthday change now writes a per-field 'self_service_applied' row; privileged (HR/admin) direct-write path diffs incoming values vs stored row and writes one 'self_service_applied' row per ACTUAL change (field/old/new, section from FIELD_SENSITIVITY category). Only real diffs are logged (Save stays idempotent). Diff is best-effort; the raw UPDATE still runs if the diff fails.
6. `src/lib/invitation-sender.ts`
   - BUG_483: dispatchEmployeeInvitation now branches on delivery result. Failure: lifecycle NOT advanced, Employee.credentialsStatus='invite_failed' (previous value captured into the audit row), audit 'EMPLOYEE_INVITATION_FAILED' (structured), HR/admin bell alert via createNotification (title 'Invitation email failed', link /employees/joiners, type error / category alert). Success path unchanged (invitation_sent + 'invited' + EMPLOYEE_INVITATION_SENT). Return contract extended: `{ ok, emailSent, deliveryError, credentialsStatus, ... }` — all previous keys kept; bulk-import callers (not owned) only read emailSent/emailError and stay compatible.
7. `src/app/api/employees/invite/route.ts`
   - NOT edited: it does not duplicate sender logic; it calls dispatchEmployeeInvitation and benefits automatically (result now carries ok/deliveryError/credentialsStatus).
8. `src/app/api/employees/invitations/route.ts`
   - BUG_483: removed the pre-send transitionLifecycle (it ran before the token existed); lifecycle now advances only after REAL delivery (success also sets credentialsStatus 'invited'); failure parks 'invite_failed', writes structured EMPLOYEE_INVITATION_FAILED audit row and the same HR alert. Response keys unchanged (ok/token/expiresAt/onboardingLink/emailTarget/emailSent/emailError/message).
   - GET: when called WITHOUT employeeId, privileged roles now get `{ byEmployee }` = latest EmployeeInvitation row per employee (status/deliveryStatus/deliveryError/sentAt/inviteCount, take 2000, newest-first collapse). Per-employee contract (`?employeeId=`) unchanged.
9. `src/app/(dashboard)/employees/joiners/page.tsx`
   - BUG_483: InviteState gains 'failed' (credentialsStatus 'invite_failed'); red "Invite failed" badge; truncated deliveryError subtext (title tooltip) under the badge; page fetches GET /api/employees/invitations once (best-effort) for the delivery map; failed count surfaces in the "Pending invites" stat sub; Resend button already covers the failed state; help text updated.
10. `src/app/(dashboard)/employees/page.tsx`
    - 'invite_failed' added to LIFECYCLE_LABELS ('Invite failed') and LIFECYCLE_TONES (red).

## Verification

- `bunx tsc --noEmit` (full repo) OOMs in this 4GB sandbox regardless of changes; ran a scoped tsc (temp tsconfig extending the repo one, includes = owned files): zero errors in owned files. 21 pre-existing errors in untouched files: emp-ui.tsx (5), employee-lifecycle.ts (2), employee-profile-columns.ts (1), employee-row-collections.ts (2), employee-update-request.ts (1), schema-sync.ts (10).
- `bunx eslint <11 owned files>`: 0 errors; 4 warnings = pre-existing @next/next/no-img-element in update-requests page (img elements existed before this task).
- Temp tsconfig deleted; no dev server / build / db push / git run.

## Notes for later agents

- New audit action 'EMPLOYEE_PROFILE_FIELD_UPDATED' (written by the onboarding sections route per task 2-x) is already mapped → 'Onboarding' in SOURCE_OF_ACTION.
- New audit actions 'EMPLOYEE_INVITATION_FAILED' / 'EMPLOYEE_INVITATION_RESENT' → 'System'.
- Employee.credentialsStatus has a new runtime value 'invite_failed' (String column, no enum in schema — safe). LifecycleStatus is NOT extended (transitionLifecycle validates against a closed union; failures keep the previous lifecycle).
- GET /api/employees/invitations without employeeId returns the tenant-wide delivery map (privileged roles only) — used by the joiners page.
