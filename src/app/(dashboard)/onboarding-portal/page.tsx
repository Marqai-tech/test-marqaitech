'use client';
/**
 * §5.1 / §5.2 / §5.4 — Employee Onboarding Portal (design-matched wizard)
 *
 * The wizard an invited / credential-issued joiner sees FIRST — matching the
 * approved design screenshots:
 *
 *   ┌────────────────────────────────────────────────────────────────┐
 *   │ ONBOARDING · JOINING 15 DEC 2026          ◔ 1 of 10 required   │
 *   │ Welcome, Ananya. Let's complete your profile.                  │
 *   ├──────────┬──────────────────────────────────────┬──────────────┤
 *   │ Personal │ SECTION 1 OF 12 — Personal           │ SET BY HR    │
 *   │ Address  │ (form fields…)                       │ MQ-0054 …    │
 *   │ Bank     │                                      │ KEEP HANDY   │
 *   │ …        │                                      │ PAN, Aadhaar │
 *   ├──────────┴──────────────────────────────────────┴──────────────┤
 *   │ Previous        Save for later        Save & Continue →        │
 *   └────────────────────────────────────────────────────────────────┘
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
 *
 * Sections follow the design: Personal, Address, Bank, Emergency, Health,
 * Family, Nominees, Statutory, Overseas (optional), Experience, Documents,
 * Review & Submit.  "Set by HR" shows the HR-owned record fields; the fields
 * themselves stay read-only for the joiner.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Modal, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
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

// Design order — exactly the 12 steps from the approved mock.
const WIZARD_SECTIONS: WizardSectionDef[] = [
  { key: 'personal',   name: 'Personal',        icon: 'user',      hint: 'Name, date of birth, gender, marital status and nationality.' },
  { key: 'address',    name: 'Address',         icon: 'building',  hint: 'Permanent and current address plus your contact numbers.' },
  { key: 'bank',       name: 'Bank',            icon: 'file',      hint: 'Salary account — the account name must match your PAN.' },
  { key: 'emergency',  name: 'Emergency',       icon: 'phone',     hint: 'Who we should reach in an emergency.' },
  { key: 'health',     name: 'Health',          icon: 'shield',    hint: 'Blood group, allergies and medical conditions.' },
  { key: 'family',     name: 'Family',          icon: 'users',     hint: 'Dependents and parents for records and benefits.' },
  { key: 'nominees',   name: 'Nominees',        icon: 'shield',    hint: 'Nominees for PF, ESI, gratuity and insurance.' },
  { key: 'statutory',  name: 'Statutory',       icon: 'idcard',    hint: 'PAN, Aadhaar, UAN and ESI identification.' },
  { key: 'overseas',   name: 'Overseas',        icon: 'globe',     hint: 'Passport, visa and work permit — fill only if applicable.', optional: true },
  { key: 'experience', name: 'Experience',      icon: 'briefcase', hint: 'Previous employers and employment history.' },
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
  // for (BUG_340), always end with Review & Submit.
  const steps = useMemo(() => {
    const enabled: string[] = Array.isArray(sections.enabledSections) && sections.enabledSections.length
      ? sections.enabledSections
      : WIZARD_SECTIONS.filter(s => !s.optional && s.key !== 'review').map(s => s.key);
    const visible = WIZARD_SECTIONS.filter(s => s.key !== 'review' && enabled.includes(s.key));
    return [...visible, WIZARD_SECTIONS[WIZARD_SECTIONS.length - 1]]; // review always last
  }, [sections.enabledSections]);

  const rowFor = useCallback((key: string) => rows.find(r => r.sectionKey === key), [rows]);

  // Progress: submitted required sections (Overseas is optional and excluded)
  const requiredSteps = steps.filter(s => s.key !== 'review' && !s.optional);
  const doneCount = requiredSteps.filter(s => rowFor(s.key)?.submittedAt).length;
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
        seed.fullName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim();
        if (!seed.companyEmail) seed.companyEmail = emp.email || '';
      }
      if (key === 'address' && !seed.companyEmail) seed.companyEmail = emp.email || '';
      return { ...prev, [key]: seed };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  const setData = (key: string, patch: Record<string, any>) =>
    setDataMap(prev => ({ ...prev, [key]: { ...(prev[key] || {}), ...patch } }));

  // Save the active section (draft keeps it editable; submit marks it done)
  const [savingState, setSavingState] = useState<'draft' | 'submit' | null>(null);
  const saveSection = async (action: 'draft' | 'submit', advance = false) => {
    if (!activeStep || activeStep.key === 'review') return;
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
        return;
      }
      toast(action === 'draft' ? 'Saved for later — continue anytime' : `${activeStep.name} saved`, 'blue');
      await onReload();
      if (advance) {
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
            {doneCount} of {requiredTotal} required sections done
            {pct > 0 ? ` · ${pct}% complete` : ''} — your details go straight to HR for verification.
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
              ? <>Complete by {fmtDate(deadline.toISOString())} · <span style={{ color: '#fbbf24' }}>{daysLeft} day{daysLeft !== 1 ? 's' : ''} left</span></>
              : <>Complete by {fmtDate(deadline.toISOString())}</>}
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
            const done = s.key === 'review' ? allRequiredDone : !!row?.submittedAt;
            const isOn = s.key === activeKey;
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
                {s.optional && <span className="st-opt">Optional</span>}
                {!s.optional && !done && <span className="st-dot" style={{ background: isOn ? '#16a34a' : undefined }} />}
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
                  const done = !!row?.submittedAt;
                  return (
                    <div key={s.key} className={`obw-rev ${done ? 'done' : 'miss'}`}>
                      <span className="rev-ic"><Icon name={s.icon} size={14} /></span>
                      <div style={{ minWidth: 0 }}>
                        <b>{s.name}</b>
                        <div className="muted xs">
                          {done ? `Submitted ${fmtDateTime(row?.submittedAt)}` : 'Pending — fill this section before submitting'}
                          {row?.status === 'needs_correction' ? ' · HR requested corrections' : ''}
                        </div>
                      </div>
                      <span className="rev-st">{done ? (row?.status === 'needs_correction' ? 'Fix needed' : 'Done') : 'Pending'}</span>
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
                <SectionFields
                  step={activeStep}
                  data={dataMap[activeStep.key] || {}}
                  set={(k, v) => setData(activeStep.key, { [k]: v })}
                  emp={emp}
                  employeeId={emp.id}
                />
              </div>
              <div className="obw-foot">
                <button
                  className="obw-btn"
                  onClick={() => setActiveKey(steps[Math.max(0, activeIdx - 1)].key)}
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
              Bank and identity details are encrypted — only you and authorised HR can see them.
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
          type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : f.type === 'pin' ? 'text' : 'text'}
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

function YesNo({ label, req, value, onChange }: { label: string; req?: boolean; value: any; onChange: (v: string) => void }) {
  return (
    <div className="obw-f">
      <label>{label}{req && <span className="req">*</span>}</label>
      <div className="obw-seg">
        {['Yes', 'No'].map(o => (
          <button key={o} type="button" className={value === o ? 'on' : ''} onClick={() => onChange(o)}>{o}</button>
        ))}
      </div>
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

function SectionFields({
  step, data, set, emp, employeeId,
}: {
  step: WizardSectionDef;
  data: Record<string, any>;
  set: (k: string, v: any) => void;
  emp: PortalEmployee;
  employeeId: string;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validateBank = (): boolean => {
    const e: Record<string, string> = {};
    if (data.accountNumber && data.confirmAccountNumber && data.accountNumber !== data.confirmAccountNumber) {
      e.confirmAccountNumber = 'Account numbers do not match';
    }
    if (data.ifsc && !/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(String(data.ifsc))) e.ifsc = 'IFSC must look like HDFC0001234';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  switch (step.key) {
    // ── 1. Personal ──
    case 'personal': return (
      <div className="obw-fgrid">
        <F f={{ k: 'fullName', label: 'Full name (as per official records)', req: true, lock: true }} value={data.fullName} onChange={() => {}} />
        <F f={{ k: 'dob', label: 'Date of birth', req: true, type: 'date' }} value={data.dob} onChange={v => set('dob', v)} />
        <F f={{ k: 'gender', label: 'Gender', req: true, type: 'select', options: ['Female', 'Male', 'Other'] }} value={data.gender} onChange={v => set('gender', v)} />
        <F f={{ k: 'maritalStatus', label: 'Marital status', type: 'select', options: ['Single', 'Married', 'Divorced', 'Widowed'] }} value={data.maritalStatus} onChange={v => set('maritalStatus', v)} />
        <F f={{ k: 'nationality', label: 'Nationality', req: true, type: 'select', options: ['Indian', 'Other'] }} value={data.nationality} onChange={v => set('nationality', v)} />
        <F f={{ k: 'bloodGroupQuick', label: 'Blood group', type: 'select', options: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'], hint: 'Optional here — also asked in Health' }} value={data.bloodGroupQuick} onChange={v => set('bloodGroupQuick', v)} />
        <div className="info-b" style={{ gridColumn: '1/-1' }}>
          <Icon name="lock" size={14} />
          <div>Fields marked <b>Set by HR</b> come from your employment record and cannot be edited here. Raise a request if something looks wrong.</div>
        </div>
      </div>
    );

    // ── 2. Address ──
    case 'address': return <AddressFields data={data} set={set} emp={emp} />;

    // ── 3. Bank ──
    case 'bank': return (
      <div className="obw-fgrid">
        <div className="obw-f wide" style={{ background: 'var(--gbg)', border: '1px solid var(--gbd)', borderRadius: 10, padding: '10px 14px', fontSize: 12, color: '#1a3d2c' }}>
          Your salary is credited to this account. The account name must match the name on your PAN card.
        </div>
        <F f={{ k: 'accountHolderName', label: 'Account holder name', req: true }} value={data.accountHolderName} onChange={v => set('accountHolderName', v)} />
        <F f={{ k: 'bankName', label: 'Bank name', req: true }} value={data.bankName} onChange={v => set('bankName', v)} />
        <F f={{ k: 'accountType', label: 'Account type', req: true, type: 'select', options: ['Savings', 'Current'] }} value={data.accountType} onChange={v => set('accountType', v)} />
        <F f={{ k: 'accountNumber', label: 'Account number', req: true }} value={data.accountNumber} onChange={v => set('accountNumber', v.replace(/\s/g, ''))} />
        <F f={{ k: 'confirmAccountNumber', label: 'Confirm account number', req: true }} value={data.confirmAccountNumber} onChange={v => set('confirmAccountNumber', v.replace(/\s/g, ''))} err={errors.confirmAccountNumber} />
        <F f={{ k: 'ifsc', label: 'IFSC code', req: true, hint: '11 characters, e.g. HDFC0001234' }} value={data.ifsc} onChange={v => set('ifsc', v.toUpperCase())} err={errors.ifsc} />
        <F f={{ k: 'branch', label: 'Branch' }} value={data.branch} onChange={v => set('branch', v)} />
        <F f={{ k: 'upiId', label: 'UPI ID', hint: 'Optional' }} value={data.upiId} onChange={v => set('upiId', v)} />
        <BankProofPick data={data} set={set} employeeId={employeeId} />
      </div>
    );

    // ── 4. Emergency ──
    case 'emergency': return <RepeatableContacts data={data} set={set} />;

    // ── 5. Health ──
    case 'health': return (
      <div className="obw-fgrid">
        <F f={{ k: 'bloodGroup', label: 'Blood group', type: 'select', options: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown'] }} value={data.bloodGroup} onChange={v => set('bloodGroup', v)} />
        <F f={{ k: 'heightCm', label: 'Height (cm)', type: 'number' }} value={data.heightCm} onChange={v => set('heightCm', v)} />
        <F f={{ k: 'weightKg', label: 'Weight (kg)', type: 'number' }} value={data.weightKg} onChange={v => set('weightKg', v)} />
        <YesNo label="Physically challenged" value={data.physicallyChallenged} onChange={v => set('physicallyChallenged', v)} />
        <F f={{ k: 'allergies', label: 'Known allergies', hint: 'e.g. dust, peanuts — leave blank if none', wide: true }} value={data.allergies} onChange={v => set('allergies', v)} />
        <F f={{ k: 'medicalConditions', label: 'Medical conditions', type: 'textarea', hint: 'Optional — helps us support you better', wide: true }} value={data.medicalConditions} onChange={v => set('medicalConditions', v)} />
      </div>
    );

    // ── 6. Family ──
    case 'family': return <FamilyFields data={data} set={set} />;

    // ── 7. Nominees ──
    case 'nominees': return <NomineeFields data={data} set={set} />;

    // ── 8. Statutory ──
    case 'statutory': return (
      <div className="obw-fgrid">
        <F f={{ k: 'pan', label: 'PAN', req: true, hint: '10 characters, e.g. ABCDE1234F' }} value={data.pan} onChange={v => set('pan', v.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
        <F f={{ k: 'aadhaar', label: 'Aadhaar number', req: true, hint: '12 digits' }} value={data.aadhaar} onChange={v => set('aadhaar', v.replace(/\D/g, '').slice(0, 12))} />
        <F f={{ k: 'uan', label: 'UAN (PF account)', hint: 'Universal Account Number — optional if new to PF' }} value={data.uan} onChange={v => set('uan', v.replace(/\D/g, ''))} />
        <F f={{ k: 'esiNumber', label: 'ESI number', hint: 'Optional — leave blank if not previously covered' }} value={data.esiNumber} onChange={v => set('esiNumber', v)} />
        <F f={{ k: 'pfMemberStatus', label: 'Existing PF member?', type: 'select', options: ['Yes — transfer existing PF', 'No — first employment'] }} value={data.pfMemberStatus} onChange={v => set('pfMemberStatus', v)} />
        <F f={{ k: 'taxRegime', label: 'Preferred tax regime', type: 'select', options: ['New regime (default)', 'Old regime'] }} value={data.taxRegime} onChange={v => set('taxRegime', v)} />
      </div>
    );

    // ── 9. Overseas (optional) ──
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

    // ── 10. Experience ──
    case 'experience': return <ExperienceFields data={data} set={set} employeeId={employeeId} />;

    // ── 11. Documents ──
    case 'documents': return <DocumentsFields employeeId={employeeId} />;

    default:
      return <div className="muted">This section has no fields.</div>;
  }
}

// ─── Address (permanent + current + contact) ──────────────────────────────
function AddressFields({ data, set, emp }: { data: Record<string, any>; set: (k: string, v: any) => void; emp: PortalEmployee }) {
  const same = data.sameAsPermanent === true;
  const PERM: LabeledField[] = [
    { k: 'permAddress1', label: 'Address line 1', req: true, wide: true, placeholder: 'House / flat no., street' },
    { k: 'permAddress2', label: 'Address line 2', wide: true, placeholder: 'Area, landmark' },
    { k: 'permAddress3', label: 'Address line 3', wide: true },
    { k: 'permPincode', label: 'PIN code', req: true, type: 'pin' },
    { k: 'permCity', label: 'City / town', req: true },
    { k: 'permTaluka', label: 'Taluka / Mandal' },
    { k: 'permDistrict', label: 'District' },
    { k: 'permState', label: 'State', req: true },
    { k: 'permCountry', label: 'Country', req: true },
  ];
  const CURR: LabeledField[] = [
    { k: 'currAddress1', label: 'Address line 1', req: true, wide: true, placeholder: 'House / flat no., street' },
    { k: 'currAddress2', label: 'Address line 2', wide: true },
    { k: 'currPincode', label: 'PIN code', req: true, type: 'pin' },
    { k: 'currCity', label: 'City / town', req: true },
    { k: 'currState', label: 'State', req: true },
    { k: 'currCountry', label: 'Country', req: true },
  ];
  return (
    <div className="obw-fgrid">
      <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Permanent address</div>
      {PERM.map(f => <F key={f.k} f={f} value={data[f.k]} onChange={v => set(f.k, v)} />)}

      <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Current address</div>
      <div style={{ gridColumn: '1/-1' }}>
        <label className="obw-check">
          <input
            type="checkbox"
            checked={same}
            onChange={(e) => {
              const on = e.target.checked;
              set('sameAsPermanent', on);
              if (on) {
                set('currAddress1', data.permAddress1 || '');
                set('currAddress2', data.permAddress2 || '');
                set('currPincode', data.permPincode || '');
                set('currCity', data.permCity || '');
                set('currState', data.permState || '');
                set('currCountry', data.permCountry || '');
              }
            }}
          />
          My current address is the same as my permanent address
        </label>
      </div>
      {!same && CURR.map(f => <F key={f.k} f={f} value={data[f.k]} onChange={v => set(f.k, v)} />)}

      <div className="obw-subhead" style={{ gridColumn: '1/-1' }}>Contact</div>
      <F f={{ k: 'mobile', label: 'Mobile number', req: true, hint: 'Used for HR communication' }} value={data.mobile} onChange={v => set('mobile', v)} />
      <F f={{ k: 'personalEmail', label: 'Personal email', req: true, hint: 'Gmail / Yahoo etc.' }} value={data.personalEmail} onChange={v => set('personalEmail', v)} />
      <F f={{ k: 'companyEmail', label: 'Company email', lock: true, wide: true }} value={data.companyEmail || emp.email} onChange={() => {}} />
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
      label="Cancelled cheque or passbook first page"
      hint="PDF / JPG / PNG · max 5MB"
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

// ─── Emergency contacts (repeatable) ──────────────────────────────────────
function RepeatableContacts({ data, set }: { data: Record<string, any>; set: (k: string, v: any) => void }) {
  const contacts: any[] = Array.isArray(data.contacts) && data.contacts.length ? data.contacts : [{ name: '', relationship: '', phone: '', altPhone: '' }];
  const upd = (rows: any[]) => set('contacts', rows);
  return (
    <div>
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
            <div className="obw-f"><label>Contact name<span className="req">*</span></label><input className="obw-inp" value={c.name || ''} onChange={e => upd(contacts.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} /></div>
            <div className="obw-f"><label>Relationship<span className="req">*</span></label>
              <div className="obw-sel">
                <select className="obw-inp" value={c.relationship || ''} onChange={e => upd(contacts.map((x, j) => j === i ? { ...x, relationship: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {['Father', 'Mother', 'Spouse', 'Sibling', 'Friend', 'Other'].map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
            </div>
            <div className="obw-f"><label>Phone number<span className="req">*</span></label><input className="obw-inp" placeholder="+91" value={c.phone || ''} onChange={e => upd(contacts.map((x, j) => j === i ? { ...x, phone: e.target.value.replace(/[^\d+\s-]/g, '') } : x))} /></div>
            <div className="obw-f"><label>Alternate phone</label><input className="obw-inp" placeholder="+91" value={c.altPhone || ''} onChange={e => upd(contacts.map((x, j) => j === i ? { ...x, altPhone: e.target.value.replace(/[^\d+\s-]/g, '') } : x))} /></div>
          </div>
        </div>
      ))}
      <button type="button" className="obw-add" onClick={() => upd([...contacts, { name: '', relationship: '', phone: '', altPhone: '' }])}>
        <Icon name="plus" size={13} /> Add another contact
      </button>
    </div>
  );
}

// ─── Family members (repeatable) ──────────────────────────────────────────
function FamilyFields({ data, set }: { data: Record<string, any>; set: (k: string, v: any) => void }) {
  const members: any[] = Array.isArray(data.members) && data.members.length ? data.members : [{ name: '', relationship: '', dob: '', occupation: '', dependent: 'No' }];
  const upd = (rows: any[]) => set('members', rows);
  return (
    <div>
      {members.map((m, i) => (
        <div className="obw-rep" key={i}>
          <div className="rep-head">
            <b>Family member {i + 1}</b>
            {members.length > 1 && (
              <span className="rep-del" onClick={() => upd(members.filter((_, j) => j !== i))}>
                <Icon name="trash" size={12} /> Remove
              </span>
            )}
          </div>
          <div className="obw-fgrid">
            <div className="obw-f"><label>Name</label><input className="obw-inp" value={m.name || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} /></div>
            <div className="obw-f"><label>Relationship</label>
              <div className="obw-sel">
                <select className="obw-inp" value={m.relationship || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, relationship: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {['Father', 'Mother', 'Spouse', 'Son', 'Daughter', 'Brother', 'Sister', 'Other'].map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
            </div>
            <div className="obw-f"><label>Date of birth</label><input className="obw-inp" type="date" value={m.dob || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, dob: e.target.value } : x))} /></div>
            <div className="obw-f"><label>Occupation</label><input className="obw-inp" value={m.occupation || ''} onChange={e => upd(members.map((x, j) => j === i ? { ...x, occupation: e.target.value } : x))} /></div>
            <div className="obw-f"><label>Financially dependent on you?</label>
              <div className="obw-seg">
                {['Yes', 'No'].map(o => (
                  <button key={o} type="button" className={(m.dependent || 'No') === o ? 'on' : ''} onClick={() => upd(members.map((x, j) => j === i ? { ...x, dependent: o } : x))}>{o}</button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ))}
      <button type="button" className="obw-add" onClick={() => upd([...members, { name: '', relationship: '', dob: '', occupation: '', dependent: 'No' }])}>
        <Icon name="plus" size={13} /> Add family member
      </button>
    </div>
  );
}

// ─── Nominees (repeatable) ────────────────────────────────────────────────
function NomineeFields({ data, set }: { data: Record<string, any>; set: (k: string, v: any) => void }) {
  const nominees: any[] = Array.isArray(data.nominees) && data.nominees.length ? data.nominees : [{ name: '', relationship: '', sharePct: '100', allocatedFor: 'PF' }];
  const upd = (rows: any[]) => set('nominees', rows);
  const totalShare = nominees.reduce((s, n) => s + (parseFloat(n.sharePct) || 0), 0);
  return (
    <div>
      {nominees.map((n, i) => (
        <div className="obw-rep" key={i}>
          <div className="rep-head">
            <b>Nominee {i + 1}</b>
            {nominees.length > 1 && (
              <span className="rep-del" onClick={() => upd(nominees.filter((_, j) => j !== i))}>
                <Icon name="trash" size={12} /> Remove
              </span>
            )}
          </div>
          <div className="obw-fgrid">
            <div className="obw-f"><label>Nominee name<span className="req">*</span></label><input className="obw-inp" value={n.name || ''} onChange={e => upd(nominees.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} /></div>
            <div className="obw-f"><label>Relationship<span className="req">*</span></label>
              <div className="obw-sel">
                <select className="obw-inp" value={n.relationship || ''} onChange={e => upd(nominees.map((x, j) => j === i ? { ...x, relationship: e.target.value } : x))}>
                  <option value="" disabled>Select…</option>
                  {['Father', 'Mother', 'Spouse', 'Son', 'Daughter', 'Sibling', 'Other'].map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
            </div>
            <div className="obw-f"><label>Share (%)<span className="req">*</span></label><input className="obw-inp" type="number" min="1" max="100" value={n.sharePct || ''} onChange={e => upd(nominees.map((x, j) => j === i ? { ...x, sharePct: e.target.value.replace(/\D/g, '') } : x))} /></div>
            <div className="obw-f"><label>Allocated for</label>
              <div className="obw-sel">
                <select className="obw-inp" value={n.allocatedFor || ''} onChange={e => upd(nominees.map((x, j) => j === i ? { ...x, allocatedFor: e.target.value } : x))}>
                  {['PF', 'ESI', 'Gratuity', 'Insurance', 'All benefits'].map(o => <option key={o}>{o}</option>)}
                </select>
              </div>
            </div>
          </div>
        </div>
      ))}
      {totalShare !== 100 && (
        <div className="warn" style={{ marginBottom: 12 }}>
          <Icon name="alert" size={14} />
          <div>Nominee shares add up to <b>{totalShare}%</b> — they should total 100% across all nominees.</div>
        </div>
      )}
      <button type="button" className="obw-add" onClick={() => upd([...nominees, { name: '', relationship: '', sharePct: '', allocatedFor: 'PF' }])}>
        <Icon name="plus" size={13} /> Add nominee
      </button>
    </div>
  );
}

// ─── Experience (repeatable employers) ────────────────────────────────────
function ExperienceFields({ data, set, employeeId }: { data: Record<string, any>; set: (k: string, v: any) => void; employeeId: string }) {
  const employed = data.previouslyEmployed !== 'No';
  const employers: any[] = Array.isArray(data.employers) && data.employers.length ? data.employers : [{ company: '', designation: '', fromDate: '', toDate: '', lastCTC: '', reason: '', relieving: '' }];
  const upd = (rows: any[]) => set('employers', rows);
  const fileToDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  return (
    <div>
      <YesNo label="Have you been employed before?" value={employed ? 'Yes' : 'No'} onChange={v => set('previouslyEmployed', v)} />
      {employed && (
        <div style={{ marginTop: 16 }}>
          {employers.map((empRow, i) => (
            <div className="obw-rep" key={i}>
              <div className="rep-head">
                <b>Previous employer {i + 1}</b>
                {employers.length > 1 && (
                  <span className="rep-del" onClick={() => upd(employers.filter((_, j) => j !== i))}>
                    <Icon name="trash" size={12} /> Remove
                  </span>
                )}
              </div>
              <div className="obw-fgrid">
                <div className="obw-f"><label>Company<span className="req">*</span></label><input className="obw-inp" value={empRow.company || ''} onChange={e => upd(employers.map((x, j) => j === i ? { ...x, company: e.target.value } : x))} /></div>
                <div className="obw-f"><label>Designation</label><input className="obw-inp" value={empRow.designation || ''} onChange={e => upd(employers.map((x, j) => j === i ? { ...x, designation: e.target.value } : x))} /></div>
                <div className="obw-f"><label>From</label><input className="obw-inp" type="date" value={empRow.fromDate || ''} onChange={e => upd(employers.map((x, j) => j === i ? { ...x, fromDate: e.target.value } : x))} /></div>
                <div className="obw-f"><label>To</label><input className="obw-inp" type="date" value={empRow.toDate || ''} onChange={e => upd(employers.map((x, j) => j === i ? { ...x, toDate: e.target.value } : x))} /></div>
                <div className="obw-f"><label>Last drawn CTC (₹ / year)</label><input className="obw-inp" type="number" value={empRow.lastCTC || ''} onChange={e => upd(employers.map((x, j) => j === i ? { ...x, lastCTC: e.target.value.replace(/[^\d.]/g, '') } : x))} /></div>
                <div className="obw-f"><label>Reason for leaving</label><input className="obw-inp" value={empRow.reason || ''} onChange={e => upd(employers.map((x, j) => j === i ? { ...x, reason: e.target.value } : x))} /></div>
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
                      upd(employers.map((x, j) => j === i ? { ...x, relieving: f.name } : x));
                      toast('Relieving letter uploaded');
                    } catch { toast('Upload failed', 'red'); }
                  }}
                  onClear={() => upd(employers.map((x, j) => j === i ? { ...x, relieving: '' } : x))}
                />
              </div>
            </div>
          ))}
          <button type="button" className="obw-add" onClick={() => upd([...employers, { company: '', designation: '', fromDate: '', toDate: '', lastCTC: '', reason: '', relieving: '' }])}>
            <Icon name="plus" size={13} /> Add previous employer
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Documents upload slots ───────────────────────────────────────────────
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
