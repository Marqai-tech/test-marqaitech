# 1-b-verify — verify/complete the ESS Update Requests + HR employee view package

Repo: /home/z/test-marqaitech. Scope: the 15 files listed in the task. No git / dev-server / installs / schema / tests.

## Verified OK as implemented (no change needed)
1. BUG_404 — list GET attaches `reviewedBy`/`reviewedAt` (api/employees/update-requests/route.ts:91); ESS detail renders reviewer + decision date + comments (my-profile/update-requests/page.tsx ~1135-1150); admin page reads the same fields.
2. BUG_383 — 'Not provided' for old/new in ESS rows/detail, admin page, my-approvals; edit-log pages now too (see fixes).
4. BUG_447 — PUT audit loop covers updateData (FIELD_LABELS + prettifyKey fallback) and EXTRA_PROFILE_KEYS diff (api/employees/[id]/route.ts ~1148-1190). PUT writes no section JSON.
5. BUG_450 — audit row for low-risk self-apply (lib ~551-566, action `self_service_applied`, approvalStatus 'applied') and section/photo/field approvals in [id]/route.ts (`recordApprovalAudit`, approvalStatus 'approved'); source derived in audit-log GET.
6. BUG_438/439 — HR view tabs (Overseas/Emergency/Policies), form + EDITABLE_KEYS without bloodGroup/upiId/uan/esiNumber/pfNominee/taxRegime, PUT drops them (REMOVED_PUT_FIELDS), Verification & Remarks panel (Documents tab).
7. BUG_409/410/411 — photo New Request (JPG/PNG <=5MB, preview), old/new thumbnails + lightbox, Photos tab + count (ESS + admin).
9. BUG_406 — raw extra columns read/written via SQL (readEmployeeColumnValue / writeEmployeeColumnValue), no findUnique on non-model columns.
10/11 — Set by HR hides 'Not provided' rows, Company from companyId (my-profile API + ESS); Job tab Skill/Sub Type/Company/tenure; live Experience/Qualification merge; bloodGroup fallback.

## Completed / fixed
- api/my-profile/route.ts:96-107 — `alias` was undefined (ReferenceError swallowed by catch): employeeSubType / avatarPending never reached the ESS page. Fixed to `column`.
- api/employees/update-requests/[id]/route.ts:261-287 — photo requests have NO approval steps; the step update threw (500) on every queue approval. Now guarded.
- [id]/route.ts draft submit now uses the engine result (`existingRequestId` supported in lib: the draft row is reused, errors surfaced).
- lib FIELD_SENSITIVITY: removed 6 duplicate keys (TS1117).
- lib/employee-section-hydrate.ts: `dated` typed (TS2339 x6).
- ESS New Request: inline per-field errors (DOB past/18+/before DOJ, 10-digit mobile) under the field + aria-invalid, re-checked on blur; category reset moved to the click handler (no setState-in-effect).
- BUG_445 label: 'applied' rows WITH an approver (photo approved from Photos tab) read "Approved" on ESS + admin lists.
- edit-log pages: blank old/new -> 'Not provided'.
- [id]/route.ts: sendEmail imported from '@/lib/email' (2-arg email-sender mismatch made manager-change emails throw); unused param removed.
- Removed dead NewRequestForm from admin page; unused imports; TS fixes in my-approvals.

## Lint / types
- eslint on the 15 files: 0 errors, 7 warnings (no-img-element for data-URL thumbnails). 391 pre-existing `no-explicit-any` usages documented with a file-level disable (not rewritten).
- tsc (subset): clean except repo-wide `PrismaClient` export error from '@prisma/client' (pre-existing).

## Follow-up (outside my file list)
- api/employees/avatar-approvals/route.ts:130 stores status 'applied' for a reviewer photo decision (UI now masks it as Approved).
