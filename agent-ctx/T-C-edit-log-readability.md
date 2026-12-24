# T-C — Employee Edit Log readability (HRMS_BUG_528-531)

Agent: T-C (edit-log readability)
Repo: /home/z/test-marqaitech
Files owned & changed (only these two were touched):
- `src/app/api/employees/edit-log/route.ts` (rewritten formatter, ~810 lines)
- `src/app/(dashboard)/employees/edit-log/page.tsx` (renderer, ~245 lines)

Not touched (verified): `/api/users/route.ts` and `/api/users/[id]/route.ts` do NOT exist
(`/api/users/` contains only a read-only `profile/` listing route with no audit writes), so
BUG_529 step (a) was N/A. The actual role-change audit write lives in
`src/app/api/employees/[id]/route.ts` (action `UPDATE_EMPLOYEE`, details
`Updated employee <code> (role: <role>)`) — outside my owned files, handled via
detection + rendering per BUG_529 step (b) instead.

## Key discovery

The Edit Log page previously fetched `/api/employees/audit-log` (which passes raw
`details` through and falls back to `details` as fieldLabel — the source of the raw
JSON in the UI). All BUG_528-531 fixes are specified for the edit-log route, so the
page was switched to consume its namesake role-scoped API `/api/employees/edit-log`.
This does NOT regress BUG_450/451 (the old 403 came from `/api/super-admin/audit-logs`,
verified via git history; the edit-log route scopes employees to their own record and
admins to the tenant, no 403 path — non-admin roles are now auto-scoped like
audit-log's ADMIN_ROLES list).

## Changes per bug

### BUG_528 (transfer rows show raw JSON + db ids)
Route: detects transfer rows (`*_TRANSFER_*` actions, or details containing
'transfer request' / 'transferId'). Extracts the employee cuid + dept/desg/branch
ids from the audit details (regex `dept\s+([a-z0-9]{10,})` etc., so words like
"unchanged"/"N/A" and codes like TECH-078 never match), then resolves names via
batch db lookups: `employee` (name + `employeeId` code), `department.name`,
`designation.title`, `branch.name`. Where the details only carry a `transferId`
(APPROVE/REJECT rows), the `Transfer` row (raw-SQL table, schema-less in prisma)
is loaded to get old -> new ids; CREATE rows bind the latest Transfer row for that
employee within a 15-minute window. Emits
`{ employeeName, employeeCode, summary, changes: [{ field, from, to }] }`
(Department / Designation / Branch, plus Grade / Revised CTC for promotions).
Page: renders a Transfer badge + summary line + per-change rows
`Department: <s>old</s> -> <span class="new-v">new</span>`; Employee column shows
`Name · TECH-078`. No raw JSON or cuids anywhere in the UI.

### BUG_529 (role changes unreadable)
Route: `UPDATE_EMPLOYEE` rows matching
`/Updated employee (\S+) \(role: ([a-z0-9_]+)\)/` and `EMPLOYEE_ROLE_SET` rows
(`Employee <code> - <name> intended role: <role>`) become `kind: 'role_change'`
entries with `oldRole` / `newRole` / `privilegeChange: true`. The previous role is
recovered from the employee's earlier role audit row (`findFirst` on the code +
`(role:` marker, ordered by createdAt desc). Summary text:
`Role changed for <name> (<code>): <old> -> <new> by <actorEmail>` (actor resolved
from the AuditLog `user` relation / batch user lookup).
Page: dedicated 'Role change' entry — red `Role change` badge + amber
`Privilege change` badge, old-role -> new-role chips, and the inline note
"Privilege change — role updates take effect only after approval." A pager-level
note was added too: "Role changes are privilege changes and require approval before
they take effect." (text only; the approval flow itself is out of scope).

### BUG_530 (Reference column)
Page: Reference column removed from the table and from the CSV export headers.
Route: the `reference` field was removed from the API response (`requestId` kept
as data; the only other consumer of this API, the employee-detail drawer in
`employees/page.tsx`, stores but never renders these entries).

### BUG_531 (profile photo path / base64 fills the row)
Route: any old/new value that looks like `data:...base64` or a long path (>300
chars with slashes) is sanitized — photo values collapse to `'uploaded'`, short
http(s) URLs are kept as-is, oversized non-photo values truncate to 140 chars.
Photo rows (`profilePhoto`/`avatar` fieldName, photo/avatar mentions in details,
or media-looking values) become `kind: 'photo'` with field 'Profile photo' and a
`photoUrl` thumbnail link `/api/employees/<id>/photo?token=...` (mirrors the
existing `employeePhotoApiPath` pattern for `<img>` tags) whenever the row can be
bound to an employee record. Update-Request-sourced photo rows flow through the
same formatter (no other page touched).
Page: renders "Profile photo updated" + a 36px `<img>` thumbnail when a photo URL
exists, else a green 'Photo updated' chip — base64/path data never reaches the DOM.

## API shape (kept intact)

`GET /api/employees/edit-log?scope=&employeeId=&limit=&offset=` preserved
(clamps limit <= 200, offset >= 0, same 401s, same prisma/raw-SQL fallback); a
`days` filter was added so the page's date-range filter keeps working after the
endpoint switch. Response: `{ logs: [{ id, timestamp, action, kind, changedBy,
employeeId, employeeName, employeeCode, section, field, oldValue, newValue,
reason, requestId, approvalStatus, source, summary?, changes?, oldRole?, newRole?,
privilegeChange?, photoUrl? }], count, offset, limit }`.

UI note: the separate Old/New columns were merged into one 'Change' column — a
transfer row carries multiple field changes (Department/Designation/Branch), which
cannot fit single Old/New cells; plain changes still render `field: old -> new`
inline with the same emp-styles classes (`muted`, `new-v`, badges, chips).

## Verification

- `bunx eslint --no-warn-ignored src/app/api/employees/edit-log/route.ts "src/app/(dashboard)/employees/edit-log/page.tsx"` → exit 0, zero errors/warnings
  (the old route file had 5 `no-explicit-any` errors; now clean and fully typed).
- Scoped `tsc --strict --noEmit` of the route with stubbed `next/server` /
  `@/lib/*` declarations (global tsc OOMs on this repo) → exit 0.
- No commit/push performed (per instructions).
