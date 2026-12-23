'use client';

/**
 * Complete Your Profile — first-login gate for bulk-imported accounts.
 *
 * Accounts created by the Employees Bulk Import start with
 * User.profileCompleted = false. The dashboard layout locks every route
 * except this one until the employee submits this form (POST
 * /api/profile/complete). After completion the gate releases and module
 * access follows the role-based rules configured under Employees → Settings.
 *
 * Joiners invited from Add Employee are handed over to the onboarding
 * WIZARD (/onboarding-portal) — the same dark-green design language is used
 * here so both first-login screens feel identical.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getAuthHeaders } from '@/lib/token-storage';
import { useAuthStore } from '@/store/authStore';
import { FiAlertTriangle, FiCheck } from 'react-icons/fi';
import '../onboarding-portal/ob-wizard.css';

interface EmployeePrefill {
  employeeId?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string | null;
  alternatePhone?: string | null;
  personalEmail?: string | null;
  dateOfBirth?: string | null;
  gender?: string | null;
  bloodGroup?: string | null;
  address?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  emergencyContactRelation?: string | null;
  company?: { name?: string } | null;
  department?: { name?: string } | null;
  designation?: { title?: string } | null;
}

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const GENDERS = ['Male', 'Female', 'Other'];

function Field(props: {
  label: string;
  required?: boolean;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="obw-f">
      <label>
        {props.label}
        {props.required && <span className="req">*</span>}
      </label>
      {props.children}
      {props.error
        ? <span className="obw-err">{props.error}</span>
        : props.hint ? <span className="obw-hint">{props.hint}</span> : null}
    </div>
  );
}

// obw-inp is an input-height class — textarea needs its own min-height rule
const inputCls = 'obw-inp';
const areaCls = 'obw-inp';

export default function CompleteProfilePage() {
  const router = useRouter();
  const fetchUser = useAuthStore((s) => s.fetchUser);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const [employee, setEmployee] = useState<EmployeePrefill | null>(null);
  const [form, setForm] = useState<Record<string, string>>({
    phone: '',
    alternatePhone: '',
    personalEmail: '',
    dateOfBirth: '',
    gender: '',
    bloodGroup: '',
    address: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
    emergencyContactRelation: '',
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // BUG_340: joiners invited from Add Employee complete their profile in
        // the onboarding WIZARD (design screens), not this bulk-import form.
        // If their lifecycle is still pending onboarding, hand them over.
        try {
          const st = await fetch('/api/employees/onboarding-portal/submit', { headers: getAuthHeaders(), cache: 'no-store' });
          if (st.ok) {
            const s = await st.json().catch(() => null);
            const pending = ['pending_joining', 'invitation_sent', 'profile_in_progress', 'needs_correction', 'resubmitted'];
            if (s?.lifecycleStatus && pending.includes(s.lifecycleStatus) && !cancelled) {
              router.replace('/onboarding-portal');
              return;
            }
          }
        } catch { /* gate check is best-effort */ }
        const res = await fetch('/api/profile/complete', { headers: getAuthHeaders(), cache: 'no-store' });
        if (!res.ok) {
          if (!cancelled) setError('Could not load your profile. Please refresh the page.');
          return;
        }
        const data = await res.json();
        if (cancelled) return;
        // LIVE FIX ("complete-profile not showing / not moving forward"):
        // an employee whose profile is ALREADY completed (or whose onboarding
        // was submitted for verification) has no business filling this form
        // again — the dashboard gate is released, so send them straight to
        // the dashboard instead of a dead-end form.
        if (data.profileCompleted === true && !cancelled) {
          router.replace('/dashboard');
          return;
        }
        setEmployee(data.employee || null);
        const e = data.employee || {};
        setForm((f) => ({
          ...f,
          phone: e.phone || '',
          alternatePhone: e.alternatePhone || '',
          personalEmail: e.personalEmail || '',
          dateOfBirth: e.dateOfBirth || '',
          gender: e.gender || '',
          bloodGroup: e.bloodGroup || '',
          address: e.address || '',
          emergencyContactName: e.emergencyContactName || '',
          emergencyContactPhone: e.emergencyContactPhone || '',
          emergencyContactRelation: e.emergencyContactRelation || '',
        }));
      } catch {
        if (!cancelled) setError('Network error while loading your profile. Please refresh.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const set = (key: string) => (ev: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    setForm((f) => ({ ...f, [key]: ev.target.value }));
    setFieldErrors((fe) => ({ ...fe, [key]: '' }));
  };

  // Client-side mirror of the server's mandatory-field checks (BUG_366-style
  // inline validation so nothing is submitted half-empty).
  const validate = (): Record<string, string> => {
    const fe: Record<string, string> = {};
    if (!form.phone.trim()) fe.phone = 'This field is required';
    else if (!/^[+\d][\d\s\-()]{7,15}$/.test(form.phone.trim())) fe.phone = 'Enter a valid phone number';
    if (form.alternatePhone.trim() && !/^[+\d][\d\s\-()]{7,15}$/.test(form.alternatePhone.trim())) fe.alternatePhone = 'Invalid format';
    if (form.personalEmail.trim() && !/^\S+@\S+\.\S+$/.test(form.personalEmail.trim())) fe.personalEmail = 'Invalid format';
    if (!form.dateOfBirth.trim()) fe.dateOfBirth = 'This field is required';
    if (!form.gender.trim()) fe.gender = 'This field is required';
    if (!form.address.trim()) fe.address = 'This field is required';
    if (form.emergencyContactPhone.trim() && !/^[+\d][\d\s\-()]{7,15}$/.test(form.emergencyContactPhone.trim())) fe.emergencyContactPhone = 'Invalid format';
    return fe;
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (saving) return;
    const fe = validate();
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setError('Please fill all the highlighted mandatory fields before continuing.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/profile/complete', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || 'Could not save your profile. Please check the fields and try again.');
        // Field-level errors arrive as one joined string; highlight the required ones.
        const msg: string = data.error || '';
        const serverFe: Record<string, string> = {};
        if (msg.includes('Phone number is required')) serverFe.phone = 'This field is required';
        if (msg.includes('Phone number format')) serverFe.phone = 'Invalid format';
        if (msg.includes('Date of birth is required')) serverFe.dateOfBirth = 'This field is required';
        if (msg.includes('Date of birth')) serverFe.dateOfBirth = serverFe.dateOfBirth || 'Invalid';
        if (msg.includes('Gender is required')) serverFe.gender = 'This field is required';
        if (msg.includes('Address is required')) serverFe.address = 'This field is required';
        if (msg.includes('Alternate phone')) serverFe.alternatePhone = 'Invalid format';
        if (msg.includes('Personal email')) serverFe.personalEmail = 'Invalid format';
        if (msg.includes('Emergency contact phone')) serverFe.emergencyContactPhone = 'Invalid format';
        setFieldErrors(serverFe);
        return;
      }
      setDone(true);
      // Refresh the session user (profileCompleted=true now) and enter the HRMS.
      await fetchUser();
      setTimeout(() => router.replace('/dashboard'), 1200);
    } catch {
      setError('Network error while saving. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const fullName = employee
    ? [employee.firstName, employee.lastName].filter(Boolean).join(' ')
    : '';

  // Progress: how many of the required fields already have a value
  const requiredKeys = ['phone', 'dateOfBirth', 'gender', 'address'];
  const filledRequired = requiredKeys.filter((k) => String(form[k] || '').trim() !== '').length;
  const pct = Math.round((filledRequired / requiredKeys.length) * 100);

  return (
    <div className="obw" style={{ minHeight: '100vh', background: '#f4f7f5', padding: '24px 16px' }}>
      <div style={{ maxWidth: 860, margin: '0 auto' }}>
        {/* ── Hero banner (design-matched with the onboarding wizard) ── */}
        <div className="obw-hero">
          <div style={{ minWidth: 0 }}>
            <span className="obw-kicker"><FiAlertTriangle size={11} />Complete profile · Action required</span>
            <h1>{done ? 'Profile completed!' : `Welcome${fullName ? `, ${fullName.split(' ')[0]}` : ''}. Let's complete your profile.`}</h1>
            <p>
              {done
                ? 'Your profile has been saved. Taking you to your dashboard — your access is set up according to your role and the company settings.'
                : 'Your account was created by your HR team. Fill in your personal details below to activate your access.'}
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
              <b>{filledRequired} of {requiredKeys.length} required fields</b>
              {employee?.employeeId ? <>Employee ID: {employee.employeeId}</> : null}
              {employee?.department?.name ? <div style={{ marginTop: 4, fontSize: 10.5, color: '#9fc7b1' }}>{employee.department.name}{employee?.designation?.title ? ` · ${employee.designation.title}` : ''}</div> : null}
            </div>
          </div>
        </div>

        {/* ── Form card ── */}
        <div className="obw-panel" style={{ marginTop: 16 }}>
          <div className="obw-panel-head">
            <span className="sec-kicker">Personal details</span>
            <h2>Your details</h2>
            <p>HR uses these for payroll, benefits and official communication.</p>
          </div>
          {loading ? (
            <div className="obw-body" style={{ padding: 40, textAlign: 'center', color: '#5c6b66' }}>Loading your profile…</div>
          ) : (
            <form onSubmit={submit}>
              <div className="obw-body">
                {!employee && !done && (
                  <div className="warn" style={{ marginBottom: 16 }}>
                    <FiAlertTriangle size={15} />
                    <div>
                      Your login is not linked to an employee record yet. Click Continue below to activate your
                      account — for your personal details, contact your HR team.
                    </div>
                  </div>
                )}

                {error && (
                  <div className="warn" style={{ marginBottom: 16 }}>
                    <FiAlertTriangle size={15} />
                    <div>{error}</div>
                  </div>
                )}

                {!done && (
                  <>
                    <div className="obw-subhead">Contact</div>
                    <div className="obw-fgrid">
                      <Field label="Phone number" required error={fieldErrors.phone} hint="Used for HR communication">
                        <input className={inputCls} value={form.phone} onChange={set('phone')} placeholder="e.g. +91 98765 43210" inputMode="tel" />
                      </Field>
                      <Field label="Alternate phone" error={fieldErrors.alternatePhone} hint="Optional">
                        <input className={inputCls} value={form.alternatePhone} onChange={set('alternatePhone')} placeholder="Optional" inputMode="tel" />
                      </Field>
                      <Field label="Personal email" error={fieldErrors.personalEmail} hint="Gmail / Yahoo etc.">
                        <input className={inputCls} type="email" value={form.personalEmail} onChange={set('personalEmail')} placeholder="you@personal.com (optional)" />
                      </Field>
                    </div>

                    <div className="obw-subhead">About you</div>
                    <div className="obw-fgrid">
                      <Field label="Date of birth" required error={fieldErrors.dateOfBirth}>
                        <input className={inputCls} type="date" value={form.dateOfBirth ? form.dateOfBirth.slice(0, 10) : ''} onChange={set('dateOfBirth')} max={new Date().toISOString().slice(0, 10)} />
                      </Field>
                      <Field label="Gender" required error={fieldErrors.gender}>
                        <div className="obw-sel">
                          <select className={inputCls} value={form.gender} onChange={set('gender')}>
                            <option value="">Select…</option>
                            {GENDERS.map((g) => <option key={g} value={g}>{g}</option>)}
                          </select>
                        </div>
                      </Field>
                      <Field label="Blood group" hint="Optional">
                        <div className="obw-sel">
                          <select className={inputCls} value={form.bloodGroup} onChange={set('bloodGroup')}>
                            <option value="">Select…</option>
                            {BLOOD_GROUPS.map((b) => <option key={b} value={b}>{b}</option>)}
                          </select>
                        </div>
                      </Field>
                    </div>

                    <div className="obw-subhead">Address</div>
                    <div className="obw-fgrid">
                      <Field label="Current address" required error={fieldErrors.address}>
                        <textarea className={areaCls} style={{ minHeight: 76 }} value={form.address} onChange={set('address')} placeholder="House / flat no., street, city, state, PIN" />
                      </Field>
                    </div>

                    <div className="obw-subhead">Emergency contact</div>
                    <div className="obw-fgrid">
                      <Field label="Contact name" hint="Optional">
                        <input className={inputCls} value={form.emergencyContactName} onChange={set('emergencyContactName')} placeholder="Full name" />
                      </Field>
                      <Field label="Contact phone" error={fieldErrors.emergencyContactPhone} hint="Optional">
                        <input className={inputCls} value={form.emergencyContactPhone} onChange={set('emergencyContactPhone')} placeholder="Phone number" inputMode="tel" />
                      </Field>
                      <Field label="Relationship" hint="Optional — e.g. Parent / Spouse">
                        <input className={inputCls} value={form.emergencyContactRelation} onChange={set('emergencyContactRelation')} placeholder="e.g. Parent / Spouse" />
                      </Field>
                    </div>
                  </>
                )}

                {done && (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '26px 0', textAlign: 'center' }}>
                    <span style={{ width: 56, height: 56, borderRadius: '50%', background: '#d1f2df', color: '#16a34a', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                      <FiCheck size={26} />
                    </span>
                    <div style={{ fontSize: 15, fontWeight: 700, color: '#0f2f22' }}>You&apos;re all set</div>
                    <div className="muted" style={{ fontSize: 13 }}>Redirecting to your dashboard…</div>
                  </div>
                )}

                {!done && employee && (
                  <div className="obw-encnote" style={{ marginTop: 18 }}>
                    <FiCheck size={14} />
                    <div>
                      Official email on record: <b>{employee.email || '—'}</b>. Need anything changed here? Ask your HR team.
                      Your access to the HRMS unlocks right after this — modules and permissions follow your role and
                      the settings configured by your administrator.
                    </div>
                  </div>
                )}
              </div>

              {!done && (
                <div className="obw-foot">
                  <span className="foot-note">All mandatory fields marked * must be filled before continuing</span>
                  <button type="submit" className="obw-btn primary" disabled={saving}>
                    {saving ? 'Saving…' : 'Save & continue to dashboard'}
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
