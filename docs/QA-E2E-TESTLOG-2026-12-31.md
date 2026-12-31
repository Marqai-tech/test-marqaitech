# HRMS E2E QA Test Log — 2026-12-30 → 2026-12-31
Live: https://test-marqaitech-nine.vercel.app/ (new Vercel project since 2026-12-31 — previous URLs test-marqaitech-mocha/marqai1 team are 402-blocked/retired)

## QA Accounts (password Test@1234 for all)
| Role | Account |
|---|---|
| HR / Tenant Admin | madhuri@marqaitech.com |
| Finance approver | manoj@marqaitech.com (role=finance) |
| Recruiter | mohith@marqaitech.com, amrutha@marqaitech.com |
| Interviewer | mallesh@marqaitech.com (manager), meera.iyer@marqaitech.com, shaiksiraj@marqaitech.com |
| IT Admin | itadmin@marqaitech.com |
| Employee | ananya@marqaitech.com |
| Vendor Admin | ravi.kumar@truthcheck-verify.com |
| Vendor Employee | deepa.rao@truthcheck-verify.com |
| Candidate | manoj23434@gmail.com (candidate portal) |
| Test email recipient | manoj23434@gmail.com |

Email limitation (recorded): Resend is in sandbox mode — delivers ONLY to the
account-owner address manoj23434@gmail.com. All other external recipients get
the message mirrored into their internal Collaboration → Email inbox instead.

## Module 1: Recruitment

### 1.1 Requisition
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 1.1.1 | HR (Madhuri) | /requisitions | Raise Requisition — dept Software Development (Tech Globe), Sr Software Developer, 2 openings, FT, 3-5y, React/Node, B.E., 12-18 LPA, High, 15-Feb-2027, HM Shaik Siraj, justification | Form accepts all fields, journey UI visible | Form renders 4 sections; draft autosave; fields accepted | PASS |
| 1.1.2 | HR | /requisitions | Submit same position as active REQ-0002 (Sr Software Developer) | Duplicate rejected with clear message | HTTP 409 + toast "An active requisition already exists for this position. Please review the existing requisition before creating a new one." | PASS |
| 1.1.3 | HR | /requisitions | Change designation → Technical Interviewer; submit | REQ-0011 created, status Submitted, appears in list | HTTP 201; list shows "REQ-0011 raised 30 Dec · by Madhuri"; detail shows Step 1 · Submitted + history entry | PASS |
| 1.1.4 | HR | REQ-0011 detail | Approve (HR) | Advances to Finance tier; history updated; finance notified | Banner → "Finance Approval (as Finance)"; history "HR Approved — next: Finance Approval"; in-app + email notifications dispatched to finance users (mirrored to internal inbox; Resend sandbox limits external delivery — see limitation) | PASS |
| 1.1.5 | Finance (Manoj) | Dashboard | Login as manoj@marqaitech.com | Sees "Budget approval needed: Technical Interviewer" notification | Notification visible on dashboard | PASS |
| 1.1.6 | Finance (Manoj) | /requisitions | Open requisitions list to approve | Finance reaches budget-approval list | **BUG-001: redirected to /my-profile by self-service path guard (roleAccess.ts isSelfServicePathAllowed)** | FAIL → FIXED (a540efc/cfe5ffe) |
| 1.1.7 | Finance (Manoj) | /requisitions | Retest after deploy | Finance sees "💰 Budget approvals (1)" + REQ-0011 | PASS — chip visible, REQ-0011 listed | PASS |
| 1.1.8 | Finance (Manoj) | REQ-0011 detail | Approve (Finance) | Fully approved, history complete | "Fully approved · Finance Approved — all 2 approval steps complete" (Manoj, 7:17 am); order: Submitted 6:52 → HR 6:53 → Finance 7:17 | PASS |
| 1.1.9 | HR (Madhuri) | REQ-0011 detail | Assign recruiter (Mohith Kumar) | Recruiter owns requisition | Button flips to "Reassign recruiter — Recruiter assigned, they now own this requisition" | PASS |
| 1.1.10 | — | Notifications | Recruiter + hiring manager notified | In-app + email | In-app ✓; email SENT: "New Job Requisition Assigned to You – REQ-0011" (mohith@), "Requisition Approved & Recruiter Assigned – REQ-0011" (shaiksiraj@) | PASS |

### 1.2 Job Posting
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 1.2.1 | Recruiter (Mohith) | Dashboard | Login | Sees assignment notification | "New Job Requisition Assigned to You – REQ-0011" with title/openings/requester/dept | PASS |
| 1.2.2 | Recruiter | /requisitions REQ-0011 | Create job posting | Draft inherits requisition details | "Post this job REQ-0011": Technical Interviewer · Software Development · 12-18 LPA pre-filled; role template advert drafted | PASS |
| 1.2.3 | Recruiter | Post-job flow | Complete responsibilities, requirements, work type Hybrid, skills | Advert renders sections | Sections filled; preview shows candidate view; NOTE: literal \n in my CLI input — data repaired in DB (NOT an app bug; composeAdvert/parseAdvert handle real newlines correctly) | PASS |
| 1.2.4 | Recruiter | Preview → publish | Publish to Company careers page | Job live; notifications | ""Technical Interviewer" is live on 1 channel"; Live snapshot; HM + HR notified | PASS |
| 1.2.5 | Public | /careers | Find the job | Technical Interviewer visible with Hybrid/FT/2 openings/advert | Visible among 4 open positions, full advert in dialog | PASS |

### 1.3 Candidate Application
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 1.3.1 | Candidate | /careers | Apply for Technical Interviewer | Registration form | Create Candidate Account with job summary | PASS |
| 1.3.2 | Candidate | Register (manoj23434@gmail.com) | Duplicate guard (seeded row) | 409 on duplicate | 409 duplicate — correct; removed seeded row to test real flow | PASS |
| 1.3.3 | Candidate | Register | Create account + verify email | 6-digit OTP email | OTP email SENT to manoj23434@gmail.com ("Verify your 3Boxes candidate account", code in metadata) | PASS |
| 1.3.4 | Candidate | Verify | Enter OTP 727519 | Account activated | "Verify & Continue Application" → careers with apply panel; account active | PASS |
| 1.3.5 | Candidate | Apply drawer | Upload resume (txt), fill name/phone/salary/cover, 4 consents + AI ack | Resume parsed + auto-fill | "Loaded: test_resume_manoj.txt" + "Auto-filled your details from the resume"; skills extracted (React.js, Node.js, Typescript, System design) | PASS |
| 1.3.6 | Candidate | Apply drawer | Submit Application | Application created | JobApplication row: status=applied, resume stored, salary 18 LPA | PASS |
| 1.3.7 | Candidate | /candidate-portal/dashboard | Track progress | Stage timeline | "1 application · 0 interviewing · 0 offer stage"; progress Applied→Screening→Shortlisted→Interviews 0/2 (from requisition plan!)→Offer | PASS |
| 1.3.8 | Recruiter | Find Candidates | Application against correct job | Manoj QA · Technical Interviewer · Applied | Visible with skills, Move to Screening action; counts TOTAL 1 / NEW 1 | PASS |

### 1.4 Screening and Shortlisting
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 1.4.1 | Recruiter | Find Candidates | Move to Screening | Status Screening | Toast "Manoj QA moved to Screening"; chip + next action Shortlist | PASS |
| 1.4.2 | Recruiter | Candidate profile | Review resume, pipeline view | Full profile with resume | PIPELINE Applied→Hired; resume on file (View/Download); Applied To; contact; skills | PASS |
| 1.4.3 | Recruiter | Candidate profile | Shortlist | Status Shortlisted | Chip Shortlisted; "next step: Interview stage" | PASS |
| 1.4.4 | Recruiter | Candidate profile | Move to Interview | Status In Interviews | Chip "In Interviews"; next action "Move to Offer"; scheduling hint | PASS |
| 1.4.5 | Candidate | Portal dashboard | Portal reflects stage | Interview Stage shown | Status "Interview Stage"; progress: screening complete, selected for interviews | PASS |


### Bugs
- **BUG-001** (FIXED, commit cfe5ffe): `role=finance` in SELF_SERVICE_ROLE_KEYS → layout guard redirected finance approvers to /my-profile; budget approval unreachable. Fix: isSelfServicePathAllowed() now accepts role; finance/finance_admin allowed to /requisitions*. Server-side scoping unchanged.

## Module 6: Email notes so far
- Requisition HR-approval email → finance users: isEmailSent=false externally, NotificationDelivery=email status=mirrored (Resend sandbox + SMTP circuit). In-app notifications sent.
- Earlier requisition emails (05:33–05:51 to mallesh@marqaitech.com) DID deliver externally (isEmailSent=true) — provider works when circuit closed & recipient allowed.

## Module 2: Interview Management

### 2.1 Schedule Interview
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 2.1.1 | Recruiter | /interviews board | Pipeline board | Candidate in "Round 1 ready" after shortlist | Manoj QA in "Round 1 ready" with "Schedule R1 →" | PASS |
| 2.1.2 | Recruiter | /schedule-interview | Candidate+dept+round auto | Dept/round from job plan | "Software Development · AUTO; Round 1 Of 2 · AUTO; Technical Round 1" | PASS |
| 2.1.3 | Recruiter | /schedule-interview | Panel from department | Only same-dept members | 16 Software Development members listed; availability check per date | PASS |
| 2.1.4 | Recruiter | Scheduler | VIDEO round: 6-Jan-2027 10:30, 60min, link, instructions, confirm-by/feedback-due | Scheduled | Toast "Interview scheduled — Round 1. Panel invited; candidate emailed once every interviewer accepts"; status scheduled; round 1 | PASS |
| 2.1.5 | — | Notifications | Panel invites | Both panel notified | ananya.r@boxes.com + inviteflow: in-app sent; email mirrored (non-owner domains — recorded limitation) | PASS |
| 2.1.6 | Interviewer (Ananya) | /my-interviews | Invite visible with reply actions | Accept/Decline/Request new time | "Manoj QA · technical R1 · Reply needed · Accept invite / Decline / Request new time" | PASS (after BUG-003 fix) |
| 2.1.7 | Interviewer (Ananya) | My Interviews | Accept invite | Panel member accepted | InterviewPanelMember.status=accepted, respondedAt recorded | PASS |
| 2.1.8 | Interviewer (inviteflow) | My Interviews | Accept invite | 2nd acceptance | accepted; full acceptance → HR notified "Interview Accepted (2/2): Manoj QA" (in-app to HR/admins) | PASS |
| 2.1.9 | Candidate | Portal Interviews | Candidate emailed + sees interview | Email after full acceptance; portal card | Email SENT "Your interview update"; portal shows "Pending Confirmation · Technical Interview · Round 1 of 2 · Video · 6 Jan 10:30 · Join link · Accept/Reschedule/Withdraw" | PASS |
| 2.1.10 | Candidate | Portal | Accept interview | Confirmed | candidateResponse=confirmed; portal "Confirmed — Interview accepted! You are confirmed." | PASS |
| 2.1.11 | Recruiter | Scheduler | ONSITE round: 7-Jan 14:00, onsite + address/room | In-Person booking | "In-Person · 3Boxes Tech Park — Block B, Floor 4, Conference Room Infinity" on card | PASS |

### 2.2 Reschedule
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 2.2.1 | Recruiter | /interviews/[id]/reschedule | Reschedule = cancel+rebook with mandatory reason | Reason required; candidate+panel notified; history kept | "Cancelled with the reason: 'Candidate asked for a different week — panel load that day'"; old row status=cancelled with cancelReason preserved; fresh booking flow | PASS |
| 2.2.2 | Candidate | Portal interviews | Request new time (≥24h out) | Request stored + HR notified | candidateResponse=reschedule_requested + reason stored. **BUG-006: HR notification silently dropped (JobApplication has no tenantId → createNotification('') failed swallowed)** → FIXED (93834e4) | FAIL → FIXED |
| 2.2.3 | Candidate | Portal | Reschedule < 24h before interview | Rejected with clear message | HTTP 400 "Strict rule: interviews can only be rescheduled at least 1 day before the scheduled time. Please contact HR directly for same-day changes." (RESCHEDULE_WINDOW_CLOSED) | PASS |
| 2.2.4 | Recruiter/HR | ATS candidate profile | Previous schedule in history | Cancelled round visible | Profile "Interviews & Panel (2)": 6-Jan Online Cancelled (panel accepted) + 7-Jan Offline Scheduled | PASS |
| 2.2.5 | — | UX note | Candidate reschedule request UI | Proper form | Uses raw window.prompt() — functional but poor UX (recorded as remaining issue UX-1) | NOTE |

### Bugs found in Module 2
- **BUG-003** (FIXED, 8024e9c): ESS-locked (pending-onboarding) panel member redirected from /my-interviews → could never accept → candidate email gate dead-ends. Fix: allowed /my-interviews page + interview GET/PATCH + accept-decline POST on ESS allow-list (server-side panel checks unchanged).
- **BUG-006** (FIXED, 93834e4): candidate respond route resolved tenant via nonexistent JobApplication.tenantId → all candidate confirm/reschedule/withdraw HR notifications silently dropped + ack email lost tenant context. Fix: COALESCE tenant from recruiter user / candidate user / panel member user.

### 2.3 Interview Feedback
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 2.3.1 | Interviewer | /my-interviews | Feedback button before end | Shown but DISABLED until interview ends | Detail page: "Open feedback form →" disabled=true while scheduled/in_progress (canFeedback only when status=completed) | PASS |
| 2.3.2 | Interviewer | Session page | Start interview (at/after time) | Status in_progress | "In progress"; Start → End controls | PASS |
| 2.3.3 | Interviewer | Session page | End interview | Status completed; feedback unlocks | "Completed · Ended 30 Dec 8:18 am"; feedback enabled; auto-opens form | PASS |
| 2.3.4 | Interviewer | Feedback form | Rating 4 + Hire + 6 evaluation areas + strengths/concerns/notes + submit | Feedback saved | **BUG-007: POST 403 NOT_ACTIVATED (middleware ESS gate) — ESS-locked panel member could never submit** → FIXED (8262b60). After deploy: feedback row persisted (rating 4, hire, all fields) | FAIL → FIXED |
| 2.3.5 | Recruiter | Decision page | Panel feedback visible to HR | Full form visible | "Panel feedback review — Round 1: Ananya R · 4/5 · hire · all areas + notes" | PASS |

### 2.4 Feedback Approval
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 2.4.1 | Recruiter | /interviews/decision/[appId] | Decision "Next Round" + reason + next-round date | Recruiter can't decide directly — routed to configured chain | "sent for approval — the configured approver chain will sign it"; InterviewFeedbackApproval pending Tier 1 | PASS |
| 2.4.2 | — | Notifications | Tier-1 approvers notified | Approver receives request | "Interview Decision Approval Required" to hr_admin + tenant_admin users | PASS |
| 2.4.3 | Recruiter (API probe) | — | Duplicate decision while pending | Rejected with clear code | 400 FEEDBACK_APPROVAL_PENDING "A decision request for this interview is already pending approval." | PASS |
| 2.4.4 | HR (Madhuri) | Decision page | Approve Tier 1 (+comments) | Advances to Tier 2 | "Tier 1 approved — now waiting on Tier 2"; tierHistory entry with comments | PASS |
| 2.4.5 | HR (Madhuri) | Decision page | Approve Tier 2 (final) | Decision executes automatically | status=approved; **Round 2 (HR) auto-created 12-Jan 11:00 scheduled**; recruiter notified "Interview Decision Approved — Executed" | PASS |
| 2.4.6 | HR (API probe) | — | Reject at Tier 1 (disposable hold request) | Request rejected; decision NOT executed; recruiter notified | status=rejected; "Interview Decision Request Rejected" to recruiter | PASS |

### 2.5 Dynamic Approval Configuration
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 2.5.1 | HR | /recruitment/workflow-config → Interview Feedback Approval | Edit chain (Tier1 HR Admin, Tier2 Finance), save | Saved and applied immediately | RecruitmentWorkflowConfig row updated (enabled, tiers persisted); "Saved configuration applies immediately" | PASS |
| 2.5.2 | HR | Decision page | Pending request stage/approver display | Current stage + assigned approver visible | "Decision 'next round' awaiting approval — Tier 1 (HR Admin Approval) · Requested by Mohith · chain: 1. HR Admin → 2. Tenant Admin — nothing applied until every tier approves" | PASS |

## Module 3: Offer Management
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 3.1 | Recruiter | ATS profile | Move to Offer (R2 incomplete) | Blocked until all rounds complete | "Cannot move to Offered. Complet[e rounds]" — correct gate | PASS |
| 3.2 | HR (API) | — | Reschedule R2 + mark_completed | Completed | Rescheduled to today; "Interview marked as completed" | PASS |
| 3.3 | Recruiter | ATS profile | Move to Offer | Status offered | "Manoj QA moved to Offered. Now create and release the offer from the Offer Management tab." | PASS |
| 3.4 | HR | /offers/templates | Generate offer letter (auto-filled: name/email/role/CTC 18,00,000/joining) | Letter on letterhead | Letter "Offer Letter — Manoj QA" created (201) in Sent Offers | PASS |
| 3.5 | HR | /offers/create (5-step wizard) | Candidate → Blank template → CTC 18L (15L+3L) → joining 1-Feb-2027 → Review & Send | Approval chain preview | "YOU → HR Admin (SLA 2d) → Tenant Admin (SLA 2d) → System send & track"; sent | PASS |
| 3.6 | — | DB | Offer submitted | pending_approval + 2 tiers | status=pending_approval; OfferApproval L1 hr_admin + L2 tenant_admin pending (SLA 2d) | PASS |
| 3.7 | HR (approver) | /api/offers/approvals | Approve L1 + L2 with comments | Offer approved | status=approved after both tiers | PASS |
| 3.8 | Recruiter | /offers/dashboard | Send Offer ("Fully approved but not sent yet") | Offer released; candidate notified | status=sent + accessToken (14-day link); email SENT "Your offer letter from 3Boxes — Technical Interviewer" to manoj23434@gmail.com | PASS |
| 3.9 | Candidate | Portal Offers | Offer view | Full details + e-sign form | ₹18,00,000 · 1-Feb-2027 · 90-day probation · "Pending Your Response"; terms checkbox + printed name + signature pad + optional upload | PASS |
| 3.10 | Candidate | Portal Offers | Draw signature with MOUSE events → Accept | Signature captured; accepted | Canvas ink validated (isBlankSignature gate); status=accepted; respondedAt=08:53; candidateSignature="Manoj QA" + signatureData=data:image/png;base64 (drawn) stored | PASS |
| 3.11 | HR (API) | — | Disposable offer (qa.candidate@example.com) → create → approve 2 tiers → send → candidate declines | Rejected path works | status=rejected "Offer declined. Thank you for your response." | PASS |

Notes: signature pad validates ink via isBlankSignature (data:image check); Accept disabled until terms + name + drawn signature; candidate emailed after release (Resend sandbox delivers to manoj23434@gmail.com).

## Module 4: Preboarding (continued — 4.5 Vendor Workflow)
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 4.5.1 | Vendor Admin (Ravi) | /vendor-portal/dashboard | Assign BGV-2026-0005 to Deepa Rao | Case assigned; employee picker limited to own company staff | Case left "Unassigned" list; Assigned tab shows investigator "Deepa Rao"; picker lists only Deepa (TruthCheck staff) | PASS |
| 4.5.2 | Vendor Admin | Assign modal (Priya case) | Assign 2nd case to same Deepa Rao | One employee can hold multiple cases | Picker showed "Deepa Rao · 1 active case" before confirm; both cases assigned to her | PASS |
| 4.5.3 | Vendor Employee (Deepa) | /vendor-portal/requests/[id] | Open case workspace | Sees 7 shared candidate documents + 4 checks | Workspace: "Shared Documents (7)" with View/Download; Checks (4): Identity/Address/Education/Employment | PASS |
| 4.5.4 | Vendor Employee | Checks tab | Fill result/date/method/details + evidence | Mark Completed stays disabled until required fields AND required evidence slots attached | Correct server gate: blocks on "Name on ID is required", "Tenure from/to is required", "Proof required: Verification proof / University confirmation / Employer HR confirmation" until each labeled slot uploaded; enabled after all attached; 4 checks completed (Clear) | PASS |
| 4.5.5 | Vendor Employee | Report Summary | Write summary → Submit to HR (confirm dialog) | Case frozen as report v1; HR notified | "Manoj QA Submitted for HR Review BGV-2026-0005"; History tab: "Version 1 — submitted 30/12/2026 09:39:32" + assignment trail; HR got "BGV report ready for review" | PASS |
| 4.5.6 | HR (Madhuri) | /bgv-dashboard | Open case → all checks Clear + evidence + PDF → Approve BGV → Confirm decision | status approved_by_hr; Passed appears in preboarding | DB: approved_by_hr; /preboarding?tab=bgv chip "BGV PASSED 2"; card "Create employee · BGV passed — ready to hire" | PASS |

### Notes (Module 4)
- Welcome-tour modal ("We're thrilled to have you on board…", z-100 fixed overlay with only "Let's Get Started") re-appeared over HR screens and physically covered the Confirm-decision button (Playwright refused click: covered by overlay). Clicking through it works; recorded as UX friction (UX-2) — not blocking.
- "BGV in process — hire is allowed (parallel)" hint on the readiness card confirms pending/in-progress BGV does NOT block ordinary onboarding activity (spec 5.11 requirement observed already in preboarding).
| 4.6.1 | HR | /preboarding/employee → Create Employee modal | Open for Manoj QA (7/7 docs, BGV passed) | Modal with details transferred + auto employee ID | Employee ID auto-suggested "MARQ-099" (prefix MARQ-, editable); department pre-filled Software Development from requisition; password field with Generate; "On create: employee record (hired) + HRMS login + invitation email" | PASS |
| 4.6.2 | HR | Modal | Designation Technical Interviewer, Manager Shaik Siraj → Create & Send Email | Employee + login account created | Employee MARQ-099 Manoj QA (active); User manoj23434@gmail.com role=employee active created | PASS |
| 4.6.3 | Employee | /login → first login | Login as new hire | Dashboard loads | Employee Dashboard rendered as "Manoj QA · Employee" | PASS |
| 4.6.4 | Employee | /my-profile | Verify transferred details | Profile shows new ID/role/dept/joining | "Manoj QA Active · MARQ-099 · Technical Interviewer in Software Development · Joined 01 Feb 2027" | PASS |
| 4.6.5 | Employee | /leave, /attendance | Module access | Leave + Attendance usable | Leave Dashboard/Apply Leave render; Attendance Dashboard "Good Morning, Manoj · Today's Timeline" | PASS |

### Bugs found in Module 4 (cumulative)
- **BUG-008** (FIXED, deployed): candidate document upload route missing from production build → uploads dead (fixed earlier in session by restoring the route).

## Module 5: Onboarding (part 1)
| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 5.2.1 | HR | Start Onboarding wizard | 5-step flow: joiner details + REQ-0011 (live from requisitions) | Details + requisition link | REQ-0011 Technical Interviewer · 2 openings selectable "Live from Recruitment requisitions"; dept Software Development; DOJ 01-Feb-2027; official email suggested; CTC 18L | PASS |
| 5.2.2 | HR | Step 2 | Template "Engineering Onboarding" (19 tasks, 90 days, reviews 30/60/90) | Template drives plan | Card selected; review shows Engineering Onboarding · 90 days · end 02-May-2027 · 19 tasks · 30/60/90 | PASS |
| 5.2.3 | HR | Step 3 | Owners auto: Manager Mallesh (HOD), HR SPOC, IT Owner, Payroll Owner; buddy restricted same-dept | Roles routed | Manager defaults to Software Development HOD; buddy picker labelled "SAME-DEPARTMENT EMPLOYEES ONLY" | PASS |
| 5.2.4 | HR | Step 5 → Submit for Approval | Approval per workflow → Tenant Admin | Submitted → approved → ONB-2026-032 active, 19 tasks created | "Onboarding started! Manoj QA · ONB-2026-032 · 19 tasks created · Joins 01 Feb 2027"; employee dashboard later shows "19 onboarding task(s) generated from Engineering Onboarding Pack" | PASS |
| 5.3.1 | HR | Dashboard tab | Live counters | Total/pending/overdue/documents/IT/training/ack/completed | Tasks Pending 145, Overdue 22, Documents Pending 29, IT/Asset Pending 31, Induction Pending 31, Policy Ack Pending 31, Completed 1 | PASS |
| 5.4.1 | HR | List tab | New hire row | Auto row with dept/role/DOJ/manager/progress/next-action | MARQ-099 Manoj QA · Software Development · Technical Interviewer · 01 Feb 2027 · Shaik Siraj · "Day-1 Ready" · 0% | PASS |
| 5.5.1 | HR | Assets & IT | Assign Lenovo AST-00118 to Manoj QA | Assignment + notification + inventory | Allocation row created; inventory shows "Assigned — Manoj QA"; employee notified "Asset issued… Please acknowledge receipt" | PASS |
| 5.5.2 | HR | Assets & IT → IT Account Provisioning | Submit request ITP-3MGXN6T7 (official email + Jira access) | Request row created | Row "ITP-3MGXN6T7 · Manoj QA · MARQ-099 · manoj23434@gmail.com · Jira" | PASS |
| 5.5.3 | Employee | /my-profile → Assets | Acknowledge receipt | Acknowledge affordance + recorded | **BUG-009: card was read-only though notification demands acknowledgement (ack API targets onboarding2 table while allocation writes legacy table; no self-service path)** → FIXED (4a07911, PATCH /api/my-profile acknowledge-asset + Acknowledge receipt button). Retest: "Acknowledged 30 Dec 2026" recorded | FAIL → FIXED |

### Bugs found in Module 5 (so far)
- **BUG-009** (FIXED, commit 4a07911, deployed): employee asset acknowledgement dead-ended. Fixed via PATCH /api/my-profile (own-row-guarded) + Acknowledge receipt button; verified live as the employee.

## Module 5: Onboarding (part 2 — 2026-12-30 afternoon, local verify + deploy)

| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 5.6 | HR | /onboarding/assets | Assets & IT full batch | 8 bugs fixed and retested | Unique ITP request numbers; Role Profile picker reads real roles; KPI/table counts consistent; inventory dedupe guard; full Add Asset fields; empty Application Access hardened (commit 74684aab) | PASS |
| 5.7 | HR | Task Management | Comment + complete + training session | Operator identity real; comments persist (JSONB); training sessions persist to Training + enrollees | **BUG-010/011/012 fixed (2955334b)**: comments signed with real user, thread survives reload; Mark Complete moved Overdue 22→21; saveSession persists live (POST /api/training + /api/onboarding/trainings per invitee) | FAIL → FIXED |
| 5.8 | HR | Policy Ack tab | "Remind all pending" | Bulk reminder + notification | 23 notifications sent; 150 employees' lastRemindedAt stamped | PASS |
| 5.9 | HR | Buddy & Manager | Assign buddy to MARQ-099 (Ananya R) | Assignment + notification + audit | Persisted in DB; employee notified; audit trail written | PASS |
| 5.10 | HR | Pre Boarding & Onboarding → Preboarding group | Tab group navigation | Embedded preboarding screens in-shell | Preboarding tab group restored per user request (f904da26) after temporary removal (01ff782c); /preboarding/* routes standalone for RBAC | PASS |

## Module 4: BGV (continued — vendor workflow bugs, 2026-12-31 morning)

| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 4.7 | Vendor Employee | vendor portal case workspace | Submit report with findings | Audit trail + HR notification | **BUG-BGV-001**: AuditLog.userId FK violation silently dropped vendor audit rows — FIXED (f8f85f4e) | FAIL → FIXED |
| 4.8 | HR | /bgv-dashboard → HR requests page | Open vendor-submitted case | Check counts + status hint | **BUG-BGV-002/003**: page showed 0/0 checks and wrong hint on closed vendor cases — FIXED (f1fb2e99) | FAIL → FIXED |
| 4.9 | HR | BGV case (vendor never submitted) | Approve/reject anyway | Server must refuse | **BUG-BGV-004**: HR could approve/reject a case the vendor never submitted — FIXED (763bdb19): only status 'submitted_for_hr_review' can be decided, 409 otherwise | FAIL → FIXED |
| 4.10 | Employee (restricted) | HRMS modules | BGV-cleared gating on module access | Route guard + module picker filtered | **BUG-BGV-005/005a**: guard effect never fired (TDZ crash took down the whole dashboard) and module picker showed all 12 modules — FIXED (91aee0a3 + 8565519e) | FAIL → FIXED |
| 4.11 | Candidate | Candidate portal | Login after hire with password | Portal account intact | **BUG-BGV-006**: password login destroyed the portal account of hired candidates (role overwrite) — FIXED (ec2008d6); Leave & Attendance modules removed from candidate portal (c66d207b) | FAIL → FIXED |
| 4.12 | HR | Preboarding candidate messages | Invitation/wizard/correction notices | Candidate sees messages in portal | **BUG P-INV-1**: CandidateMessage inserts had 8 values for 7 columns — Postgres rejected EVERY insert and .catch swallowed it; notices never reached the portal. Fixed at all 3 sites (6d0d6c10) | FAIL → FIXED |
| 4.13 | HR | /onboarding → BGV Result tab | Per-employee BGV status | Real statuses (not all Pending) | **BUG BGV-UI-1**: conditional '$1' SQL left the parameter unreferenced → Postgres error → .catch returned empty list → all 33 employees resolved as pending. FIXED (6d0d6c10) | FAIL → FIXED |

## Module 5: Onboarding (part 3 — 2026-12-31, production https://test-marqaitech-nine.vercel.app)

### 5.11 Follow-up Reviews (/onboarding/follow-ups)
| # | Role | Action | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.11.1 | HR | Open page, select Manoj QA (Marq005) | Timeline with milestones from template | 4 milestones: Week-1 buddy check-in (Buddy), 30/60-day reviews (Manager), 90-day review & probation recommendation (Manager + "Approval required: HR Manager"); counters 0 overdue / 4 upcoming | PASS |
| 5.11.2 | HR | Complete 30-day review | status completed, chip Complete | "Complete"; DB status=completed; counter Complete 1 | PASS |
| 5.11.3 | HR | Reschedule 60-day (new date + reason) | Mandatory reason gate + history | Submit disabled until reason given; new date Apr 15 shown with "Originally Apr 2, 2027" + "Reschedule history: … (reason)"; DB dueDate updated | PASS |
| 5.11.4 | HR | Feedback on 30-day review | Note saved with author/timestamp | "[2026-12-31 10:00 madhuri@marqaitech.com] Settled in well…" on the card | PASS |
| 5.11.5 | HR | Manager review (task note) | Note saved as task note | Toast "Manager review recorded on the task"; card shows "[2026-12-31] Manager review: …" | PASS |
| 5.11.6 | HR | Create support task | Support task from feedback | Toast "Support task created from feedback"; DB row "Support: Needs VPN access…" (category general) | PASS |
| 5.11.7 | HR | Add Day-15 milestone; click again | Creates Day-15 check-in; idempotent | "Scheduled: Day 15 check-in" then "Already scheduled — Follow-up already scheduled: Day 15 check-in"; no duplicate | PASS |

### 5.12 Onboarding List & employee profile
| # | Role | Action | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.12.1 | HR | /onboarding/list | Row with dept/role/DOJ/manager/progress | Manoj QA Marq005 · Technical Interviewer · Feb 1 2027 Due Feb 15 2027 · Mallesh (mgr) · Buddy Ananya Reddy · progress %; filters In Progress etc. | PASS |
| 5.12.2 | HR | Open profile (Employee journey) | Tabs render with live data | Overview/Details/Joining Documents/Checklist(21)/Assets & IT/Training/Policy/Manager Feedback/Activity Timeline all render; summary 5%→100% as tasks completed | PASS |
| 5.12.3 | HR | Checklist tab | Task table with actions | 21 tasks with Complete/Edit per row; notes visible on completed 30-day review | PASS |

### 5.13 Templates (/onboarding/templates)
| # | Role | Action | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.13.1 | HR | Browse packages + expand QA pack | Package cards + task tables | 8 packages; QA Onboarding Pack (E2E Rohit): 17 tasks (category/owner/due/priority/mandatory), 10 policies, follow-up schedule Day 30/60/90; task template library 20 rows | PASS |
| 5.13.2 | HR | New package (real form fill): name, 45 days, 1 task (Training, due day 7, high, mandatory), follow-up toggles | Saves with offsets | Pack saved: targetDays=45, task dueOffsetDays=7, category=training, priority=high, mandatory=true; followUpSchedule persisted | PASS |
| 5.13.3 | HR | Apply pack to Rohit (MARQ-107, DOJ Feb 15) | Offsets → due dates; dedupe existing | "3 task(s) created": E2E apply-verify task due Feb 22 (=DOJ+7), Day 60 check-in Apr 16 (=DOJ+60), Day 90 check-in May 16 (=DOJ+90); existing Day 1/7/15/30 NOT duplicated | PASS |
| 5.13.4 | HR | Cleanup | Disposable pack removed | Pack + apply-verify task deleted; Day 60/90 check-ins kept | PASS |

### 5.14 Reports (/onboarding/reports)
| # | Role | Action | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.14.1 | HR | Open reports | Summary KPIs + charts | 31 onboardings, 21 overdue, dept-wise table, joining trend 6 months, Reconciliation & Data Health | PASS |
| 5.14.2 | HR | Filter Department=Quality Assurance → Apply | Numbers scoped | Total 31→10; dept table only QA (0/10, 7 overdue) | PASS |
| 5.14.3 | HR | Clear | Totals restore | Total back to 31 | PASS |

### 5.15 Settings (/onboarding/settings)
| # | Role | Action | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.15.1 | HR | 14 sections render | General/…/ID Configuration/Access & Security | All sections open; General shows activation note, deadline, escalation owner | PASS |
| 5.15.2 | HR | Toggle "Require evidence for completion" → Save Settings | Persists to Setting rows | Toast "Onboarding settings saved"; DB Setting(category=onboarding).requireEvidenceForCompletion='true'; toggle-off round-trips back to 'false' | PASS |
| 5.15.3 | HR | ID Configuration section | Fixed-format notice | "Onboarding ID format: ONB-YYYY-NNNN; Employee ID auto-generated Marq0xx" | PASS |

### 5.16 Completion review (/onboarding/completion) — closure state machine
| # | Role | Action | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.16.1 | HR | Queue view | Closure chips + progress/blockers | 8 employees; Manoj QA 100% 0 blockers (after completing 21/21 tasks) | PASS |
| 5.16.2 | HR | Open review | Gate checklist | 8 gates all Passed: tasks 21/21, joining docs (vacuous — no agreements), payroll 1/1, IT 3/3, policy 1/1, training 2/2, buddy assigned, follow-ups 4/4, joining finalized (vacuous for direct hire) | PASS |
| 5.16.3 | HR | Submit for Completion Review | status review_requested | "Completion review submitted — HR Admin approval required"; queue chip Review Requested | PASS |
| 5.16.4 | HR | Approve & Close | Closure record immutable | OnboardingClosure status=closed, 100%, closedBy madhuri@marqaitech.com; list row shows Completed; profile 100% | PASS |
| 5.16.5 | HR | Attempt reopen | 409 CLOSURE_IMMUTABLE | Toast "Closed onboarding is immutable (authorized correction only)" | PASS |

### 5.17 BGV fail → hold / revoke
| # | Role | Action | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.17.1 | HR | Reject vendor BGV case (Rohit, ZZ Offline) | Candidate flagged failed | PreboardingCandidate.backgroundCheckStatus='failed' + candidate notified via CandidateMessage ("has not been cleared") | PASS |
| 5.17.2 | HR | Preboarding employee list | Failed BGV visible | Rohit row: "BGV Failed" chip, "Not Full Access" (access tier onboarding_only) | PASS |
| 5.17.3 | HR | Strict BGV timing ON (Settings), Create Employee for failed candidate | Creation blocked | Prefill: canCreate=false, bgvBlocking=true; POST → 409 BGV_NOT_PASSED "Strict BGV timing is enabled… Current BGV status: failed" | PASS |
| 5.17.4 | HR | Parallel mode restore + cleared BGV (Kavya) | Full access | Kavya "BGV Passed"/"Full Access"; employee notified "BGV approved — full access enabled" | PASS |
| 5.17.5 | Employee | (BGV fail aftermath) | Employee informed + held | Rohit's account: "Your onboarding has been placed on hold" (warning) notification | PASS |

### 5.18 Credentials / Employee Code series (Employees → Settings → Employee Code)
| # | Role | Action | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.18.1 | HR | Open Employee Code section | Format panel + existing series | Default MARQ-### (Full-time, Part-time, last MARQ-107), Contractors CON-14, Interns STD-7, Probation PB-2 | PASS |
| 5.18.2 | HR | Live preview | Next code continues from last issued | "LIVE PREVIEW · NEXT CODE MARQ-108" for sample joiner Sneha Reddy; following codes 109–112; capacity/length computed | PASS |
| 5.18.3 | HR | Add series with prefix MARQ (overlap) | Guard blocks | "This series (prefix MARQ, applies to All employees) overlaps series Default… both compose identical employee codes" | PASS |
| 5.18.4 | HR | Edit Default: Last Issued 107 → 50, save | Counter never goes backwards | "Last Issued Number must stay at 107 or higher — the counter never goes backwards (duplicate-ID protection)"; DB value unchanged (107) | PASS |

### 5.19 Cross-role approvals / notifications / emails (sweep)
| # | Role | Surface | Expected | Actual | Status |
|---|---|---|---|---|---|
| 5.19.1 | Employee | Notifications (in-app) | Checklist + hold/BGV notifications | "Your onboarding checklist is ready" (Arjun/Kavya/Rohit), "Onboarding checklist assigned" (Rohit, from apply test), "Your onboarding has been placed on hold" (Rohit), "BGV approved — full access enabled" (Kavya ×3, one per approved case) | PASS |
| 5.19.2 | HR | Notifications | BGV + task routing | "BGV result approval needed — Rohit Preboard E2E" (3 approvers); task notifications via notifyUser also mirrored to Collaboration → Email inbox (5d746f06) | PASS |
| 5.19.3 | Vendor | BgvNotification | Case lifecycle events | bgv_initiated / report ready / rejected / approved events recorded | PASS |
| 5.19.4 | All | Email | Notification-flow emails mirrored | EmailMessage rows for "[Onboarding] 60-day review scheduled", "[Onboarding] New onboarding task assigned", offer-accepted fan-out; real outbound via Resend sandbox per earlier modules | PASS |
| 5.19.5 | — | Notification storm (UX-3) | — | **BUG-QA-UX3**: repeated "release regularization window" clicks each fan out notifications to ALL 60 users (240 in 7 min during QA). FIXED: idempotency guard — same open window + same cutoff + <24h → skip duplicate fan-out and return "notificationSkipped" | FAIL → FIXED |

### Bugs found in Module 5 (cumulative)
- **BUG-009** (FIXED 4a07911): employee asset acknowledgement dead-end.
- **BUG-010/011/012** (FIXED 2955334b): operator identity hardcode; comments not persisted; training sessions client-only.
- **BUG-BGV-001…006 + P-INV-1 + BGV-UI-1** (FIXED f8f85f4e…6d0d6c10): see Module 4 table 4.7–4.13.
- **BUG-BGV-007** (FIXED, this session): duplicate BGV case numbers — nextCaseNumber used COUNT(*)+1 so deleting a case (BGV-2026-0005) made the generator reissue a used number (two BGV-2026-0008 rows on different candidates). Fixed with MAX(suffix)+1 monotonic numbering + unique index "BgvRequest_caseNumber_key" (self-healing DO block renumbers legacy dups in both schema-sync scripts) + 23505 retry loop in /api/bgv/initiate. Live data healed: Kavya's duplicate 0008 renumbered to BGV-2026-0010.
- **BUG-QA-UX3** (FIXED, this session): regularization release notification storm (5.19.5).

### UX notes (not bugs)
- UX-1 (data quality): wizard-era packages (e.g. QA Onboarding Pack) stored every task with dueOffsetDays=0 — checklist rows schedule at DOJ; creation UI saves offsets correctly (verified 5.13.2).
- UX-2: welcome-tour modal re-appears and can overlay CTAs; "Skip Tour" clears it.
- UX-4 (observability): employee profile "Onboarding internal ID" shows "—" until a closure record exists (wizard ONB number not surfaced); "BGV: No BGV link" for direct wizard hires.

## Module 4: Preboarding (part 3 — 2026-12-31, production https://test-marqaitech-nine.vercel.app, full 4-step lifecycle on a fresh candidate)

Setup fixture (API): offer for Nisha Preboard E2E (Senior QA Lead, QA dept, 10.5L, DOJ 20-Feb-2027) → submit → 2-tier approve → send → candidate accepts with drawn signature (isBlankSignature gate) → lands in To-Invite.

| # | Role | Screen | Action | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 4.14.1 | HR | /preboarding (dashboard) | All 16 preboarding screens render | No blank/fallback pages, no JS errors | All screens clean (0 pageerrors; earlier stray 404/500 traced to login-page pre-auth, not preboarding); alias redirects confirmed by code (/candidates→dashboard, /initiation→/invitation, /verification→/documents); default filters are action-queue defaults (not_sent / in_review) | PASS |
| 4.14.2 | HR | /preboarding/invitation | Send Invitation modal for Nisha | Defaults pre-filled (DOJ from offer, dept from requisition, CTC), doc checklist pre-ticked | Joining 2027-02-20 + dept + CTC 1050000 pre-filled; 6 required docs ticked; note field accepted; toast "Invitation sent to nisha.preboard.e2e@marqaitech.com" | PASS |
| 4.15.1 | Candidate | /login → Job candidate → portal | Login Welcome@123 (default portal password) | Portal account auto-created by invitation | Candidate dashboard loads as "NP · Nisha Preboard E2E"; preboarding journey 0/7 documents approved | PASS |
| 4.15.2 | Candidate | /candidate-portal/preboarding wizard | 7-step wizard: Welcome → Personal → Address → Family → Education → Documents → Review & Declaration → Submit | Validation gates per step; progress saved | All gates fired: phone/country-code, DOB age-14+, current-address-unless-same checkbox, education record required, declaration checkbox + printed name + drawn signature; every Save & Next persisted server-side (step indicator advanced) | PASS |
| 4.15.3 | Candidate | Documents step | Upload 7 docs (Aadhaar, PAN, 10th, 12th, Degree, Bank, Address Proof) | Per-doc upload with type whitelist | All 7 uploaded (status Submitted); **BRD 5.8 duplicate-file guard verified**: re-uploading the SAME file to a different document → 409 "Duplicate file: this exact file is already uploaded as …" | PASS |
| 4.15.4 | Candidate | Submit to HR | Declaration + signature → submit | Details read-only after submit; HR notified | Submitted (portalSubmittedAt recorded); stage → verification; progress pipeline shows Submitted green; HR review queue updated | PASS |
| 4.16.1 | HR | /preboarding/documents → Review workspace | Approve 6 docs, reject 10th cert | Per-doc approve/reject; remarks MANDATORY on reject | 6 approved ("Approved — locked" after); reject popup requires remarks (button disabled until typed; server double-gates: empty remarks → 400 "Rejection remarks are mandatory (BRD 5.8 F)") | PASS |
| 4.16.2 | Candidate | Portal docs + messages | See HR rejection remarks + re-upload | Remarks visible to candidate; re-upload keeps version history | Portal shows "HR Remarks: Marks card unreadable — please upload a clearer scan…"; re-upload accepted as v2 → Submitted again | PASS |
| 4.16.3 | HR | Review workspace | Approve re-uploaded 10th cert | 7/7 approved; candidate advances | docsApproved 7/7, docOverall=approved | PASS |
| 4.17.1 | HR | /preboarding/bgv | Initiate BGV modal | Vendor gate + defaults | Admin-less vendor shows guard "No active administrator exists for NoAdmin Vendor…"; TruthCheck selectable; 4 checks pre-ticked; all 7 approved docs pre-shared; case BGV-2026-0011 created | PASS |
| 4.17.2 | Vendor Admin | Assign case BGV-2026-0011 | Assign to Deepa Rao | Assigned to investigator | "Case assigned to Deepa Rao (deepa.rao@truthcheck-verify.com)" | PASS |
| 4.17.3 | Vendor Employee | Case workspace | Complete 4 checks + evidence + report | Structured-field validation per check type | Enum gates verified (verificationMethod ∈ Document Inspection/Online Portal; verificationDate required; structuredData per-type required — server rejected incomplete forms with exact field list); 8 evidence files uploaded to correct proof slots (id_document_copy/verification_proof/address_proof/degree_certificate/university_confirmation/relieving_letter/employer_confirmation); report v1 submitted (PDF ready) | PASS |
| 4.17.4 | HR | Approve BGV | Case cleared | backgroundCheckStatus cleared | bgvStatus=cleared "BGV Passed"; approve blocked before vendor submission (409 NOT_SUBMITTED_FOR_REVIEW — BUG-BGV-004 fix re-verified) | PASS |
| 4.18.1 | HR | /preboarding/employee → Create Employee modal | Create MARQ-108 | Auto ID suggestion, password generate, dept/designation/manager pickers | Suggested "MARQ-108"; 12-char generated password; QA dept + QA Engineer + Mallesh Marqaitech; create → "MARQ-108 — Hired · Login email: nisha.preboard.e2e@marqaitech.com" | PASS |
| 4.18.2 | Employee | First HRMS login | Login with HR-set password | Forced password change at first login | Login → /set-new-password "Welcome, Nisha! Your account was created with a temporary password…"; new password set; dashboard + /my-profile render: "Hello, Nisha Preboard E2E! · QA Engineer · Quality Assurance · MARQ-108 · Joined 20 Feb 2027" | PASS |
| 4.18.3 | HR | Final state | Full lifecycle recorded | stage=joined, full access, audit trail | stage=joined, employeeCode MARQ-108, fullAccess=true ("Full Access"), bgv cleared, docOverall approved; 18 activity entries from PREBOARDING_INITIATED → CONVERT_CANDIDATE_TO_EMPLOYEE; reports updated (total 8, joined 4, BGV cleared 3, Hired stat card 3→4); joining-formalities "joined" list includes Nisha | PASS |
| 4.19.1 | HR | /preboarding/settings | Toggle roundtrip + save | Persists | Toggle + Save + reload + restore round-trip OK | PASS |

### Notes (Module 4 part 3)
- **Transient 500 on /api/bgv/initiate (resolved — not a product bug)**: two attempts returned 500 while a stale deployment was live; the repo owner had deployed newer code via Vercel CLI in parallel (4 deploys within the hour). Reproduced locally on d44bef60 against the same Neon DB → clean 201; current production (69cb84fc) returns correct 409 DUPLICATE_ACTIVE. Root cause: stale deploy serving during the window, code healthy before and after.
- **Known limitation re-confirmed**: "Invitation email failed" HR alert for Resend-sandbox sends is intentional honest-delivery design (BUG_483): sandbox sends are reported as failures because only the account owner can receive them. Toast is dismissable; invitation link/token still created and visible in portal.
- UX-2 (welcome-tour overlay) still occasionally covers CTAs on first visit; `localStorage 3boxes_welcomed` / "Let's Get Started" clears it. Not blocking.
- Vendor BGV server-side validation quality is high: every malformed attempt returned a precise 400 naming the missing fields (enum, verificationDate, structuredData, evidence slots) — no silent failures observed.

## Deployment (2026-12-31)
- New production: **https://test-marqaitech-nine.vercel.app** (project prj_A9EQXQhWtXUkhU4si93bjkhap3rd, team_zdqEhtqlefhkeprwTccW3VtW, native Vercel GitHub App auto-deploys every push to main — verified deployment READY from commit 6d0d6c10).
- GitHub Actions deploy-live.yml (old team) retired: rewritten as manual workflow_dispatch backup for the new project; stale active workflow (439408508, hardcoded dead team) DISABLED via API so pushes don't run a doomed deploy.
- Repo secret VERCEL_TOKEN updated to the new project token (204) so the manual backup works.

## Deployment verification (2026-12-31, final)
- Fixes committed as d44bef60 (rebased over f2a3247f directory-password feature) and pushed to GitHub main.
- Native Vercel integration did not pick the push up within 5 min; production deployment triggered via API (gitSource, repoId 1422962694) — dpl_7XWDGNnfjquwx9AfPxcVA9RNhf5S, build ~17 min (Hobby queue), **READY**.
- Production aliases on the deployment: test-marqaitech-nine.vercel.app (+ project + git-SHA aliases). Home page 200.
- Build log: `[schema-sync] Done. Applied 2848 statement(s), skipped 5` — the new BGV caseNumber DO block + unique index applied cleanly (no BGV failures; 5 skips are pre-existing non-fatal).
- DB post-deploy: zero duplicate case numbers, unique index BgvRequest_caseNumber_key present, max case BGV-2026-0010 (next will be 0011).
- BUG-QA-UX3 guard verified LIVE on production: POST release (window open, same cutoff, <24h) → 200 notificationSkipped=true "Window is already open until 31 December 2026 — employees were notified of this release, so no duplicate notification was sent." and ZERO new Notification rows. (Note: separate same-day releases with CHANGED cutoff days still fan out by design; those pre-dated this fix.)

## Module 5 re-verification sweep (2026-12-31 afternoon, production https://test-marqaitech-nine.vercel.app)

Full-module live confirmation on top of sections 5.2–5.19, on the deployment serving commit e7a5a516 (native GitHub auto-deploy; READY). No new bugs found.

### 5.20 API sweep (HR Admin)
| # | Endpoint set | Expected | Actual | Status |
|---|---|---|---|---|
| 5.20.1 | 16 /api/onboarding/* GET endpoints (dashboard, employees, templates, template-packages, reports, settings, completion, trainings, policy-assignments, progress, pipeline, follow-ups, it-provisioning, joining-documents, documents, bgv) | Auth-gated, valid JSON | 13× 200 with data; follow-ups/it-provisioning/joining-documents 400 "employeeId required" (by design); documents 405 (POST-only route) | PASS |
| 5.20.2 | Employees fixture presence | All E2E fixtures queryable | 66 employees incl. Nisha/Rohit/Kavya/Arjun/Manoj QA | PASS |

### 5.21 UI sweep — every onboarding screen (browser)
| # | Role | Screen | Result | Status |
|---|---|---|---|---|
| 5.21.1 | HR | /onboarding dashboard | 10 stat cards (Total 32 / In Progress 31…), new-hire pipeline, quick actions, Documents & BGV panel all render; 0 page errors | PASS |
| 5.21.2 | HR | /onboarding/templates, /follow-ups, /completion, /settings, /reports | All render ("Templates & packages", "Onboarding Follow-ups", "Completion review", "Workflow configuration", "Onboarding trends"); 0 errors | PASS |
| 5.21.3 | HR | /onboarding/list | "Employee onboarding" full workforce table: filters (department/status), search, pagination; 34 rows incl. MARQ-101→108 | PASS |
| 5.21.4 | HR | /onboarding/employees/[id] (Nisha MARQ-108) | Profile: BGV Cleared chip, cross-refs (BGV-2026-0011), progress, checklist (39 tasks), Assets & IT tab (IT provisioning list), policy tasks | PASS |
| 5.21.5 | HR | employee-journey sub-routes (/policies, /manager-buddy, /training, /bgv, /tasks, /joining-documents, /role-permissions, /finance) | All resolve and render; 0 errors, 0 blank pages | PASS |

### 5.22 Live write-paths re-verified (UI → API → Neon DB)
| # | Flow | Evidence | Status |
|---|---|---|---|
| 5.22.1 | Task lifecycle (HR): Day 7 check-in Start → Complete | pending → in_progress (DB updatedAt 12:12:45Z) → completed (12:13:44Z); UI chip + "Task completed" toast | PASS |
| 5.22.2 | HR password reset via POST /api/employees/credentials (mode=single) | 200 "1 succeeded" (MARQ-108 → NishaE2E@123); email "failed" = known Resend-sandbox honest-delivery (BUG_483) | PASS |
| 5.22.3 | Employee first-login after reset | Login → forced /set-new-password → password set → employee dashboard "Good afternoon, Nisha" + "Needs your attention 6" | PASS |
| 5.22.4 | Employee self-service /onboarding/my | My Onboarding, Joining Details, Quick Actions, My Trainings, My Policies, My Checklist (39 tasks), My Assets, My Joining Documents all render | PASS |
| 5.22.5 | Policy acknowledgement with drawn signature (Information Security Policy v1.0) | Canvas signature (4,248 inked px) → "I Acknowledge" → task "Acknowledged" + evidence "Policy read and acknowledged"; PolicyAcknowledgment row persisted (action=accepted, method=self_service, signatureData=base64 PNG) | PASS |

### Notes (re-verification)
- /onboarding/employees (bare, no id) returns 404 by design — the folder only holds the [id] dynamic route; navigation uses /onboarding/list. Not reachable via in-app links (checked).
- Sweep produced **zero new bugs**; all previously fixed behaviours (task lifecycle, signature capture, credentials reset, forced password change) still hold on the current deployment.

