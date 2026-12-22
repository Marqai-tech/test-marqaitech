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

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, Modal, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { validateSectionData } from '@/lib/onboarding-validation';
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
  { key: 'family',     name: 'Family',          icon: 'users',     hint: 'Dependents for records and benefits.' },
  { key: 'overseas',   name: 'Overseas',        icon: 'globe',     hint: 'Passport, visa and work permit — fill only if applicable.', optional: true },
  { key: 'experience', name: 'Experience',      icon: 'briefcase', hint: 'Previous employers and education qualifications.' },
  { key: 'documents',  name: 'Documents',       icon: 'upload',    hint: 'Upload your proofs — PAN, Aadhaar, certificates, photos.' },
  { key: 'review',     name: 'Review & Submit', icon: 'check',     hint: 'Check every section and submit the profile to HR.' },
];

const SECTION_STATUS_TONES: Record<string, 'gray' | 'blue' | 'amber' | 'green' | 'red' | 'purple'> = {
  not_started:      'gray',
  in_progress:      'blue',
  submitted:        'amber',
  under_review:     'purple',
  verified:         'green',
  needs_correction: 'red',
  resubmitted:      'blue',
};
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
}

interface SubmitStatusResponse {
  lifecycleStatus: string;
  employeeName?: string;
  submittedAt?: string | null;
  sections?: { sectionKey: string; sectionName: string; status: string; remarks?: string | null }[];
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
function fmtDate(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
function fmtDateTime(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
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

  const [view, setView] = useState<'loading' | 'invalid' | 'welcome' | 'form' | 'submitted'>('loading');
  const [invitation, setInvitation] = useState<InvitationResponse | null>(null);
  const [inviteError, setInviteError] = useState<string>('');
  const [sections, setSections] = useState<SectionsResponse | null>(null);
  const [submitStatus, setSubmitStatus] = useState<SubmitStatusResponse | null>(null);
  const [accepting, setAccepting] = useState(false);

  // ─── Load form state: sections + submit status ───
  const loadFormState = useCallback(async () => {
    try {
      const [secRes, subRes] = await Promise.all([
        fetch(apiUrl('/api/employees/onboarding-portal/sections'), { headers: getAuthHeaders(), cache: 'no-store' }),
        fetch(apiUrl('/api/employees/onboarding-portal/submit'),    { headers: getAuthHeaders(), cache: 'no-store' }),
      ]);
      if (secRes.status === 401) {
        setInviteError('Please log in to continue with your onboarding. Click the button below to go to the login page, then return to this link.');
        setView('invalid');
        return;
      }
      const secData: SectionsResponse = secRes.ok ? await secRes.json() : null as any;
      const subData: SubmitStatusResponse | null = subRes.ok ? await subRes.json() : null;
      setSections(secData);
      setSubmitStatus(subData);

      const ls = subData?.lifecycleStatus || secData?.employee.lifecycleStatus || 'profile_in_progress';
      if (ls === 'submitted_for_verification' || ls === 'verification_in_progress' || ls === 'pending_approval') {
        setView('submitted');
      } else {
        // needs_correction / resubmitted → the form so they can edit; other
        // statuses (including active) → the wizard as well.
        setView('form');
      }
    } catch (e) {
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
      } catch { /* fall through to the invalid screen */ }
      setInviteError('No invitation token was found in the link. Please open the link from your invitation email, or sign in with the credentials HR sent you.');
      setView('invalid');
      return;
    }
    setView('loading');
    try {
      const res = await fetch(apiUrl(`/api/employees/invitations/${encodeURIComponent(token)}`), {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const data: InvitationResponse = await res.json().catch(() => ({ valid: false, error: 'Invalid response from server' }));
      if (!res.ok || !data.valid) {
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
      setInviteError(e instanceof Error ? e.message : 'Network error while validating invitation');
      setView('invalid');
    }
  }, [token, loadFormState]);

  useEffect(() => { validateToken(); }, [validateToken]);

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
    return <ErrorScreen message={inviteError} onLogin={() => router.push('/login')} />;
  }

  if (view === 'welcome' && invitation?.employee) {
    return <WelcomeScreen employee={invitation.employee} onAccept={acceptInvitation} accepting={accepting} />;
  }

  if (view === 'submitted' && submitStatus) {
    return (
      <SubmittedScreen
        status={submitStatus}
        onEdit={() => setView('form')}
        onGoToDashboard={() => router.push('/dashboards/employee')}
      />
    );
  }

  if (view === 'form' && sections) {
    return (
      <OnboardingWizard
        sections={sections}
        submitStatus={submitStatus}
        onReload={loadFormState}
        onSubmitted={(s) => { setSubmitStatus(s); setView('submitted'); }}
      />
    );
  }

  // Fallback — shouldn't usually hit
  return <LoadingScreen />;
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

// ─── Error screen (invalid / expired token) ───────────────────────────────
function ErrorScreen({ message, onLogin }: { message: string; onLogin: () => void }) {
  return (
    <div className="content-in" style={{ paddingTop: 60, paddingBottom: 60, maxWidth: 640, margin: '0 auto' }}>
      <div className="card">
        <div className="card-b" style={{ textAlign: 'center', padding: '40px 28px' }}>
          <div style={{ width: 60, height: 60, borderRadius: '50%', background: '#fef2f2', color: 'var(--red)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="alert" size={28} />
          </div>
          <h2 style={{ margin: '14px 0 6px', fontSize: 19 }}>Invitation link not valid</h2>
          <p className="muted sm" style={{ maxWidth: 460, margin: '0 auto 18px', lineHeight: 1.55 }}>
            {message || 'This invitation link is invalid, expired, or has already been used.'}
          </p>
          <div className="row g8" style={{ justifyContent: 'center', flexWrap: 'wrap' }}>
            <Btn icon="mail" onClick={() => toast('Please reach out to your HR contact for a new invitation.', 'blue')}>Contact HR</Btn>
            <Btn variant="primary" icon="key" onClick={onLogin}>Go to Login</Btn>
          </div>
        </div>
      </div>
      <div className="info-b" style={{ marginTop: 16 }}>
        <Icon name="info" size={15} />
        <div>
          Invitation links expire after 7 days for security. If your link has expired, your HR contact
          can resend a new invitation from the Preboarding module.
        </div>
      </div>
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
function SubmittedScreen({
  status,
  onEdit,
  onGoToDashboard,
}: {
  status: SubmitStatusResponse;
  onEdit: () => void;
  onGoToDashboard: () => void;
}) {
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

  const tone = isActive ? 'green' : needsCorrection ? 'red' : 'blue';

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
            {status.submittedAt && <span className="muted xs">Submitted {fmtDateTime(status.submittedAt)}</span>}
          </div>

          {Array.isArray(status.sections) && status.sections.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10, marginBottom: 18 }}>
              {status.sections.map((s) => (
                <div key={s.sectionKey} className="row jb" style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: '9px 12px' }}>
                  <span className="sm strong">{s.sectionName}</span>
                  <Badge tone={SECTION_STATUS_TONES[s.status] || 'gray'}>{SECTION_STATUS_LABELS[s.status] || s.status}</Badge>
                </div>
              ))}
            </div>
          )}

          {needsCorrection && Array.isArray(status.sections) && (
            <div className="warn" style={{ marginBottom: 16 }}>
              <Icon name="alert" size={15} />
              <div>
                {status.sections.filter(s => s.status === 'needs_correction' && s.remarks).map(s => (
                  <div key={s.sectionKey} style={{ marginTop: 4 }}>
                    <b>{s.sectionName}:</b> {s.remarks}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="ffoot" style={{ paddingTop: 16, borderTop: '1px solid var(--bd2)' }}>
            <span className="muted xs">Questions? Your HR contact can help at every step.</span>
            <div className="row g8">
              {needsCorrection && <Btn icon="edit" onClick={onEdit}>Review corrections</Btn>}
              {isActive && <Btn variant="primary" icon="dashboard" onClick={onGoToDashboard}>Go to dashboard</Btn>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// The design-matched wizard
// ═══════════════════════════════════════════════════════════════════════════

// "Keep handy" checklist from the design's right rail
const KEEP_HANDY = [
  'PAN card',
  'Aadhaar card',
  'Cancelled cheque or passbook',
  'Degree certificates',
  'Relieving letter & payslips',
  'Passport-size photographs',
];

// BUG_366 validation lives in @/lib/onboarding-validation (shared with the server).

function OnboardingWizard({
  sections,
  submitStatus,
  onReload,
  onSubmitted,
}: {
  sections: SectionsResponse;
  submitStatus: SubmitStatusResponse | null;
  onReload: () => Promise<void>;
  onSubmitted: (s: SubmitStatusResponse) => void;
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

  // Progress: submitted required sections (Overseas is optional and excluded).
  // BUG_365: only the sections that remain in the wizard are counted.
  // BUG_431: a section HR sent back for correction no longer counts as done —
  // submittedAt stays set on needs_correction rows, so it must be excluded or
  // the banner shows 100% and Submit stays enabled.
  const requiredSteps = steps.filter(s => s.key !== 'review' && !s.optional);
  const doneCount = requiredSteps.filter(s => {
    const r = rowFor(s.key);
    return !!r?.submittedAt && r.status !== 'needs_correction';
  }).length;
  const requiredTotal = requiredSteps.length;
  const allRequiredDone = requiredTotal > 0 && doneCount >= requiredTotal;
  const pct = requiredTotal ? Math.round((doneCount / requiredTotal) * 100) : 0;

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
  const daysLeft = Math.max(0, Math.ceil((deadline.getTime() - Date.now()) / 86400000));

  const [activeKey, setActiveKey] = useState<string>(steps[0]?.key || 'personal');
  const [submittingProfile, setSubmittingProfile] = useState(false);
  const [declared, setDeclared] = useState(false);
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);

  const activeIdx = Math.max(0, steps.findIndex(s => s.key === activeKey));
  const activeStep = steps[activeIdx];
  const activeRow = activeStep?.key === 'review' ? null : rowFor(activeStep.key);
  const needsCorrection = activeRow?.status === 'needs_correction';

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

  // Save the active section (draft keeps it editable; submit validates first)
  const [savingState, setSavingState] = useState<'draft' | 'submit' | null>(null);
  const saveSection = async (action: 'draft' | 'submit', advance = false) => {
    if (!activeStep || activeStep.key === 'review') return;
    // BUG_366 — validate mandatory fields on Save & Continue. "Save for
    // later" stays a no-validation draft so employees can park incomplete
    // work, exactly like the design's draft promise.
    if (action === 'submit') {
      const errs = validateSectionData(activeStep.key, dataMap[activeStep.key] || {});
      setFieldErrors(errs);
      if (Object.keys(errs).length > 0) {
        toast(`${Object.keys(errs).length} required field${Object.keys(errs).length !== 1 ? 's' : ''} need your attention`, 'red');
        return; // do not proceed until the mandatory fields are filled
      }
    } else {
      setFieldErrors({});
    }
    setSavingState(action);
    try {
      const res = await fetch(apiUrl('/api/employees/onboarding-portal/sections'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ sectionKey: activeStep.key, data: dataMap[activeStep.key] || {}, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || `Failed to save ${activeStep.name}`, 'red');
        // Server-side validation errors (BUG_366) → show inline on fields
        if (data.fields && typeof data.fields === 'object') {
          setFieldErrors(data.fields);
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
        return;
      }
      toast('Profile submitted for HR verification!');
      await onReload();
      onSubmitted({ ...(submitStatus || {}), lifecycleStatus: 'submitted_for_verification' } as SubmitStatusResponse);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Network error', 'red');
    } finally {
      setSubmittingProfile(false);
    }
  };

  const lifecycle = submitStatus?.lifecycleStatus || emp.lifecycleStatus;

  return (
    <div className="content-in obw" style={{ paddingBottom: 60 }}>
      {/* ── Hero banner ── */}
      <div className="obw-hero">
        <div style={{ minWidth: 0 }}>
          <span className="obw-kicker"><Icon name="calendar" size={12} />Onboarding · Joining {fmtDate(emp.dateOfJoining)}</span>
          <h1>Welcome, {emp.firstName || 'there'}. Let&apos;s complete your profile.</h1>
          <p>
            HR has already set up your job details. Fill in the sections below and upload your documents —
            HR will verify and activate your profile.
          </p>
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
            {daysLeft > 0
              ? <>Due {fmtDate(deadline.toISOString())} · <span style={{ color: '#fbbf24' }}>{daysLeft} day{daysLeft !== 1 ? 's' : ''} left</span></>
              : <>Due {fmtDate(deadline.toISOString())}</>}
            <div style={{ marginTop: 4, fontSize: 10.5, color: '#9fc7b1' }}>
              Status: {LIFECYCLE_LABELS[lifecycle] || lifecycle}
            </div>
          </div>
        </div>
      </div>

      <div className="obw-grid">
        {/* ── Left: step nav ── */}
        <nav className="obw-steps" aria-label="Onboarding sections">
          {steps.map((s, i) => {
            const row = s.key === 'review' ? null : rowFor(s.key);
            // BUG_431 — needs_correction is not done, even though submittedAt is set
            const done = s.key === 'review' ? allRequiredDone : (!!row?.submittedAt && row.status !== 'needs_correction');
            const isOn = s.key === activeKey;
            const isOpt = s.optional;
            return (
              <div
                key={s.key}
                className={`obw-step ${isOn ? 'on' : ''} ${done ? 'done' : ''}`}
                onClick={() => setActiveKey(s.key)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setActiveKey(s.key); }}
              >
                <span className="st-ic">
                  {done && s.key !== 'review'
                    ? <Icon name="check" size={13} stroke={3} />
                    : <Icon name={s.icon} size={13} />}
                </span>
                <span className="st-name">{i + 1}. {s.name}</span>
                {isOpt ? <span className="st-opt">Optional</span>
                  : !done && row?.status !== undefined && row?.status !== 'not_started'
                    ? <span className="st-opt" style={{ background: '#e0f2fe', color: '#0369a1' }}>Saved</span>
                    : !done ? <span className="st-dot" style={{ background: isOn ? '#16a34a' : undefined }} /> : null}
              </div>
            );
          })}
        </nav>

        {/* ── Middle: section form ── */}
        <div className="obw-panel">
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
                  // BUG_431 — needs_correction is not done (submittedAt stays set)
                  const done = !!row?.submittedAt && row.status !== 'needs_correction';
                  const fixNeeded = row?.status === 'needs_correction';
                  // BUG_367 — real per-section status, never a blanket "Completed"
                  const label = fixNeeded ? 'Fix needed' : done ? 'Completed' : 'Pending';
                  return (
                    <div key={s.key} className={`obw-rev ${fixNeeded ? 'miss' : done ? 'done' : 'miss'}`}>
                      <span className="rev-ic"><Icon name={s.icon} size={14} /></span>
                      <div style={{ minWidth: 0 }}>
                        <b>{s.name}</b>
                        <div className="muted xs">
                          {done
                            ? fixNeeded
                              ? 'HR requested corrections — open the section to fix them'
                              : `Submitted ${fmtDateTime(row?.submittedAt)}`
                            : 'Pending — fill this section before submitting'}
                          {s.optional ? ' · Optional section' : ''}
                        </div>
                      </div>
                      <span className="rev-st">{label}</span>
                      <Btn small variant="ghost" icon="edit" onClick={() => setActiveKey(s.key)}>{done ? 'Edit' : 'Fill'}</Btn>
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
                <button className="obw-btn" onClick={() => setActiveKey(steps[steps.length - 2]?.key || 'personal')} disabled={steps.length < 2}>
                  <Icon name="left" size={14} /> Previous
                </button>
                <div className="row g8">
                  <button
                    className="obw-btn primary"
                    onClick={() => setShowSubmitConfirm(true)}
                    disabled={!allRequiredDone || !declared || submittingProfile}
                    title={!allRequiredDone ? 'Complete all required sections first' : !declared ? 'Accept the declaration first' : ''}
                  >
                    <Icon name="send" size={14} /> Submit profile for verification
                  </button>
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
                {Object.keys(fieldErrors).length > 0 && (
                  <div className="warn" style={{ marginBottom: 16 }}>
                    <Icon name="alert" size={15} />
                    <div>
                      <b>Some required fields are missing or invalid</b> — they are highlighted below.
                      {Object.values(fieldErrors).length > 0 && (
                        <div style={{ marginTop: 4 }}>{Object.values(fieldErrors).slice(0, 4).join(' · ')}</div>
                      )}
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
                />
              </div>
              <div className="obw-foot">
                <button
                  className="obw-btn"
                  onClick={() => { setFieldErrors({}); setActiveKey(steps[Math.max(0, activeIdx - 1)].key); }}
                  disabled={activeIdx === 0}
                >
                  <Icon name="left" size={14} /> Previous
                </button>
                <div className="row g10">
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
              <ul className="obw-handy">
                {KEEP_HANDY.map(h => <li key={h}><i />{h}</li>)}
              </ul>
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
        />
      )}
      {err ? <span className="obw-err">{err}</span> : f.hint ? <span className="obw-hint">{f.hint}</span> : null}
    </div>
  );
}

function YesNo({ label, req, value, onChange, err }: { label: string; req?: boolean; value: any; onChange: (v: string) => void; err?: string }) {
  return (
    <div className="obw-f">
      <label>{label}{req && <span className="req">*</span>}</label>
      <div className="obw-seg">
        {['Yes', 'No'].map(o => (
          <button key={o} type="button" className={value === o ? 'on' : ''} onClick={() => onChange(o)}>{o}</button>
        ))}
      </div>
      {err ? <span className="obw-err">{err}</span> : null}
    </div>
  );
}

function FilePick({ label, hint, file, onPick, onClear }: {
  label: string; hint: string; file?: { name: string } | null; onPick: (f: File) => void; onClear: () => void;
}) {
  const id = useMemo(() => `fp-${Math.random().toString(36).slice(2, 9)}`, []);
  return (
    <div className="obw-f wide">
      <label>{label}</label>
      <input id={id} type="file" accept=".pdf,.jpg,.jpeg,.png" style={{ display: 'none' }}
        onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) onPick(f); (e.target as HTMLInputElement).value = ''; }} />
      {file ? (
        <div className="obw-doc">
          <span className="doc-ic"><Icon name="check" size={15} /></span>
          <div className="doc-n"><b>{file.name}</b><span>Uploaded</span></div>
          <span className="doc-del" onClick={onClear}><Icon name="trash" size={14} /></span>
        </div>
      ) : (
        <label className="obw-upload" htmlFor={id}>
          <span className="up-ic"><Icon name="upload" size={15} /></span>
          <div><b>{label}</b><span>{hint}</span></div>
        </label>
      )}
    </div>
  );
}

// ─── Profile photo picker (Personal step) — uploads via /api/users/profile ─
function ProfilePhotoPick({ value, onName }: { value?: string; onName: (name: string) => void }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useMemo(() => `pp-${Math.random().toString(36).slice(2, 9)}`, []);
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
          <input id={id} type="file" accept=".jpg,.jpeg,.png" style={{ display: 'none' }}
            onChange={(e) => {
              const f = (e.target as HTMLInputElement).files?.[0];
              (e.target as HTMLInputElement).value = '';
              if (!f) return;
              if (f.size > 5 * 1024 * 1024) { toast('File too large — maximum 5MB', 'red'); return; }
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
          <label className="obw-photo-btn" htmlFor={id} style={busy ? { opacity: 0.6, pointerEvents: 'none' } : undefined}>
            <Icon name="upload" size={13} /> {busy ? 'Uploading…' : 'Upload photo'}
          </label>
          <span className="obw-hint" style={{ marginTop: 6, display: 'block' }}>JPG or PNG · max 200×200px</span>
        </div>
      </div>
    </div>
  );
}

function SectionFields({
  step, data, set, emp, employeeId, errors = {},
}: {
  step: WizardSectionDef;
  data: Record<string, any>;
  set: (k: string, v: any) => void;
  emp: PortalEmployee;
  employeeId: string;
  errors?: Record<string, string>;
}) {
  const err = errors;

  switch (step.key) {
    // ── 1. Personal — Basic / Additional / Identification (reference design) ──
    // BUG_356: Father/Husband, Mother, No. of Children are OPTIONAL.
    // BUG_357: no Domicile of Gujarat.  BUG_358: no Driving Licence Number.
    case 'personal': return (
      <div className="obw-fgrid">
        <ProfilePhotoPick value={data.photoPreview} onName={(n) => set('photoName', n)} />

        <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Basic Details</div>
        <F f={{ k: 'salutation', label: 'Salutation', type: 'select', options: ['Mr.', 'Mrs.', 'Ms.', 'Dr.'], hint: 'How we address you' }} value={data.salutation} onChange={v => set('salutation', v)} />
        <F f={{ k: 'firstName', label: 'First Name', req: true, lock: true }} value={data.firstName ?? emp.firstName} onChange={() => {}} />
        <F f={{ k: 'middleName', label: 'Middle Name', hint: 'Optional' }} value={data.middleName} onChange={v => set('middleName', v)} />
        <F f={{ k: 'lastName', label: 'Last Name', req: true, lock: true }} value={data.lastName ?? emp.lastName} onChange={() => {}} />
        <F f={{ k: 'dob', label: 'Date of Birth', req: true, type: 'date' }} value={data.dob} onChange={v => set('dob', v)} err={err.dob} />
        <F f={{ k: 'gender', label: 'Gender', req: true, type: 'select', options: ['Female', 'Male', 'Other'] }} value={data.gender} onChange={v => set('gender', v)} err={err.gender} />
        <F f={{ k: 'maritalStatus', label: 'Marital Status', req: true, type: 'select', options: ['Single', 'Married', 'Divorced', 'Widowed'] }} value={data.maritalStatus} onChange={v => set('maritalStatus', v)} err={err.maritalStatus} />
        <F f={{ k: 'suffix', label: 'Suffix', hint: 'Optional' }} value={data.suffix} onChange={v => set('suffix', v)} />
        <F f={{ k: 'alias', label: 'Alias', hint: 'Optional — name you are known by' }} value={data.alias} onChange={v => set('alias', v)} />

        <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Additional Details</div>
        <F f={{ k: 'nationality', label: 'Nationality', req: true, type: 'select', options: ['Indian', 'Other'] }} value={data.nationality} onChange={v => set('nationality', v)} err={err.nationality} />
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
        <F f={{ k: 'aadhaar', label: 'Aadhaar Number', hint: '12 digits' }} value={data.aadhaar} onChange={v => set('aadhaar', v.replace(/\D/g, '').slice(0, 12))} err={err.aadhaar} />
        <F f={{ k: 'aadhaarName', label: 'Name as on Aadhaar', hint: 'As printed on card' }} value={data.aadhaarName} onChange={v => set('aadhaarName', v)} />
        <F f={{ k: 'pan', label: 'PAN Number', req: true, hint: '10 characters, e.g. ABCDE1234F' }} value={data.pan} onChange={v => set('pan', v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10))} err={err.pan} />
        <F f={{ k: 'panName', label: 'Name as on PAN', hint: 'As printed on PAN card' }} value={data.panName} onChange={v => set('panName', v)} />
        <F f={{ k: 'voterId', label: 'Voter ID', hint: 'Optional' }} value={data.voterId} onChange={v => set('voterId', v)} />

        <div className="info-b" style={{ gridColumn: '1/-1' }}>
          <Icon name="lock" size={14} />
          <div>Fields marked <b>Set by HR</b> come from your employment record and cannot be edited here. Raise a request if something looks wrong.</div>
        </div>
      </div>
    );

    // ── 2. Address — BUG_359: no "Preview as worker" ──
    case 'address': return <AddressFields data={data} set={set} emp={emp} errors={err} />;

    // ── 3. Bank — BUG_360: no UPI ID ──
    case 'bank': return (
      <div className="obw-fgrid">
        <div className="obw-f wide" style={{ background: 'var(--gbg)', border: '1px solid var(--gbd)', borderRadius: 10, padding: '10px 14px', fontSize: 12, color: '#1a3d2c' }}>
          Salary will be credited to this account. The account holder name should match your PAN.
        </div>
        <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Salary Account</div>
        <F f={{ k: 'accountHolderName', label: 'Account Holder Name', req: true }} value={data.accountHolderName} onChange={v => set('accountHolderName', v)} err={err.accountHolderName} />
        <F f={{ k: 'bankName', label: 'Bank Name', req: true }} value={data.bankName} onChange={v => set('bankName', v)} err={err.bankName} />
        <F f={{ k: 'accountType', label: 'Account Type', req: true, type: 'select', options: ['Savings', 'Current'] }} value={data.accountType} onChange={v => set('accountType', v)} err={err.accountType} />
        <F f={{ k: 'accountNumber', label: 'Account Number', req: true, hint: 'Enter account number' }} value={data.accountNumber} onChange={v => set('accountNumber', v.replace(/\s/g, ''))} err={err.accountNumber} />
        <F f={{ k: 'confirmAccountNumber', label: 'Confirm Account Number', req: true, hint: 'Re-enter account number' }} value={data.confirmAccountNumber} onChange={v => set('confirmAccountNumber', v.replace(/\s/g, ''))} err={err.confirmAccountNumber} />
        <F f={{ k: 'ifsc', label: 'IFSC Code', req: true, hint: '11 characters, e.g. HDFC0001234' }} value={data.ifsc} onChange={v => set('ifsc', v.toUpperCase().slice(0, 11))} err={err.ifsc} />
        <F f={{ k: 'branch', label: 'Branch', hint: 'Branch name' }} value={data.branch} onChange={v => set('branch', v)} />

        <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Proof</div>
        <BankProofPick data={data} set={set} employeeId={employeeId} />
      </div>
    );

    // ── 4. Emergency ──
    case 'emergency': return <RepeatableContacts data={data} set={set} errors={err} />;

    // ── 5. Family — dependents (reference design) ──
    case 'family': return <FamilyFields data={data} set={set} errors={err} />;

    // ── 6. Overseas (optional) ──
    case 'overseas': return (
      <div className="obw-fgrid">
        <YesNo label="Do you hold a valid passport?" value={data.holdsPassport} onChange={v => set('holdsPassport', v)} />
        {data.holdsPassport === 'Yes' && (
          <>
            <F f={{ k: 'passportNumber', label: 'Passport number' }} value={data.passportNumber} onChange={v => set('passportNumber', v.toUpperCase())} />
            <F f={{ k: 'passportValidUntil', label: 'Valid until', type: 'date' }} value={data.passportValidUntil} onChange={v => set('passportValidUntil', v)} />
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
    case 'experience': return <ExperienceFields data={data} set={set} employeeId={employeeId} errors={err} />;

    // ── 8. Documents — BUG_364: no Driving Licence slot ──
    case 'documents': return <DocumentsFields employeeId={employeeId} />;

    default:
      return <div className="muted">This section has no fields.</div>;
  }
}

// ─── PIN code auto-fill (India Post lookup via our own proxy) ─────────────
function usePinLookup() {
  const [busyPin, setBusyPin] = useState<string | null>(null);
  const lookup = useCallback(async (pin: string): Promise<{ city?: string; taluka?: string; district?: string; state?: string; country?: string } | null> => {
    const digits = String(pin || '').trim();
    if (!/^\d{6}$/.test(digits)) return null;
    setBusyPin(digits);
    try {
      const res = await fetch(apiUrl(`/api/utils/pincode?pin=${digits}`), { cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      if (j && j.ok) return j;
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
      <F f={{ k: 'mobile', label: 'Mobile Number', req: true, hint: 'Used for HR communication' }} value={data.mobile} onChange={v => set('mobile', v)} err={errors.mobile} />
      <F f={{ k: 'personalEmail', label: 'Personal Email ID', req: true, hint: 'Gmail / Yahoo etc.' }} value={data.personalEmail} onChange={v => set('personalEmail', v)} err={errors.personalEmail} />
      <F f={{ k: 'companyEmail', label: 'Company Email', lock: true, wide: true }} value={data.companyEmail || emp.email} onChange={() => {}} />
    </div>
  );
}

// ─── Bank proof upload (cancelled cheque / passbook) ──────────────────────
function BankProofPick({ data, set, employeeId }: { data: Record<string, any>; set: (k: string, v: any) => void; employeeId: string }) {
  const [busy, setBusy] = useState(false);
  const fileToDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  return (
    <FilePick
      label="Upload cancelled cheque or passbook first page"
      hint="PDF, PNG, JPG up to 5 MB"
      file={data.bankProofName ? { name: data.bankProofName } : null}
      onPick={async (f) => {
        if (f.size > 5 * 1024 * 1024) { toast('File too large — maximum 5MB', 'red'); return; }
        setBusy(true);
        try {
          const dataUrl = await fileToDataUrl(f);
          const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ name: f.name, fileUrl: dataUrl, category: 'financial', type: 'bank_proof' }),
          });
          if (!res.ok) { toast('Upload failed', 'red'); return; }
          set('bankProofName', f.name);
          toast('Bank proof uploaded');
        } catch { toast('Upload failed', 'red'); }
        finally { setBusy(false); }
      }}
      onClear={() => set('bankProofName', '')}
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
            <div className="obw-f"><label>Date of Birth</label>
              <input className="obw-inp" type="date" value={m.dob || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, dob: e.target.value } : x))} />
              <span className="obw-hint">Optional</span>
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
function ExperienceFields({ data, set, employeeId, errors = {} }: {
  data: Record<string, any>; set: (k: string, v: any) => void; employeeId: string; errors?: Record<string, string>;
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
                  onPick={async (f) => {
                    if (f.size > 5 * 1024 * 1024) { toast('File too large — maximum 5MB', 'red'); return; }
                    try {
                      const dataUrl = await fileToDataUrl(f);
                      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
                        method: 'POST',
                        headers: getAuthHeaders(),
                        body: JSON.stringify({ name: f.name, fileUrl: dataUrl, category: 'qualifications', type: 'experience' }),
                      });
                      if (!res.ok) { toast('Upload failed', 'red'); return; }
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

// ─── Documents upload slots — BUG_364: no Driving Licence slot ────────────
function DocumentsFields({ employeeId }: { employeeId: string }) {
  const [docs, setDocs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState<string | null>(null);

  const fetchDocs = useCallback(async () => {
    if (!employeeId) return;
    setLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      if (res.ok) {
        const json = await res.json();
        setDocs(json.documents || []);
      }
    } catch { /* leave empty */ }
    finally { setLoading(false); }
  }, [employeeId]);

  useEffect(() => { fetchDocs(); }, [fetchDocs]);

  const fileToDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  const SLOTS: { category: string; type: string; label: string; note: string }[] = [
    { category: 'identification', type: 'pan_card',  label: 'PAN card',            note: 'Clear photo of both sides' },
    { category: 'identification', type: 'aadhaar',   label: 'Aadhaar card',        note: 'Masked copy accepted' },
    { category: 'qualifications', type: 'education', label: 'Degree certificate',  note: 'Highest qualification' },
    { category: 'identification', type: 'id_proof',  label: 'Passport-size photo', note: 'Recent, white background' },
    { category: 'onboarding',     type: 'contract',  label: 'Signed offer letter', note: 'If you received one' },
    { category: 'lifecycle',      type: 'other',     label: 'Other document',      note: 'Anything HR requested' },
  ];

  const upload = async (file: File, slot: { category: string; type: string; label: string }) => {
    if (file.size > 5 * 1024 * 1024) { toast('File too large — maximum 5MB', 'red'); return; }
    // BUG_430 — instant client-side type feedback (server already whitelists
    // pdf/jpeg/png; accept="" alone lets unrelated files through).
    if (file.type && !/^image\/(png|jpe?g)$|^application\/pdf$/.test(file.type)) {
      toast('Only PDF, JPG or PNG files are accepted', 'red');
      return;
    }
    setUploading(`${slot.category}/${slot.type}`);
    try {
      const dataUrl = await fileToDataUrl(file);
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ name: file.name, fileUrl: dataUrl, category: slot.category, type: slot.type }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast(json.error || 'Failed to upload', 'red'); return; }
      toast(`${slot.label} uploaded`);
      await fetchDocs();
    } catch { toast('Upload failed', 'red'); }
    finally { setUploading(null); }
  };

  const remove = async (docId: string) => {
    try {
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents?docId=${encodeURIComponent(docId)}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (res.ok) { toast('Document removed'); await fetchDocs(); }
      else toast('Failed to delete', 'red');
    } catch { toast('Network error', 'red'); }
  };

  const docsFor = (slot: { category: string; type: string }) =>
    docs.filter(d => d.category === slot.category && d.type === slot.type);

  return (
    <div>
      <div className="info-b" style={{ marginBottom: 16 }}>
        <Icon name="upload" size={15} />
        <div>Upload clear copies — PDF, JPG or PNG up to 5MB each. HR verifies every document before your profile is approved.</div>
      </div>
      {loading ? (
        <div className="muted" style={{ padding: 24 }}>Loading documents…</div>
      ) : (
        <div className="obw-fgrid">
          {SLOTS.map(slot => {
            const mine = docsFor(slot);
            const key = `${slot.category}/${slot.type}`;
            return (
              <div className="obw-f wide" key={key}>
                <label>{slot.label}</label>
                {mine.length > 0 && mine.map((d: any) => (
                  <div className="obw-doc" style={{ marginBottom: 8 }} key={d.id}>
                    <span className="doc-ic"><Icon name="check" size={15} /></span>
                    <div className="doc-n"><b>{d.name}</b><span>Uploaded {fmtDate(d.createdAt)}</span></div>
                    <span className="doc-del" onClick={() => remove(d.id)}><Icon name="trash" size={14} /></span>
                  </div>
                ))}
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  style={{ display: 'none' }}
                  id={`doc-${key}`}
                  onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) upload(f, slot); (e.target as HTMLInputElement).value = ''; }}
                />
                <label className="obw-upload" htmlFor={`doc-${key}`} style={uploading === key ? { opacity: 0.6, pointerEvents: 'none' } : undefined}>
                  <span className="up-ic"><Icon name="upload" size={15} /></span>
                  <div><b>{uploading === key ? 'Uploading…' : 'Click to upload'}</b><span>{slot.note} · PDF / JPG / PNG · max 5MB</span></div>
                </label>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
