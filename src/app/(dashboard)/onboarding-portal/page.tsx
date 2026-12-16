'use client';
/**
 * §5.1 / §5.2 / §5.4 — Employee Onboarding Portal
 *
 * Public-facing portal that an invited employee opens via the secure
 * invitation link shared by HR.  The flow is:
 *
 *   1. Employee opens /onboarding-portal?token=XXX
 *   2. Page calls GET /api/employees/invitations/[token] (public — no auth)
 *      to validate the token.
 *   3. If invalid / expired / already accepted → show "Contact HR" error.
 *   4. If valid → show a welcome screen with the employee's name,
 *      department, designation, and an "Accept Invitation & Start
 *      Onboarding" button.
 *   5. On accept → POST /api/employees/invitations/[token] { accept: true }
 *      transitions the employee to `profile_in_progress`.
 *   6. The 13-section profile form is shown:
 *        - Left: vertical stepper listing all 13 sections with status
 *                badges (Not Started / In Progress / Submitted / Under
 *                Review / Verified / Needs Correction / Resubmitted).
 *        - Right: the form panel for the selected section.
 *        - Top: progress bar showing "X of 13 sections submitted".
 *        - Each section has "Save as Draft" + "Submit for Verification".
 *        - Sections with status = needs_correction show HR remarks in red
 *          and let the employee edit + resubmit.
 *   7. Once all 13 sections are submitted → "Submit Complete Profile for
 *      HR Verification" button calls POST /api/employees/onboarding-portal/submit.
 *   8. After submission → "Profile Submitted for Verification" screen with
 *      the current lifecycle status.
 *
 * Auth note: token validation is public, but section saves require an
 * authenticated session (the dashboard layout's auth gate enforces this
 * before the page renders).  So the flow in practice is:
 *
 *   click invite link → not logged in → redirected to /login → after login,
 *   back to /onboarding-portal?token=XXX → validate → accept → fill form.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Modal, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../employees/emp-styles.css';

// ─── Section / status metadata ────────────────────────────────────────────
//
// These mirror what `src/lib/employee-lifecycle.ts` exports server-side.  We
// duplicate them here so the client doesn't need to import server code.
const SECTION_DEFS: { key: string; name: string; icon: string; hint: string }[] = [
  { key: 'overview',        name: 'Overview',                icon: 'user',     hint: 'Your name and basic identity' },
  { key: 'personal',        name: 'Personal Details',        icon: 'idcard',   hint: 'Date of birth, gender, marital status' },
  { key: 'address',         name: 'Address',                 icon: 'building', hint: 'Current and permanent address' },
  { key: 'employment',      name: 'Employment',              icon: 'briefcase',hint: 'Work mode, shift, cost centre' },
  { key: 'bank',            name: 'Bank Details',            icon: 'file',     hint: 'Salary account and UPI' },
  { key: 'emergency',       name: 'Emergency Contact',       icon: 'phone',    hint: 'Who to reach in an emergency' },
  { key: 'health',          name: 'Health',                  icon: 'shield',   hint: 'Optional medical information' },
  { key: 'statutory',       name: 'Statutory',               icon: 'idcard',   hint: 'PAN, Aadhaar, UAN, tax regime' },
  { key: 'overseas',        name: 'Overseas',                icon: 'file',     hint: 'Passport, visa, driving licence' },
  { key: 'experience',      name: 'Experience',              icon: 'briefcase',hint: 'Previous employment history' },
  { key: 'documents',       name: 'Documents',               icon: 'upload',   hint: 'Upload ID, certificates, contracts' },
  { key: 'policies',        name: 'Policies',                icon: 'shield',   hint: 'Acknowledge applicable policies' },
  { key: 'company_mapping', name: 'Company Mapping',         icon: 'building', hint: 'Set by HR — read-only' },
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

interface InvitationEmployee {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  personalEmail: string | null;
  department: string | null;
  designation: string | null;
  lifecycleStatus: string;
}

interface InvitationResponse {
  valid: boolean;
  invitationId?: string;
  employee?: InvitationEmployee;
  error?: string;
}

interface SectionsResponse {
  employee: {
    id: string;
    employeeId: string;
    firstName: string;
    lastName: string;
    email: string;
    personalEmail: string | null;
    lifecycleStatus: string;
  };
  sections: SectionRow[];
  summary: {
    total: number;
    notStarted: number;
    inProgress: number;
    submitted: number;
    underReview: number;
    verified: number;
    needsCorrection: number;
    resubmitted: number;
    completionPercentage: number;
  };
}

interface SubmitStatusResponse {
  employee: {
    id: string;
    employeeId: string;
    firstName: string;
    lastName: string;
    email: string;
    personalEmail: string | null;
    lifecycleStatus: string;
    activatedAt: string | null;
    onboardingCompletedAt: string | null;
    department: { name: string } | null;
    designation: { name: string } | null;
    reportingManager: { firstName: string; lastName: string; email: string } | null;
  };
  active: boolean;
  canAccessEss: boolean;
  lifecycleStatus: string;
  sections: { sectionKey: string; status: string; remarks: string | null }[];
}

// ─── Helper: format date ──────────────────────────────────────────────────
function fmtDate(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
function fmtDateTime(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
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
  // Declared before validateToken because validateToken calls it on return
  // visits (employee previously accepted and is coming back to the portal).
  const loadFormState = useCallback(async () => {
    try {
      const [secRes, subRes] = await Promise.all([
        fetch(apiUrl('/api/employees/onboarding-portal/sections'), { headers: getAuthHeaders(), cache: 'no-store' }),
        fetch(apiUrl('/api/employees/onboarding-portal/submit'),    { headers: getAuthHeaders(), cache: 'no-store' }),
      ]);
      if (secRes.status === 401) {
        // Not authenticated — show a "please log in" prompt.
        setInviteError('Please log in to continue with your onboarding. Click the button below to go to the login page, then return to this link.');
        setView('invalid');
        return;
      }
      const secData: SectionsResponse = secRes.ok ? await secRes.json() : null as any;
      const subData: SubmitStatusResponse | null = subRes.ok ? await subRes.json() : null;
      setSections(secData);
      setSubmitStatus(subData);

      const ls = subData?.lifecycleStatus || secData?.employee.lifecycleStatus || 'profile_in_progress';
      if (ls === 'submitted_for_verification' || ls === 'verification_in_progress' || ls === 'pending_approval' || ls === 'needs_correction' || ls === 'resubmitted') {
        // If the profile has been fully submitted, show the submitted screen
        // (but still allow viewing the form for corrections if needed).
        if (ls === 'submitted_for_verification' || ls === 'verification_in_progress' || ls === 'pending_approval') {
          setView('submitted');
        } else {
          // needs_correction / resubmitted → show the form so they can edit
          setView('form');
        }
      } else if (ls === 'active') {
        // Already active — render the form view but with a banner; the user
        // can navigate to their dashboard.
        setView('form');
      } else {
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
      setInviteError('No invitation token was found in the link. Please open the link from your invitation email.');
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
      // If the employee is already past invitation_sent (e.g. they previously
      // accepted and are returning), skip the welcome screen and go straight
      // to the form / submitted view based on lifecycle status.
      const ls = data.employee?.lifecycleStatus || 'invitation_sent';
      if (ls === 'invitation_sent' || ls === 'pending_joining') {
        setView('welcome');
      } else {
        // profile_in_progress / submitted_for_verification / active / etc. —
        // load the form state and route to the appropriate view.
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
      <OnboardingForm
        sections={sections}
        submitStatus={submitStatus}
        onReload={loadFormState}
        onSubmitted={(s) => { setSubmitStatus(s); setView('submitted'); }}
        onGoToDashboard={() => router.push('/dashboards/employee')}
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
                <li>Fill in the 13 profile sections — you can save drafts.</li>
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

  const sectionsNeedingCorrection = status.sections.filter(s => s.status === 'needs_correction');

  return (
    <div className="content-in" style={{ paddingTop: 40, paddingBottom: 60, maxWidth: 880, margin: '0 auto' }}>
      <div className="card" style={{ overflow: 'hidden' }}>
        <div className="mail-hero" style={{ padding: '28px 32px 24px' }}>
          <span className="ess-kicker">
            {isActive ? 'Onboarding complete' : isPendingApproval ? 'Pending activation' : needsCorrection ? 'Action needed' : 'Profile submitted'}
          </span>
          <h2 style={{ margin: '8px 0 6px', fontSize: 22 }}>
            {isActive
              ? 'You are activated!'
              : isPendingApproval
              ? 'Almost there — waiting on activation approval'
              : needsCorrection
              ? 'Some sections need your attention'
              : 'Profile submitted for verification'}
          </h2>
          <p style={{ margin: 0, maxWidth: 560 }}>
            {isActive
              ? 'Your employee account is now active. You can access your self-service dashboard.'
              : isPendingApproval
              ? 'HR has verified your profile and routed it through the activation approval chain (manager → HR Head). You\'ll be notified once activated.'
              : needsCorrection
              ? 'HR returned one or more sections for correction. Please review the remarks and resubmit.'
              : 'HR is now verifying each of your 13 profile sections. You\'ll be notified if anything needs correction.'}
          </p>
        </div>

        <div className="card-b" style={{ padding: '22px 28px' }}>
          {/* Status + lifecycle row */}
          <div className="row jb wrap" style={{ gap: 16, padding: '14px 16px', background: '#f8faf9', border: '1px solid var(--bd2)', borderRadius: 10, marginBottom: 18 }}>
            <div>
              <div className="muted xs" style={{ textTransform: 'uppercase', letterSpacing: '.06em', fontWeight: 600 }}>Lifecycle status</div>
              <div className="row g8" style={{ marginTop: 4 }}>
                <Badge tone={isActive ? 'green' : isPendingApproval ? 'purple' : needsCorrection ? 'red' : 'blue'}>
                  {LIFECYCLE_LABELS[ls] || ls}
                </Badge>
              </div>
            </div>
            <div>
              <div className="muted xs" style={{ textTransform: 'uppercase', letterSpacing: '.06em', fontWeight: 600 }}>Employee</div>
              <div className="strong sm" style={{ marginTop: 4 }}>
                {status.employee.firstName} {status.employee.lastName} · <span className="mono">{status.employee.employeeId}</span>
              </div>
            </div>
          </div>

          {/* Sections table */}
          <div className="strong sm" style={{ marginBottom: 8 }}>Section verification status</div>
          <div className="tbl-wrap" style={{ maxHeight: 360, overflowY: 'auto', border: '1px solid var(--bd2)', borderRadius: 10 }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>Section</th>
                  <th style={{ width: 140 }}>Status</th>
                  <th>HR remarks</th>
                </tr>
              </thead>
              <tbody>
                {SECTION_DEFS.map(def => {
                  const s = status.sections.find(x => x.sectionKey === def.key);
                  const sStatus = s?.status || 'not_started';
                  return (
                    <tr key={def.key}>
                      <td>
                        <div className="strong sm">{def.name}</div>
                        <div className="muted xs">{def.hint}</div>
                      </td>
                      <td>
                        <Badge tone={SECTION_STATUS_TONES[sStatus] || 'gray'}>
                          {SECTION_STATUS_LABELS[sStatus] || sStatus}
                        </Badge>
                      </td>
                      <td className="xs">
                        {s?.remarks ? <span className="txt-red">{s.remarks}</span> : <span className="muted">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Needs-correction callout */}
          {needsCorrection && sectionsNeedingCorrection.length > 0 && (
            <div className="warn" style={{ marginTop: 16 }}>
              <Icon name="alert" size={16} />
              <div>
                <b>{sectionsNeedingCorrection.length} section{sectionsNeedingCorrection.length > 1 ? 's' : ''}</b> need correction:{' '}
                {sectionsNeedingCorrection.map(s => SECTION_DEFS.find(d => d.key === s.sectionKey)?.name || s.sectionKey).join(', ')}.
                <div style={{ marginTop: 4 }}>Open the form below, review the HR remarks (shown in red on each section), and resubmit.</div>
              </div>
            </div>
          )}

          {/* CTAs */}
          <div className="ffoot" style={{ marginTop: 22, paddingTop: 18, borderTop: '1px solid var(--bd2)' }}>
            <span className="muted xs">
              {isActive
                ? 'Activated ' + fmtDate(status.employee.activatedAt)
                : 'Submitted ' + fmtDateTime(status.employee.onboardingCompletedAt)}
            </span>
            <div className="row g8">
              {!isActive && (
                <Btn icon="refresh" onClick={() => window.location.reload()}>Refresh status</Btn>
              )}
              <Btn icon="edit" onClick={onEdit}>
                {needsCorrection ? 'Open form to correct' : 'View / edit form'}
              </Btn>
              {isActive && (
                <Btn variant="primary" icon="dashboard" onClick={onGoToDashboard}>Go to dashboard</Btn>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Main onboarding form (13 sections) ───────────────────────────────────
function OnboardingForm({
  sections,
  submitStatus,
  onReload,
  onSubmitted,
  onGoToDashboard,
}: {
  sections: SectionsResponse;
  submitStatus: SubmitStatusResponse | null;
  onReload: () => Promise<void>;
  onSubmitted: (s: SubmitStatusResponse) => void;
  onGoToDashboard: () => void;
}) {
  const [activeKey, setActiveKey] = useState<string>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [submittingProfile, setSubmittingProfile] = useState(false);
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);

  const sectionRows = sections.sections;
  const activeSection = sectionRows.find(s => s.sectionKey === activeKey) || sectionRows[0];
  const activeDef = SECTION_DEFS.find(d => d.key === activeKey) || SECTION_DEFS[0];

  // Summary: count sections that have been submitted at least once.
  // Matches the server's check: `submittedAt !== null` (which covers
  // submitted / under_review / verified / needs_correction / resubmitted).
  const submittedCount = useMemo(
    () => sectionRows.filter(s => s.submittedAt !== null).length,
    [sectionRows]
  );
  const totalSections = SECTION_DEFS.length;
  const allSubmitted = submittedCount === totalSections;
  const completionPct = Math.round((submittedCount / totalSections) * 100);

  const lifecycle = submitStatus?.lifecycleStatus || sections.employee.lifecycleStatus;
  const isAlreadySubmitted = lifecycle === 'submitted_for_verification' || lifecycle === 'verification_in_progress' || lifecycle === 'pending_approval';

  // Refresh the form state after a section save/submit
  const handleSectionSaved = useCallback(async () => {
    await onReload();
  }, [onReload]);

  // Submit the entire profile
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
        if (data.missingSections?.length) {
          toast(`Missing: ${data.missingSections.join(', ')}`, 'red');
        }
        return;
      }
      toast('Profile submitted for HR verification!');
      // Reload state and transition to submitted view
      await onReload();
      if (submitStatus) {
        onSubmitted({ ...submitStatus, lifecycleStatus: 'submitted_for_verification' });
      } else {
        // Re-fetch submit status if we didn't have it
        const subRes = await fetch(apiUrl('/api/employees/onboarding-portal/submit'), { headers: getAuthHeaders(), cache: 'no-store' });
        if (subRes.ok) {
          const sub = await subRes.json();
          onSubmitted(sub);
        }
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Network error', 'red');
    } finally {
      setSubmittingProfile(false);
    }
  };

  return (
    <div className="content-in">
      <PageHeader
        icon="userCheck"
        title="Onboarding Portal"
        sub={`Complete your 13 profile sections · ${sections.employee.firstName} ${sections.employee.lastName} (${sections.employee.employeeId})`}
        actions={
          <>
            <Badge tone={lifecycle === 'active' ? 'green' : 'blue'}>
              {LIFECYCLE_LABELS[lifecycle] || lifecycle}
            </Badge>
            {lifecycle === 'active' && (
              <Btn variant="primary" icon="dashboard" onClick={onGoToDashboard}>Go to dashboard</Btn>
            )}
          </>
        }
      />

      {/* Progress bar */}
      <Card pad className="mb12" style={{ marginBottom: 16 }}>
        <div className="row jb wrap" style={{ gap: 14 }}>
          <div style={{ flex: '1 1 320px' }}>
            <div className="row jb" style={{ marginBottom: 8 }}>
              <div className="strong sm">Profile completion</div>
              <div className="strong sm">
                <span style={{ color: 'var(--g)' }}>{submittedCount}</span>
                <span className="muted"> of {totalSections} sections submitted</span>
              </div>
            </div>
            <div className="bar" style={{ height: 10 }}>
              <i style={{ width: `${completionPct}%`, background: completionPct === 100 ? 'var(--g)' : 'var(--blue)' }} />
            </div>
            <div className="row g8 wrap" style={{ marginTop: 10 }}>
              {(['not_started', 'in_progress', 'submitted', 'under_review', 'verified', 'needs_correction', 'resubmitted'] as SectionStatus[]).map(st => {
                const n = sectionRows.filter(s => s.status === st).length;
                if (n === 0) return null;
                return (
                  <span key={st} className="row g4" style={{ fontSize: 11 }}>
                    <Badge tone={SECTION_STATUS_TONES[st]}>{n}</Badge>
                    <span className="muted xs">{SECTION_STATUS_LABELS[st]}</span>
                  </span>
                );
              })}
            </div>
          </div>
          <div style={{ flex: '0 0 auto' }}>
            {allSubmitted && !isAlreadySubmitted && lifecycle !== 'active' ? (
              <Btn variant="primary" icon="send" onClick={() => setShowSubmitConfirm(true)} disabled={submittingProfile}>
                Submit Complete Profile for HR Verification
              </Btn>
            ) : isAlreadySubmitted ? (
              <div className="info-b" style={{ padding: '8px 12px', fontSize: 12, marginBottom: 0 }}>
                <Icon name="check" size={14} />
                <div>Profile submitted — HR is verifying. You can still edit sections if needed.</div>
              </div>
            ) : (
              <div className="muted xs" style={{ textAlign: 'right', maxWidth: 280 }}>
                <Icon name="info" size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                Submit all {totalSections} sections to enable the final verification step.
                <div style={{ marginTop: 4 }}><b style={{ color: 'var(--tx)' }}>{totalSections - submittedCount}</b> section(s) remaining.</div>
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* Main split layout: left stepper + right form panel */}
      <div className="cols-split" style={{ gridTemplateColumns: 'minmax(220px, 280px) minmax(0, 1fr)' }}>
        {/* Left: vertical stepper (responsive — collapses on mobile) */}
        <div className={`ob-secs-stack ${mobileNavOpen ? 'open' : ''}`} style={{
          background: '#fff',
          border: '1px solid var(--bd)',
          borderRadius: 12,
          padding: 8,
          position: 'sticky',
          top: 0,
          maxHeight: 'calc(100vh - 40px)',
          overflowY: 'auto',
        }}>
          <div className="row jb" style={{ padding: '6px 8px 10px', borderBottom: '1px solid var(--bd2)', marginBottom: 6 }}>
            <div className="strong sm">Sections</div>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setMobileNavOpen(false)}
              style={{ display: mobileNavOpen ? 'inline-flex' : 'none' }}
              aria-label="Close navigation"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
          {SECTION_DEFS.map((def, idx) => {
            const row = sectionRows.find(s => s.sectionKey === def.key);
            const status = row?.status || 'not_started';
            const isActive = activeKey === def.key;
            const tone = SECTION_STATUS_TONES[status];
            const needsAttention = status === 'needs_correction';
            return (
              <button
                key={def.key}
                onClick={() => { setActiveKey(def.key); setMobileNavOpen(false); }}
                style={{
                  display: 'flex',
                  width: '100%',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '10px 10px',
                  borderRadius: 8,
                  cursor: 'pointer',
                  border: '1px solid transparent',
                  background: isActive ? '#f3fdf6' : 'transparent',
                  borderColor: isActive ? 'var(--gbd)' : 'transparent',
                  textAlign: 'left',
                  marginBottom: 2,
                }}
              >
                <span style={{
                  flex: 'none',
                  width: 26,
                  height: 26,
                  borderRadius: '50%',
                  border: '1.5px solid',
                  borderColor: status === 'verified' ? 'var(--g)' : status === 'needs_correction' ? 'var(--red)' : status === 'not_started' ? '#cbd5d1' : 'var(--blue)',
                  background: status === 'verified' ? 'var(--g)' : status === 'needs_correction' ? 'var(--red)' : '#fff',
                  color: status === 'verified' || status === 'needs_correction' ? '#fff' : (status === 'not_started' ? 'var(--mu)' : 'var(--blue)'),
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 11,
                  fontWeight: 700,
                }}>
                  {status === 'verified' ? <Icon name="check" size={12} stroke={3} />
                    : status === 'needs_correction' ? <Icon name="alert" size={12} stroke={3} />
                    : status === 'submitted' || status === 'under_review' || status === 'resubmitted' ? <Icon name="clock" size={11} />
                    : idx + 1}
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span className="strong sm" style={{ display: 'block', color: isActive ? 'var(--tx)' : '#33433e' }}>{def.name}</span>
                  <span style={{ display: 'block', marginTop: 3 }}>
                    <Badge tone={tone}>{SECTION_STATUS_LABELS[status]}</Badge>
                    {needsAttention && row?.remarks && (
                      <span className="txt-red xs" style={{ display: 'block', marginTop: 4, fontSize: 10.5, lineHeight: 1.4 }}>
                        HR: {row.remarks.length > 60 ? row.remarks.slice(0, 60) + '…' : row.remarks}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Right: form panel */}
        <div className="stack" style={{ gap: 16 }}>
          {/* Mobile nav toggle */}
          <button
            className="btn"
            style={{ display: mobileNavOpen ? 'none' : 'inline-flex', width: 'fit-content' }}
            onClick={() => setMobileNavOpen(true)}
          >
            <Icon name="menu" size={14} /> Sections
          </button>

          <SectionFormPanel
            key={activeSection?.sectionKey}
            section={activeSection}
            def={activeDef}
            employeeId={sections.employee.id}
            onSaved={handleSectionSaved}
          />

          {/* Bottom: prev / next + submit profile CTA */}
          <div className="row jb wrap" style={{ gap: 12, marginTop: 8 }}>
            <Btn
              icon="left"
              disabled={SECTION_DEFS.findIndex(d => d.key === activeKey) === 0}
              onClick={() => {
                const i = SECTION_DEFS.findIndex(d => d.key === activeKey);
                if (i > 0) setActiveKey(SECTION_DEFS[i - 1].key);
              }}
            >
              Previous
            </Btn>
            <div className="row g8">
              {SECTION_DEFS.findIndex(d => d.key === activeKey) < SECTION_DEFS.length - 1 ? (
                <Btn
                  variant="primary"
                  icon="right"
                  onClick={() => {
                    const i = SECTION_DEFS.findIndex(d => d.key === activeKey);
                    if (i < SECTION_DEFS.length - 1) setActiveKey(SECTION_DEFS[i + 1].key);
                  }}
                >
                  Next section
                </Btn>
              ) : allSubmitted && !isAlreadySubmitted && lifecycle !== 'active' ? (
                <Btn variant="primary" icon="send" onClick={() => setShowSubmitConfirm(true)} disabled={submittingProfile}>
                  Submit Complete Profile
                </Btn>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Submit profile confirmation modal */}
      <Modal
        open={showSubmitConfirm}
        onClose={() => setShowSubmitConfirm(false)}
        title="Submit complete profile for HR verification?"
        sub="Once submitted, HR will review each section. You can still edit sections if HR returns them for correction."
        w={520}
        footer={
          <>
            <Btn onClick={() => setShowSubmitConfirm(false)}>Cancel</Btn>
            <Btn variant="primary" icon="send" onClick={submitProfile} disabled={submittingProfile}>
              {submittingProfile ? 'Submitting…' : 'Submit for verification'}
            </Btn>
          </>
        }
      >
        <div className="stack g8">
          <div className="info-b">
            <Icon name="info" size={15} />
            <div>
              You&apos;ve submitted all <b>{totalSections}</b> profile sections.
              After submission, HR will verify each section. Once all sections
              are verified and the activation approval chain signs off, your
              ESS dashboard will unlock.
            </div>
          </div>
          <div className="row jb" style={{ padding: '10px 14px', background: '#f8faf9', border: '1px solid var(--bd2)', borderRadius: 10 }}>
            <span className="muted sm">Sections ready for verification</span>
            <Badge tone="green">{submittedCount} / {totalSections}</Badge>
          </div>
        </div>
      </Modal>
    </div>
  );
}

// ─── Section form panel (renders the form for the active section) ──────────
function SectionFormPanel({
  section,
  def,
  employeeId,
  onSaved,
}: {
  section: SectionRow;
  def: { key: string; name: string; icon: string; hint: string };
  employeeId: string;
  onSaved: () => Promise<void>;
}) {
  const [formData, setFormData] = useState<Record<string, any>>(section.data || {});
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null);

  // Reset form data when the active section changes or after a successful
  // submit (submissionVersion increments). We deliberately do NOT include
  // `section.data` in the deps — that would clobber the user's local edits
  // every time the parent re-renders (e.g. after a draft save). The component
  // is keyed by sectionKey upstream so a section switch already remounts it.
  useEffect(() => {
    setFormData(section.data || {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section.sectionKey, section.submissionVersion]);

  const setField = (key: string, value: any) => setFormData(prev => ({ ...prev, [key]: value }));

  const save = async (action: 'draft' | 'submit') => {
    setSaving(action);
    try {
      const res = await fetch(apiUrl('/api/employees/onboarding-portal/sections'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          sectionKey: section.sectionKey,
          data: formData,
          action,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || `Failed to ${action} section`, 'red');
        return;
      }
      toast(action === 'draft' ? 'Draft saved' : 'Section submitted for verification');
      await onSaved();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Network error', 'red');
    } finally {
      setSaving(null);
    }
  };

  const tone = SECTION_STATUS_TONES[section.status];
  const isVerified = section.status === 'verified';
  const needsCorrection = section.status === 'needs_correction';
  const isReadOnly = def.key === 'company_mapping' || isVerified;

  return (
    <Card
      pad={false}
      title={
        <span className="row g8" style={{ alignItems: 'center' }}>
          <span className="ic-sq" style={{ width: 28, height: 28 }}>
            <Icon name={def.icon} size={14} />
          </span>
          {def.name}
        </span>
      }
      sub={def.hint}
      actions={
        <Badge tone={tone}>{SECTION_STATUS_LABELS[section.status]}</Badge>
      }
    >
      <div className="card-b" style={{ padding: 20 }}>
        {/* HR remarks (needs_correction) */}
        {needsCorrection && section.remarks && (
          <div className="warn" style={{ marginBottom: 16 }}>
            <Icon name="alert" size={16} />
            <div>
              <b>HR has returned this section for correction:</b>
              <div style={{ marginTop: 4 }}>{section.remarks}</div>
              <div className="muted xs" style={{ marginTop: 6 }}>
                Please review and resubmit. Previous remarks are cleared on resubmission.
              </div>
            </div>
          </div>
        )}

        {/* Verified banner */}
        {isVerified && (
          <div className="info-b g" style={{ marginBottom: 16 }}>
            <Icon name="check" size={15} />
            <div>
              This section has been verified by {section.verifiedByName || 'HR'} on {fmtDate(section.verifiedAt)}.
              Editing is locked. Contact HR if changes are needed.
            </div>
          </div>
        )}

        {/* Submitted (pending review) banner */}
        {(section.status === 'submitted' || section.status === 'under_review' || section.status === 'resubmitted') && (
          <div className="info-b" style={{ marginBottom: 16 }}>
            <Icon name="clock" size={15} />
            <div>
              Submitted {fmtDateTime(section.submittedAt)}
              {section.status === 'resubmitted' && ` · Resubmitted ${fmtDateTime(section.resubmittedAt)}`}
              {section.status === 'under_review' ? ' — HR is currently reviewing.' : ' — awaiting HR verification.'}
              <div className="muted xs" style={{ marginTop: 4 }}>
                You can still edit and resubmit if you notice an error.
              </div>
            </div>
          </div>
        )}

        {/* The form for this section */}
        <fieldset className="xf" style={{ border: 0, margin: 0, padding: 0, minwidth: 0 }} disabled={isReadOnly}>
          <SectionFormBody
            sectionKey={def.key}
            data={formData}
            setField={setField}
            employeeId={employeeId}
          />
        </fieldset>

        {/* Footer: save + submit */}
        {!isReadOnly && (
          <div className="ffoot" style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--bd2)' }}>
            <span className="muted xs">
              {section.draftSavedAt && `Last draft saved ${fmtDateTime(section.draftSavedAt)}`}
              {section.submittedAt && ` · Last submitted ${fmtDateTime(section.submittedAt)}`}
              {section.submissionVersion > 0 && ` · v${section.submissionVersion}`}
            </span>
            <div className="row g8">
              <Btn icon="download" onClick={() => save('draft')} disabled={saving !== null}>
                {saving === 'draft' ? 'Saving…' : 'Save as Draft'}
              </Btn>
              <Btn
                variant="primary"
                icon="send"
                onClick={() => save('submit')}
                disabled={saving !== null}
              >
                {saving === 'submit' ? 'Submitting…' : needsCorrection ? 'Resubmit for Verification' : 'Submit for Verification'}
              </Btn>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

// ─── Section form bodies (one per section key) ────────────────────────────
//
// Each function returns a Grid of Field/Input/Select/Textarea components for
// the section.  They read from `data` and write via `setField(key, value)`.
// Field names should match what the API stores — server treats `data` as an
// opaque JSON blob, so we have full flexibility.
function SectionFormBody({
  sectionKey,
  data,
  setField,
  employeeId,
}: {
  sectionKey: string;
  data: Record<string, any>;
  setField: (k: string, v: any) => void;
  employeeId: string;
}) {
  switch (sectionKey) {
    case 'overview':        return <OverviewForm data={data} setField={setField} />;
    case 'personal':        return <PersonalForm data={data} setField={setField} />;
    case 'address':         return <AddressForm data={data} setField={setField} />;
    case 'employment':      return <EmploymentForm data={data} setField={setField} />;
    case 'bank':            return <BankForm data={data} setField={setField} />;
    case 'emergency':       return <EmergencyForm data={data} setField={setField} />;
    case 'health':          return <HealthForm data={data} setField={setField} />;
    case 'statutory':       return <StatutoryForm data={data} setField={setField} />;
    case 'overseas':        return <OverseasForm data={data} setField={setField} />;
    case 'experience':      return <ExperienceForm data={data} setField={setField} />;
    case 'documents':       return <DocumentsForm data={data} setField={setField} employeeId={employeeId} />;
    case 'policies':        return <PoliciesForm data={data} setField={setField} />;
    case 'company_mapping': return <CompanyMappingForm data={data} />;
    default:                return <div className="muted">Unknown section.</div>;
  }
}

// ─── 1. Overview ──────────────────────────────────────────────────────────
function OverviewForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  return (
    <Grid cols={2} gap={16}>
      <Field label="Salutation" span={1}>
        <Select
          value={data.salutation || ''}
          onChange={(e: any) => setField('salutation', e.target.value)}
          options={['Mr.', 'Ms.', 'Mrs.', 'Dr.', 'Prof.']}
          placeholder="Select salutation"
        />
      </Field>
      <Field label="Display name" span={1} hint="How you'd like to be addressed">
        <Input value={data.displayName || ''} onChange={(e: any) => setField('displayName', e.target.value)} placeholder="e.g. Alex" />
      </Field>
      <Field label="First name" req span={1}>
        <Input value={data.firstName || ''} onChange={(e: any) => setField('firstName', e.target.value)} placeholder="Legal first name" />
      </Field>
      <Field label="Middle name" span={1}>
        <Input value={data.middleName || ''} onChange={(e: any) => setField('middleName', e.target.value)} placeholder="Middle name (if any)" />
      </Field>
      <Field label="Last name" req span={1}>
        <Input value={data.lastName || ''} onChange={(e: any) => setField('lastName', e.target.value)} placeholder="Legal last name" />
      </Field>
      <Field label="Father's name" span={1}>
        <Input value={data.fatherName || ''} onChange={(e: any) => setField('fatherName', e.target.value)} placeholder="Father's full name" />
      </Field>
      <Field label="Mother's name" span={2}>
        <Input value={data.motherName || ''} onChange={(e: any) => setField('motherName', e.target.value)} placeholder="Mother's full name" />
      </Field>
    </Grid>
  );
}

// ─── 2. Personal Details ──────────────────────────────────────────────────
function PersonalForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  return (
    <>
      <Grid cols={3} gap={16}>
        <Field label="Date of birth" req>
          <Input type="date" value={data.dateOfBirth || ''} onChange={(e: any) => setField('dateOfBirth', e.target.value)} />
        </Field>
        <Field label="Gender">
          <Select
            value={data.gender || ''}
            onChange={(e: any) => setField('gender', e.target.value)}
            options={['Male', 'Female', 'Non-binary', 'Prefer not to say']}
            placeholder="Select gender"
          />
        </Field>
        <Field label="Marital status">
          <Select
            value={data.maritalStatus || ''}
            onChange={(e: any) => setField('maritalStatus', e.target.value)}
            options={['Single', 'Married', 'Divorced', 'Widowed', 'Separated']}
            placeholder="Select status"
          />
        </Field>
        <Field label="Blood group">
          <Select
            value={data.bloodGroup || ''}
            onChange={(e: any) => setField('bloodGroup', e.target.value)}
            options={['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']}
            placeholder="Select group"
          />
        </Field>
        <Field label="Nationality">
          <Input value={data.nationality || ''} onChange={(e: any) => setField('nationality', e.target.value)} placeholder="e.g. Indian" />
        </Field>
        <Field label="Religion">
          <Input value={data.religion || ''} onChange={(e: any) => setField('religion', e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Spouse's name">
          <Input value={data.spouseName || ''} onChange={(e: any) => setField('spouseName', e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Number of children">
          <Input type="number" min={0} value={data.childrenCount ?? ''} onChange={(e: any) => setField('childrenCount', e.target.value ? parseInt(e.target.value) : null)} placeholder="0" />
        </Field>
        <Field label="Physically challenged">
          <Select
            value={data.physicallyChallenged || ''}
            onChange={(e: any) => setField('physicallyChallenged', e.target.value)}
            options={['No', 'Yes']
            }
            placeholder="Select"
          />
        </Field>
      </Grid>
      <div style={{ marginTop: 16 }}>
        <Field label="Languages known" hint="Comma-separated list">
          <Input value={data.languagesKnown || ''} onChange={(e: any) => setField('languagesKnown', e.target.value)} placeholder="e.g. English, Hindi, Telugu" />
        </Field>
      </div>
      <div style={{ marginTop: 16 }}>
        <Field label="Hobbies" hint="Optional">
          <Textarea rows={2} value={data.hobbies || ''} onChange={(e: any) => setField('hobbies', e.target.value)} placeholder="e.g. Reading, trekking, photography" />
        </Field>
      </div>
    </>
  );
}

// ─── 3. Address ───────────────────────────────────────────────────────────
function AddressForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  const sameAsCurrent = data.permanentSameAsCurrent === true;
  return (
    <>
      <Section title="Current address" sub="Where you currently live">
        <Grid cols={2} gap={16}>
          <Field label="Street address" req span={2}>
            <Textarea rows={2} value={data.currentAddress || ''} onChange={(e: any) => setField('currentAddress', e.target.value)} placeholder="House no, street, area" />
          </Field>
          <Field label="City" req>
            <Input value={data.currentCity || ''} onChange={(e: any) => setField('currentCity', e.target.value)} placeholder="e.g. Hyderabad" />
          </Field>
          <Field label="State / Province">
            <Input value={data.currentState || ''} onChange={(e: any) => setField('currentState', e.target.value)} placeholder="e.g. Telangana" />
          </Field>
          <Field label="ZIP / Postal code">
            <Input value={data.currentZipCode || ''} onChange={(e: any) => setField('currentZipCode', e.target.value)} placeholder="e.g. 500001" />
          </Field>
          <Field label="Country" req>
            <Input value={data.currentCountry || ''} onChange={(e: any) => setField('currentCountry', e.target.value)} placeholder="e.g. India" />
          </Field>
        </Grid>
      </Section>

      <Section title="Permanent address" sub="Your permanent / native address">
        <div className="tgl-row" onClick={() => setField('permanentSameAsCurrent', !sameAsCurrent)}>
          <div>
            <div className="tgl-l">Same as current address</div>
            <div className="tgl-s">Tick if your permanent address is the same as your current address</div>
          </div>
          <span className={`tgl ${sameAsCurrent ? 'on' : ''}`}><i /></span>
        </div>
        {!sameAsCurrent && (
          <Grid cols={2} gap={16} style={{ marginTop: 14 }}>
            <Field label="Street address" req span={2}>
              <Textarea rows={2} value={data.permanentAddress || ''} onChange={(e: any) => setField('permanentAddress', e.target.value)} placeholder="House no, street, area" />
            </Field>
            <Field label="City" req>
              <Input value={data.permanentCity || ''} onChange={(e: any) => setField('permanentCity', e.target.value)} placeholder="e.g. Hyderabad" />
            </Field>
            <Field label="State / Province">
              <Input value={data.permanentState || ''} onChange={(e: any) => setField('permanentState', e.target.value)} placeholder="e.g. Telangana" />
            </Field>
            <Field label="ZIP / Postal code">
              <Input value={data.permanentZipCode || ''} onChange={(e: any) => setField('permanentZipCode', e.target.value)} placeholder="e.g. 500001" />
            </Field>
            <Field label="Country" req>
              <Input value={data.permanentCountry || ''} onChange={(e: any) => setField('permanentCountry', e.target.value)} placeholder="e.g. India" />
            </Field>
          </Grid>
        )}
      </Section>
    </>
  );
}

// ─── 4. Employment ────────────────────────────────────────────────────────
function EmploymentForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  return (
    <Grid cols={2} gap={16}>
      <Field label="Employee type" hint="Confirm your employment type">
        <Select
          value={data.employeeType || ''}
          onChange={(e: any) => setField('employeeType', e.target.value)}
          options={['Full-time', 'Part-time', 'Contract', 'Temporary', 'Consultant', 'Intern', 'Trainee']}
          placeholder="Select type"
        />
      </Field>
      <Field label="Work mode">
        <Select
          value={data.workMode || ''}
          onChange={(e: any) => setField('workMode', e.target.value)}
          options={['Office', 'Hybrid', 'Remote']}
          placeholder="Select mode"
        />
      </Field>
      <Field label="Shift" hint="Your working shift">
        <Select
          value={data.shift || ''}
          onChange={(e: any) => setField('shift', e.target.value)}
          options={['General (09:30–18:30)', 'Morning (06:00–14:00)', 'Evening (14:00–22:00)', 'Night (22:00–06:00)', 'Rotational']}
          placeholder="Select shift"
        />
      </Field>
      <Field label="Cost centre">
        <Input value={data.costCenter || ''} onChange={(e: any) => setField('costCenter', e.target.value)} placeholder="e.g. CC-100 Corporate" />
      </Field>
      <Field label="Notice period (days)">
        <Input type="number" min={0} value={data.noticePeriodDays ?? ''} onChange={(e: any) => setField('noticePeriodDays', e.target.value ? parseInt(e.target.value) : null)} placeholder="e.g. 60" />
      </Field>
      <Field label="Source of hire" hint="How you found this job">
        <Select
          value={data.sourceOfHire || ''}
          onChange={(e: any) => setField('sourceOfHire', e.target.value)}
          options={['Job portal', 'Referral', 'LinkedIn', 'Company website', 'Recruitment agency', 'Walk-in', 'Other']}
          placeholder="Select source"
        />
      </Field>
    </Grid>
  );
}

// ─── 5. Bank Details ──────────────────────────────────────────────────────
function BankForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  return (
    <Grid cols={2} gap={16}>
      <Field label="Account holder name" req span={2} hint="Name exactly as it appears on the bank account">
        <Input value={data.accountHolderName || ''} onChange={(e: any) => setField('accountHolderName', e.target.value)} placeholder="Full name as per bank records" />
      </Field>
      <Field label="Bank name" req>
        <Input value={data.bankName || ''} onChange={(e: any) => setField('bankName', e.target.value)} placeholder="e.g. HDFC Bank" />
      </Field>
      <Field label="Account number" req>
        <Input value={data.bankAccountNo || ''} onChange={(e: any) => setField('bankAccountNo', e.target.value)} placeholder="Salary account number" />
      </Field>
      <Field label="Account type">
        <Select
          value={data.accountType || ''}
          onChange={(e: any) => setField('accountType', e.target.value)}
          options={['Savings', 'Current', 'Salary']}
          placeholder="Select type"
        />
      </Field>
      <Field label="IFSC code" req hint="Indian Financial System Code">
        <Input value={data.bankIfscCode || ''} onChange={(e: any) => setField('bankIfscCode', e.target.value.toUpperCase())} placeholder="e.g. HDFC0001234" style={{ textTransform: 'uppercase' }} />
      </Field>
      <Field label="UPI ID" span={2} hint="Optional — used for reimbursements">
        <Input value={data.upiId || ''} onChange={(e: any) => setField('upiId', e.target.value)} placeholder="e.g. yourname@hdfc" />
      </Field>
    </Grid>
  );
}

// ─── 6. Emergency Contact ─────────────────────────────────────────────────
function EmergencyForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  return (
    <Grid cols={2} gap={16}>
      <Field label="Emergency contact name" req span={2}>
        <Input value={data.emergencyContactName || ''} onChange={(e: any) => setField('emergencyContactName', e.target.value)} placeholder="Full name of emergency contact" />
      </Field>
      <Field label="Phone number" req hint="Include country code">
        <Input type="tel" value={data.emergencyContactPhone || ''} onChange={(e: any) => setField('emergencyContactPhone', e.target.value)} placeholder="+91 98765 43210" />
      </Field>
      <Field label="Relationship">
        <Select
          value={data.emergencyContactRelation || ''}
          onChange={(e: any) => setField('emergencyContactRelation', e.target.value)}
          options={['Spouse', 'Parent', 'Sibling', 'Child', 'Guardian', 'Relative', 'Friend', 'Other']}
          placeholder="Select relationship"
        />
      </Field>
      <Field label="Alternate phone" span={2} hint="Optional secondary contact">
        <Input type="tel" value={data.emergencyContactAltPhone || ''} onChange={(e: any) => setField('emergencyContactAltPhone', e.target.value)} placeholder="Optional" />
      </Field>
    </Grid>
  );
}

// ─── 7. Health ────────────────────────────────────────────────────────────
function HealthForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  return (
    <>
      <div className="info-b" style={{ marginBottom: 16 }}>
        <Icon name="info" size={15} />
        <div>Health information is optional but recommended. It helps HR arrange for any medical accommodations and emergency response.</div>
      </div>
      <Grid cols={2} gap={16}>
        <Field label="Blood group" span={1}>
          <Select
            value={data.bloodGroup || ''}
            onChange={(e: any) => setField('bloodGroup', e.target.value)}
            options={['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']}
            placeholder="Select group"
          />
        </Field>
        <Field label="Height (cm)">
          <Input type="number" min={0} value={data.heightCm ?? ''} onChange={(e: any) => setField('heightCm', e.target.value ? parseInt(e.target.value) : null)} placeholder="Optional" />
        </Field>
        <Field label="Weight (kg)">
          <Input type="number" min={0} value={data.weightKg ?? ''} onChange={(e: any) => setField('weightKg', e.target.value ? parseInt(e.target.value) : null)} placeholder="Optional" />
        </Field>
        <Field label="Any medical conditions?" span={2}>
          <Textarea rows={2} value={data.medicalConditions || ''} onChange={(e: any) => setField('medicalConditions', e.target.value)} placeholder="e.g. Asthma, diabetes, hypertension (optional)" />
        </Field>
        <Field label="Allergies" span={2}>
          <Textarea rows={2} value={data.allergies || ''} onChange={(e: any) => setField('allergies', e.target.value)} placeholder="e.g. Penicillin, peanuts, dust (optional)" />
        </Field>
        <Field label="Current medications" span={2}>
          <Textarea rows={2} value={data.medications || ''} onChange={(e: any) => setField('medications', e.target.value)} placeholder="List any medications you're currently taking (optional)" />
        </Field>
        <Field label="Emergency medical info" span={2} hint="Anything HR or medical responders should know in an emergency">
          <Textarea rows={2} value={data.emergencyMedicalInfo || ''} onChange={(e: any) => setField('emergencyMedicalInfo', e.target.value)} placeholder="e.g. Carries an EpiPen for bee-sting allergy" />
        </Field>
      </Grid>
    </>
  );
}

// ─── 8. Statutory ─────────────────────────────────────────────────────────
function StatutoryForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  return (
    <>
      <div className="info-b" style={{ marginBottom: 16 }}>
        <Icon name="shield" size={15} />
        <div>Statutory details are required for payroll and tax compliance. Your information is encrypted and access-restricted.</div>
      </div>
      <Grid cols={2} gap={16}>
        <Field label="PAN number" req hint="Permanent Account Number (India)">
          <Input value={data.panNumber || ''} onChange={(e: any) => setField('panNumber', e.target.value.toUpperCase())} placeholder="ABCDE1234F" style={{ textTransform: 'uppercase' }} />
        </Field>
        <Field label="Aadhaar number" req hint="12-digit Indian national ID">
          <Input value={data.aadhaarNumber || ''} onChange={(e: any) => setField('aadhaarNumber', e.target.value)} placeholder="XXXX XXXX XXXX" />
        </Field>
        <Field label="UAN number" hint="Universal Account Number (PF)">
          <Input value={data.uanNumber || ''} onChange={(e: any) => setField('uanNumber', e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Tax ID / SSN" hint="For non-India employees">
          <Input value={data.taxId || ''} onChange={(e: any) => setField('taxId', e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Tax regime" span={2}>
          <Select
            value={data.taxRegime || ''}
            onChange={(e: any) => setField('taxRegime', e.target.value)}
            options={['Old regime', 'New regime', 'New regime (default)', 'Not applicable']}
            placeholder="Select tax regime"
          />
        </Field>
      </Grid>
    </>
  );
}

// ─── 9. Overseas ──────────────────────────────────────────────────────────
function OverseasForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  return (
    <>
      <div className="info-b" style={{ marginBottom: 16 }}>
        <Icon name="info" size={15} />
        <div>Required if you&apos;ll be working overseas or travelling internationally for the company. Optional otherwise.</div>
      </div>
      <Grid cols={2} gap={16}>
        <Field label="Passport number">
          <Input value={data.passportNumber || ''} onChange={(e: any) => setField('passportNumber', e.target.value.toUpperCase())} placeholder="Passport number" style={{ textTransform: 'uppercase' }} />
        </Field>
        <Field label="Passport issue date">
          <Input type="date" value={data.passportIssueDate || ''} onChange={(e: any) => setField('passportIssueDate', e.target.value)} />
        </Field>
        <Field label="Passport expiry date">
          <Input type="date" value={data.passportExpiry || ''} onChange={(e: any) => setField('passportExpiry', e.target.value)} />
        </Field>
        <Field label="Place of issue">
          <Input value={data.passportPlaceOfIssue || ''} onChange={(e: any) => setField('passportPlaceOfIssue', e.target.value)} placeholder="e.g. Hyderabad" />
        </Field>
        <Field label="Visa number" hint="If you hold a work visa">
          <Input value={data.visaNumber || ''} onChange={(e: any) => setField('visaNumber', e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Visa expiry">
          <Input type="date" value={data.visaExpiry || ''} onChange={(e: any) => setField('visaExpiry', e.target.value)} />
        </Field>
        <Field label="Driving licence number">
          <Input value={data.drivingLicense || ''} onChange={(e: any) => setField('drivingLicense', e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Driving licence expiry">
          <Input type="date" value={data.drivingLicenseExpiry || ''} onChange={(e: any) => setField('drivingLicenseExpiry', e.target.value)} />
        </Field>
        <Field label="Overseas work authorized?" span={2}>
          <Select
            value={data.overseasWorkAuthorized || ''}
            onChange={(e: any) => setField('overseasWorkAuthorized', e.target.value)}
            options={['No', 'Yes — willing to travel', 'Yes — already relocated']}
            placeholder="Select"
          />
        </Field>
      </Grid>
    </>
  );
}

// ─── 10. Experience ───────────────────────────────────────────────────────
function ExperienceForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  const entries: any[] = Array.isArray(data.entries) ? data.entries : [];

  const addEntry = () => {
    const next = [...entries, { company: '', designation: '', from: '', to: '', reasonForLeaving: '', salary: '' }];
    setField('entries', next);
  };
  const removeEntry = (idx: number) => {
    const next = entries.filter((_, i) => i !== idx);
    setField('entries', next);
  };
  const updateEntry = (idx: number, key: string, value: any) => {
    const next = entries.map((e, i) => i === idx ? { ...e, [key]: value } : e);
    setField('entries', next);
  };

  return (
    <>
      <div className="row jb" style={{ marginBottom: 12 }}>
        <div className="muted sm">List your previous employment, most recent first.</div>
        <Btn small icon="plus" onClick={addEntry}>Add experience</Btn>
      </div>
      {entries.length === 0 ? (
        <div className="empty-note" style={{ textAlign: 'center', padding: 20 }}>
          <Icon name="briefcase" size={22} style={{ opacity: 0.4, marginBottom: 6 }} />
          <div className="muted sm">No previous employment added yet.</div>
          <div className="muted xs">Click &quot;Add experience&quot; to add your first entry. Fresher? Just submit this section as-is.</div>
        </div>
      ) : (
        <div className="stack g10">
          {entries.map((entry, idx) => (
            <div key={idx} className="rep-row" style={{ position: 'relative', padding: 16, border: '1px solid var(--bd)', borderRadius: 10, background: '#fcfdfd', marginBottom: 0 }}>
              <button
                onClick={() => removeEntry(idx)}
                title="Remove"
                style={{ position: 'absolute', right: 14, top: 14, background: 'transparent', border: 0, color: 'var(--mu2)', cursor: 'pointer', padding: 4 }}
                aria-label="Remove entry"
              >
                <Icon name="trash" size={14} />
              </button>
              <div className="row g8" style={{ marginBottom: 10, fontSize: 11, color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.04em', fontWeight: 600 }}>
                <span>Experience #{idx + 1}</span>
              </div>
              <Grid cols={2} gap={12}>
                <Field label="Company" req>
                  <Input value={entry.company || ''} onChange={(e: any) => updateEntry(idx, 'company', e.target.value)} placeholder="Company name" />
                </Field>
                <Field label="Designation" req>
                  <Input value={entry.designation || ''} onChange={(e: any) => updateEntry(idx, 'designation', e.target.value)} placeholder="Your role" />
                </Field>
                <Field label="From">
                  <Input type="month" value={entry.from || ''} onChange={(e: any) => updateEntry(idx, 'from', e.target.value)} />
                </Field>
                <Field label="To">
                  <Input type="month" value={entry.to || ''} onChange={(e: any) => updateEntry(idx, 'to', e.target.value)} />
                </Field>
                <Field label="Last drawn salary (annual)" span={2}>
                  <Input value={entry.salary || ''} onChange={(e: any) => updateEntry(idx, 'salary', e.target.value)} placeholder="e.g. ₹8,00,000" />
                </Field>
                <Field label="Reason for leaving" span={2}>
                  <Textarea rows={2} value={entry.reasonForLeaving || ''} onChange={(e: any) => updateEntry(idx, 'reasonForLeaving', e.target.value)} placeholder="Brief reason" />
                </Field>
              </Grid>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ─── 11. Documents ────────────────────────────────────────────────────────
function DocumentsForm({ data, setField, employeeId }: { data: Record<string, any>; setField: (k: string, v: any) => void; employeeId: string }) {
  const [documents, setDocuments] = useState<any[]>([]);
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
        setDocuments(json.documents || []);
      }
    } catch {
      /* leave empty */
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => { fetchDocs(); }, [fetchDocs]);

  // Convert a File to a data URL for upload
  const fileToDataUrl = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const uploadDoc = async (file: File, category: string, type: string) => {
    setUploading(`${category}/${type}`);
    try {
      if (file.size > 5 * 1024 * 1024) {
        toast('File too large — maximum 5MB', 'red');
        return;
      }
      const dataUrl = await fileToDataUrl(file);
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents`), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          name: file.name,
          fileUrl: dataUrl,
          category,
          type,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(json.error || 'Failed to upload', 'red');
        return;
      }
      toast('Document uploaded');
      await fetchDocs();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Upload failed', 'red');
    } finally {
      setUploading(null);
    }
  };

  const deleteDoc = async (docId: string) => {
    if (!confirm('Delete this document?')) return;
    try {
      const res = await fetch(apiUrl(`/api/employees/${encodeURIComponent(employeeId)}/documents?docId=${encodeURIComponent(docId)}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        toast('Document deleted');
        await fetchDocs();
      } else {
        toast('Failed to delete', 'red');
      }
    } catch {
      toast('Network error', 'red');
    }
  };

  // Document type options — matches the API's VALID_CATEGORIES and CATEGORY_TYPES
  const DOC_CATEGORIES: { category: string; types: { type: string; label: string }[] }[] = [
    { category: 'identification', types: [
      { type: 'aadhaar',  label: 'Aadhaar card' },
      { type: 'pan_card', label: 'PAN card' },
      { type: 'passport', label: 'Passport' },
      { type: 'id_proof', label: 'Other ID proof' },
    ]},
    { category: 'onboarding', types: [
      { type: 'offer_letter', label: 'Signed offer letter' },
      { type: 'contract',     label: 'Employment contract / NDA' },
    ]},
    { category: 'qualifications', types: [
      { type: 'education',   label: 'Education certificate' },
      { type: 'experience',  label: 'Experience letter' },
      { type: 'certificate', label: 'Professional certificate' },
      { type: 'resume',      label: 'Resume' },
    ]},
    { category: 'financial', types: [
      { type: 'bank_proof', label: 'Bank proof (cancelled cheque / passbook)' },
      { type: 'pan_card',   label: 'PAN card (financial copy)' },
    ]},
    { category: 'lifecycle', types: [
      { type: 'medical', label: 'Medical fitness certificate' },
      { type: 'other',   label: 'Other document' },
    ]},
  ];

  return (
    <>
      <div className="info-b" style={{ marginBottom: 16 }}>
        <Icon name="upload" size={15} />
        <div>Upload clear scans or photos of your documents. Accepted formats: PDF, JPG, PNG (max 5 MB each).</div>
      </div>

      {/* Upload dropzones for each category/type */}
      <div className="stack g10" style={{ marginBottom: 18 }}>
        {DOC_CATEGORIES.map(cat => (
          <div key={cat.category} style={{ border: '1px solid var(--bd2)', borderRadius: 10, padding: 14 }}>
            <div className="strong sm" style={{ marginBottom: 8, textTransform: 'capitalize' }}>{cat.category}</div>
            <div className="row g8 wrap">
              {cat.types.map(t => (
                <label
                  key={`${cat.category}/${t.type}`}
                  className="dz"
                  style={{ flex: '1 1 200px', cursor: 'pointer', padding: 12, minHeight: 64, opacity: uploading ? 0.6 : 1 }}
                >
                  <Icon name="upload" size={18} />
                  <div>
                    <b style={{ fontSize: 12 }}>{t.label}</b>
                    <span style={{ fontSize: 10.5 }}>{uploading === `${cat.category}/${t.type}` ? 'Uploading…' : 'Click to upload'}</span>
                  </div>
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) uploadDoc(f, cat.category, t.type);
                      e.currentTarget.value = '';
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Existing documents */}
      <div className="strong sm" style={{ marginBottom: 8 }}>Uploaded documents ({documents.length})</div>
      {loading ? (
        <div className="muted sm" style={{ padding: 14, textAlign: 'center' }}>Loading documents…</div>
      ) : documents.length === 0 ? (
        <div className="empty-note" style={{ padding: 16, textAlign: 'center' }}>
          <div className="muted sm">No documents uploaded yet.</div>
        </div>
      ) : (
        <div className="tbl-wrap" style={{ maxHeight: 280, overflowY: 'auto', border: '1px solid var(--bd2)', borderRadius: 10 }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Name</th>
                <th style={{ width: 110 }}>Category</th>
                <th style={{ width: 110 }}>Type</th>
                <th style={{ width: 110 }}>Uploaded</th>
                <th style={{ width: 80 }}></th>
              </tr>
            </thead>
            <tbody>
              {documents.map(d => (
                <tr key={d.id}>
                  <td>
                    <div className="strong sm">{d.name}</div>
                    {d.fileUrl ? (
                      <a href={d.fileUrl} target="_blank" rel="noopener noreferrer" className="muted xs" style={{ color: 'var(--blue)', textDecoration: 'underline' }}>
                        View file
                      </a>
                    ) : <span className="muted xs">No file attached</span>}
                  </td>
                  <td className="xs">{d.category}</td>
                  <td className="xs">{d.type}</td>
                  <td className="xs">{fmtDate(d.uploadedAt || d.createdAt)}</td>
                  <td>
                    <button
                      onClick={() => deleteDoc(d.id)}
                      style={{ background: 'transparent', border: 0, color: 'var(--red)', cursor: 'pointer', padding: 4 }}
                      aria-label="Delete document"
                      title="Delete"
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Notes field for the documents section */}
      <div style={{ marginTop: 16 }}>
        <Field label="Notes for HR" hint="Optional — any clarifications about your documents">
          <Textarea rows={2} value={data.notes || ''} onChange={(e: any) => setField('notes', e.target.value)} placeholder="e.g. Aadhaar update in progress, will share by next week" />
        </Field>
      </div>
    </>
  );
}

// ─── 12. Policies ─────────────────────────────────────────────────────────
function PoliciesForm({ data, setField }: { data: Record<string, any>; setField: (k: string, v: any) => void }) {
  const [policies, setPolicies] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const acknowledged: string[] = Array.isArray(data.acknowledged) ? data.acknowledged : [];

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(apiUrl('/api/policies?limit=100'), { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) {
          const json = await res.json();
          const list = json.policies || json.data || [];
          // Only show active policies that an employee should acknowledge.
          setPolicies(list.filter((p: any) => p.status === 'active' || p.status === 'published' || !p.status));
        }
      } catch {
        /* leave empty */
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const toggleAck = (id: string) => {
    const next = acknowledged.includes(id) ? acknowledged.filter(x => x !== id) : [...acknowledged, id];
    setField('acknowledged', next);
  };
  const ackAll = () => setField('acknowledged', policies.map(p => p.id));
  const clearAll = () => setField('acknowledged', []);

  return (
    <>
      <div className="info-b" style={{ marginBottom: 16 }}>
        <Icon name="shield" size={15} />
        <div>
          Review and acknowledge the policies applicable to your employment. You must acknowledge all
          mandatory policies before HR can activate your account.
        </div>
      </div>

      {loading ? (
        <div className="muted sm" style={{ padding: 20, textAlign: 'center' }}>Loading policies…</div>
      ) : policies.length === 0 ? (
        <div className="empty-note" style={{ padding: 16, textAlign: 'center' }}>
          <div className="muted sm">No applicable policies found.</div>
          <div className="muted xs">You can submit this section as-is — HR will inform you if any policies need acknowledgement later.</div>
        </div>
      ) : (
        <>
          <div className="row g8" style={{ marginBottom: 12 }}>
            <Btn small icon="check" onClick={ackAll}>Acknowledge all</Btn>
            <Btn small icon="x" onClick={clearAll}>Clear all</Btn>
          </div>
          <div className="stack g8">
            {policies.map(p => {
              const acked = acknowledged.includes(p.id);
              return (
                <div
                  key={p.id}
                  onClick={() => toggleAck(p.id)}
                  style={{
                    display: 'flex',
                    gap: 12,
                    alignItems: 'flex-start',
                    padding: '12px 14px',
                    border: `1px solid ${acked ? 'var(--gbd)' : 'var(--bd)'}`,
                    background: acked ? '#f0fdf4' : '#fff',
                    borderRadius: 10,
                    cursor: 'pointer',
                  }}
                >
                  <span className={`cbx ${acked ? 'on' : ''}`} style={{ marginTop: 1 }}>
                    {acked && <Icon name="check" size={11} stroke={3} />}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="strong sm">
                      {p.title || p.name}
                      {p.category && <Badge tone="gray">{p.category}</Badge>}
                    </div>
                    {p.description && <div className="muted xs" style={{ marginTop: 4, lineHeight: 1.5 }}>{p.description}</div>}
                    {p.fileUrl && (
                      <a
                        href={p.fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="muted xs"
                        style={{ color: 'var(--blue)', textDecoration: 'underline', marginTop: 6, display: 'inline-block' }}
                      >
                        View policy document →
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <div style={{ marginTop: 16 }}>
        <Field label="Acknowledgement note" hint="Optional — any questions or notes for HR about the policies">
          <Textarea rows={2} value={data.notes || ''} onChange={(e: any) => setField('notes', e.target.value)} placeholder="Optional" />
        </Field>
      </div>
    </>
  );
}

// ─── 13. Company Mapping (read-only) ──────────────────────────────────────
function CompanyMappingForm({ data }: { data: Record<string, any> }) {
  // Read-only display of what HR set during employee creation.
  // The data is whatever HR pre-populated in the section, or empty.
  const fields: { label: string; key: string }[] = [
    { label: 'Company / Entity', key: 'company' },
    { label: 'Department',       key: 'department' },
    { label: 'Branch',           key: 'branch' },
    { label: 'Plant',            key: 'plant' },
    { label: 'Posting',          key: 'posting' },
    { label: 'Grade',            key: 'grade' },
    { label: 'Skill',            key: 'skill' },
    { label: 'Legal entity',     key: 'entity' },
  ];
  const hasData = fields.some(f => data[f.key]);
  return (
    <>
      <div className="info-b" style={{ marginBottom: 16 }}>
        <Icon name="lock" size={15} />
        <div>
          These mappings were set by HR when your employee record was created. They determine your
          reporting structure, leave policy, attendance policy, salary structure, and cost centre.
          Contact HR if any of these need to be changed.
        </div>
      </div>
      {!hasData ? (
        <div className="empty-note" style={{ padding: 20, textAlign: 'center' }}>
          <Icon name="building" size={22} style={{ opacity: 0.4, marginBottom: 6 }} />
          <div className="muted sm">No company mapping data has been pre-populated for this section.</div>
          <div className="muted xs">HR will see this when they review your submission and can update it before activation.</div>
        </div>
      ) : (
        <dl className="ob-dl" style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: '10px 16px', margin: 0 }}>
          {fields.map(f => (
            <div key={f.key} style={{ display: 'contents' }}>
              <dt className="muted">{f.label}</dt>
              <dd style={{ margin: 0, fontWeight: 500 }}>{data[f.key] || <span className="muted">—</span>}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}
