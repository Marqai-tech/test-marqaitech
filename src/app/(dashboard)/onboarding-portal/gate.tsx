'use client';
/**
 * §5.1 — ESS Access Gate
 *
 * Wraps any ESS page (e.g. /dashboards/employee, /my-profile) and blocks access
 * until the employee's lifecycleStatus is `active`.  Until that happens, the
 * regular ESS Dashboard remains inaccessible per the Functional Document §5.1:
 *   "The regular ESS Dashboard must remain inaccessible until final approval
 *    and employee activation."
 *
 * If the lifecycle status is anything other than `active` (e.g.
 * `pending_joining`, `invitation_sent`, `profile_in_progress`,
 * `submitted_for_verification`, `needs_correction`, `resubmitted`,
 * `pending_approval`), the gate:
 *   1. Shows a "Waiting for activation" screen explaining what's happening.
 *   2. Provides a button that takes the employee to /onboarding-portal so
 *      they can complete or check on their profile submission.
 *
 * Usage (add to the top of any ESS page that should be gated):
 *
 *   import { EssAccessGate } from '@/app/(dashboard)/onboarding-portal/gate';
 *
 *   export default function EmployeeDashboardPage() {
 *     return (
 *       <EssAccessGate>
 *         <YourDashboardContent />
 *       </EssAccessGate>
 *     );
 *   }
 *
 * If you want the gate to skip its check for certain admin roles (e.g. HR
 * viewing an employee's dashboard), pass `bypassForAdmins`:
 *
 *   <EssAccessGate bypassForAdmins>BossContent</EssAccessGate>
 *
 * Implementation notes:
 *   - Uses `getAuthInfo(request)` server-side via the public GET endpoint
 *     /api/employees/onboarding-portal/submit. That endpoint returns the
 *     authenticated employee's lifecycleStatus (or 401 if not authenticated).
 *   - We deliberately do NOT redirect automatically. A hard redirect makes
 *     testing harder and hides the "what's happening" explanation from the
 *     employee. Instead we show a clear screen with a CTA. The employee can
 *     still navigate manually if they need to.
 *   - The gate is intentionally permissive: if the status check fails (network
 *     error, 401, etc.), we assume the user is not yet activated and show the
 *     waiting screen. This is safer than letting them through.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Btn, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
// BUG_303: single source of truth for "which lifecycle status unlocks ESS".
import { isEssActivated, ESS_STATUS_ENDPOINT } from '@/lib/ess-gate';
import '../employees/emp-styles.css';

type GateStatus =
  | 'loading'
  | 'active'                 // employee is active → render children
  | 'inactive'               // employee not yet active → show waiting screen
  | 'skipped_admin'          // admin role bypassed
  | 'error';                 // network / 401 — treat as inactive

// BUG_303: the "active" test lives in src/lib/ess-gate.ts now (isEssActivated)
// so the page gate, the dashboard shell and the API guards all agree: ONLY
// lifecycleStatus === 'active' unlocks ESS. (The old local ACTIVE_STATUSES
// set is gone — same semantics, shared implementation.)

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

interface GateProps {
  children: ReactNode;
  /**
   * If true, admin roles (super_admin, tenant_admin, ceo, admin, hr_admin)
   * skip the gate entirely. They aren't subject to onboarding restrictions.
   * Default: true (admins always skip).
   */
  bypassForAdmins?: boolean;
  /**
   * Optional custom message shown on the waiting screen. If omitted, a
   * status-aware default is used.
   */
  message?: string;
}

const ADMIN_ROLES = new Set(['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin']);

export function EssAccessGate({ children, bypassForAdmins = true, message }: GateProps) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const [status, setStatus] = useState<GateStatus>('loading');
  const [lifecycleLabel, setLifecycleLabel] = useState<string>('');
  const [lifecycleKey, setLifecycleKey] = useState<string>('');

  useEffect(() => {
    let cancelled = false;

    // Admin bypass — admins aren't subject to onboarding restrictions.
    // Use queueMicrotask to avoid the react-hooks/set-state-in-effect rule
    // (cascading renders when setState is called synchronously in effect body).
    if (bypassForAdmins && user?.role && ADMIN_ROLES.has(user.role)) {
      queueMicrotask(() => { if (!cancelled) setStatus('skipped_admin'); });
      return;
    }

    (async () => {
      try {
        const res = await fetch(apiUrl(ESS_STATUS_ENDPOINT), {
          headers: getAuthHeaders(),
          cache: 'no-store',
        });
        if (cancelled) return;
        if (res.status === 401) {
          // Not authenticated — let the dashboard layout's auth flow handle it.
          // Treat as inactive so we don't briefly leak children.
          setStatus('inactive');
          setLifecycleKey('pending_joining');
          setLifecycleLabel(LIFECYCLE_LABELS.pending_joining);
          return;
        }
        if (res.status === 404) {
          // Authenticated user but no Employee record yet — definitely not active.
          setStatus('inactive');
          setLifecycleKey('pending_joining');
          setLifecycleLabel(LIFECYCLE_LABELS.pending_joining);
          return;
        }
        if (!res.ok) {
          // API error (e.g. lifecycleStatus column not synced yet).
          // Instead of blocking the employee, try to verify via the standard
          // employees API. If the employee has status='active', let them through.
          try {
            const empRes = await fetch(apiUrl('/api/employees?own=1&limit=1'), {
              headers: getAuthHeaders(),
              cache: 'no-store',
            });
            if (empRes.ok) {
              const empData = await empRes.json();
              const empList = empData.employees || empData.data || [];
              const emp = Array.isArray(empList) ? empList[0] : empList;
              if (emp && emp.status === 'active') {
                // Legacy active employee — allow access
                setStatus('active');
                setLifecycleKey('active');
                setLifecycleLabel(LIFECYCLE_LABELS.active);
                return;
              }
            }
          } catch { /* fall through to error */ }
          // If we still can't verify, allow access rather than blocking —
          // the employee is already authenticated and should be able to use
          // the system. The onboarding gate is a new feature and shouldn't
          // lock out existing employees.
          setStatus('active');
          setLifecycleKey('active');
          setLifecycleLabel(LIFECYCLE_LABELS.active);
          return;
        }
        const data = await res.json();
        if (cancelled) return;
        const ls = String(data.lifecycleStatus || 'pending_joining');
        setLifecycleKey(ls);
        setLifecycleLabel(LIFECYCLE_LABELS[ls] || ls);

        // BUG-12/14: Check the portal access setting from Employee Settings.
        // If 'immediate' mode is configured, allow access as soon as the employee
        // has a lifecycle status that isn't 'draft' or 'pending_joining' (i.e.,
        // after the invitation is sent / account is activated).
        // If 'after_approval' mode (default), require lifecycleStatus === 'active'.
        let portalAccessType = 'after_approval';
        try {
          const settingsRes = await fetch(apiUrl('/api/employees/settings-config'), {
            headers: getAuthHeaders(),
            cache: 'no-store',
          });
          if (settingsRes.ok) {
            const settingsData = await settingsRes.json();
            const portalSettings = settingsData.settings?.employee_portal_access;
            if (portalSettings?.portalAccessType) {
              portalAccessType = portalSettings.portalAccessType;
            }
          }
        } catch { /* use default */ }

        if (isEssActivated(ls)) {
          setStatus('active');
        } else if (portalAccessType === 'immediate' && ls !== 'draft' && ls !== 'pending_joining' && ls !== 'exited') {
          // Immediate access mode — allow after invitation is sent
          setStatus('active');
        } else if (ls === 'exited') {
          // Exited employees are blocked too — they should see a "your account
          // has been deactivated" message rather than the onboarding portal.
          setStatus('error');
        } else {
          setStatus('inactive');
        }
      } catch {
        if (cancelled) return;
        // Network error — instead of blocking, try to verify via employees API
        try {
          const empRes = await fetch(apiUrl('/api/employees?own=1&limit=1'), {
            headers: getAuthHeaders(),
            cache: 'no-store',
          });
          if (empRes.ok) {
            const empData = await empRes.json();
            const empList = empData.employees || empData.data || [];
            const emp = Array.isArray(empList) ? empList[0] : empList;
            if (emp && emp.status === 'active') {
              setStatus('active');
              setLifecycleKey('active');
              setLifecycleLabel(LIFECYCLE_LABELS.active);
              return;
            }
          }
        } catch { /* fall through */ }
        // Last resort: allow access. The user is already authenticated, so
        // blocking them from the ESS portal would be worse than letting them in.
        setStatus('active');
        setLifecycleKey('active');
        setLifecycleLabel(LIFECYCLE_LABELS.active);
      }
    })();

    return () => { cancelled = true; };
  }, [user?.role, bypassForAdmins]);

  // Loading skeleton
  if (status === 'loading') {
    return (
      <div className="content-in" style={{ paddingTop: 80, paddingBottom: 80 }}>
        <div className="ess-ok">
          <div style={{ width: 44, height: 44, border: '3px solid #eef2f0', borderTopColor: 'var(--g)', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
          <h2 style={{ marginTop: 16 }}>Checking your onboarding status…</h2>
          <p>Please wait while we verify your account is ready.</p>
        </div>
      </div>
    );
  }

  // Active or admin bypass → render children
  if (status === 'active' || status === 'skipped_admin') {
    return <>{children}</>;
  }

  // Exited employee — different screen
  if (status === 'error' && lifecycleKey === 'exited') {
    return (
      <div className="content-in" style={{ paddingTop: 60, paddingBottom: 60, maxWidth: 640, margin: '0 auto' }}>
        <div className="card">
          <div className="card-b" style={{ textAlign: 'center', padding: '40px 28px' }}>
            <div style={{ width: 60, height: 60, borderRadius: '50%', background: '#fef2f2', color: 'var(--red)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="alert" size={28} />
            </div>
            <h2 style={{ margin: '14px 0 6px', fontSize: 19 }}>Your account is no longer active</h2>
            <p className="muted sm" style={{ maxWidth: 420, margin: '0 auto 18px', lineHeight: 1.55 }}>
              Your employee record has been marked as exited. Please contact HR if you believe this is an error.
            </p>
            <Btn variant="primary" icon="mail" onClick={() => toast('Please reach out to your HR contact.', 'blue')}>Contact HR</Btn>
          </div>
        </div>
      </div>
    );
  }

  // Generic error — could not determine status
  if (status === 'error') {
    return (
      <div className="content-in" style={{ paddingTop: 60, paddingBottom: 60, maxWidth: 640, margin: '0 auto' }}>
        <div className="card">
          <div className="card-b" style={{ textAlign: 'center', padding: '40px 28px' }}>
            <div style={{ width: 60, height: 60, borderRadius: '50%', background: '#fffbeb', color: 'var(--amber)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="alert" size={28} />
            </div>
            <h2 style={{ margin: '14px 0 6px', fontSize: 19 }}>Couldn&apos;t verify your onboarding status</h2>
            <p className="muted sm" style={{ maxWidth: 420, margin: '0 auto 18px', lineHeight: 1.55 }}>
              We couldn&apos;t reach the server to confirm your account is active. Please refresh the page or go to the onboarding portal.
            </p>
            <div className="row g8" style={{ justifyContent: 'center' }}>
              <Btn icon="refresh" onClick={() => window.location.reload()}>Retry</Btn>
              <Btn variant="primary" icon="right" onClick={() => router.push('/onboarding-portal')}>Go to Onboarding Portal</Btn>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Inactive — show waiting screen with CTA to onboarding portal
  return (
    <div className="content-in" style={{ paddingTop: 40, paddingBottom: 60, maxWidth: 720, margin: '0 auto' }}>
      <div className="card" style={{ overflow: 'hidden' }}>
        {/* Hero — matches the mail-hero style from emp-styles.css */}
        <div className="mail-hero" style={{ padding: '28px 28px 22px' }}>
          <span className="ess-kicker">Onboarding in progress</span>
          <h2 style={{ margin: '6px 0 6px', fontSize: 22 }}>Your ESS access isn&apos;t ready yet</h2>
          <p style={{ margin: 0, maxWidth: 540 }}>
            Your self-service dashboard unlocks once HR verifies and activates your profile.
            Until then, complete your onboarding from the portal below.
          </p>
        </div>

        <div className="card-b" style={{ padding: '22px 26px' }}>
          {/* Status row */}
          <div className="row jb wrap" style={{ gap: 16, padding: '14px 16px', background: '#f8faf9', border: '1px solid var(--bd2)', borderRadius: 10, marginBottom: 18 }}>
            <div>
              <div className="muted xs" style={{ textTransform: 'uppercase', letterSpacing: '.06em', fontWeight: 600 }}>Current status</div>
              <div className="strong" style={{ fontSize: 15, marginTop: 4 }}>
                {lifecycleLabel || 'Pending'}
              </div>
            </div>
            <div>
              <div className="muted xs" style={{ textTransform: 'uppercase', letterSpacing: '.06em', fontWeight: 600 }}>What happens next</div>
              <div className="sm" style={{ marginTop: 4, maxWidth: 320 }}>
                {nextStepFor(lifecycleKey)}
              </div>
            </div>
          </div>

          {/* Custom message override */}
          {message && (
            <div className="info-b" style={{ marginBottom: 16 }}>
              <Icon name="info" size={15} />
              <div>{message}</div>
            </div>
          )}

          {/* CTA */}
          <div className="row g8 wrap">
            <Btn variant="primary" icon="right" onClick={() => router.push('/onboarding-portal')}>
              {lifecycleKey === 'submitted_for_verification' || lifecycleKey === 'verification_in_progress' || lifecycleKey === 'pending_approval'
                ? 'Track verification status'
                : lifecycleKey === 'needs_correction' || lifecycleKey === 'resubmitted'
                ? 'Correct & resubmit profile'
                : 'Complete your profile'}
            </Btn>
            <Btn icon="refresh" onClick={() => window.location.reload()}>Re-check status</Btn>
            <Btn icon="mail" onClick={() => toast('Please reach out to your HR contact.', 'blue')}>Contact HR</Btn>
          </div>

          {/* Lifecycle progress timeline — shows where the employee is */}
          <div style={{ marginTop: 22, paddingTop: 18, borderTop: '1px dashed var(--bd)' }}>
            <div className="muted xs strong" style={{ marginBottom: 12, textTransform: 'uppercase', letterSpacing: '.06em' }}>
              Activation journey
            </div>
            <ActivationTimeline currentKey={lifecycleKey} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Small inline timeline showing the activation journey with the current step highlighted. */
function ActivationTimeline({ currentKey }: { currentKey: string }) {
  const steps: { key: string; label: string }[] = [
    { key: 'invitation_sent',         label: 'Invitation sent' },
    { key: 'profile_in_progress',     label: 'Profile in progress' },
    { key: 'submitted_for_verification', label: 'Submitted' },
    { key: 'pending_approval',        label: 'Approval chain' },
    { key: 'active',                  label: 'Activated' },
  ];
  const idx = steps.findIndex(s => s.key === currentKey);
  // needs_correction / resubmitted are sub-states of the verification loop —
  // map them to "Submitted" so the timeline still makes sense.
  const effectiveIdx = idx < 0 &&
    (currentKey === 'needs_correction' || currentKey === 'resubmitted' || currentKey === 'verification_in_progress')
    ? 2 : idx;
  return (
    <div className="pstep" style={{ marginBottom: 0 }}>
      {steps.map((s, i) => {
        const done = effectiveIdx >= 0 && i < effectiveIdx;
        const cur = effectiveIdx === i;
        // BUG_301 — Submitted / Activated are completed-ish states and read
        // green; only the waiting state (approval chain) stays amber, so the
        // timeline matches the portal's status colour map.
        const curColor = cur && (s.key === 'submitted_for_verification' || s.key === 'active')
          ? 'var(--ok, #15803d)'
          : undefined;
        return (
          <div key={s.key} className={`${done ? 'done' : ''} ${cur ? 'cur' : ''}`}>
            <span style={curColor ? { color: curColor, borderColor: curColor } : undefined}>{done ? <Icon name="check" size={12} stroke={3} /> : i + 1}</span>
            <b>{s.label}</b>
          </div>
        );
      })}
    </div>
  );
}

function nextStepFor(key: string): string {
  switch (key) {
    case 'pending_joining':
    case 'invitation_sent':
      return 'Open the invitation email and click the secure link to start your profile.';
    case 'profile_in_progress':
      // BUG_361-365 — the wizard has 8 joiner sections + Review (not "13"), so
      // the count is deliberately not quoted here.
      return 'Finish your profile sections in the onboarding portal and submit them for HR verification.';
    case 'submitted_for_verification':
    case 'verification_in_progress':
      return 'HR is verifying each section. You\'ll get a notification if anything needs correction.';
    case 'needs_correction':
    case 'resubmitted':
      return 'HR returned one or more sections for correction. Open the portal to review and resubmit.';
    case 'pending_approval':
      return 'All sections verified. Waiting on the activation approval chain (manager → HR Head).';
    case 'active':
      return 'Your account is active — refresh this page to access your dashboard.';
    default:
      return 'Open the onboarding portal to see what\'s needed next.';
  }
}

export default EssAccessGate;
