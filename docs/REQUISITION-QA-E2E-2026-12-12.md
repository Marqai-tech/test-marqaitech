# Requisition QA E2E Run — 12 Dec 2026

## Purpose and environment

- **Purpose:** Walk the Recruitment requisition flow with clearly labeled QA data and verify approval routing and recruiter handoff.
- **Environment:** Local app at `http://localhost:3000`, isolated QA tenant `3boxes-recruitment-qa`, company **Tech Globe**.
- **Requester session used:** Madhuri, **Tenant Admin**.
- **Important limitation:** The approvals below were completed in the Tenant Admin session. This run verifies that the configured steps advance, but it does **not** verify that a separate HR approver and Finance approver can each sign in and approve only their own step. A second run using role-specific accounts is required for that.
- **No credentials or tokens belong in this report.** Use the QA account credentials already managed for the test environment.

## Requisition submitted

Created **REQ-0001 — Junior Software Developer** from **Recruitment → Requisitions → Raise Requisition**.

| Form field | Value entered / observed |
|---|---|
| Department | Software Development — Tech Globe |
| Designation / position | Junior Software Developer |
| Position type | New |
| Vacancies | 1 |
| Employment type | Full-time |
| Experience | 1–3 years |
| Required skills | SQL, Python, SQL Server, Databricks |
| Qualification | B.Tech |
| Salary budget | 800000–1200000 INR per year |
| Priority | Medium |
| Hiring manager | Manoj (shown on the recruiter’s requisition summary) |
| Hiring justification | “QA E2E test: validate Software Development requisition approvals and recruiter handoff.” |
| Interview plan | Technical Round 1 (Technical), HR Round (HR) — defaults shown in the form |
| Tentative joining date | Blank (displayed as — after submission) |
| Location / shift | Blank (displayed as — after submission) |

The form initially displayed an empty department selector. After reopening the department selector, the configured departments loaded and **Software Development** could be selected. This is worth retesting as a page-load timing issue.

## Actions completed and observed states

1. **Submit requisition:** REQ-0001 was created and showed **Step 1 · Submitted**.
2. **HR approval step:** The detail page showed “Your approval is needed — HR Approval (as HR).” Approve was used. The history recorded **Approved by Madhuri** and the next step became **Finance Approval**.
3. **Finance approval step:** The detail page showed “Your approval is needed — Finance Approval (as Finance).” Approve was used. The history recorded **Approved by Madhuri** and the page reached **Fully approved**. The app also displayed a “Cannot approve: current status is budget_approved” message after an extra approval attempt; the requisition itself remained fully approved. This indicates the completed request cannot be approved again, as expected, but the duplicate-action message should be reviewed separately.
4. **Assign recruiter:** **Amrutha Marqaitech (`amrutha@marqaitech.com`)** was selected and assigned.
5. **Verify recruiter handoff:** Signed in as Amrutha and opened **Recruitment → Post Jobs**. The page showed **Assigned to you · 1 open**, with **Junior Software Developer / REQ-0001**, and a **Post job** action. The dashboard also showed the assignment notification.
6. **Build the job advert:** Opened the requisition in the Post Job wizard. The form had a generic advert template that described a junior developer as a senior/lead role, so the editable advert text was rewritten to fit the approved Junior Software Developer role. The four skills from the requisition were retained. The advert copy used Tech Globe as the company and described the 1–3-year role, responsibilities, basic and preferred qualifications, and a neutral inclusion statement.
7. **Review candidate preview:** Confirmed the preview showed the role title, Software Development department, Hybrid work type, Full-Time, one opening, 1–3 years, all four skills, advert sections, and the chosen pay-display option. The approved location was blank, so the candidate preview showed `—`. Salary was left hidden; candidates see “Competitive salary.” The preview displayed no external portal publishing or cost.
8. **Publish:** Published to **Company careers page** with **Right away** selected. The publish page showed ₹0, no external portals, and no second approval required because REQ-0001 was already approved. Result: **“Junior Software Developer” is live on 1 channel**, Job ID **JOB-REQ-0001**, channel **Live · 1 of 1 synced**. The live snapshot showed **0 views, 0 applications, 1 channel** at verification time. The page states applications will flow into Candidates automatically and the hiring manager and recruiter were notified.

Current local review URL: `http://localhost:3000/recruitment?tab=jobs&single=jobs` (signed in as the assigned recruiter).

## What this run proves

- Requisition form can submit with the listed software-role data.
- Configured two-step workflow advanced through HR then Finance to fully approved.
- A fully approved requisition can be assigned to a recruiter.
- The assigned recruiter can see the requisition in **Post Jobs** and has a **Post job** action.
- The recruiter can tailor the generated advert, preview it, and publish it to the company careers page.
- The published job is visible on the QA company careers channel and is assigned Job ID `JOB-REQ-0001`.

## What this run does not prove

- That HR and Finance users can each approve from their own accounts, and cannot approve another role’s step.
- Candidate account creation, application submission, duplicate detection, and appearance in Find Candidates.
- Candidate apply, screening, interview, offer, preboarding, onboarding, or employee activation.
- Whether notifications or email delivery were received by each role.

## Next run: verify approvals with the correct role logins

REQ-0001 is already fully approved, so **do not reuse it to test pending approval permissions**. Create a second clearly labeled QA requisition (for example, **Junior Software Developer — Role Approval E2E QA**) and use this sequence:

1. Sign in as the requester/hiring manager or permitted requisition creator. Raise the QA requisition using the same fields above, with a distinct title or justification so it is easy to identify. Submit it.
2. Sign out. Sign in with the configured **HR approver** test account. Open **Recruitment → Requisitions**, find the new request, and confirm the page identifies **HR Approval** as the required step. Approve it with a short QA comment. Verify that the request advances to **Finance Approval**.
3. Sign out. Sign in with the configured **Finance approver** test account. Open the same request and confirm it identifies **Finance Approval** as the required step. Approve it with a short QA comment. Verify that the request becomes **Fully approved**.
4. If there is a configured final approver beyond Finance, verify that the next role receives the request and complete that step under that role’s own account. The observed flow for REQ-0001 had two steps only: HR → Finance.
5. Sign in as the assigned recruiter, open **Post Jobs**, and verify the request appears under **Assigned to you**. Continue only after the role-specific approval evidence is captured.

For each role, record the account’s role label, the visible pending step before action, the actor in approval history afterward, the resulting status, and any denied-action result when testing an account that should not approve that step.

## Data cleanup

REQ-0001 and JOB-REQ-0001 are QA data in the isolated QA tenant. REQ-0001 is fully approved and assigned to Amrutha; JOB-REQ-0001 is live on the local QA company careers page. Leave them available for review unless the QA owner asks to unpublish/remove them. Do not delete them as part of this report.
