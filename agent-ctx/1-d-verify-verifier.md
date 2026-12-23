# 1-d-verify — verification + completion pass (repo /home/z/test-marqaitech)

Scope: onboarding tracker page, onboarding-tracker / section-verification /
document-versions / documents/[docId]/file(+link) API routes, employees list page,
api/employees/_lib/{document-link,activation-gate}.ts. No schema / server / install changes.
(/agent-ctx at the filesystem root is not writable from this sandbox — record kept here.)

## Verified OK (previous agent)
1. BUG_425/472 signed links: file/route.ts accepts ?token=&exp= (HMAC over employeeId|docId|versionId|exp, 10 min TTL);
   link endpoint .../file/link mints it; tracker ViewDocButton fetches link then navigates a new tab
   (popup-safe); used by Documents card + Document Versions modal. HMAC verified: valid / wrong doc / wrong version / expired / missing.
3. BUG_422/454 activation gate: PATCH activate -> 400 {code, pendingSections} unless tenant-required employee
   sections verified + branch + manager; button "Approve & Activate" disabled with tooltip (activationPending from GET).
   NOTE: required keys = employee sections enabled in Settings > Invite (default: Personal, Address, Bank,
   Emergency, Documents) — requiring all 8 would deadlock joiners HR never asked to fill them; Overseas optional.
4. BUG_415 verify_all skips + verified/skipped lists. 5. BUG_471 per-document Verify/Needs Correction + API.
6. BUG_427/470 detail rendering. 7. BUG_424/474 labels, 8-section copy, lifecycle-based badges.
9. employees/page.tsx Onboarding Progress = 8 sections. 10. BUG_423 versions modal incl. uploaded-by.

## Completed in this pass
- tracker page: Joiner.photoUrl typed (TS2339), banner hides counts until refreshed rows load (BUG_420),
  verify_all banner/toast now lists concrete skip reasons (BUG_415).
- employees/page.tsx: removed "Personal Email" column (not in /api/employees GET); doc status type fixes (TS2345);
  doc tone parity with tracker (Superseded gray, Needs Correction red); deriveLifecycle honours lifecycle keys in legacy `status`.
- file/route.ts: regex `s` flag -> [\s\S] (TS1501).

## Checks
- eslint on all touched files: clean. tsc: no errors in owned files (only pre-existing emp-ui.tsx TS1117 remain).
- Live HTTP check not possible (test-repo dev server not listening); HMAC + route auth paths verified by code review.
