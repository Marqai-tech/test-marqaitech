# WP-B (Task ID: 5-b) — Employee Settings runtime integration (BUG 501 / 504 / 505)

Agent: WP-B (parallel with WP-A on Add-Employee create path)
Repo: /home/z/test-marqaitech

## Files changed (exactly the assigned list; email.ts NOT needed — used existing sendEmail)

1. `src/app/api/employees/invite/route.ts`
2. `src/app/api/employees/invitations/route.ts`
3. `src/app/api/employees/credentials/route.ts` (POST only; PUT unchanged)
4. `src/lib/scheduled-invitations.ts`
5. `src/app/(dashboard)/employees/_empui/sections-settings.tsx` (MapCompanySettings only; LoginCredSettings untouched as instructed)

## BUG_504 — Username format drives the username

Rule implemented inline in all four send paths (defaults to 'Employee Code' = DEFAULT_LOGIN_CREDENTIALS.usernameFormat when rules are unreadable):
`username = (format === 'Employee Code' && employeeId) ? employee.employeeId : loginEmail`

- invite route: `usernameFor()` helper; `username` passed to dispatchEmployeeInvitation; User account email stays loginEmail (never a non-email); per-result `username` added.
- invitations route (resend): same rule for both primary + tenant-fallback email builders; response now also returns `username`.
- credentials route POST: `usernameFor(emp.employeeId, emp.email)` added to every result entry (password_reset / account_created / linked_and_reset / failed variants) + `summary.usernameFormat`. User.email still = emp.email.
- scheduled-invitations: username = employee code per format, else linked User.email, else recipient.

## BUG_501 — Sent email identical to preview with real values

- scheduled-invitations: `tempValidity` now from `rules.loginCredentials.tempValidity` (was a silent null), `sections` from `rules.invite.sections` (was absent), expiry days from the invitation's own remaining validity with `rules.invite.expiryDays` as fallback when the row is malformed. Tenant row (id+name) hoisted once per sweep; rules loaded once via getEmpModuleRules. Scheduling semantics unchanged (same due query, decrypt, send-once, wipe scheduledPwdEnc, delivery + audit).
- invitations route (resend): link-only variant preserved (no tempPassword → model renders "Your Login Details" without a Password row); resend email now also carries `sections` + `completeBy` (from prefs) so it matches the original send/preview. onboardingLink/loginUrl/employeeId were already real — verified.
- invite route: was already passing settings values — verified; no nulls anywhere.
- grep confirms zero `tempValidity: null` / `sections: null` leftovers in src.
- Template untouched (shared builder == preview; invitation-email.ts / invitation-sender.ts not modified).

## BUG_505 — Settings drive runtime behavior

- initialPassword 'HR sets manually': invite route returns 400 "Initial password must be provided by HR (Login Credentials setting)" when no customPassword; auto mode keeps policy-based/random generation.
- sendWhen: manual / don't-send variants ('Manually by HR'; defensive: contains 'manual' / "don't send" / "do not send") gate the invite route when the body has NO explicit send flag (`send` / `sendNow` / `forceSend: true`): per-result `sendTimingSkipped: true` + clear error text "Invitation not sent — Employee Settings send timing (...)", top-level `response.settingsNotice`, `summary.skippedSendTiming`. Explicit send flags are always honoured (never blocks an explicit HR action). Automatic variants ('On employee creation', 'On date of joining', 'After onboarding approved') unchanged.
- copyToManager (invite route only; WP-A owns the create path): after a REAL delivery, if the employee has a reporting manager with an email, a short FYI (subject 'Invitation sent to <employee name>', no password) goes out via sendEmail; try/catch — never fails the request; `result.managerCopied` + `summary.managerCopiesSent`.
- autoCreate=false (invite route): skips User create/update entirely (no password reset), invitation still dispatched link-only (no tempPassword), `result.autoCreateSkipped` + `response.autoCreateNotice` + `summary.autoCreateSkipped`.
- MapCompanySettings: 'Company' level row removed from the editor (levelsUi filter on MAP_LEVELS; Plant, Branch, Department, Sub Department, Cost Center remain; Department locked). Payload integrity kept: any levels update still sends `Company: 1` (mandatory) so the PUT shape (generic object guard — no Company-key requirement in /api/employee-module/config PUT) and the server-side Company auto-satisfy stay valid. Card sub-text updated.

## Shared contract notes for other agents

- dispatchEmployeeInvitation / invitation-email.ts untouched — backwards compatible; optional params only used through existing fields.
- employee-creation-prefs read defensively in invitations route: `(prefs as { loginEmailChoice?: string } | null | undefined)?.loginEmailChoice` — falls back to personal-first when WP-A's key is absent.
- invite route body gains optional `send` / `sendNow` / `forceSend` booleans (all optional; absent = settings gate applies).
- Response payloads only gained additive fields: results[].username / sendTimingSkipped / managerCopied / autoCreateSkipped; summary.skippedSendTiming / autoCreateSkipped / managerCopiesSent / usernameFormat; top-level settingsNotice / autoCreateNotice; invitations POST username.

## Risks / follow-ups

- Joiners page (`/employees/joiners`) does not yet render settingsNotice / username — response flags are ready; UI wiring can be done by the main agent (page not in WP-B's file list). Until then, a fully-gated batch toasts the per-result error text (clear message).
- With 'HR sets manually', the joiners page has no password input, so Send Invites returns the clear 400 until the caller passes `password` (or an explicit send flow is added) — per spec.
- 'On date of joining' / 'After onboarding approved' sendWhen variants remain immediate on this route (explicit HR action from the joiners page); full date-gated scheduling stays with the scheduled-invitations mechanism.
