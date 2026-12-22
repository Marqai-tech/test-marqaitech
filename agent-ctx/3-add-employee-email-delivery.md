# Add-employee invitation email never delivered (user bug report, 2026-12-22)

## Reported symptom
"when adding new emp it not sending email" — HR adds an employee, the
joiner's invitation email never arrives.

## Root causes found (code-level, proven)
1. **Resend-sandbox false success (the silent killer).** `src/lib/email.ts`
   reports `success: true` when the Resend SANDBOX sender
   (onboarding@resend.dev) accepted the message — but the sandbox can only
   deliver to the Resend account owner's mailbox, never to the new
   employee. `usedFallbackFrom: true` + `sandboxWarning` were returned, yet
   every consumer treated bare `result.success` as "delivered":
   - POST /api/employees (Add Employee → "Send now") → UI showed GREEN
     "Invitation email delivered" while the joiner got nothing.
   - /api/lib/scheduled-invitations → deliveryStatus 'delivered' on rows
     that never reached the recipient.
   Likely trigger on production: RESEND_FROM_EMAIL points at an unverified
   domain → primary send rejected → sandbox fallback "succeeds".
   (Provider state evidence: SMTP env relay md-in-59.webhostbox.net accepts
   250 OK but blackholes external recipients — Task 142 + 2026-11-25 OTP
   incident notes — so Resend is the only viable external provider and its
   domain MUST be verified.)
2. **"Resend Invitation" never emailed anyone (deterministic).**
   POST /api/employees/invitations only marked
   `deliveryStatus: 'queued'` and returned the link — there was NO email
   send and NO queue consumer. The comment admitted it: "In production, an
   email-sending job would pick this up." So when the initial send failed,
   HR's resend button delivered nothing, forever.

## Fixes
- **POST /api/employees** (add flow): sandbox fallback (`usedFallbackFrom`)
  now counts as NOT delivered → red banner + actionable guidance
  ("verify your domain at resend.com/domains, set RESEND_FROM_EMAIL")
  instead of the false green "delivered". Tenant-channel fallback attempts
  are also sandbox-checked (ChannelEmailResult extended with
  usedFallbackFrom/sandboxWarning).
- **POST /api/employees/invitations** (resend / HR send): now REALLY sends
  the invitation email through the same provider chain (sendEmail →
  sendTenantEmail fallback), writes honest deliveryStatus/deliveryError,
  returns `emailSent`/`emailError`/`message` to the UI. Resend template
  omits the temp password (never re-emailed) and includes the onboarding
  link + login URL + "Forgot Password" hint.
- **src/lib/invitation-email.ts**: `tempPassword` is now optional —
  credentials block + intro sentence render conditionally; the
  add/scheduled flows render byte-identical to before.
- **src/lib/scheduled-invitations.ts** (cron sends): same sandbox honesty
  fix — deliveryStatus 'failed' + warning instead of false 'delivered'.
- **Add Employee UI**: resend button toasts the real outcome
  ("email delivered to X" vs "Resend did NOT deliver: <reason>").

## Verification
- bunx tsc --noEmit: 0 errors in all changed files.
- bunx eslint: new/changed lines clean; remaining errors are pre-existing
  file baselines (84 in employees/route.ts etc., unchanged by this work).
- bun smoke test of the template: 8/8 PASS (credentials render with
  password, omitted without; link + employee id + hint present).
- Deploy: pushed to main → GitHub Actions "Deploy LIVE" → Vercel prod
  (aliased to test-marqaitech-mocha.vercel.app) — verified via Vercel API.

## Admin action still required (provider-level, cannot be fixed in code)
Deliverability to arbitrary external inboxes needs ONE of:
1. A verified sending domain in Resend (resend.com/domains) +
   RESEND_FROM_EMAIL on that domain — recommended; or
2. A working external SMTP relay (the current webhostbox relay does not
   deliver externally).
Until then, the UI now says exactly what failed instead of faking success.
