'use client';
/**
 * §5.1 / §5.2 / §5.4 — Employee Onboarding Portal (design-matched wizard)
 *
 * The wizard an invited / credential-issued joiner sees FIRST — matching the
 * approved design screenshots (Genspark "Employee Module" reference):
 *
 *   ┌────────────────────────────────────────────────────────────────┐
 *   │ ONBOARDING · JOINING 15 DEC 2026          ◔ X of 7 required   │
 *   │ Welcome, Ananya. Let's complete your profile.                  │
 *   ├──────────┬──────────────────────────────────────┬──────────────┤
 *   │ Personal │ SECTION 1 OF 10 — Personal           │ SET BY HR    │
 *   │ Address  │ Basic / Additional / Identification  │ MQ-0054 …    │
 *   │ Bank     │ (form fields…)                       │ KEEP HANDY   │
 *   │ …        │                                      │ PAN, Aadhaar │
 *   ├──────────┴──────────────────────────────────────┴──────────────┤
 *   │ Previous        Save for later        Save & Continue →        │
 *   └────────────────────────────────────────────────────────────────┘
 *
 * Bug-sheet 356-367 changes (2026-12):
 *   • BUG_361/362/363 — Health, Nominees and Statutory tabs REMOVED from the
 *     wizard (and from the invite settings). Identification details (PAN /
 *     Aadhaar) now live on the Personal step; UAN/ESI moved into the
 *     Experience employer rows.
 *   • BUG_356 — Father/Husband Name, Mother Name, No. of Children are OPTIONAL.
 *   • BUG_357/358 — no Domicile of Gujarat, no Driving Licence Number.
 *   • BUG_359 — no "Preview as worker" on Address.  BUG_360 — no UPI ID on Bank.
 *   • BUG_364 — no Driving Licence document slot.
 *   • BUG_365 — progress % and checklist count only the sections that remain.
 *   • BUG_366 — Save & Continue validates every mandatory field with inline
 *     errors ("This field is required"); the step does not advance until fixed.
 *     Server mirrors the same validation (see sections API).
 *   • BUG_367 — Review & Submit shows the real per-section status
 *     (Completed / Pending / Fix needed) and blocks Submit until all required
 *     sections are complete.
 *
 * Bug sheet 429-464 (joiner portal package):
 *   • BUG_431/462 — resubmit after a correction round works (lifecycle edges +
 *     self-heal on the final submit); HR is notified on every final submit.
 *     BUG_462 (QA v10): invitation_sent → submitted_for_verification is now a
 *     legal transition, so the first final submit never answers "Invalid
 *     lifecycle transition".
 *   • BUG_459/460/429 — Documents step has MANDATORY upload slots (PAN, Aadhaar
 *     front + back, cancelled cheque, degree certificate, photo, signed offer
 *     letter; relieving letter + payslips for experienced joiners). Each slot
 *     shows the file with View / Replace / Remove only.
 *   • BUG_457 — "Salary account created?" gates the Bank step; the account
 *     number must be unique per tenant.
 *   • BUG_464 — education / identification rules; BUG_441 — DOB < DOJ.
 *   • BUG_461 — Documents step: skeleton loader + error with Retry, fed by the
 *     LIGHT /onboarding-portal/documents list (no base64 payloads) — the old
 *     list carried every file inline, which is why it "loaded" for minutes.
 *     View streams one file via the signed-link endpoint.
 *   • Document Requirements — the Documents step renders exactly the slot list
 *     HR configured in Settings > Employee Settings > Document Requirements
 *     (section `document_requirements`): mandatory documents carry a red * and
 *     block Save & Continue / submit, optional ones can be skipped. The list
 *     travels in the documents API response (`slots`); the built-in
 *     DOCUMENT_SLOTS list applies when the tenant has no configuration, and the
 *     same list drives the "Keep handy" rail and the client-side validator.
 *
 * QA report v10 (WS-portal):
 *   • BUG_455 — the stepper is ONE horizontal row of status pills above the
 *     form (wraps on narrow screens), the "Set by HR" rail sits beside every
 *     step, and head / body / footer spacing is identical on every step.
 *   • BUG_463 — ticks and the % ring count only ENABLED sections that were
 *     submitted and not returned for correction — a fresh joiner starts at 0%.
 *   • BUG_467/468 — every section is persisted (EmployeeProfileSection rows +
 *     Employee / Dependent / Experience / Qualification write-back, Document +
 *     EmployeeDocumentVersion rows for uploads) — see the sections API header.
 *   • BUG_479 — lifecycle `active`: the wizard is read-only for everyone who
 *     can still open it, the employee is handed off to the ESS dashboard, and
 *     the sections API refuses saves (403 PORTAL_READ_ONLY).
 *   • BUG_430 — pdf / jpg / jpeg / png only, checked on type AND extension in
 *     every picker; BUG_456/506 — Mobile Number (Personal) is 10 digits and
 *     unique (server 409 "Mobile number already exists", stored normalised).
 *
 * Flow (unchanged contracts):
 *   1. Employee opens /onboarding-portal?token=XXX (or is redirected here
 *      from the dashboard after logging in with the credentials HR sent).
 *   2. GET  /api/employees/invitations/[token]      — validate (public).
 *   3. POST /api/employees/invitations/[token] {accept:true} → profile_in_progress.
 *   4. GET  /api/employees/onboarding-portal/sections — section rows +
 *      enabledSections (what HR selected in Settings > Invite).
 *   5. Each step: POST /api/employees/onboarding-portal/sections
 *      { sectionKey, data, action: 'draft' | 'submit' }.
 *   6. Review & Submit → POST /api/employees/onboarding-portal/submit.
 *   7. Submitted screen shows the lifecycle status; HR verifies afterwards.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, Modal, toast, getAuthHeaders, apiUrl, useEmployeeMasters,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import {
  validateSectionData,
  DOCUMENT_SLOTS,
  missingDocumentSlots,
  // Document Requirements — HR-configured upload slots (Settings > Employee Settings)
  effectiveDocumentSlots,
  documentSlotIsDemanded,
  // HRMS_BUG_294 — identity document type selector + HR verification status
  IDENTITY_DOCUMENT_TYPES,
  HR_VERIFICATION_LABELS,
  hrVerificationStatus,
  experiencedFromSectionData,
  bankSalaryAccountNotCreated,
  fieldLabelFor,
  normalizeMobile,
  type DocumentRequirement,
  type DocumentSlot,
  type DocumentRowLike,
} from '@/lib/onboarding-validation';
// HRMS_BUG_556 — shared status colours (same map as the HR tracker / Employees list).
import { SECTION_STATUS_TONES, lifecycleTone } from '@/lib/status-tones';
import '../employees/emp-styles.css';
import './ob-wizard.css';

// ─── Section / status metadata ────────────────────────────────────────────
type WizardSectionDef = {
  key: string;
  name: string;
  icon: string;
  hint: string;
  optional?: boolean;
};

// Design order — the reference sections AFTER the 356-367 removals:
// Personal, Address, Bank, Emergency, Family, Overseas (optional),
// Experience, Documents, Review & Submit.
// (Health / Nominees / Statutory removed — BUG_361/362/363.)
const WIZARD_SECTIONS: WizardSectionDef[] = [
  { key: 'personal',   name: 'Personal',        icon: 'user',      hint: 'Name, date of birth, gender, identification details.' },
  { key: 'address',    name: 'Address',         icon: 'building',  hint: 'Permanent and present address plus your contact numbers.' },
  { key: 'bank',       name: 'Bank',            icon: 'file',      hint: 'Salary account — the account name must match your PAN.' },
  { key: 'emergency',  name: 'Emergency',       icon: 'phone',     hint: 'Who we should reach in an emergency. At least one contact.' },
  { key: 'family',     name: 'Family & Dependants', icon: 'users', hint: 'Dependants for records and benefits. Leave blank if you have none.' },
  { key: 'overseas',   name: 'Overseas',        icon: 'globe',     hint: 'Passport, visa and work permit — fill only if applicable.', optional: true },
  { key: 'experience', name: 'Experience',      icon: 'briefcase', hint: 'Previous employers and education qualifications.' },
  { key: 'documents',  name: 'Documents',       icon: 'upload',    hint: 'Upload your proofs — PAN, Aadhaar, certificates, photos.' },
  { key: 'review',     name: 'Review & Submit', icon: 'check',     hint: 'Check every section and submit the profile to HR.' },
];

/**
 * BUG_301 / BUG_556 — section status colours come from the shared map
 * (@/lib/status-tones) so the portal, the HR tracker and the Employees list
 * always agree:
 *   • draft / saved states (not_started, in_progress) = neutral / blue
 *   • submitted / verified / resubmitted                  = GREEN
 *   • awaiting verification (under_review)                 = AMBER (waiting only)
 *   • needs correction                                     = RED
 */
// (SECTION_STATUS_TONES itself is imported from @/lib/status-tones — see import above.)
const SECTION_STATUS_LABELS: Record<string, string> = {
  not_started:      'Not Started',
  in_progress:      'In Progress',
  submitted:        'Submitted',
  under_review:     'Under Review',
  verified:         'Verified',
  needs_correction: 'Needs Correction',
  resubmitted:      'Resubmitted',
};
const LIFECYCLE_LABELS: Record<string, string> = {
  draft: 'Draft',
  pending_joining: 'Pending Joining',
  invitation_sent: 'Invitation Sent',
  profile_in_progress: 'Profile In Progress',
  submitted_for_verification: 'Submitted for Verification',
  verification_in_progress: 'Verification In Progress',
  needs_correction: 'Needs Correction',
  resubmitted: 'Resubmitted',
  pending_approval: 'Pending Activation Approval',
  active: 'Active',
  exited: 'Exited',
};

// BUG_479 — same bypass rule EssAccessGate applies: admin/HR roles may keep
// viewing an activated employee's portal (preview), employees may not re-enter
// the wizard once their lifecycle is `active`.
const ADMIN_BYPASS_ROLES = new Set(['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin']);

// ─── Types ────────────────────────────────────────────────────────────────
type SectionStatus = 'not_started' | 'in_progress' | 'submitted' | 'under_review' | 'verified' | 'needs_correction' | 'resubmitted';

interface SectionRow {
  sectionKey: string;
  sectionName: string;
  status: SectionStatus;
  data: Record<string, unknown> | null;
  remarks: string | null;
  draftSavedAt: string | null;
  submittedAt: string | null;
  verifiedAt: string | null;
  verifiedByName: string | null;
  resubmittedAt: string | null;
  submissionVersion: number;
}

interface PortalEmployee {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  personalEmail: string | null;
  /** BUG_506 — prefills the Personal-step Mobile Number (employee record phone). */
  phone: string | null;
  lifecycleStatus: string;
  // "Set by HR" rail
  dateOfJoining?: string | null;
  department?: string | null;
  designation?: string | null;
  managerName?: string | null;
  location?: string | null;
  employmentType?: string | null;
}

interface SectionsResponse {
  employee: PortalEmployee;
  sections: SectionRow[];
  enabledSections: string[];
  summary: Record<string, number>;
  /** Server answer to "is this an experienced joiner?" (Experience rows or a filled employer) — BUG_459. */
  isExperienced?: boolean;
}

interface SubmitStatusResponse {
  lifecycleStatus: string;
  employeeName?: string;
  submittedAt?: string | null;
  // BUG_302 — GET /submit now carries sectionName + submittedAt so the
  // submitted-status page can list every section with its name and date even
  // when the full sections GET is unavailable.
  sections?: { sectionKey: string; sectionName?: string; status: string; remarks?: string | null; submittedAt?: string | null }[];
  missingSections?: string[];
  enabledSections?: string[];
  [k: string]: unknown;
}

interface InvitationEmployee {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  personalEmail?: string | null;
  department?: string | null;
  designation?: string | null;
  lifecycleStatus?: string;
  [k: string]: unknown;
}

interface InvitationResponse {
  valid: boolean;
  error?: string;
  employee?: InvitationEmployee;
  invitation?: Record<string, unknown>;
}

// ─── Helper: format date ──────────────────────────────────────────────────
// Strict dd/mm/yyyy everywhere in the portal (QA requirement): the old
// toLocaleDateString renders "15 Dec 2026", the bug sheet expects "15/12/2026".
// Rendered from the LOCAL date parts (never a UTC round-trip) so a date-only
// value like '2026-12-15' cannot shift a day in negative UTC offsets.
function fmtDateParts(dt: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(dt.getDate())}/${p(dt.getMonth() + 1)}/${dt.getFullYear()}`;
}
function fmtDate(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return fmtDateParts(dt);
}
function fmtDateTime(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  const p = (n: number) => String(n).padStart(2, '0');
  const h24 = dt.getHours();
  const h12 = h24 % 12 || 12;
  return `${fmtDateParts(dt)}, ${p(h12)}:${p(dt.getMinutes())} ${h24 >= 12 ? 'pm' : 'am'}`;
}
// BUG_302 — strict dd/mm/yyyy renderer for the read-only section details.
function fmtDateDMY(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return fmtDateParts(dt);
}
// BUG_302 — formatted mobile for the read-only details (+91 XXXXX XXXXX).
function formatMobileValue(v: unknown): string {
  const digits = normalizeMobile(v);
  if (/^\d{10}$/.test(digits)) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  return String(v ?? '—');
}

// Employment type label used in the "Set by HR" rail
function empTypeLabel(v: string | null | undefined): string {
  const map: Record<string, string> = {
    full_time: 'Permanent', part_time: 'Part-time', contract: 'Contract',
    temporary: 'Temporary', consultant: 'Consultant', intern: 'Intern',
    permanent: 'Permanent', internship: 'Intern', probation: 'Probation',
  };
  if (!v) return 'Permanent';
  return map[v.toLowerCase()] || v;
}

// ─── Main page component ──────────────────────────────────────────────────
export default function OnboardingPortalPage() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params?.get('token') || '';

  const [view, setView] = useState<'loading' | 'invalid' | 'welcome' | 'form' | 'submitted' | 'activated_redirect'>('loading');
  const [invitation, setInvitation] = useState<InvitationResponse | null>(null);
  const [inviteError, setInviteError] = useState<string>('');
  // Heading of the error card — defaults to the token wording, switched for
  // the "record not found" / "could not load" cases (BUG_461 — never an endless loader).
  const [inviteErrorTitle, setInviteErrorTitle] = useState<string>('Invitation link not valid');
  const [sections, setSections] = useState<SectionsResponse | null>(null);
  const [submitStatus, setSubmitStatus] = useState<SubmitStatusResponse | null>(null);
  const [accepting, setAccepting] = useState(false);
  // BUG_302 — a section picked on the Submitted screen ("Fix this section" /
  // "Review corrections") is opened directly by the wizard on its next mount.
  const [pendingStepKey, setPendingStepKey] = useState<string | null>(null);

  // ─── Load form state: sections + submit status ───
  const loadFormState = useCallback(async () => {
    try {
      const [secRes, subRes] = await Promise.all([
        fetch(apiUrl('/api/employees/onboarding-portal/sections'), { headers: getAuthHeaders(), cache: 'no-store' }),
        fetch(apiUrl('/api/employees/onboarding-portal/submit'),    { headers: getAuthHeaders(), cache: 'no-store' }),
      ]);
      if (secRes.status === 401) {
        setInviteErrorTitle('Login required');
        setInviteError('Please log in to continue with your onboarding. Click the button below to go to the login page, then return to this link.');
        setView('invalid');
        return;
      }
      // BUG_461 — a failed sections GET used to fall through to
      // the wizard with sections = null, which rendered the LoadingScreen
      // forever. Surface the failure with a Retry instead.
      if (!secRes.ok) {
        let detail = '';
        try { detail = String((await secRes.json())?.error || ''); } catch { detail = ''; }
        setInviteErrorTitle('Could not load your onboarding');
        setInviteError(`Your onboarding sections could not be loaded${detail ? ` (${detail})` : ''}. Please try again in a moment.`);
        setView('invalid');
        return;
      }
      const secData: SectionsResponse = await secRes.json();
      const subData: SubmitStatusResponse | null = subRes.ok ? await subRes.json() : null;
      setSections(secData);

      const ls = subData?.lifecycleStatus || secData?.employee.lifecycleStatus || 'profile_in_progress';
      // When the status GET failed but the sections GET worked, derive the
      // status from the section rows so the Submitted screen never renders
      // without data (which used to spin forever on the fallback below).
      const effectiveStatus: SubmitStatusResponse | null = subData || (secData
        ? {
            lifecycleStatus: ls,
            sections: secData.sections.map((s) => ({ sectionKey: s.sectionKey, sectionName: s.sectionName, status: s.status, remarks: s.remarks })),
            enabledSections: secData.enabledSections,
          }
        : null);
      setSubmitStatus(effectiveStatus);

      if (ls === 'submitted_for_verification' || ls === 'verification_in_progress' || ls === 'pending_approval') {
        setView('submitted');
      } else if (ls === 'active') {
        // BUG_479 — an ACTIVE employee must never land back in the wizard
        // (it showed "Welcome, …" at 100% forever). Admin/HR viewers keep the
        // portal viewable — the same bypass rule EssAccessGate applies — while
        // the employee is handed off to their ESS dashboard.
        const role = (useAuthStore.getState().user?.role || '').toLowerCase();
        if (ADMIN_BYPASS_ROLES.has(role)) {
          setView('form');
        } else {
          setView('activated_redirect');
        }
      } else {
        // needs_correction / resubmitted → the form so they can edit; every
        // other pre-activation status stays in the wizard as well.
        setView('form');
      }
    } catch (e) {
      setInviteErrorTitle('Could not load your onboarding');
      setInviteError(e instanceof Error ? e.message : 'Network error while loading onboarding state');
      setView('invalid');
    }
  }, []);

  // ─── Step 1: validate the invitation token ───
  const validateToken = useCallback(async () => {
    if (!token) {
      // Employees who sign in with their credentials reach this page WITHOUT
      // a token — load their own onboarding state instead of the dead-end
      // "no token" screen. Unauthenticated visitors get the "please log in"
      // prompt via the 401 branch in loadFormState.
      try {
        const probe = await fetch(apiUrl('/api/employees/onboarding-portal/submit'), { headers: getAuthHeaders(), cache: 'no-store' });
        if (probe.ok) {
          await loadFormState();
          return;
        }
        if (probe.status === 404) {
          // Signed in, but no Employee row is linked to this User — the old
          // "No invitation token was found" copy was simply wrong here.
          setInviteErrorTitle('Onboarding record not found');
          setInviteError('We could not find your onboarding record. Please log in with the credentials HR sent you, or contact HR if the problem persists.');
          setView('invalid');
          return;
        }
      } catch { /* fall through to the invalid screen */ }
      setInviteErrorTitle('Invitation link not valid');
      setInviteError('No invitation token was found in the link. Please open the link from your invitation email, or sign in with the credentials HR sent you.');
      setView('invalid');
      return;
    }
    // The caller (Retry button) already switched to the loading view; nothing
    // is set synchronously here so the mount effect stays render-pure.
    try {
      const res = await fetch(apiUrl(`/api/employees/invitations/${encodeURIComponent(token)}`), {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const data: InvitationResponse = await res.json().catch(() => ({ valid: false, error: 'Invalid response from server' }));
      if (!res.ok || !data.valid) {
        setInviteErrorTitle('Invitation link not valid');
        setInviteError(data.error || (res.status === 404 ? 'Invitation not found' : 'Invalid or expired invitation'));
        setView('invalid');
        return;
      }
      setInvitation(data);
      const ls = data.employee?.lifecycleStatus || 'invitation_sent';
      if (ls === 'invitation_sent' || ls === 'pending_joining') {
        setView('welcome');
      } else {
        await loadFormState();
      }
    } catch (e) {
      setInviteErrorTitle('Invitation link not valid');
      setInviteError(e instanceof Error ? e.message : 'Network error while validating invitation');
      setView('invalid');
    }
  }, [token, loadFormState]);

  useEffect(() => { (async () => { await validateToken(); })(); }, [validateToken]);

  // BUG_479 — once the lifecycle is `active`, briefly show the "activated"
  // state (avoids a bare flash), then hand the employee off to their dashboard.
  useEffect(() => {
    if (view !== 'activated_redirect') return;
    const t = setTimeout(() => router.replace('/dashboards/employee'), 900);
    return () => clearTimeout(t);
  }, [view, router]);

  // ─── Step 2: accept the invitation ───
  const acceptInvitation = async () => {
    if (!token) return;
    setAccepting(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/invitations/${encodeURIComponent(token)}`), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ accept: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(`Failed to accept invitation: ${data.error || res.statusText}`, 'red');
        return;
      }
      toast('Invitation accepted — welcome aboard!');
      await loadFormState();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Network error', 'red');
    } finally {
      setAccepting(false);
    }
  };

  // ─── Render ───
  if (view === 'loading') {
    return <LoadingScreen />;
  }

  if (view === 'invalid') {
    return (
      <ErrorScreen
        title={inviteErrorTitle || 'Invitation link not valid'}
        message={inviteError}
        showInviteInfo={(inviteErrorTitle || 'Invitation link not valid') === 'Invitation link not valid'}
        onRetry={() => { setView('loading'); validateToken(); }}
        onLogin={() => router.push('/login')}
      />
    );
  }

  if (view === 'welcome' && invitation?.employee) {
    return <WelcomeScreen employee={invitation.employee} onAccept={acceptInvitation} accepting={accepting} />;
  }

  if (view === 'submitted' && submitStatus) {
    return (
      <SubmittedScreen
        status={submitStatus}
        // BUG_302 — the full section rows (name / status / submittedAt / data)
        // come from GET /sections; the submit-status payload only fills gaps.
        sectionRows={sections?.sections || []}
        // BUG_557/429 — lets the Documents "View details" rows open the file (signed link).
        employeeId={sections?.employee?.id || String((submitStatus.employee as { id?: string } | undefined)?.id || '')}
        onGoToDashboard={() => router.push('/dashboards/employee')}
        onOpenSection={(key) => { setPendingStepKey(key); setView('form'); }}
      />
    );
  }

  // BUG_479 — lifecycle `active`: the wizard is closed; redirect in progress.
  if (view === 'activated_redirect') {
    return (
      <div className="content-in" style={{ paddingTop: 80, paddingBottom: 80 }}>
        <div className="ess-ok" style={{ textAlign: 'center' }}>
          <div style={{ width: 60, height: 60, borderRadius: '50%', background: '#e7f8ef', color: 'var(--g)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="check" size={26} stroke={2.6} />
          </div>
          <h2 style={{ marginTop: 16 }}>Profile activated — taking you to your dashboard</h2>
          <p>Your ESS dashboard is unlocked. Opening it now…</p>
          <div style={{ marginTop: 18 }}>
            <Btn variant="primary" icon="dashboard" onClick={() => router.replace('/dashboards/employee')}>Go to dashboard now</Btn>
          </div>
        </div>
      </div>
    );
  }

  if (view === 'form' && sections) {
    return (
      <OnboardingWizard
        sections={sections}
        submitStatus={submitStatus}
        onReload={loadFormState}
        // BUG_302 — after a successful final submit the parent's state is
        // already refreshed by onReload (loadFormState also flips the view to
        // 'submitted' itself), so the wizard no longer passes a stale payload.
        onSubmitted={() => {
          // Optimistic lifecycle bump — covers the rare case where onReload
          // failed after a successful POST (the badge must never show a
          // pre-submit status on the Submitted screen).
          setSubmitStatus((prev) => prev && prev.lifecycleStatus !== 'submitted_for_verification'
            ? { ...prev, lifecycleStatus: 'submitted_for_verification' }
            : prev);
          setView('submitted');
        }}
        initialStepKey={pendingStepKey}
      />
    );
  }

  // Fallback — a view without its data (e.g. sections GET failed). Never an
  // endless spinner: offer the same Retry as the error screen.
  return (
    <ErrorScreen
      title="Could not load your onboarding"
      message="Something went wrong while loading your onboarding. Please try again."
      showInviteInfo={false}
      onRetry={() => { setView('loading'); validateToken(); }}
      onLogin={() => router.push('/login')}
    />
  );
}

// ─── Loading screen ───────────────────────────────────────────────────────
function LoadingScreen() {
  return (
    <div className="content-in" style={{ paddingTop: 80, paddingBottom: 80 }}>
      <div className="ess-ok">
        <div style={{ width: 44, height: 44, border: '3px solid #eef2f0', borderTopColor: 'var(--g)', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
        <h2 style={{ marginTop: 16 }}>Loading your onboarding portal…</h2>
        <p>Validating your invitation link.</p>
      </div>
    </div>
  );
}

// ─── Error screen (invalid / expired token, record not found, load failure) ─
function ErrorScreen({
  title, message, showInviteInfo = true, onRetry, onLogin,
}: {
  title?: string;
  message: string;
  showInviteInfo?: boolean;
  onRetry?: () => void;
  onLogin: () => void;
}) {
  return (
    <div className="content-in" style={{ paddingTop: 60, paddingBottom: 60, maxWidth: 640, margin: '0 auto' }}>
      <div className="card">
        <div className="card-b" style={{ textAlign: 'center', padding: '40px 28px' }}>
          <div style={{ width: 60, height: 60, borderRadius: '50%', background: '#fef2f2', color: 'var(--red)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="alert" size={28} />
          </div>
          <h2 style={{ margin: '14px 0 6px', fontSize: 19 }}>{title || 'Invitation link not valid'}</h2>
          <p className="muted sm" style={{ maxWidth: 460, margin: '0 auto 18px', lineHeight: 1.55 }}>
            {message || 'This invitation link is invalid, expired, or has already been used.'}
          </p>
          <div className="row g8" style={{ justifyContent: 'center', flexWrap: 'wrap' }}>
            {onRetry && <Btn icon="refresh" onClick={onRetry}>Try again</Btn>}
            <Btn icon="mail" onClick={() => toast('Please reach out to your HR contact for a new invitation.', 'blue')}>Contact HR</Btn>
            <Btn variant="primary" icon="key" onClick={onLogin}>Go to Login</Btn>
          </div>
        </div>
      </div>
      {showInviteInfo && (
        <div className="info-b" style={{ marginTop: 16 }}>
          <Icon name="info" size={15} />
          <div>
            Invitation links expire after 7 days for security. If your link has expired, your HR contact
            can resend a new invitation from the Preboarding module.
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Welcome screen (token valid, awaiting acceptance) ────────────────────
function WelcomeScreen({ employee, onAccept, accepting }: { employee: InvitationEmployee; onAccept: () => void; accepting: boolean }) {
  const name = `${employee.firstName || ''} ${employee.lastName || ''}`.trim() || 'there';
  return (
    <div className="content-in" style={{ paddingTop: 40, paddingBottom: 60, maxWidth: 760, margin: '0 auto' }}>
      <div className="card" style={{ overflow: 'hidden' }}>
        {/* Hero */}
        <div className="mail-hero" style={{ padding: '32px 32px 26px' }}>
          <span className="ess-kicker">Welcome to 3Boxes HRMS</span>
          <h2 style={{ margin: '8px 0 6px', fontSize: 24 }}>Hello, {employee.firstName || name}!</h2>
          <p style={{ margin: 0, maxWidth: 560 }}>
            You&apos;ve been invited to join <b style={{ color: '#fff' }}>{employee.department || 'the team'}</b>
            {employee.designation ? <> as <b style={{ color: '#fff' }}>{employee.designation}</b></> : null}.
            Accept the invitation to start completing your onboarding profile.
          </p>
        </div>

        <div className="card-b" style={{ padding: '24px 28px' }}>
          {/* Employee summary */}
          <div className="row g14 wrap" style={{ alignItems: 'stretch' }}>
            <div style={{ flex: '1 1 240px', padding: 16, background: '#f8faf9', border: '1px solid var(--bd2)', borderRadius: 10 }}>
              <div className="row g12" style={{ alignItems: 'center', marginBottom: 14 }}>
                <Avatar name={name} size={44} />
                <div>
                  <div className="strong" style={{ fontSize: 16 }}>{name}</div>
                  <div className="muted xs mono">{employee.employeeId}</div>
                </div>
              </div>
              <dl className="mini" style={{ margin: 0 }}>
                <dt>Department</dt><dd>{employee.department || '—'}</dd>
                <dt>Designation</dt><dd>{employee.designation || '—'}</dd>
                <dt>Work email</dt><dd className="mono">{employee.email}</dd>
                {employee.personalEmail && <><dt>Personal email</dt><dd className="mono">{employee.personalEmail}</dd></>}
              </dl>
            </div>

            {/* What happens next */}
            <div style={{ flex: '1 1 240px', padding: 16, background: '#fff', border: '1px solid var(--bd)', borderRadius: 10 }}>
              <div className="strong" style={{ fontSize: 13, marginBottom: 10 }}>What happens next</div>
              <ol className="plist" style={{ paddingLeft: 20, margin: 0 }}>
                <li>Accept this invitation to start your profile.</li>
                <li>Fill in the profile sections HR selected for you — you can save drafts.</li>
                <li>Submit each section for HR verification.</li>
                <li>Once all sections are verified, HR activates your account.</li>
                <li>Your ESS dashboard unlocks — you&apos;re all set!</li>
              </ol>
            </div>
          </div>

          {/* CTA */}
          <div className="ffoot" style={{ marginTop: 22, paddingTop: 18, borderTop: '1px solid var(--bd2)' }}>
            <span className="muted xs">
              <Icon name="shield" size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              Secure link · expires in 7 days
            </span>
            <div className="row g8">
              <Btn icon="mail" onClick={() => toast('Please reach out to your HR contact.', 'blue')}>Contact HR</Btn>
              <Btn variant="primary" icon="check" onClick={onAccept} disabled={accepting}>
                {accepting ? 'Accepting…' : 'Accept Invitation & Start Onboarding'}
              </Btn>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Submitted screen (profile fully submitted, awaiting HR verification) ─
/**
 * BUG_302 — the submitted-status page is a proper LIST, not a grid of bare
 * tags: every section shows its NAME, its status chip (colour semantics from
 * BUG_301), the submitted date/time, and a read-only "View Details" toggle
 * that renders the stored section data (labels + values, dd/mm/yyyy dates,
 * formatted mobiles, Yes/No booleans — SectionDetailsView below). Sections HR
 * returned carry a red "Needs Correction" chip, the HR remarks and a
 * "Fix this section" button that jumps straight to that wizard step.
 */
function SubmittedScreen({
  status,
  sectionRows,
  onGoToDashboard,
  onOpenSection,
  employeeId = '',
}: {
  status: SubmitStatusResponse;
  sectionRows: SectionRow[];
  onGoToDashboard: () => void;
  onOpenSection: (sectionKey: string) => void;
  /** Employee row id — used by the Documents details to open a file (BUG_557). */
  employeeId?: string;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);

  const ls = status.lifecycleStatus;
  const isPendingApproval = ls === 'pending_approval';
  const isActive = ls === 'active';
  const needsCorrection = ls === 'needs_correction' || ls === 'resubmitted';

  const headline = isActive
    ? 'You are all set — account activated!'
    : isPendingApproval
      ? 'Profile approved — activation in progress'
      : needsCorrection
        ? 'HR returned some sections for correction'
        : 'Profile submitted for verification';

  const subline = isActive
    ? 'Welcome aboard! Your ESS dashboard is unlocked — explore your leave, attendance and payslips.'
    : isPendingApproval
      ? 'HR has verified your profile. Final approval is being processed and your dashboard unlocks automatically.'
      : needsCorrection
        ? 'Please open each section marked below, apply the requested changes and resubmit.'
        : 'HR is reviewing your details and documents. You will be notified as each section is verified.';

  // BUG_301 / BUG_556 — colour semantics for the overall lifecycle badge come
  // from the shared map (lifecycleTone): submitted / resubmitted / active read
  // green, amber only while HR verification or the activation approval is
  // still outstanding ("awaiting verification"), red while corrections are
  // pending, neutral otherwise. Section chips below use SECTION_STATUS_TONES.
  const tone = lifecycleTone(ls);

  // Merge the rich rows (GET /sections: name, status, submittedAt, data,
  // verifiedAt/By) with the submit-status payload (GET /submit fills any gap).
  // Rows follow the wizard's design order; unknown keys keep their position.
  type SubmittedRow = {
    sectionKey: string;
    sectionName: string;
    status: SectionStatus;
    remarks: string | null;
    submittedAt: string | null;
    verifiedAt: string | null;
    verifiedByName: string | null;
    data: Record<string, unknown> | null;
  };
  const rows: SubmittedRow[] = (() => {
    // The wizard's display names win (they carry the current wording, e.g.
    // "Family & Dependants"); stored rows from older saves keep their label
    // for keys the wizard no longer knows.
    const sectionNameFor = (key: string, fallback?: string | null) =>
      WIZARD_SECTIONS.find(w => w.key === key)?.name || fallback || key;
    const byKey = new Map<string, SubmittedRow>();
    for (const r of sectionRows) {
      byKey.set(r.sectionKey, {
        sectionKey: r.sectionKey,
        sectionName: sectionNameFor(r.sectionKey, r.sectionName),
        status: r.status,
        remarks: r.remarks || null,
        submittedAt: r.submittedAt || null,
        verifiedAt: r.verifiedAt || null,
        verifiedByName: r.verifiedByName || null,
        data: r.data || null,
      });
    }
    for (const s of Array.isArray(status.sections) ? status.sections : []) {
      if (byKey.has(s.sectionKey)) continue;
      byKey.set(s.sectionKey, {
        sectionKey: s.sectionKey,
        sectionName: sectionNameFor(s.sectionKey, s.sectionName),
        status: (s.status as SectionStatus) || 'not_started',
        remarks: s.remarks || null,
        submittedAt: s.submittedAt || null,
        verifiedAt: null,
        verifiedByName: null,
        data: null,
      });
    }
    const order = WIZARD_SECTIONS.map(w => w.key);
    return Array.from(byKey.values()).sort((a, b) => {
      const ia = order.indexOf(a.sectionKey);
      const ib = order.indexOf(b.sectionKey);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
  })();

  // Only sections that were actually sent to HR are listed here — a joiner who
  // never submitted anything reaches the wizard, not this screen.
  const visibleRows = rows.filter((r) => r.submittedAt || (r.status !== 'not_started' && r.status !== 'in_progress'));
  // Overall submitted date/time = the latest per-section submission.
  const latestSubmittedAt = visibleRows
    .map((r) => r.submittedAt)
    .filter((d): d is string => !!d)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] || status.submittedAt || null;
  const firstFixKey = visibleRows.find((r) => r.status === 'needs_correction')?.sectionKey || null;

  return (
    <div className="content-in" style={{ paddingTop: 40, paddingBottom: 60, maxWidth: 860, margin: '0 auto' }}>
      <div className="card" style={{ overflow: 'hidden' }}>
        <div className="mail-hero" style={{ padding: '32px 32px 26px' }}>
          <span className="ess-kicker">Onboarding status</span>
          <h2 style={{ margin: '8px 0 6px', fontSize: 23 }}>{headline}</h2>
          <p style={{ margin: 0, maxWidth: 600 }}>{subline}</p>
        </div>
        <div className="card-b" style={{ padding: '22px 28px' }}>
          <div className="row g8 wrap" style={{ marginBottom: 16 }}>
            <Badge tone={tone as any}>{LIFECYCLE_LABELS[ls] || ls}</Badge>
            {latestSubmittedAt && <span className="muted xs">Submitted {fmtDateTime(latestSubmittedAt)}</span>}
          </div>

          {/* BUG_302 — one row per section: name · status chip · submitted
              date-time · View Details (read-only) · Fix link for corrections */}
          {visibleRows.length > 0 && (
            <div style={{ marginBottom: 18 }}>
              {visibleRows.map((r) => {
                const open = openKey === r.sectionKey;
                const hasDetails = !!r.data && Object.keys(r.data).length > 0;
                return (
                  <div key={r.sectionKey} style={{ border: '1px solid var(--bd2)', borderRadius: 10, marginBottom: 8, background: '#fff', overflow: 'hidden' }}>
                    <div className="row jb" style={{ padding: '10px 14px', gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ minWidth: 0 }}>
                        <b className="sm">{r.sectionName}</b>
                        <div className="muted xs" style={{ marginTop: 2 }}>
                          {r.submittedAt
                            ? <>Submitted {fmtDateTime(r.submittedAt)}</>
                            : <>Not submitted yet</>}
                          {r.status === 'verified' && r.verifiedAt
                            ? <> · Verified {fmtDateTime(r.verifiedAt)}{r.verifiedByName ? ` by ${r.verifiedByName}` : ''}</>
                            : null}
                        </div>
                      </div>
                      <div className="row g8" style={{ flex: 'none', alignItems: 'center' }}>
                        <Badge tone={SECTION_STATUS_TONES[r.status] || 'gray'}>{SECTION_STATUS_LABELS[r.status] || r.status}</Badge>
                        <Btn small variant="ghost" icon="eye" onClick={() => setOpenKey(open ? null : r.sectionKey)}>
                          {open ? 'Hide details' : 'View Details'}
                        </Btn>
                        {r.status === 'needs_correction' && (
                          <Btn small icon="edit" onClick={() => onOpenSection(r.sectionKey)}>Fix this section</Btn>
                        )}
                      </div>
                    </div>
                    {open && (
                      <div style={{ padding: '0 14px 12px', borderTop: '1px dashed var(--bd2)' }}>
                        {r.status === 'needs_correction' && r.remarks && (
                          <div className="warn" style={{ marginTop: 10 }}>
                            <Icon name="alert" size={14} />
                            <div><b>HR remarks:</b> {r.remarks}</div>
                          </div>
                        )}
                        {hasDetails
                          ? <div style={{ paddingTop: r.status === 'needs_correction' && r.remarks ? 12 : 10 }}>
                              <SectionDetailsView sectionKey={r.sectionKey} data={r.data as Record<string, unknown>} employeeId={employeeId} />
                            </div>
                          : r.sectionKey === 'documents'
                            ? <div className="muted xs" style={{ paddingTop: 10 }}>
                                No file list was recorded for this submission — open the Documents step of your profile to see the uploaded files.
                              </div>
                            : <div className="muted xs" style={{ paddingTop: 10 }}>No details recorded for this section.</div>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {needsCorrection && firstFixKey && (
            <div className="warn" style={{ marginBottom: 16 }}>
              <Icon name="alert" size={15} />
              <div>
                {visibleRows.filter((r) => r.status === 'needs_correction' && r.remarks).map((r) => (
                  <div key={r.sectionKey} style={{ marginTop: 4 }}>
                    <b>{r.sectionName}:</b> {r.remarks}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="ffoot" style={{ paddingTop: 16, borderTop: '1px solid var(--bd2)' }}>
            <span className="muted xs">Questions? Your HR contact can help at every step.</span>
            <div className="row g8">
              {needsCorrection && firstFixKey && (
                <Btn icon="edit" onClick={() => onOpenSection(firstFixKey)}>Review corrections</Btn>
              )}
              {isActive && <Btn variant="primary" icon="dashboard" onClick={onGoToDashboard}>Go to dashboard</Btn>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── BUG_302 — read-only detail rendering used by "View Details" ───────────
// Every stored section JSON is rendered as label / value pairs: dd/mm/yyyy
// dates, formatted mobiles, Yes/No booleans, and the repeatable rows
// (dependents / contacts / employers / education) as their own sub-blocks.
// Labels come from fieldLabelFor (FIELD_LABELS), the same source the audit
// trail uses, so the wording matches the rest of the product.

// Keys rendered as dates (dd/mm/yyyy) and phone numbers (formatted mobile).
const DATE_VALUE_KEYS = new Set(['dob', 'dateofbirth', 'joindate', 'resigndate', 'passportvaliduntil']);
const PHONE_VALUE_KEYS = new Set(['mobile', 'phone', 'altphone']);
// HRMS_BUG_457 — the bank account number is MASKED in the read-only views
// ("Mask the account number in views"): only the last 4 digits stay visible.
const MASKED_VALUE_KEYS = new Set(['accountnumber', 'confirmaccountnumber']);
// Internal keys that must never be printed (data URLs / bookkeeping).
const DETAIL_SKIP_KEYS = new Set(['photopreview', 'bankproofid', '__pinpatch', 'uploaded']);

/** HRMS_BUG_457 — keep the last 4 digits readable, mask the rest. */
function maskAccountNumber(v: string): string {
  const digits = String(v).replace(/\s/g, '');
  const tail = digits.slice(-4);
  const head = digits.slice(0, Math.max(0, digits.length - 4));
  return `${'•'.repeat(Math.min(8, Math.max(4, head.length)))}${tail}`;
}

function detailValue(key: string, v: unknown): string {
  if (v === undefined || v === null || String(v).trim() === '') return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  const k = key.toLowerCase();
  if (MASKED_VALUE_KEYS.has(k)) return maskAccountNumber(String(v));
  if (DATE_VALUE_KEYS.has(k) || k.endsWith('date')) return fmtDateDMY(String(v));
  if (PHONE_VALUE_KEYS.has(k)) return formatMobileValue(v);
  return String(v);
}

function DetailPairs({ entries }: { entries: [string, unknown][] }) {
  const filled = entries.filter(([k, v]) =>
    !DETAIL_SKIP_KEYS.has(k.toLowerCase())
    && v !== undefined && v !== null
    && !(typeof v === 'string' && v.trim() === ''));
  if (!filled.length) return null;
  return (
    <div>
      {filled.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', gap: 12, padding: '3.5px 0', fontSize: 12.5 }}>
          <span style={{ flex: 'none', width: 220, color: 'var(--mu)' }}>{fieldLabelFor(k)}</span>
          <span style={{ fontWeight: 600, overflowWrap: 'anywhere', minWidth: 0 }}>{detailValue(k, v)}</span>
        </div>
      ))}
    </div>
  );
}

function SectionDetailsView({ sectionKey, data, employeeId = '' }: { sectionKey: string; data: Record<string, unknown>; employeeId?: string }) {
  const scalars: [string, unknown][] = [];
  const lists: { key: string; rows: Record<string, unknown>[] }[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (DETAIL_SKIP_KEYS.has(k.toLowerCase())) continue;
    if (Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
      lists.push({ key: k, rows: v as Record<string, unknown>[] });
    } else {
      scalars.push([k, v]);
    }
  }
  // The Documents section's snapshot of uploaded files (the live files live in
  // the Document table — the wizard's Documents step shows those).
  const uploaded = sectionKey === 'documents' && Array.isArray(data.uploaded)
    ? (data.uploaded as Record<string, unknown>[])
    : [];

  return (
    <div>
      <DetailPairs entries={scalars} />
      {lists.map((l) => (
        <div key={l.key} style={{ marginTop: scalars.length ? 14 : 0 }}>
          <div className="obw-subhead" style={{ margin: '6px 0 8px' }}>{fieldLabelFor(l.key)}</div>
          {l.rows.map((row, i) => (
            <div key={i} style={{ border: '1px solid var(--bd2)', borderRadius: 9, padding: '8px 12px', marginBottom: 8, background: '#fbfdfc' }}>
              <div className="muted xs" style={{ marginBottom: 4 }}>{fieldLabelFor(l.key)} {i + 1}</div>
              <DetailPairs entries={Object.entries(row)} />
            </div>
          ))}
        </div>
      ))}
      {uploaded.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div className="obw-subhead" style={{ margin: '6px 0 8px' }}>Uploaded documents</div>
          {/* BUG_557/429 — every uploaded slot by its label, so a two-sided
              document (Aadhaar front / back) reads as two distinct rows, each
              with its own file name, upload date and a read-only View link. */}
          {uploaded.map((u, i) => {
            const rowType = String(u.type ?? '').toLowerCase();
            // Document Requirements — the slot label recorded at save time wins
            // (custom HR-added documents have no built-in slot); built-ins are
            // resolved by type for snapshots saved before the label existed.
            const recorded = String(u.label ?? '').trim();
            let slot = DOCUMENT_SLOTS.find((s) => s.type === rowType);
            // HRMS_BUG_294 — identity uploads (aadhaar / pan_card / passport) carry the chosen type.
            const identity = IDENTITY_DOCUMENT_TYPES.find((c) => c.value === rowType);
            if (!slot && identity) slot = DOCUMENT_SLOTS.find((s) => s.key === 'identity_document');
            const fileName = String(u.name || '');
            const docId = u.id ? String(u.id) : '';
            const rowLabel = recorded
              || (slot ? (identity ? `${slot.label} — ${identity.label}` : slot.label) : String(u.category || 'Document'));
            const v = hrVerificationStatus(u.status);
            return (
              <div key={i} style={{ display: 'flex', gap: 12, padding: '3.5px 0', fontSize: 12.5, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ flex: 'none', width: 220, color: 'var(--mu)' }}>{rowLabel}</span>
                <span style={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{fileName || rowLabel}</span>
                <span className="muted xs">{u.uploadedAt ? `Uploaded ${fmtDateDMY(String(u.uploadedAt))}` : 'Uploaded'}</span>
                {/* HRMS_BUG_294 — HR verification status of the upload */}
                <span style={{ fontSize: 8.5, fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase', borderRadius: 4, padding: '1.5px 5px', color: v === 'verified' ? '#1b7f4b' : v === 'needs_correction' ? '#b42318' : '#6b7a75', background: v === 'verified' ? '#e7f6ec' : v === 'needs_correction' ? '#fde8e8' : '#eef2f0' }}>
                  {HR_VERIFICATION_LABELS[v]}
                </span>
                {employeeId && docId ? (
                  <Btn small variant="ghost" icon="eye" onClick={() => openDocument(employeeId, { id: docId, name: fileName })}>View</Btn>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// The design-matched wizard
// ═══════════════════════════════════════════════════════════════════════════

// "Keep handy" checklist from the design's right rail — derived from the
// Document Requirements the joiner must upload (BUG_459): every mandatory slot,
// two-sided documents collapsed to one line, experienced-only slots grouped.
function keepHandyList(slots: DocumentSlot[]): string[] {
  const demanded = slots.filter((s) => s.required);
  const everyone: string[] = [];
  const seen = new Set<string>();
  for (const s of demanded.filter((x) => !x.experiencedOnly)) {
    // Aadhaar card — front / Aadhaar card — back → "Aadhaar card (front & back)"
    const base = s.side ? s.label.replace(/\s*—\s*(front|back)\s*$/i, '').trim() : s.label;
    const line = s.side ? `${base} (front & back)` : base;
    if (!seen.has(line)) { seen.add(line); everyone.push(line); }
  }
  const experienced = demanded.filter((x) => x.experiencedOnly).map((x) => x.label);
  if (experienced.length) everyone.push(`${experienced.join(' & ')} (experienced hires)`);
  return everyone;
}

// BUG_366 validation lives in @/lib/onboarding-validation (shared with the server).

/** One upload slot as returned by GET /api/employees/onboarding-portal/documents (Document Requirements). */
type PortalDocSlot = {
  key?: unknown; label?: unknown; category?: unknown; type?: unknown; note?: unknown;
  mandatory?: unknown; experiencedOnly?: unknown;
};

/**
 * Document Requirements — the portal renders exactly the slot list the
 * documents API returns (`slots`, from Settings > Employee Settings > Document
 * Requirements). Mapped back to the validator's DocumentRequirement shape so
 * the client-side check uses the same effectiveDocumentSlots rules as the
 * server (built-in behaviour flags are restored by key). No list in the
 * response → null → the built-in DOCUMENT_SLOTS list applies. An EMPTY list is
 * honoured as "HR deactivated every document" (same as the server) — it must
 * not fall back to the built-in list.
 */
function configuredFromApiSlots(slots: unknown): DocumentRequirement[] | null {
  if (!Array.isArray(slots)) return null;
  const list: DocumentRequirement[] = [];
  for (const raw of slots as PortalDocSlot[]) {
    if (!raw || typeof raw !== 'object') continue;
    const key = String(raw.key ?? '').trim();
    const label = String(raw.label ?? '').trim();
    const category = String(raw.category ?? '').trim();
    const type = String(raw.type ?? '').trim();
    if (!key || !label || !category || !type) continue;
    list.push({
      key, label, category, type,
      note: typeof raw.note === 'string' ? raw.note : undefined,
      mandatory: raw.mandatory === true,
      active: true,
      appliesTo: raw.experiencedOnly === true ? 'experienced' : 'all',
      builtin: false,
    });
  }
  return list;
}

type PortalDocumentsResponse = { documents: DocumentRowLike[]; configured: DocumentRequirement[] | null };

// ─── Live document rows of the joiner (Documents step) ─────────────────────
// Loaded once per wizard mount and reloaded after every upload / remove. A
// failure is surfaced to the Documents step with a Retry (BUG_461) instead of
// being swallowed as an empty list.
/**
 * BUG_461 — the Documents step reads the LIGHT summary list
 * (/onboarding-portal/documents: no file bytes) instead of
 * /api/employees/[id]/documents, which embedded every upload as a data URL and
 * kept the step on "Loading documents…" for as long as the files were big.
 * A stalled request is aborted after 20s and reported as an error with Retry —
 * never an endless skeleton.
 */
const DOCS_REQUEST_TIMEOUT_MS = 20000;
async function fetchEmployeeDocuments(): Promise<PortalDocumentsResponse> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), DOCS_REQUEST_TIMEOUT_MS) : null;
  try {
    const res = await fetch(apiUrl('/api/employees/onboarding-portal/documents'), {
      headers: getAuthHeaders(),
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!res.ok) {
      let detail = '';
      try { detail = String((await res.json())?.error || ''); } catch { detail = ''; }
      throw new Error(detail || `Request failed (${res.status})`);
    }
    const json = await res.json();
    return {
      documents: Array.isArray(json?.documents) ? json.documents : [],
      configured: configuredFromApiSlots(json?.slots),
    };
  } catch (e) {
    if (controller?.signal.aborted) throw new Error('The server took too long to respond');
    throw e instanceof Error ? e : new Error('Network error');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function useEmployeeDocuments(employeeId: string) {
  const [docs, setDocs] = useState<DocumentRowLike[]>([]);
  // Document Requirements — the HR-configured slot list (null = not loaded / none → built-in list)
  const [configured, setConfigured] = useState<DocumentRequirement[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');

  // Initial load — state is only set after the request settles (never synchronously in the effect).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // A different employee (admin previewing another record) → start from a clean skeleton.
      queueMicrotask(() => { if (!cancelled) { setLoading(true); setError(''); } });
      try {
        const res = await fetchEmployeeDocuments();
        if (cancelled) return;
        setDocs(res.documents);
        setConfigured(res.configured);
        setError('');
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Network error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [employeeId]); // employeeId only re-runs the own-rows fetch per record

  // Silent reload — used after every upload / remove (the slot list stays on screen).
  const reload = useCallback(async () => {
    if (!employeeId) return;
    try {
      const res = await fetchEmployeeDocuments();
      setDocs(res.documents);
      setConfigured(res.configured);
      setError('');
    } catch (e) {
      // Keep the last known list — only flag the failure so the step can retry.
      setError(e instanceof Error ? e.message : 'Network error');
    } finally {
      setLoading(false);
    }
  }, [employeeId]);
  // Retry (BUG_461) — shows the skeleton again, then reloads. Called from the
  // step's Retry button, never from an effect.
  const retry = useCallback(async () => {
    setLoading(true);
    await reload();
  }, [reload]);

  return { docs, configured, loading, error, reload, retry };
}

/** Shape of a Document row as returned by GET /api/employees/onboarding-portal/documents. */
type UploadedDocRow = DocumentRowLike & { id?: string; name?: string; createdAt?: string; uploadedAt?: string };

function OnboardingWizard({
  sections,
  submitStatus,
  onReload,
  onSubmitted,
  initialStepKey = null,
}: {
  sections: SectionsResponse;
  submitStatus: SubmitStatusResponse | null;
  onReload: () => Promise<void>;
  onSubmitted: () => void;
  /** BUG_302 — section to open directly on mount (jump from the Submitted screen). */
  initialStepKey?: string | null;
}) {
  const emp = sections.employee;
  const rows = sections.sections;

  // Enabled wizard steps: keep the design order, keep only sections HR asked
  // for (BUG_340), always end with Review & Submit. Health / Nominees /
  // Statutory are gone from WIZARD_SECTIONS so they can never appear again.
  const steps = useMemo(() => {
    const enabled: string[] = Array.isArray(sections.enabledSections) && sections.enabledSections.length
      ? sections.enabledSections
      : WIZARD_SECTIONS.filter(s => !s.optional && s.key !== 'review').map(s => s.key);
    const visible = WIZARD_SECTIONS.filter(s => s.key !== 'review' && enabled.includes(s.key));
    return [...visible, WIZARD_SECTIONS[WIZARD_SECTIONS.length - 1]]; // review always last
  }, [sections.enabledSections]);

  const rowFor = useCallback((key: string) => rows.find(r => r.sectionKey === key), [rows]);

  // BUG_302 — jump target from the Submitted screen ("Fix this section"):
  // open that section instead of the first step. Validated against the actual
  // wizard steps (the review step is a legal target too).
  const [activeKey, setActiveKey] = useState<string>(
    initialStepKey && steps.some(s => s.key === initialStepKey) ? initialStepKey : (steps[0]?.key || 'personal'),
  );
  const [submittingProfile, setSubmittingProfile] = useState(false);
  const [declared, setDeclared] = useState(false);
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);

  const activeIdx = Math.max(0, steps.findIndex(s => s.key === activeKey));
  const activeStep = steps[activeIdx];
  const activeRow = activeStep?.key === 'review' ? null : rowFor(activeStep.key);
  const needsCorrection = activeRow?.status === 'needs_correction';
  const onDocuments = activeStep?.key === 'documents';

  // Section data cache — local edits per section, seeded from the row data
  const [dataMap, setDataMap] = useState<Record<string, Record<string, any>>>({});
  useEffect(() => {
    if (!activeStep || activeStep.key === 'review') return;
    const key = activeStep.key;
    setDataMap(prev => {
      if (prev[key]) return prev;
      const seed: Record<string, any> = { ...(rowFor(key)?.data || {}) };
      // Prefill HR-owned identity fields on Personal
      if (key === 'personal') {
        seed.firstName = emp.firstName || '';
        seed.lastName = emp.lastName || '';
        if (!seed.companyEmail) seed.companyEmail = emp.email || '';
        // BUG_506 — Mobile Number moved to Personal: prefill from the
        // employee record so the joiner only has to confirm/correct it.
        if (!seed.mobile) seed.mobile = emp.phone || '';
      }
      if (key === 'address') {
        if (!seed.companyEmail) seed.companyEmail = emp.email || '';
        // "Same as permanent address" starts checked — persist the flag so the
        // saved data and the validator always agree.
        if (seed.sameAsPermanent === undefined) seed.sameAsPermanent = true;
      }
      return { ...prev, [key]: seed };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  // Live document rows of the joiner (Documents step) — BUG_459/461
  const docState = useEmployeeDocuments(emp.id);
  // Document Requirements — a document HR added in Settings while this page was
  // open shows as soon as the joiner (re)opens the Documents step: refresh the
  // slot list + the missing check on every entry to the step. The first entry
  // is covered by the hook's own mount load.
  const documentsEntryRef = useRef(false);
  useEffect(() => {
    if (activeStep?.key !== 'documents') { documentsEntryRef.current = false; return; }
    if (!documentsEntryRef.current) { documentsEntryRef.current = true; return; }
    void docState.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStep?.key]);
  // BUG_459 — "experienced joiner" = Experience rows on record (server answer)
  // or a filled employer in the Experience data typed so far.
  const experienced = !!sections.isExperienced
    || experiencedFromSectionData(dataMap.experience || rowFor('experience')?.data);
  // BUG_457 — a cancelled cheque is not demanded while the joiner has no salary account.
  const salaryNotCreated = bankSalaryAccountNotCreated(dataMap.bank || rowFor('bank')?.data);
  // Mandatory slots without an uploaded file. While the list is loading or
  // could not be loaded we do not block here — the sections API and the final
  // submit re-check against the Document table.
  const missingDocs: DocumentSlot[] = (docState.loading || docState.error)
    ? []
    : missingDocumentSlots(docState.docs, { experienced, salaryAccountNotCreated: salaryNotCreated, configured: docState.configured });
  // Document Requirements — the Documents step renders exactly the HR-configured
  // slot list (Settings > Employee Settings > Document Requirements); the
  // built-in DOCUMENT_SLOTS list applies until the documents API answered (or
  // when the tenant has no configuration).
  const documentSlots: DocumentSlot[] = useMemo(() => effectiveDocumentSlots(docState.configured), [docState.configured]);
  const keepHandy = useMemo(() => keepHandyList(documentSlots), [documentSlots]);

  // Context shared with the server-side validator (same rules on both sides).
  // Plain object — cheap to build, and the values come straight from state.
  const documentsReady = !docState.loading && !docState.error;
  const validationCtx = {
    dateOfJoining: emp.dateOfJoining || null,
    documents: documentsReady ? docState.docs : undefined,
    experienced,
    salaryAccountNotCreated: salaryNotCreated,
    configured: docState.configured,
  };

  // A step counts as done once submitted — unless HR sent it back or the
  // joiner re-saved it as a draft after a correction (submittedAt stays set
  // on needs_correction / in_progress rows), or, for Documents, a mandatory
  // file was removed after saving (BUG_459).
  const isStepDone = (key: string) => {
    const r = rowFor(key);
    if (!r?.submittedAt || r.status === 'needs_correction' || r.status === 'in_progress' || r.status === 'not_started') return false;
    if (key === 'documents') return missingDocs.length === 0;
    return true;
  };

  // Progress: submitted required sections (Overseas is optional and excluded).
  // BUG_365: only the sections that remain in the wizard are counted.
  // BUG_431: a section HR sent back for correction no longer counts as done —
  // submittedAt stays set on needs_correction rows, so it must be excluded or
  // the banner shows 100% and Submit stays enabled.
  const requiredSteps = steps.filter(s => s.key !== 'review' && !s.optional);
  const doneCount = requiredSteps.filter(s => isStepDone(s.key)).length;
  const requiredTotal = requiredSteps.length;
  const allRequiredDone = requiredTotal > 0 && doneCount >= requiredTotal;
  const pct = requiredTotal ? Math.round((doneCount / requiredTotal) * 100) : 0;
  // BUG_431 — the banner calls out the sections HR returned for correction
  // ("1 section needs correction") so the drop from 100% is explained in words.
  const correctionCount = requiredSteps.filter(s => rowFor(s.key)?.status === 'needs_correction').length;

  // Deadline: joining date minus 7 days (design: "Complete by 08 Dec" for a
  // 15 Dec joiner); fall back to today + 7 days.
  const deadline = useMemo(() => {
    if (emp.dateOfJoining) {
      const dt = new Date(emp.dateOfJoining);
      if (!isNaN(dt.getTime())) {
        dt.setDate(dt.getDate() - 7);
        return dt;
      }
    }
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d;
  }, [emp.dateOfJoining]);
  // "Today" is read once per mount (lazy initialiser) — never during a re-render.
  const [today] = useState(() => Date.now());
  const daysLeft = Math.max(0, Math.ceil((deadline.getTime() - today) / 86400000));

  const setData = (key: string, patch: Record<string, any>) =>
    setDataMap(prev => {
      // Bundled patches (PIN auto-fill) arrive as { __pinpatch: {...} } and are
      // merged field-by-field instead of stored under the sentinel key.
      const bundled = (patch as any).__pinpatch;
      const base = { ...(prev[key] || {}) };
      const merged = bundled && typeof bundled === 'object' ? { ...base, ...bundled } : { ...base, ...patch };
      delete (merged as any).__pinpatch;
      return { ...prev, [key]: merged };
    });

  // Inline validation errors for the ACTIVE section (BUG_366)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // BUG_366 — every navigation (stepper pill, Review row button, Previous)
  // clears the previous step's inline errors, so a stale "required" banner or
  // highlight never bleeds into another section. Saves keep their errors until
  // the next validation runs.
  const gotoStep = useCallback((key: string) => {
    setFieldErrors({});
    setActiveKey(key);
  }, []);

  // Save the active section (draft keeps it editable; submit validates first)
  const [savingState, setSavingState] = useState<'draft' | 'submit' | null>(null);
  const saveSection = async (action: 'draft' | 'submit', advance = false) => {
    if (!activeStep || activeStep.key === 'review') return;
    // BUG_366 — validate mandatory fields on Save & Continue. "Save for
    // later" stays a no-validation draft so employees can park incomplete
    // work, exactly like the design's draft promise. The documents step also
    // needs the live file list (BUG_459) and the Personal step the joining
    // date (BUG_441) — both travel in validationCtx.
    if (action === 'submit') {
      const errs = validateSectionData(activeStep.key, dataMap[activeStep.key] || {}, validationCtx);
      setFieldErrors(errs);
      if (Object.keys(errs).length > 0) {
        const n = Object.keys(errs).length;
        toast(onDocuments
          ? `${n} mandatory document${n !== 1 ? 's' : ''} still to upload`
          : `${n} required field${n !== 1 ? 's' : ''} need your attention`, 'red');
        return; // do not proceed until the mandatory fields are filled
      }
    } else {
      setFieldErrors({});
    }
    // Documents: the section JSON keeps a snapshot of what was uploaded at
    // save time (HR sees it in previousData); validation uses the live rows.
    // Document Requirements — each row records its slot label so the Review /
    // submitted screen names custom HR-added documents too.
    const payload = activeStep.key === 'documents'
      ? {
          uploaded: docState.docs.map((d) => {
            const row = d as UploadedDocRow;
            const docType = String(d.type || '').toLowerCase();
            const slot = documentSlots.find((s) => s.category === d.category
              && (String(s.type).toLowerCase() === docType || (s.identityChoice || []).some((c) => c.value === docType)));
            const identity = slot?.identityChoice ? IDENTITY_DOCUMENT_TYPES.find((c) => c.value === docType) : null;
            return {
              id: row.id, name: row.name, category: d.category, type: d.type,
              label: slot ? (identity ? `${slot.label} — ${identity.label}` : slot.label) : null,
              uploadedAt: row.createdAt || row.uploadedAt || null,
            };
          }),
        }
      : dataMap[activeStep.key] || {};
    setSavingState(action);
    try {
      const res = await fetch(apiUrl('/api/employees/onboarding-portal/sections'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ sectionKey: activeStep.key, data: payload, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || `Failed to save ${activeStep.name}`, 'red');
        // Server-side validation errors (BUG_366) and the bank-account 409
        // (BUG_457) arrive as { fields } → shown inline on the step.
        if (data.fields && typeof data.fields === 'object') {
          setFieldErrors(data.fields as Record<string, string>);
        } else {
          setFieldErrors({ __request: String(data.error || '') });
        }
        return;
      }
      toast(action === 'draft' ? 'Saved for later — continue anytime' : `${activeStep.name} saved`, 'blue');
      await onReload();
      if (advance) {
        setFieldErrors({});
        const next = steps[activeIdx + 1];
        if (next && next.key !== 'review') setActiveKey(next.key);
        else if (next && next.key === 'review') setActiveKey('review');
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Network error', 'red');
    } finally {
      setSavingState(null);
    }
  };

  // Final submit for HR verification
  const submitProfile = async () => {
    setSubmittingProfile(true);
    setShowSubmitConfirm(false);
    try {
      const res = await fetch(apiUrl('/api/employees/onboarding-portal/submit'), {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || 'Failed to submit profile', 'red');
        if (data.missingSections?.length) toast(`Missing: ${data.missingSections.join(', ')}`, 'red');
        // BUG_459 — the server found mandatory documents missing: take the
        // joiner straight to the step that lists them inline.
        if (Array.isArray(data.missingSections) && data.missingSections.includes('documents')) {
          setFieldErrors(Object.fromEntries(
            (Array.isArray(data.missingDocuments) ? data.missingDocuments : missingDocs.map((s) => s.key))
              .map((k: string) => [`doc-${k}`, 'This document is required']),
          ));
          setActiveKey('documents');
        }
        return;
      }
      toast('Profile submitted for HR verification!');
      await onReload();
      // BUG_302 — no stale payload is passed any more: onReload already
      // refreshed the parent's submitStatus + section rows (GET /sections).
      onSubmitted();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Network error', 'red');
    } finally {
      setSubmittingProfile(false);
    }
  };

  const lifecycle = submitStatus?.lifecycleStatus || emp.lifecycleStatus;
  // BUG_479 — an ACTIVE employee's wizard is a read-only copy (the employee
  // is normally redirected to the ESS dashboard; admin/HR previewers land here).
  // Every save / upload control is disabled and the sections API refuses writes.
  const readOnly = lifecycle === 'active';

  return (
    <div className="content-in obw" style={{ paddingBottom: 60 }}>
      {/* ── Hero banner ── */}
      <div className="obw-hero">
        <div style={{ minWidth: 0 }}>
          <span className="obw-kicker"><Icon name="calendar" size={12} />Onboarding · Joining {fmtDate(emp.dateOfJoining)}</span>
          {readOnly ? (
            <>
              <h1>Welcome, {emp.firstName || 'there'}. Your profile is active.</h1>
              <p>HR verified and activated your profile. This page is a read-only copy of what you submitted — use My Profile for any change.</p>
            </>
          ) : (
            <>
              <h1>Welcome, {emp.firstName || 'there'}. Let&apos;s complete your profile.</h1>
              <p>
                HR has already set up your job details. Fill in the sections below and upload your documents —
                HR will verify and activate your profile.
              </p>
            </>
          )}
        </div>
        <div className="obw-hero-right">
          <div className="obw-ring">
            <svg width="74" height="74" viewBox="0 0 74 74">
              <circle className="ring-track" cx="37" cy="37" r="31" fill="none" strokeWidth="7" />
              <circle
                className="ring-val" cx="37" cy="37" r="31" fill="none" strokeWidth="7" strokeLinecap="round"
                strokeDasharray={`${2 * Math.PI * 31}`}
                strokeDashoffset={`${2 * Math.PI * 31 * (1 - pct / 100)}`}
              />
            </svg>
            <div className="obw-ring-txt">{pct}%</div>
          </div>
          <div className="obw-ring-meta">
            <b>{doneCount} of {requiredTotal} required sections</b>
            {correctionCount > 0 && (
              <div style={{ marginTop: 2, fontSize: 10.5, fontWeight: 700, color: '#fca5a5' }}>
                {correctionCount} section{correctionCount !== 1 ? 's' : ''} need{correctionCount === 1 ? 's' : ''} correction
              </div>
            )}
            {daysLeft > 0
              ? <>Due {fmtDate(deadline.toISOString())} · <span style={{ color: '#fbbf24' }}>{daysLeft} day{daysLeft !== 1 ? 's' : ''} left</span></>
              : <>Due {fmtDate(deadline.toISOString())}</>}
            <div style={{ marginTop: 4, fontSize: 10.5, color: '#9fc7b1' }}>
              Status: {LIFECYCLE_LABELS[lifecycle] || lifecycle}
            </div>
          </div>
        </div>
      </div>

      {/* ── Stepper — ONE horizontal row of status pills (BUG_455). Every pill
           carries the section's real state (BUG_463: Done / Saved / Fix needed /
           Optional / To do), wraps onto a second row on narrow screens and uses
           the same gap on every step. ── */}
      <nav className="obw-stepper" aria-label="Onboarding sections">
        {steps.map((s, i) => {
          const row = s.key === 'review' ? null : rowFor(s.key);
          // BUG_431 — needs_correction is not done, even though submittedAt is set
          const done = s.key === 'review' ? allRequiredDone : isStepDone(s.key);
          const isOn = s.key === activeKey;
          const fixNeeded = row?.status === 'needs_correction';
          const chip: { text: string; cls: 'done' | 'saved' | 'fix' | 'opt' | 'todo' } = s.optional && !done
            ? { text: 'Optional', cls: 'opt' }
            : done
              ? { text: 'Done', cls: 'done' }
              : fixNeeded
                ? { text: 'Fix needed', cls: 'fix' }
                : row?.status && row.status !== 'not_started'
                  ? { text: 'Saved', cls: 'saved' }
                  : { text: 'To do', cls: 'todo' };
          return (
            <div
              key={s.key}
              className={`obw-step ${isOn ? 'on' : ''} ${done ? 'done' : ''} ${fixNeeded ? 'err' : ''}`}
              onClick={() => gotoStep(s.key)}
              role="button"
              tabIndex={0}
              aria-current={isOn ? 'step' : undefined}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') gotoStep(s.key); }}
            >
              <span className="st-ic">
                {done && s.key !== 'review'
                  ? <Icon name="check" size={13} stroke={3} />
                  : <Icon name={s.icon} size={13} />}
              </span>
              <span className="st-name">{i + 1}. {s.name}</span>
              <span className={`st-chip ${chip.cls}`}>{chip.text}</span>
            </div>
          );
        })}
      </nav>

      <div className="obw-grid">
        {/* ── Section form (left) + "Set by HR" rail (right) — same grid on every step ── */}
        <div className="obw-panel">
          {readOnly && (
            <div className="obw-readonly" role="status">
              <Icon name="lock" size={14} />
              <div><b>Read-only:</b> your profile is active. Use <b>My Profile</b> to request a change.</div>
            </div>
          )}
          {activeStep?.key === 'review' ? (
            <>
              <div className="obw-panel-head">
                <span className="sec-kicker">Section {activeIdx + 1} of {steps.length}</span>
                <h2>Review & Submit</h2>
                <p>Confirm every section is complete, accept the declaration and send the profile to HR.</p>
              </div>
              <div className="obw-body">
                {steps.filter(s => s.key !== 'review').map((s) => {
                  const row = rowFor(s.key);
                  // BUG_431 — needs_correction is not done (submittedAt stays set);
                  // BUG_459 — Documents is not done while a mandatory file is missing.
                  const docsMissing = s.key === 'documents' && missingDocs.length > 0;
                  const fixNeeded = row?.status === 'needs_correction' || docsMissing;
                  const done = isStepDone(s.key);
                  // BUG_367 — real per-section status, never a blanket "Completed".
                  // Optional sections (Overseas) never block: blank → "Optional".
                  const label = fixNeeded ? 'Fix needed' : done ? 'Completed' : s.optional ? 'Optional' : 'Pending / Incomplete';
                  const detail = fixNeeded
                    ? docsMissing
                      ? `Mandatory documents missing — ${missingDocs.map((m) => m.label).join(', ')}`
                      : 'HR requested corrections — open the section to fix them'
                    : done
                      ? `Submitted ${fmtDateTime(row?.submittedAt)}`
                      : s.optional
                        ? 'Not filled — optional, you can leave it blank'
                        : 'Incomplete — open the section and click Save & Continue';
                  return (
                    <div key={s.key} className={`obw-rev ${fixNeeded ? 'miss' : done ? 'done' : s.optional ? 'opt' : 'miss'}`}>
                      <span className="rev-ic"><Icon name={s.icon} size={14} /></span>
                      <div style={{ minWidth: 0 }}>
                        <b>{s.name}</b>
                        <div className="muted xs">{detail}</div>
                      </div>
                      <span className="rev-st">{label}</span>
                      <Btn small variant="ghost" icon="edit" onClick={() => gotoStep(s.key)}>{done ? 'View' : fixNeeded ? 'Fix' : s.optional ? 'Open' : 'Fill'}</Btn>
                    </div>
                  );
                })}
                <label className="obw-decl" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={declared}
                    onChange={(e) => setDeclared(e.target.checked)}
                    style={{ width: 15, height: 15, accentColor: 'var(--g)', marginTop: 2, flex: 'none' }}
                  />
                  <p>
                    I declare that the information provided above is true and correct to the best of my knowledge.
                    I understand that submitting false information may lead to action as per company policy, and that
                    HR will verify the details and documents I have submitted.
                  </p>
                </label>
                {!allRequiredDone && (
                  <div className="info-b" style={{ marginTop: 14 }}>
                    <Icon name="info" size={14} />
                    <div>{requiredTotal - doneCount} required section{requiredTotal - doneCount !== 1 ? 's' : ''} still pending — complete them to enable submission.</div>
                  </div>
                )}
              </div>
              <div className="obw-foot">
                <button className="obw-btn" onClick={() => gotoStep(steps[steps.length - 2]?.key || 'personal')} disabled={steps.length < 2}>
                  <Icon name="left" size={14} /> Previous
                </button>
                <div className="row g8">
                  {/* BUG_479 — read-only after activation: nothing can be submitted */}
                  {readOnly ? (
                    <span className="foot-note">Profile active — nothing to submit.</span>
                  ) : (
                    <button
                      className="obw-btn primary"
                      onClick={() => setShowSubmitConfirm(true)}
                      disabled={!allRequiredDone || !declared || submittingProfile}
                      title={!allRequiredDone ? 'Complete all required sections first' : !declared ? 'Accept the declaration first' : ''}
                    >
                      <Icon name="send" size={14} /> Submit profile for verification
                    </button>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="obw-panel-head">
                <span className="sec-kicker">Section {activeIdx + 1} of {steps.length}{activeStep.optional ? ' · Optional' : ''}</span>
                <h2>{activeStep.name}</h2>
                <p>{activeStep.hint}</p>
              </div>
              <div className="obw-body">
                {needsCorrection && activeRow?.remarks && (
                  <div className="warn" style={{ marginBottom: 16 }}>
                    <Icon name="alert" size={15} />
                    <div>
                      <b>HR returned this section for correction:</b>
                      <div style={{ marginTop: 4 }}>{activeRow.remarks}</div>
                    </div>
                  </div>
                )}
                {/* Documents renders its own missing-files list (BUG_459); a
                    request-level server error is shown here for every step. */}
                {fieldErrors.__request && (
                  <div className="warn" style={{ marginBottom: 16 }}>
                    <Icon name="alert" size={15} />
                    <div><b>Could not save this section</b> — {fieldErrors.__request}</div>
                  </div>
                )}
                {!onDocuments && Object.keys(fieldErrors).filter((k) => k !== '__request').length > 0 && (
                  <div className="warn" style={{ marginBottom: 16 }}>
                    <Icon name="alert" size={15} />
                    <div>
                      <b>Some required fields are missing or invalid</b> — they are highlighted below.
                      <div style={{ marginTop: 4 }}>
                        {Object.entries(fieldErrors).filter(([k]) => k !== '__request').slice(0, 4).map(([, v]) => v).join(' · ')}
                      </div>
                    </div>
                  </div>
                )}
                <SectionFields
                  step={activeStep}
                  data={dataMap[activeStep.key] || {}}
                  set={(k, v) => setData(activeStep.key, { [k]: v })}
                  emp={emp}
                  employeeId={emp.id}
                  errors={fieldErrors}
                  docs={docState.docs}
                  docsLoading={docState.loading}
                  docsError={docState.error}
                  reloadDocs={docState.reload}
                  retryDocs={docState.retry}
                  missingDocs={missingDocs}
                  docSlots={documentSlots}
                  salaryNotCreated={salaryNotCreated}
                  experienced={experienced}
                  readOnly={readOnly}
                />
              </div>
              <div className="obw-foot">
                <button
                  className="obw-btn"
                  onClick={() => gotoStep(steps[Math.max(0, activeIdx - 1)].key)}
                  disabled={activeIdx === 0}
                >
                  <Icon name="left" size={14} /> Previous
                </button>
                <div className="row g10">
                  {readOnly ? (
                    // BUG_479 — read-only after activation: no draft / submit
                    <span className="foot-note">Profile active — read-only.</span>
                  ) : (
                    <>
                      <span className="foot-note">
                        {activeRow?.draftSavedAt ? `Draft saved ${fmtDateTime(activeRow.draftSavedAt)}` : 'Progress is saved when you continue'}
                      </span>
                      <button className="obw-btn" onClick={() => saveSection('draft')} disabled={savingState !== null}>
                        <Icon name="file" size={14} /> {savingState === 'draft' ? 'Saving…' : 'Save for later'}
                      </button>
                      <button className="obw-btn primary" onClick={() => saveSection('submit', true)} disabled={savingState !== null}>
                        {savingState === 'submit' ? 'Saving…' : activeIdx === steps.length - 2 ? 'Save & Review' : 'Save & Continue'}
                        {savingState !== 'submit' && <Icon name="right" size={14} />}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* ── Right rail ── */}
        <aside className="obw-rail">
          <div className="obw-card hr-card">
            <div className="c-head"><Icon name="lock" size={13} />Set by HR</div>
            <div className="c-body">
              <div className="obw-hr-row"><span className="k">Employee ID</span><span className="v mono">{emp.employeeId}</span></div>
              <div className="obw-hr-row"><span className="k">Date of joining</span><span className="v">{fmtDate(emp.dateOfJoining)}</span></div>
              <div className="obw-hr-row"><span className="k">Department</span><span className="v">{emp.department || '—'}</span></div>
              <div className="obw-hr-row"><span className="k">Designation</span><span className="v">{emp.designation || '—'}</span></div>
              <div className="obw-hr-row"><span className="k">Manager</span><span className="v">{emp.managerName || '—'}</span></div>
              <div className="obw-hr-row"><span className="k">Location</span><span className="v">{emp.location || '—'}</span></div>
              <div className="obw-hr-row"><span className="k">Type</span><span className="v">{empTypeLabel(emp.employmentType)}</span></div>
            </div>
          </div>

          <div className="obw-card hand-card">
            <div className="c-head"><Icon name="info" size={13} />Keep handy</div>
            <div className="c-body">
              {/* Document Requirements — the mandatory documents HR configured for this tenant */}
              {keepHandy.length ? (
                <ul className="obw-handy">
                  {keepHandy.map(h => <li key={h}><i />{h}</li>)}
                </ul>
              ) : (
                <div className="muted xs">No documents are mandatory for onboarding.</div>
              )}
            </div>
          </div>

          <div className="obw-encnote">
            <Icon name="shield" size={14} />
            <div>
              Bank and identity details are encrypted and visible only to you and authorised HR.
              Your progress saves automatically on every section you continue from.
            </div>
          </div>
        </aside>
      </div>

      {/* Submit confirm */}
      <Modal
        open={showSubmitConfirm}
        onClose={() => setShowSubmitConfirm(false)}
        title="Submit profile for HR verification?"
        footer={<>
          <Btn onClick={() => setShowSubmitConfirm(false)}>Cancel</Btn>
          <Btn variant="primary" icon="send" onClick={submitProfile} disabled={submittingProfile}>
            {submittingProfile ? 'Submitting…' : 'Submit profile'}
          </Btn>
        </>}>
        <p className="sm" style={{ marginTop: 0 }}>
          Your profile ({requiredTotal} required sections{doneCount ? `, ${doneCount} done` : ''}) will be locked
          for editing while HR verifies the details and documents. You can still be asked to correct specific sections.
        </p>
        <p className="muted xs" style={{ marginBottom: 0 }}>Declaration accepted on {fmtDate(new Date().toISOString())}.</p>
      </Modal>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// Section field renderer — one block per wizard step
// ═══════════════════════════════════════════════════════════════════════════

type LabeledField = {
  k: string;
  label: string;
  req?: boolean;
  type?: 'text' | 'date' | 'number' | 'select' | 'textarea' | 'pin';
  options?: string[];
  hint?: string;
  wide?: boolean;
  lock?: boolean;          // HR-owned → read-only
  placeholder?: string;
  inputMode?: 'numeric' | 'tel' | 'email'; // BUG_506 — mobile keypad hint
};

function F({
  f, value, onChange, err,
}: { f: LabeledField; value: any; onChange: (v: any) => void; err?: string }) {
  const common = `obw-inp ${err ? 'err' : ''}`;
  return (
    <div className={`obw-f ${f.wide ? 'wide' : ''}`}>
      <label>
        {f.label}
        {f.req && <span className="req">*</span>}
        {f.lock && <span className="hrlock">Set by HR</span>}
      </label>
      {f.type === 'select' ? (
        <div className="obw-sel">
          <select className={common} value={value ?? ''} onChange={(e) => onChange(e.target.value)} disabled={f.lock}>
            <option value="" disabled>Select…</option>
            {(f.options || []).map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>
      ) : f.type === 'textarea' ? (
        <textarea className={common} value={value ?? ''} onChange={(e) => onChange(e.target.value)} disabled={f.lock} placeholder={f.placeholder} />
      ) : (
        <input
          className={common}
          type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          disabled={f.lock}
          placeholder={f.placeholder}
          maxLength={f.type === 'pin' ? 6 : undefined}
          inputMode={f.inputMode}
        />
      )}
      {err ? <span className="obw-err">{err}</span> : f.hint ? <span className="obw-hint">{f.hint}</span> : null}
    </div>
  );
}

function YesNo({
  label, req, value, onChange, err, hint, wide,
}: { label: string; req?: boolean; value: string | null | undefined; onChange: (v: string) => void; err?: string; hint?: string; wide?: boolean }) {
  return (
    <div className={`obw-f ${wide ? 'wide' : ''}`}>
      <label>{label}{req && <span className="req">*</span>}</label>
      <div className="obw-seg">
        {['Yes', 'No'].map(o => (
          <button key={o} type="button" className={value === o ? 'on' : ''} onClick={() => onChange(o)}>{o}</button>
        ))}
      </div>
      {err ? <span className="obw-err">{err}</span> : hint ? <span className="obw-hint">{hint}</span> : null}
    </div>
  );
}

// ─── Upload guards (BUG_430) ──────────────────────────────────────────────
// Allowed uploads: pdf / jpg / jpeg / png (documents), jpg / jpeg / png (photo).
// The file dialog's accept="" is only a hint — a renamed .exe or a .docx pasted
// in must still be refused, so every picker checks the extension AND the MIME
// type the browser reports (the server whitelist in the documents API is the
// final gate).
const DOCUMENT_EXT_RE = /\.(pdf|jpe?g|png)$/i;
const DOCUMENT_MIME_RE = /^(image\/(png|jpe?g)|application\/pdf)$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png)$/i;
const IMAGE_MIME_RE = /^image\/(png|jpe?g)$/i;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function uploadTypeError(file: File, imageOnly = false): string | null {
  const extOk = imageOnly ? IMAGE_EXT_RE.test(file.name || '') : DOCUMENT_EXT_RE.test(file.name || '');
  const mimeOk = !file.type || (imageOnly ? IMAGE_MIME_RE : DOCUMENT_MIME_RE).test(file.type);
  if (extOk && mimeOk) return null;
  return imageOnly ? 'Only JPG or PNG images are accepted' : 'Only PDF, JPG or PNG files are accepted';
}

function uploadSizeError(file: File): string | null {
  return file.size > MAX_UPLOAD_BYTES ? 'File too large — maximum 5MB' : null;
}

function FilePick({ label, hint, file, onPick, onClear, disabled = false, err }: {
  label: string; hint: string; file?: { name: string } | null;
  onPick: (f: File) => void; onClear: () => void; disabled?: boolean; err?: string;
}) {
  const id = `fp-${useId()}`; // stable unique id (no Math.random during render)
  return (
    <div className="obw-f wide">
      <label>{label}</label>
      <input id={id} type="file" accept=".pdf,.jpg,.jpeg,.png" style={{ display: 'none' }} disabled={disabled}
        onChange={(e) => {
          const f = (e.target as HTMLInputElement).files?.[0];
          (e.target as HTMLInputElement).value = '';
          if (!f) return;
          const problem = uploadSizeError(f) || uploadTypeError(f); // BUG_430
          if (problem) { toast(problem, 'red'); return; }
          onPick(f);
        }} />
      {file ? (
        <div className="obw-doc">
          <span className="doc-ic"><Icon name="check" size={15} /></span>
          <div className="doc-n"><b>{file.name}</b><span>Uploaded</span></div>
          {disabled ? null : <span className="doc-del" onClick={onClear}><Icon name="trash" size={14} /></span>}
        </div>
      ) : (
        <label className="obw-upload" htmlFor={id} style={disabled ? { opacity: 0.6, pointerEvents: 'none' } : undefined}>
          <span className="up-ic"><Icon name="upload" size={15} /></span>
          <div><b>{label}</b><span>{hint}</span></div>
        </label>
      )}
      {err ? <span className="obw-err" role="alert">{err}</span> : null}
    </div>
  );
}

// ─── Profile photo picker (Personal step) — uploads via /api/users/profile ─
function ProfilePhotoPick({ value, onName, disabled = false }: { value?: string; onName: (name: string) => void; disabled?: boolean }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = `pp-${useId()}`; // stable unique id (no Math.random during render)
  const shown = preview || value || null;

  const compress = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const MAX = 200;
          const scale = Math.min(1, MAX / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.onerror = reject;
        img.src = reader.result as string;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  return (
    <div className="obw-f wide">
      <label>Profile Photo</label>
      <div className="obw-photo-row">
        <div className="obw-photo-circle">
          {shown
            ? <img src={shown} alt="Profile photo preview" />
            : <Icon name="user" size={22} />}
        </div>
        <div>
          <input id={id} type="file" accept=".jpg,.jpeg,.png" style={{ display: 'none' }} disabled={disabled}
            onChange={(e) => {
              const f = (e.target as HTMLInputElement).files?.[0];
              (e.target as HTMLInputElement).value = '';
              if (!f) return;
              const problem = uploadSizeError(f) || uploadTypeError(f, true); // BUG_430 — images only
              if (problem) { toast(problem, 'red'); return; }
              setBusy(true);
              compress(f)
                .then(async (dataUrl) => {
                  const res = await fetch(apiUrl('/api/users/profile'), {
                    method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ avatar: dataUrl }),
                  });
                  if (!res.ok) { toast('Upload failed', 'red'); return; }
                  setPreview(dataUrl);
                  onName(f.name);
                  toast('Photo uploaded — visible once HR approves');
                })
                .catch(() => toast('Upload failed', 'red'))
                .finally(() => setBusy(false));
            }} />
          {disabled ? null : (
            <label className="obw-photo-btn" htmlFor={id} style={busy ? { opacity: 0.6, pointerEvents: 'none' } : undefined}>
              <Icon name="upload" size={13} /> {busy ? 'Uploading…' : 'Upload photo'}
            </label>
          )}
          <span className="obw-hint" style={{ marginTop: 6, display: 'block' }}>JPG or PNG · max 200×200px</span>
        </div>
      </div>
    </div>
  );
}

function SectionFields({
  step, data, set, emp, employeeId, errors = {},
  docs = [], docsLoading = false, docsError = '', reloadDocs, retryDocs, missingDocs = [], docSlots, salaryNotCreated = false, experienced = false, readOnly = false,
}: {
  step: WizardSectionDef;
  data: Record<string, unknown>;
  set: (k: string, v: unknown) => void;
  emp: PortalEmployee;
  employeeId: string;
  errors?: Record<string, string>;
  // Documents step (BUG_459/461) — live rows, load state and missing slots
  docs?: DocumentRowLike[];
  docsLoading?: boolean;
  docsError?: string;
  reloadDocs?: () => Promise<void>;
  retryDocs?: () => Promise<void>;
  missingDocs?: DocumentSlot[];
  /** Document Requirements — the upload slots the step renders (HR-configured list; built-in list as fallback). */
  docSlots?: DocumentSlot[];
  /** Bank step answered "No" → the cancelled cheque is not demanded yet (BUG_457). */
  salaryNotCreated?: boolean;
  /** Experienced joiner → relieving letter + payslips are mandatory (BUG_459). */
  experienced?: boolean;
  /** Lifecycle `active` → every upload control is hidden (BUG_479). */
  readOnly?: boolean;
}) {
  const err = errors;
  // Masters wiring — nationality options come from the country master
  // (fallback to the old two-entry list while loading / when empty).
  const { names: countryNames } = useEmployeeMasters('country');

  switch (step.key) {
    // ── 1. Personal — Basic / Additional / Identification (reference design) ──
    // BUG_356: Father/Husband, Mother, No. of Children are OPTIONAL.
    // BUG_357: no Domicile of Gujarat.  BUG_358: no Driving Licence Number.
    case 'personal': return (
      <div className="obw-fgrid">
        <ProfilePhotoPick value={data.photoPreview as string | undefined} onName={(n) => set('photoName', n)} disabled={readOnly} />

        <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Basic Details</div>
        <F f={{ k: 'salutation', label: 'Salutation', type: 'select', options: ['Mr.', 'Mrs.', 'Ms.', 'Dr.'], hint: 'How we address you' }} value={data.salutation} onChange={v => set('salutation', v)} />
        <F f={{ k: 'firstName', label: 'First Name', req: true, lock: true }} value={data.firstName ?? emp.firstName} onChange={() => {}} />
        <F f={{ k: 'middleName', label: 'Middle Name', hint: 'Optional' }} value={data.middleName} onChange={v => set('middleName', v)} />
        <F f={{ k: 'lastName', label: 'Last Name', req: true, lock: true }} value={data.lastName ?? emp.lastName} onChange={() => {}} />
        {/* BUG_441 — must be in the past, 18+ and before the joining date */}
        <F f={{ k: 'dob', label: 'Date of Birth', req: true, type: 'date' }} value={data.dob} onChange={v => set('dob', v)} err={err.dob} />
        <F f={{ k: 'gender', label: 'Gender', req: true, type: 'select', options: ['Female', 'Male', 'Other'] }} value={data.gender} onChange={v => set('gender', v)} err={err.gender} />
        <F f={{ k: 'maritalStatus', label: 'Marital Status', req: true, type: 'select', options: ['Single', 'Married', 'Divorced', 'Widowed'] }} value={data.maritalStatus} onChange={v => set('maritalStatus', v)} err={err.maritalStatus} />
        <F f={{ k: 'suffix', label: 'Suffix', hint: 'Optional' }} value={data.suffix} onChange={v => set('suffix', v)} />
        <F f={{ k: 'alias', label: 'Alias', hint: 'Optional — name you are known by' }} value={data.alias} onChange={v => set('alias', v)} />
        {/* BUG_506 — Mobile Number lives on Personal (moved from Address):
            prefilled from the employee record, validated with the same
            10-digit rule and written back to Employee.phone. */}
        <F f={{ k: 'mobile', label: 'Mobile Number', req: true, hint: 'Used for HR communication', inputMode: 'numeric' }} value={data.mobile} onChange={v => set('mobile', v)} err={err.mobile} />

        <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Additional Details</div>
        <F f={{ k: 'nationality', label: 'Nationality', req: true, type: 'select', options: countryNames.length ? countryNames : ['Indian', 'Other'] }} value={data.nationality} onChange={v => set('nationality', v)} err={err.nationality} />
        <F f={{ k: 'placeOfBirth', label: 'Place of Birth', hint: 'City / town' }} value={data.placeOfBirth} onChange={v => set('placeOfBirth', v)} />
        <F f={{ k: 'religion', label: 'Religion', type: 'select', options: ['Hinduism', 'Islam', 'Christianity', 'Sikhism', 'Buddhism', 'Jainism', 'Other', 'Prefer not to say'] }} value={data.religion} onChange={v => set('religion', v)} />
        {/* BUG_356 — these three are optional: no asterisk, no validation */}
        <F f={{ k: 'fatherName', label: 'Father / Husband Name', hint: 'Optional' }} value={data.fatherName} onChange={v => set('fatherName', v)} />
        <F f={{ k: 'motherName', label: 'Mother Name', hint: 'Optional' }} value={data.motherName} onChange={v => set('motherName', v)} />
        <F f={{ k: 'childrenCount', label: 'No. of Children', type: 'number', hint: 'Optional' }} value={data.childrenCount} onChange={v => set('childrenCount', v.replace(/\D/g, '').slice(0, 2))} />

        <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Identification Details</div>
        <div className="obw-hint" style={{ gridColumn: '1/-1', marginTop: -6 }}>
          Enter identification details as per your ID — upload the copies in the Documents section.
        </div>
        {/* BUG_464 — Aadhaar number + name on card and PAN + name on card are all mandatory */}
        <F f={{ k: 'aadhaar', label: 'Aadhaar Number', req: true, hint: '12 digits' }} value={data.aadhaar} onChange={v => set('aadhaar', v.replace(/\D/g, '').slice(0, 12))} err={err.aadhaar} />
        <F f={{ k: 'aadhaarName', label: 'Name as on Aadhaar', req: true, hint: 'Exactly as printed on the card' }} value={data.aadhaarName} onChange={v => set('aadhaarName', v)} err={err.aadhaarName} />
        <F f={{ k: 'pan', label: 'PAN Number', req: true, hint: '10 characters, e.g. ABCDE1234F' }} value={data.pan} onChange={v => set('pan', v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10))} err={err.pan} />
        <F f={{ k: 'panName', label: 'Name as on PAN', req: true, hint: 'Exactly as printed on the PAN card' }} value={data.panName} onChange={v => set('panName', v)} err={err.panName} />
        <F f={{ k: 'voterId', label: 'Voter ID', hint: 'Optional' }} value={data.voterId} onChange={v => set('voterId', v)} />

        <div className="info-b" style={{ gridColumn: '1/-1' }}>
          <Icon name="lock" size={14} />
          <div>Fields marked <b>Set by HR</b> come from your employment record and cannot be edited here. Raise a request if something looks wrong.</div>
        </div>
      </div>
    );

    // ── 2. Address — BUG_359: no "Preview as worker" ──
    case 'address': return <AddressFields data={data} set={set} emp={emp} errors={err} />;

    // ── 3. Bank — BUG_360: no UPI ID; BUG_457: "Salary account created?" gate ──
    case 'bank': return <BankFields data={data} set={set} errors={err} employeeId={employeeId} readOnly={readOnly} reloadDocs={reloadDocs} />;

    // ── 4. Emergency ──
    case 'emergency': return <RepeatableContacts data={data} set={set} errors={err} />;

    // ── 5. Family — dependents (reference design) ──
    case 'family': return <FamilyFields data={data} set={set} errors={err} />;

    // ── 6. Overseas (optional) ──
    case 'overseas': return (
      <div className="obw-fgrid">
        <YesNo label="Do you hold a valid passport?" value={data.holdsPassport as string | null | undefined} onChange={v => set('holdsPassport', v)} />
        {data.holdsPassport === 'Yes' && (
          <>
            <F f={{ k: 'passportNumber', label: 'Passport number' }} value={data.passportNumber} onChange={v => set('passportNumber', v.toUpperCase())} err={err.passportNumber} />
            <F f={{ k: 'passportValidUntil', label: 'Valid until', type: 'date' }} value={data.passportValidUntil} onChange={v => set('passportValidUntil', v)} err={err.passportValidUntil} />
            <F f={{ k: 'visaType', label: 'Visa / work permit type' }} value={data.visaType} onChange={v => set('visaType', v)} />
            <F f={{ k: 'workPermitDetails', label: 'Work permit details', type: 'textarea', wide: true }} value={data.workPermitDetails} onChange={v => set('workPermitDetails', v)} />
          </>
        )}
        <div className="info-b" style={{ gridColumn: '1/-1' }}>
          <Icon name="info" size={14} />
          <div>This section is optional — you can save it blank and continue.</div>
        </div>
      </div>
    );

    // ── 7. Experience — employment history + education (reference design) ──
    case 'experience': return <ExperienceFields data={data} set={set} employeeId={employeeId} errors={err} readOnly={readOnly} />;

    // ── 8. Documents — BUG_364: no Driving Licence slot; BUG_459/460/461;
    //    Document Requirements: the HR-configured slot list ──
    case 'documents': return (
      <DocumentsFields
        employeeId={employeeId}
        docs={docs}
        loading={docsLoading}
        error={docsError}
        reload={reloadDocs}
        retry={retryDocs}
        missing={missingDocs}
        slots={docSlots}
        errors={err}
        salaryNotCreated={salaryNotCreated}
        experienced={experienced}
        readOnly={readOnly}
      />
    );

    default:
      return <div className="muted">This section has no fields.</div>;
  }
}

// ─── Bank — "Salary account created?" gate (BUG_457) ──────────────────────
function BankFields({ data, set, errors = {}, employeeId, readOnly = false, reloadDocs }: {
  data: Record<string, unknown>; set: (k: string, v: unknown) => void; errors?: Record<string, string>; employeeId: string; readOnly?: boolean;
  /** Reloads the live Document rows so the cancelled-cheque check (BUG_458) sees a fresh upload. */
  reloadDocs?: () => Promise<void>;
}) {
  // Answer must be explicit — legacy rows without the toggle count as "not answered yet".
  const answered = data.salaryAccountCreated === 'Yes' || data.salaryAccountCreated === 'No';
  const salaryCreated = data.salaryAccountCreated === 'Yes';
  const req = salaryCreated; // bank fields mandatory only with "Yes"
  // Masters wiring — Bank Name is a dropdown from the bank master with an
  // "Other (type manually)" free-text fallback; while the master loads (or is
  // empty) the plain text input is shown so nothing blocks.
  const { names: bankNames } = useEmployeeMasters('bank');
  const savedBank = String(data.bankName ?? '');
  const knownBank = !!savedBank && bankNames.includes(savedBank);
  // "Other" chosen this session → reveal the free-text input; a saved value
  // that no longer matches any master bank also falls back to free text.
  const [bankOther, setBankOther] = useState(false);
  const showBankOther = bankNames.length === 0 || bankOther || (!!savedBank && !knownBank);
  const bankSelectValue = !savedBank || knownBank ? savedBank : 'Other';

  return (
    <div className="obw-fgrid">
      <YesNo
        wide
        label="Salary account created?"
        req
        value={data.salaryAccountCreated as string | null | undefined}
        onChange={v => set('salaryAccountCreated', v)}
        err={errors.salaryAccountCreated}
        hint={salaryCreated
          ? 'Salary will be credited to this account — the account holder name should match your PAN.'
          : answered
            ? 'No problem — you can add the salary account later from My Profile. HR will follow up before payroll.'
            : 'Select Yes to enter your salary account now, or No to add it later.'}
      />
      {/* HRMS_BUG_458 — "No" hides the salary-account block entirely (the step
          then only needs the answer to be complete); "Yes" shows every field as
          mandatory + the cancelled-cheque proof. Typed values stay in the
          draft so switching back to "Yes" restores them. */}
      {!answered || salaryCreated ? (
        <>
      <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Salary Account</div>
      <F f={{ k: 'accountHolderName', label: 'Account Holder Name', req }} value={data.accountHolderName} onChange={v => set('accountHolderName', v)} err={errors.accountHolderName} />
      {showBankOther ? (
        <F f={{ k: 'bankName', label: 'Bank Name', req, hint: 'Type your bank name' }} value={data.bankName} onChange={v => set('bankName', v)} err={errors.bankName} />
      ) : (
        <div className="obw-f">
          <label>Bank Name{req && <span className="req">*</span>}</label>
          <div className="obw-sel">
            <select className={`obw-inp ${errors.bankName ? 'err' : ''}`} value={bankSelectValue} onChange={e => {
              const v = e.target.value;
              // "Other" switches to the free-text input; picking a master
              // bank writes the master name straight into bankName.
              set('bankName', v === 'Other' ? '' : v);
              setBankOther(v === 'Other');
            }}>
              <option value="" disabled>Select…</option>
              {bankNames.map(o => <option key={o} value={o}>{o}</option>)}
              <option value="Other">Other (type manually)</option>
            </select>
          </div>
          {errors.bankName ? <span className="obw-err">{errors.bankName}</span> : <span className="obw-hint">Pick your bank from the list</span>}
        </div>
      )}
      <F f={{ k: 'accountType', label: 'Account Type', req, type: 'select', options: ['Savings', 'Current'] }} value={data.accountType} onChange={v => set('accountType', v)} err={errors.accountType} />
      <F f={{ k: 'accountNumber', label: 'Account Number', req, hint: 'Enter account number' }} value={data.accountNumber} onChange={v => set('accountNumber', v.replace(/\s/g, ''))} err={errors.accountNumber} />
      <F f={{ k: 'confirmAccountNumber', label: 'Confirm Account Number', req, hint: 'Re-enter account number' }} value={data.confirmAccountNumber} onChange={v => set('confirmAccountNumber', v.replace(/\s/g, ''))} err={errors.confirmAccountNumber} />
      <F f={{ k: 'ifsc', label: 'IFSC Code', req, hint: '11 characters, e.g. HDFC0001234' }} value={data.ifsc} onChange={v => set('ifsc', v.toUpperCase().slice(0, 11))} err={errors.ifsc} />
      <F f={{ k: 'branch', label: 'Branch', hint: 'Branch name' }} value={data.branch} onChange={v => set('branch', v)} />

      {salaryCreated && (
        <>
          <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Proof</div>
          <BankProofPick data={data} set={set} employeeId={employeeId} disabled={readOnly} err={errors.bankProof} reloadDocs={reloadDocs} />
        </>
      )}
        </>
      ) : (
        <div className="info-b" style={{ gridColumn: '1/-1' }}>
          <Icon name="info" size={15} />
          <div>No salary account yet — nothing else is needed on this step. You can add the account from <b>My Profile</b> once HR activates your profile; HR will follow up before payroll.</div>
        </div>
      )}
    </div>
  );
}

// ─── PIN code auto-fill (India Post lookup via our own proxy) ─────────────
function usePinLookup() {
  const [busyPin, setBusyPin] = useState<string | null>(null);
  const lookup = useCallback(async (pin: string): Promise<{ city?: string; taluka?: string; district?: string; state?: string; country?: string } | null> => {
    const digits = String(pin || '').trim();
    if (!/^\d{6}$/.test(digits)) return null;
    setBusyPin(digits);
    try {
      const res = await fetch(apiUrl(`/api/geo/pincode?pin=${digits}`), { cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      // /api/geo/pincode answers { pin, found, city, taluka, district, state,
      // country, source }. found:false → keep manual entry (null → the
      // caller leaves every value untouched, never clears them).
      if (j && j.found) return j;
      return null;
    } catch {
      return null;
    } finally {
      setBusyPin(null);
    }
  }, []);
  return { lookup, busyPin };
}

// ─── Address (permanent + present + contact) — reference design ───────────
function AddressFields({ data, set, emp, errors = {} }: {
  data: Record<string, any>; set: (k: string, v: any) => void; emp: PortalEmployee; errors?: Record<string, string>;
}) {
  const same = data.sameAsPermanent !== false; // default ON like the design
  const { lookup, busyPin } = usePinLookup();

  const PERM: LabeledField[] = [
    { k: 'permAddress1', label: 'Address 1', req: true, wide: true, placeholder: 'House / flat no., building, street' },
    { k: 'permAddress2', label: 'Address 2', wide: true, placeholder: 'Area, landmark' },
    { k: 'permAddress3', label: 'Address 3', hint: 'Optional', wide: true },
    { k: 'permPincode', label: 'PIN Code', req: true, type: 'pin', hint: busyPin ? 'Looking up…' : '6 digits' },
    { k: 'permCity', label: 'City', req: true, hint: 'Auto-filled from PIN' },
    { k: 'permTaluka', label: 'Taluka', hint: 'Auto-filled from PIN' },
    { k: 'permDistrict', label: 'District', hint: 'Auto-filled from PIN' },
    { k: 'permState', label: 'State', req: true, hint: 'Auto-filled from PIN' },
    { k: 'permCountry', label: 'Country', req: true, hint: 'Auto-filled from PIN' },
  ];
  const CURR: LabeledField[] = [
    { k: 'currAddress1', label: 'Address 1', req: true, wide: true, placeholder: 'House / flat no., building, street' },
    { k: 'currAddress2', label: 'Address 2', hint: 'Optional', wide: true },
    { k: 'currPincode', label: 'PIN Code', req: true, type: 'pin', hint: busyPin ? 'Looking up…' : '6 digits' },
    { k: 'currCity', label: 'City', req: true, hint: 'Auto-filled from PIN' },
    { k: 'currState', label: 'State', req: true, hint: 'Auto-filled from PIN' },
    { k: 'currCountry', label: 'Country', req: true, hint: 'Auto-filled from PIN' },
  ];

  const doSet = (k: string, v: any) => {
    set(k, v);
    if (k === 'permPincode' && /^\d{6}$/.test(String(v))) {
      lookup(String(v)).then((res) => {
        if (!res) return;
        set('__pinpatch', {
          permCity: res.city || res.district || '',
          permTaluka: res.taluka || '',
          permDistrict: res.district || '',
          permState: res.state || '',
          permCountry: res.country || 'India',
        });
      });
    }
    if (k === 'currPincode' && /^\d{6}$/.test(String(v))) {
      lookup(String(v)).then((res) => {
        if (!res) return;
        set('__pinpatch', {
          currCity: res.city || res.district || '',
          currState: res.state || '',
          currCountry: res.country || 'India',
        });
      });
    }
  };

  return (
    <div className="obw-fgrid">
      <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Permanent Address</div>
      {PERM.map(f => <F key={f.k} f={f} value={data[f.k]} onChange={v => doSet(f.k, v)} err={errors[f.k]} />)}

      <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Present Address</div>
      <div style={{ gridColumn: '1/-1' }}>
        <label className="obw-check">
          <input
            type="checkbox"
            checked={same}
            onChange={(e) => {
              const on = e.target.checked;
              set('sameAsPermanent', on);
              if (on) {
                set('__pinpatch', {
                  currAddress1: data.permAddress1 || '',
                  currAddress2: data.permAddress2 || '',
                  currPincode: data.permPincode || '',
                  currCity: data.permCity || '',
                  currState: data.permState || '',
                  currCountry: data.permCountry || '',
                });
              }
            }}
          />
          Same as permanent address — your present address will be copied from the permanent address
        </label>
      </div>
      {!same && CURR.map(f => <F key={f.k} f={f} value={data[f.k]} onChange={v => doSet(f.k, v)} err={errors[f.k]} />)}

      <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Contact Details</div>
      {/* BUG_506 — the Mobile Number moved to the Personal step; this block
          keeps the personal email + the locked company email only. */}
      <F f={{ k: 'personalEmail', label: 'Personal Email ID', req: true, hint: 'Gmail / Yahoo etc.' }} value={data.personalEmail} onChange={v => set('personalEmail', v)} err={errors.personalEmail} />
      <F f={{ k: 'companyEmail', label: 'Company Email', lock: true, wide: true }} value={data.companyEmail || emp.email} onChange={() => {}} />
    </div>
  );
}

// ─── Bank proof upload (cancelled cheque / passbook) ──────────────────────
// Same Document row as the Documents step's "Cancelled cheque" slot
// (financial / bank_proof) — so the file counts for the mandatory-slot check.
// The row id is kept in the section data so "clear" removes the Document too
// (a stale row would otherwise keep the slot "uploaded" after a clear here).
function BankProofPick({ data, set, employeeId, disabled = false, err, reloadDocs }: {
  data: Record<string, any>; set: (k: string, v: any) => void; employeeId: string; disabled?: boolean;
  /** BUG_458 — "Salary account created? Yes" makes this upload mandatory. */
  err?: string;
  reloadDocs?: () => Promise<void>;
}) {
  const fileToDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  const clear = async () => {
    set('bankProofName', '');
    const docId = data.bankProofId ? String(data.bankProofId) : '';
    set('bankProofId', '');
    if (!docId) { await reloadDocs?.(); return; }
    try {
      await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents?docId=${encodeURIComponent(docId)}`), {
        method: 'DELETE', headers: getAuthHeaders(),
      });
      await reloadDocs?.(); // BUG_458 — the mandatory-slot check reads the live rows
    } catch { /* the Documents step still offers Remove */ }
  };
  return (
    <FilePick
      label="Upload cancelled cheque or passbook first page"
      hint="PDF, PNG, JPG up to 5 MB"
      file={data.bankProofName ? { name: data.bankProofName } : null}
      disabled={disabled}
      onPick={async (f) => {
        try {
          const dataUrl = await fileToDataUrl(f);
          const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ name: f.name, fileUrl: dataUrl, category: 'financial', type: 'bank_proof' }),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) { toast(json.error || 'Upload failed', 'red'); return; }
          set('bankProofName', f.name);
          if (json?.document?.id) set('bankProofId', String(json.document.id));
          await reloadDocs?.(); // BUG_458 — Save & Continue validates against the live rows
          toast('Bank proof uploaded');
        } catch { toast('Upload failed', 'red'); }
      }}
      onClear={clear}
      err={err}
    />
  );
}

// ─── Emergency contacts (repeatable, reference design) ────────────────────
function RepeatableContacts({ data, set, errors = {} }: { data: Record<string, any>; set: (k: string, v: any) => void; errors?: Record<string, string> }) {
  const contacts: any[] = Array.isArray(data.contacts) && data.contacts.length ? data.contacts : [{ name: '', relationship: '', phone: '', altPhone: '' }];
  const upd = (rows: any[]) => set('contacts', rows);
  return (
    <div>
      <div className="muted xs" style={{ marginBottom: 10 }}>At least one contact is required.</div>
      {contacts.map((c, i) => (
        <div className="obw-rep" key={i}>
          <div className="rep-head">
            <b>Contact {i + 1}</b>
            {contacts.length > 1 && (
              <span className="rep-del" onClick={() => upd(contacts.filter((_, j) => j !== i))}>
                <Icon name="trash" size={12} /> Remove
              </span>
            )}
          </div>
          <div className="obw-fgrid">
            <div className="obw-f"><label>Contact Name<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`c${i}-name`] ? 'err' : ''}`} value={c.name || ''} onChange={e => upd(contacts.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
              {errors[`c${i}-name`] && <span className="obw-err">{errors[`c${i}-name`]}</span>}
            </div>
            <div className="obw-f"><label>Relationship<span className="req">*</span></label>
              <div className="obw-sel">
                <select className={`obw-inp ${errors[`c${i}-relationship`] ? 'err' : ''}`} value={c.relationship || ''} onChange={e => upd(contacts.map((x, j) => j === i ? { ...x, relationship: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {['Father', 'Mother', 'Spouse', 'Sibling', 'Friend', 'Other'].map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
              {errors[`c${i}-relationship`] && <span className="obw-err">{errors[`c${i}-relationship`]}</span>}
            </div>
            <div className="obw-f"><label>Phone Number<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`c${i}-phone`] ? 'err' : ''}`} placeholder="+91" value={c.phone || ''} onChange={e => upd(contacts.map((x, j) => j === i ? { ...x, phone: e.target.value.replace(/[^\d+\s-]/g, '') } : x))} />
              {errors[`c${i}-phone`] ? <span className="obw-err">{errors[`c${i}-phone`]}</span> : <span className="obw-hint">With country code, e.g. +91</span>}
            </div>
            <div className="obw-f"><label>Alternate Phone</label>
              <input className="obw-inp" placeholder="+91" value={c.altPhone || ''} onChange={e => upd(contacts.map((x, j) => j === i ? { ...x, altPhone: e.target.value.replace(/[^\d+\s-]/g, '') } : x))} />
              <span className="obw-hint">Optional</span>
            </div>
          </div>
        </div>
      ))}
      {errors.contacts && <div className="warn" style={{ marginBottom: 10 }}><Icon name="alert" size={14} /><div>{errors.contacts}</div></div>}
      <button type="button" className="obw-add" onClick={() => upd([...contacts, { name: '', relationship: '', phone: '', altPhone: '' }])}>
        <Icon name="plus" size={13} /> Add another
      </button>
    </div>
  );
}

// ─── Family — dependents (reference design; no nominee fields) ────────────
function FamilyFields({ data, set, errors = {} }: { data: Record<string, any>; set: (k: string, v: any) => void; errors?: Record<string, string> }) {
  const members: any[] = Array.isArray(data.dependents) && data.dependents.length ? data.dependents : [{ name: '', gender: '', relation: '', occupation: '', dob: '', illness: '' }];
  const upd = (rows: any[]) => set('dependents', rows);
  return (
    <div>
      <div className="muted xs" style={{ marginBottom: 10 }}>
        Used for mediclaim and statutory forms. Leave the block blank if you have no dependents.
      </div>
      {members.map((m, i) => (
        <div className="obw-rep" key={i}>
          <div className="rep-head">
            <b>Dependent {i + 1}</b>
            <span className="rep-del" onClick={() => upd(members.filter((_, j) => j !== i))}>
              <Icon name="trash" size={12} /> Remove
            </span>
          </div>
          <div className="obw-fgrid">
            <div className="obw-f"><label>Dependent Name<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`d${i}-name`] ? 'err' : ''}`} value={m.name || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
              {errors[`d${i}-name`] && <span className="obw-err">{errors[`d${i}-name`]}</span>}
            </div>
            <div className="obw-f"><label>Gender<span className="req">*</span></label>
              <div className="obw-sel">
                <select className={`obw-inp ${errors[`d${i}-gender`] ? 'err' : ''}`} value={m.gender || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, gender: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {['Male', 'Female', 'Other'].map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
              {errors[`d${i}-gender`] && <span className="obw-err">{errors[`d${i}-gender`]}</span>}
            </div>
            <div className="obw-f"><label>Relation<span className="req">*</span></label>
              <div className="obw-sel">
                <select className={`obw-inp ${errors[`d${i}-relation`] ? 'err' : ''}`} value={m.relation || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, relation: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {['Father', 'Mother', 'Spouse', 'Son', 'Daughter', 'Brother', 'Sister', 'Other'].map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
              {errors[`d${i}-relation`] && <span className="obw-err">{errors[`d${i}-relation`]}</span>}
            </div>
            <div className="obw-f"><label>Occupation<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`d${i}-occupation`] ? 'err' : ''}`} placeholder="e.g. Retired, Teacher, Student" value={m.occupation || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, occupation: e.target.value } : x))} />
              {errors[`d${i}-occupation`] && <span className="obw-err">{errors[`d${i}-occupation`]}</span>}
            </div>
            {/* BUG_307 — Date of Birth is REQUIRED for every dependent (the
                server mirrors this in validateSectionData) and the inline
                error is shown under the field like the other row errors. */}
            <div className="obw-f"><label>Date of Birth<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`d${i}-dob`] ? 'err' : ''}`} type="date" value={m.dob || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, dob: e.target.value } : x))} />
              {errors[`d${i}-dob`] && <span className="obw-err">{errors[`d${i}-dob`]}</span>}
            </div>
            <div className="obw-f" style={{ gridColumn: '1/-1' }}><label>Major illness</label>
              <textarea className="obw-inp" style={{ minHeight: 56 }} placeholder="Leave blank if none" value={m.illness || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, illness: e.target.value } : x))} />
              <span className="obw-hint">Optional — shared only with HR</span>
            </div>
          </div>
        </div>
      ))}
      <button type="button" className="obw-add" onClick={() => upd([...members, { name: '', gender: '', relation: '', occupation: '', dob: '', illness: '' }])}>
        <Icon name="plus" size={13} /> Add dependent
      </button>
    </div>
  );
}

// ─── Experience — employment history + education (reference design) ───────
function ExperienceFields({ data, set, employeeId, errors = {}, readOnly = false }: {
  data: Record<string, any>; set: (k: string, v: any) => void; employeeId: string; errors?: Record<string, string>; readOnly?: boolean;
}) {
  const isFresher = data.isFresher === true || data.isFresher === 'Yes';
  const employers: any[] = Array.isArray(data.employers) && data.employers.length
    ? data.employers
    : [{ company: '', industry: '', designation: '', lastCTC: '', joinDate: '', resignDate: '', uan: '', esi: '', reason: '', notes: '', relieving: '' }];
  const education: any[] = Array.isArray(data.education) && data.education.length
    ? data.education
    : [{ degree: '', institute: '', university: '', subject: '', passMonth: '', passYear: '', percentage: '', division: '', achievements: '' }];
  const updEmp = (rows: any[]) => set('employers', rows);
  const updEdu = (rows: any[]) => set('education', rows);
  const fileToDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  // Total experience across employers (BUG-reference: "5 yrs 4 mos" chip)
  const months = employers.reduce((acc, r) => {
    if (!r.joinDate || !r.resignDate) return acc;
    const a = new Date(r.joinDate); const b = new Date(r.resignDate);
    if (isNaN(a.getTime()) || isNaN(b.getTime()) || b < a) return acc;
    return acc + (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  }, 0);
  const totalExp = months > 0 ? `${Math.floor(months / 12)} yrs ${months % 12} mos` : null;

  const INDUSTRIES = ['IT / Software', 'Manufacturing', 'Finance / Banking', 'Healthcare', 'Education', 'Retail', 'Government', 'Consulting', 'Other'];
  const DEGREES = ['B.E / B.Tech', 'B.Sc', 'B.Com', 'B.A', 'M.E / M.Tech', 'M.Sc', 'M.Com', 'M.A', 'MBA / PGDM', 'PhD', 'Diploma', 'Other'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DIVISIONS = ['Distinction', 'First', 'Second', 'Pass'];

  return (
    <div>
      <div className="obw-subhead-row">
        <div className="obw-subhead" style={{ margin: 0 }}>Employment History</div>
        <label className="obw-check">
          <input type="checkbox" checked={isFresher} onChange={(e) => set('isFresher', e.target.checked)} />
          I am a fresher
        </label>
      </div>
      {errors.employers && <div className="warn" style={{ marginBottom: 10 }}><Icon name="alert" size={14} /><div>{errors.employers}</div></div>}
      {!isFresher && (
        <>
          {employers.map((empRow, i) => (
            <div className="obw-rep" key={i}>
              <div className="rep-head">
                <b>Employer {i + 1}</b>
                {employers.length > 1 && (
                  <span className="rep-del" onClick={() => updEmp(employers.filter((_, j) => j !== i))}>
                    <Icon name="trash" size={12} /> Remove
                  </span>
                )}
              </div>
              <div className="obw-fgrid">
                <div className="obw-f"><label>Company<span className="req">*</span></label>
                  <input className={`obw-inp ${errors[`e${i}-company`] ? 'err' : ''}`} value={empRow.company || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, company: e.target.value } : x))} />
                  {errors[`e${i}-company`] && <span className="obw-err">{errors[`e${i}-company`]}</span>}
                </div>
                <div className="obw-f"><label>Industry<span className="req">*</span></label>
                  <div className="obw-sel">
                    <select className={`obw-inp ${errors[`e${i}-industry`] ? 'err' : ''}`} value={empRow.industry || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, industry: e.target.value } : x))}>
                      <option value="" disabled>Select…</option>
                      {INDUSTRIES.map(o => <option key={o}>{o}</option>)}
                    </select>
                  </div>
                  {errors[`e${i}-industry`] && <span className="obw-err">{errors[`e${i}-industry`]}</span>}
                </div>
                <div className="obw-f"><label>Designation<span className="req">*</span></label>
                  <input className={`obw-inp ${errors[`e${i}-designation`] ? 'err' : ''}`} value={empRow.designation || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, designation: e.target.value } : x))} />
                  {errors[`e${i}-designation`] && <span className="obw-err">{errors[`e${i}-designation`]}</span>}
                </div>
                <div className="obw-f"><label>Last CTC (₹ / p.a.)</label>
                  <input className="obw-inp" placeholder="e.g. 650000" type="number" value={empRow.lastCTC || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, lastCTC: e.target.value.replace(/[^\d.]/g, '') } : x))} />
                </div>
                <div className="obw-f"><label>Join Date<span className="req">*</span></label>
                  <input className={`obw-inp ${errors[`e${i}-joinDate`] ? 'err' : ''}`} type="date" value={empRow.joinDate || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, joinDate: e.target.value } : x))} />
                  {errors[`e${i}-joinDate`] && <span className="obw-err">{errors[`e${i}-joinDate`]}</span>}
                </div>
                <div className="obw-f"><label>Resign Date<span className="req">*</span></label>
                  <input className={`obw-inp ${errors[`e${i}-resignDate`] ? 'err' : ''}`} type="date" value={empRow.resignDate || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, resignDate: e.target.value } : x))} />
                  {errors[`e${i}-resignDate`] && <span className="obw-err">{errors[`e${i}-resignDate`]}</span>}
                </div>
                <div className="obw-f"><label>UAN Number</label>
                  <input className="obw-inp" placeholder="If covered" value={empRow.uan || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, uan: e.target.value.replace(/\D/g, '').slice(0, 12) } : x))} />
                  <span className="obw-hint">PF universal account number</span>
                </div>
                <div className="obw-f"><label>ESI Number</label>
                  <input className="obw-inp" placeholder="If covered" value={empRow.esi || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, esi: e.target.value } : x))} />
                  <span className="obw-hint">Optional</span>
                </div>
                <div className="obw-f"><label>Reason for Resign</label>
                  <input className="obw-inp" placeholder="e.g. Career growth" value={empRow.reason || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, reason: e.target.value } : x))} />
                </div>
                <div className="obw-f"><label>Notes</label>
                  <input className="obw-inp" placeholder="Optional" value={empRow.notes || ''} onChange={e => updEmp(employers.map((x, j) => j === i ? { ...x, notes: e.target.value } : x))} />
                </div>
                <FilePick
                  label="Relieving letter"
                  hint="PDF / JPG / PNG · max 5MB"
                  file={empRow.relieving ? { name: empRow.relieving } : null}
                  disabled={readOnly}
                  onPick={async (f) => {
                    try {
                      const dataUrl = await fileToDataUrl(f);
                      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
                        method: 'POST',
                        headers: getAuthHeaders(),
                        body: JSON.stringify({ name: f.name, fileUrl: dataUrl, category: 'qualifications', type: 'experience' }),
                      });
                      const json = await res.json().catch(() => ({}));
                      if (!res.ok) { toast(json.error || 'Upload failed', 'red'); return; }
                      updEmp(employers.map((x, j) => j === i ? { ...x, relieving: f.name } : x));
                      toast('Relieving letter uploaded');
                    } catch { toast('Upload failed', 'red'); }
                  }}
                  onClear={() => updEmp(employers.map((x, j) => j === i ? { ...x, relieving: '' } : x))}
                />
              </div>
            </div>
          ))}
          <button type="button" className="obw-add" onClick={() => updEmp([...employers, { company: '', industry: '', designation: '', lastCTC: '', joinDate: '', resignDate: '', uan: '', esi: '', reason: '', notes: '', relieving: '' }])}>
            <Icon name="plus" size={13} /> Add employer
          </button>
          {totalExp && (
            <div className="obw-total-exp">
              <span>Total experience</span>
              <b>{totalExp}</b>
            </div>
          )}
        </>
      )}

      <div className="obw-subhead" style={{ marginTop: 22 }}>Education</div>
      {errors.education && <div className="warn" style={{ marginBottom: 10 }}><Icon name="alert" size={14} /><div>{errors.education}</div></div>}
      {education.map((q, i) => (
        <div className="obw-rep" key={i}>
          <div className="rep-head">
            <b>Qualification {i + 1}</b>
            {education.length > 1 && (
              <span className="rep-del" onClick={() => updEdu(education.filter((_, j) => j !== i))}>
                <Icon name="trash" size={12} /> Remove
              </span>
            )}
          </div>
          <div className="obw-fgrid">
            <div className="obw-f"><label>Degree Name<span className="req">*</span></label>
              <div className="obw-sel">
                <select className={`obw-inp ${errors[`q${i}-degree`] ? 'err' : ''}`} value={q.degree || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, degree: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {DEGREES.map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
              {errors[`q${i}-degree`] && <span className="obw-err">{errors[`q${i}-degree`]}</span>}
            </div>
            <div className="obw-f"><label>Institute Name<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`q${i}-institute`] ? 'err' : ''}`} value={q.institute || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, institute: e.target.value } : x))} />
              {errors[`q${i}-institute`] && <span className="obw-err">{errors[`q${i}-institute`]}</span>}
            </div>
            <div className="obw-f"><label>University Name<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`q${i}-university`] ? 'err' : ''}`} value={q.university || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, university: e.target.value } : x))} />
              {errors[`q${i}-university`] && <span className="obw-err">{errors[`q${i}-university`]}</span>}
            </div>
            <div className="obw-f"><label>Subject</label>
              <input className="obw-inp" placeholder="e.g. Computer Science" value={q.subject || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, subject: e.target.value } : x))} />
            </div>
            <div className="obw-f"><label>Pass Month<span className="req">*</span></label>
              <div className="obw-sel">
                <select className={`obw-inp ${errors[`q${i}-passMonth`] ? 'err' : ''}`} value={q.passMonth || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, passMonth: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {MONTHS.map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
              {errors[`q${i}-passMonth`] && <span className="obw-err">{errors[`q${i}-passMonth`]}</span>}
            </div>
            <div className="obw-f"><label>Pass Year<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`q${i}-passYear`] ? 'err' : ''}`} type="number" placeholder="e.g. 2021" value={q.passYear || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, passYear: e.target.value.replace(/\D/g, '').slice(0, 4) } : x))} />
              {errors[`q${i}-passYear`] && <span className="obw-err">{errors[`q${i}-passYear`]}</span>}
            </div>
            <div className="obw-f"><label>Percentage<span className="req">*</span></label>
              <input className={`obw-inp ${errors[`q${i}-percentage`] ? 'err' : ''}`} type="number" placeholder="e.g. 82" value={q.percentage || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, percentage: e.target.value.replace(/[^\d.]/g, '') } : x))} />
              {errors[`q${i}-percentage`] && <span className="obw-err">{errors[`q${i}-percentage`]}</span>}
            </div>
            <div className="obw-f"><label>Division<span className="req">*</span></label>
              <div className="obw-sel">
                <select className={`obw-inp ${errors[`q${i}-division`] ? 'err' : ''}`} value={q.division || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, division: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {DIVISIONS.map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
              {errors[`q${i}-division`] && <span className="obw-err">{errors[`q${i}-division`]}</span>}
            </div>
            <div className="obw-f" style={{ gridColumn: '1/-1' }}><label>Achievements</label>
              <textarea className="obw-inp" style={{ minHeight: 56 }} placeholder="e.g. University rank, awards" value={q.achievements || ''} onChange={e => updEdu(education.map((x, j) => j === i ? { ...x, achievements: e.target.value } : x))} />
            </div>
          </div>
        </div>
      ))}
      <button type="button" className="obw-add" onClick={() => updEdu([...education, { degree: '', institute: '', university: '', subject: '', passMonth: '', passYear: '', percentage: '', division: '', achievements: '' }])}>
        <Icon name="plus" size={13} /> Add qualification
      </button>
    </div>
  );
}

// ─── Documents step — mandatory slots with View / Replace / Remove ────────
// BUG_459/460/429: every listed document is mandatory (relieving letter +
// payslips for experienced joiners); once a file is uploaded the slot shows the
// file name and View / Replace / Remove ONLY — no leftover "Click to upload".
// BUG_460: two-sided documents (Aadhaar) are two slots, front and back.
// BUG_468: the summary rows carry the latest EmployeeDocumentVersion number.
type DocRow = DocumentRowLike & { id?: string; name?: string; createdAt?: string; uploadedAt?: string; versionNumber?: number };

/** Data URLs cannot be navigated to directly in modern browsers → short-lived blob URL. */
function dataUrlToBlobUrl(dataUrl: string): string | null {
  try {
    const [meta, b64] = dataUrl.split(',');
    const mime = meta.slice(5).split(';')[0] || 'application/octet-stream';
    const bin = atob(b64 || '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return null;
  }
}

/**
 * View — open the file in a new tab (PDF viewer / image), never a download.
 *
 * BUG_461: the Documents step now reads the light summary list (no file bytes),
 * so the file is streamed through the signed-link endpoint
 * (…/documents/[docId]/file/link → …/file?token=&exp=) — a browser tab carries
 * no per-tab Authorization header, exactly the BUG_425/472 pattern the HR
 * tracker uses. The tab is opened SYNCHRONOUSLY inside the click (a pop-up
 * blocker only trusts the gesture) and navigated once the link arrives. Falls
 * back to an inline data URL when a row still carries one.
 */
function openDocument(employeeId: string, d: { id?: string; name?: string; fileUrl?: string | null }) {
  const url = String(d?.fileUrl || '');
  if (!d.id && !url) { toast('This document has no file attached', 'red'); return; }
  const w = window.open('', '_blank');
  if (!w) { toast('Your browser blocked the preview — allow pop-ups for this site', 'red'); return; }
  w.opener = null;
  (async () => {
    try {
      if (d.id) {
        const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents/${encodeURIComponent(d.id)}/file/link`), {
          headers: getAuthHeaders(), cache: 'no-store',
        });
        if (res.ok) {
          const j = await res.json();
          if (j?.url) { w.location.href = apiUrl(String(j.url)); return; }
        }
      }
      if (url) {
        const target = url.startsWith('data:') ? dataUrlToBlobUrl(url) : url;
        if (target) { w.location.href = target; return; }
      }
      w.close();
      toast('Could not open the file', 'red');
    } catch {
      w.close();
      toast('Could not open the file', 'red');
    }
  })();
}

const SKELETON_STYLE = `@keyframes obw-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}`;

function DocumentSkeletonRow() {
  return (
    <div className="obw-f wide" aria-hidden="true">
      <div style={{ height: 12, width: '38%', borderRadius: 6, background: '#e6ece9', marginBottom: 8 }} />
      <div
        style={{
          height: 58,
          borderRadius: 10,
          border: '1px solid #edf1ef',
          background: 'linear-gradient(90deg, #eef2f0 25%, #f7faf8 50%, #eef2f0 75%)',
          backgroundSize: '200% 100%',
          animation: 'obw-shimmer 1.4s linear infinite',
        }}
      />
    </div>
  );
}

function DocumentsFields({
  employeeId, docs = [], loading = false, error = '', reload, retry, missing = [], slots, errors = {}, salaryNotCreated = false, experienced = false, readOnly = false,
}: {
  employeeId: string;
  docs?: DocumentRowLike[];
  loading?: boolean;
  error?: string;
  reload?: () => Promise<void>;
  retry?: () => Promise<void>;
  missing?: DocumentSlot[];
  /**
   * Document Requirements — the upload slots to render: the HR-configured list
   * (Settings > Employee Settings > Document Requirements) exactly as the
   * validator sees it; the built-in DOCUMENT_SLOTS list when no configuration exists.
   */
  slots?: DocumentSlot[];
  errors?: Record<string, string>;
  salaryNotCreated?: boolean;
  experienced?: boolean;
  /** Lifecycle `active` → View only, no upload / replace / remove (BUG_479). */
  readOnly?: boolean;
}) {
  // Document Requirements — an EMPTY configured list means "HR deactivated every
  // document" (see the empty-state branch below); only an absent list (the API
  // has not answered yet) falls back to the built-in slots.
  const slotList: DocumentSlot[] = Array.isArray(slots) ? slots : DOCUMENT_SLOTS;
  const [uploading, setUploading] = useState<string | null>(null);
  // HRMS_BUG_294 — chosen type of the identity-document slot (Aadhaar / PAN / Passport).
  const [identityType, setIdentityType] = useState<string>(IDENTITY_DOCUMENT_TYPES[0]?.value || 'aadhaar');
  // Replace on a specific identity row re-uploads THAT row's type.
  const replaceTypeRef = useRef<string | null>(null);
  const identityLabel = (type: string) => IDENTITY_DOCUMENT_TYPES.find((c) => c.value === type)?.label || String(type || 'Identity document');
  const verificationBadge = (status?: string | null) => {
    const v = hrVerificationStatus(status);
    const tone = v === 'verified' ? '#e7f6ec' : v === 'needs_correction' ? '#fde8e8' : '#eef2f0';
    const color = v === 'verified' ? '#1b7f4b' : v === 'needs_correction' ? '#b42318' : '#6b7a75';
    return (
      <span style={{ fontSize: 8.5, fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase', borderRadius: 4, padding: '1.5px 5px', color, background: tone }}>
        {HR_VERIFICATION_LABELS[v]}
      </span>
    );
  };

  const fileToDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  const docsFor = (slot: DocumentSlot): DocRow[] => {
    // HRMS_BUG_294 — the identity slot stores the chosen type (aadhaar / pan_card / passport).
    const types = slot.identityChoice ? slot.identityChoice.map((c) => c.value) : [slot.type];
    return docs.filter(d => d.category === slot.category && types.includes(String(d.type || '').toLowerCase()) && d.status !== 'requested' && d.status !== 'archived') as DocRow[];
  };

  const upload = async (file: File, slot: DocumentSlot, typeOverride?: { type: string; label: string }) => {
    // BUG_430 — size + type (extension AND MIME) checked before anything is read.
    const problem = uploadSizeError(file) || uploadTypeError(file);
    if (problem) { toast(problem, 'red'); return; }
    const docType = typeOverride?.type || slot.type;
    const docLabel = typeOverride?.label || slot.label;
    const key = `${slot.category}/${docType}`;
    setUploading(key);
    try {
      const dataUrl = await fileToDataUrl(file);
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ name: file.name, fileUrl: dataUrl, category: slot.category, type: docType }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast(json.error || 'Failed to upload', 'red'); return; }
      toast(`${docLabel} uploaded`);
      await reload?.(); // silent — keep the slot list on screen
    } catch { toast('Upload failed', 'red'); }
    finally { setUploading(null); }
  };

  const remove = async (docId: string, label: string) => {
    if (!window.confirm(`Remove "${label}"? You can upload it again any time.`)) return;
    try {
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents?docId=${encodeURIComponent(docId)}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (res.ok) { toast('Document removed'); await reload?.(); }
      else toast('Failed to delete', 'red');
    } catch { toast('Network error', 'red'); }
  };

  // How a slot is labelled (Document Requirements: mandatory → red *, optional →
  // grey chip; experienced-only and salary-account-gated slots follow the same
  // "demanded" rule as the validator, documentSlotIsDemanded).
  const demandedOpts = { experienced, salaryAccountNotCreated: salaryNotCreated };
  const tagFor = (slot: DocumentSlot): { text: string; tone: 'req' | 'opt' } => {
    if (documentSlotIsDemanded(slot, demandedOpts)) {
      if (slot.experiencedOnly) return { text: 'Required — experienced hire', tone: 'req' };
      return { text: 'Required', tone: 'req' };
    }
    if (slot.experiencedOnly) return { text: 'Experienced hires', tone: 'opt' };
    if (slot.needsSalaryAccount) return { text: salaryNotCreated ? 'Later — no salary account yet' : 'Optional', tone: 'opt' };
    return { text: 'Optional', tone: 'opt' };
  };

  return (
    <div>
      <style>{SKELETON_STYLE}</style>
      <div className="info-b" style={{ marginBottom: 16 }}>
        <Icon name="upload" size={15} />
        <div>
          {readOnly
            ? <>Read-only copy of the documents you submitted. HR verified every file before your profile was activated.</>
            : (
              <>
                Upload clear copies — PDF, JPG or PNG up to 5MB each. Every document marked <b>Required</b> (<span className="req">*</span>) must be uploaded before you can continue; documents marked <b>Optional</b> can be skipped.
                HR verifies every document before your profile is approved. Replacing a file keeps the earlier version (v1, v2…) on record.
              </>
            )}
        </div>
      </div>
      {/* BUG_461 — a failed fetch is shown with a Retry instead of an empty list */}
      {error && (
        <div className="warn" style={{ marginBottom: 16, alignItems: 'center' }}>
          <Icon name="alert" size={15} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <b>Could not load your documents</b>
            <div style={{ marginTop: 2 }}>{error}</div>
          </div>
          <Btn small icon="refresh" onClick={() => (retry || reload)?.()}>Retry</Btn>
        </div>
      )}
      {!loading && missing.length > 0 && (
        <div className="warn" style={{ marginBottom: 16 }}>
          <Icon name="alert" size={15} />
          <div>
            <b>Mandatory documents still to upload:</b> {missing.map((m) => m.label).join(', ')}
          </div>
        </div>
      )}
      {loading ? (
        <div className="obw-fgrid" role="status" aria-live="polite" aria-label="Loading your documents">
          {[0, 1, 2, 3].map((i) => <DocumentSkeletonRow key={i} />)}
          <span className="sr-only">Loading your documents…</span>
        </div>
      ) : slotList.length === 0 ? (
        // Document Requirements — HR deactivated every document
        <div className="info-b"><Icon name="file" size={15} /><div>No documents are required for your onboarding — nothing to upload here.</div></div>
      ) : (
        <div className="obw-fgrid">
          {slotList.map((slot) => {
            const mine = docsFor(slot);
            // HRMS_BUG_294 — identity slot: the upload type follows the selector.
            const isIdentity = !!slot.identityChoice;
            const key = `${slot.category}/${isIdentity ? identityType : slot.type}`;
            const inputId = `doc-${slot.key}`;
            const slotErr = errors[`doc-${slot.key}`];
            const isUploading = uploading === key;
            const tag = tagFor(slot);
            const hint = `${slot.note ? `${slot.note} · ` : ''}PDF / JPG / PNG · max 5MB`;
            // Document Requirements — the red * marks exactly the documents HR made mandatory
            const mandatory = documentSlotIsDemanded(slot, demandedOpts);
            return (
              <div className="obw-f wide" key={slot.key}>
                <label>
                  {slot.label}
                  {mandatory && <span className="req">*</span>}
                  <span
                    style={{
                      marginLeft: 6, fontSize: 8.5, fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase',
                      borderRadius: 4, padding: '1.5px 5px',
                      color: tag.tone === 'req' ? '#92400e' : '#6b7a75',
                      background: tag.tone === 'req' ? '#fef3c7' : '#eef2f0',
                    }}
                  >
                    {tag.text}
                  </span>
                </label>
                {isIdentity && (
                  <div className="obw-sel" style={{ marginBottom: 6 }}>
                    <select
                      className="obw-inp"
                      aria-label="Identity document type"
                      value={identityType}
                      disabled={readOnly}
                      onChange={(e) => setIdentityType(e.target.value)}
                    >
                      {IDENTITY_DOCUMENT_TYPES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                    <Icon name="down" size={14} />
                  </div>
                )}
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  style={{ display: 'none' }}
                  id={inputId}
                  disabled={readOnly}
                  onChange={(e) => {
                    const f = (e.target as HTMLInputElement).files?.[0];
                    if (f) {
                      if (isIdentity) {
                        const t = replaceTypeRef.current || identityType;
                        replaceTypeRef.current = null;
                        upload(f, slot, { type: t, label: identityLabel(t) });
                      } else {
                        upload(f, slot);
                      }
                    }
                    (e.target as HTMLInputElement).value = '';
                  }}
                />
                {mine.length > 0 ? (
                  // Uploaded → file name + View / Replace / Remove only (BUG_460).
                  // BUG_479 — read-only after activation: View only.
                  mine.map((d) => (
                    <div className="obw-doc" key={d.id || `${key}-${d.name}`} style={{ marginBottom: 6 }}>
                      <span className="doc-ic"><Icon name="check" size={15} /></span>
                      <div className="doc-n">
                        <b>
                          {isIdentity ? `${identityLabel(String(d.type || ''))} — ` : ''}{d.name || slot.label}
                          {Number(d.versionNumber) > 1 ? <span className="doc-ver">v{Number(d.versionNumber)}</span> : null}
                        </b>
                        <span>Uploaded {fmtDate(d.createdAt || d.uploadedAt)} · {verificationBadge(d.status)}</span>
                      </div>
                      <div className="row g8" style={{ flex: 'none', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <button type="button" className="obw-btn ghost" style={{ height: 28, padding: '0 8px', fontSize: 11 }} onClick={() => openDocument(employeeId, d)}>
                          <Icon name="eye" size={13} /> View
                        </button>
                        {!readOnly && (
                          <>
                            <label
                              className="obw-btn ghost"
                              htmlFor={inputId}
                              onClick={() => { if (isIdentity) replaceTypeRef.current = String(d.type || identityType); }}
                              style={{ height: 28, padding: '0 8px', fontSize: 11, cursor: isUploading ? 'wait' : 'pointer', opacity: isUploading ? 0.6 : 1, pointerEvents: isUploading ? 'none' : undefined }}
                            >
                              <Icon name="upload" size={13} /> {isUploading ? 'Uploading…' : 'Replace'}
                            </label>
                            <button type="button" className="obw-btn ghost" style={{ height: 28, padding: '0 8px', fontSize: 11, color: 'var(--red)' }} onClick={() => remove(String(d.id), String(d.name || slot.label))}>
                              <Icon name="trash" size={13} /> Remove
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                ) : readOnly ? (
                  // Read-only and nothing uploaded → plain "not uploaded" row
                  <div className="obw-upload" style={{ cursor: 'default', opacity: 0.7 }}>
                    <span className="up-ic"><Icon name="file" size={15} /></span>
                    <div><b>Not uploaded</b><span>{hint}</span></div>
                  </div>
                ) : (
                  <label
                    className="obw-upload"
                    htmlFor={inputId}
                    style={isUploading ? { opacity: 0.6, pointerEvents: 'none' } : undefined}
                  >
                    <span className="up-ic"><Icon name="upload" size={15} /></span>
                    <div><b>{isUploading ? 'Uploading…' : 'Click to upload'}</b><span>{hint}</span></div>
                  </label>
                )}
                {slotErr ? <span className="obw-err">{slotErr}</span> : mine.length > 0 ? <span className="obw-hint">{hint}</span> : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
