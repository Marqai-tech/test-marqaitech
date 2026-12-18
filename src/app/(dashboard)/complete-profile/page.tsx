'use client';

/**
 * Complete Your Profile — first-login gate for bulk-imported accounts.
 *
 * Accounts created by the Employees Bulk Import start with
 * User.profileCompleted = false. The dashboard layout locks every route
 * except this one until the employee submits this form (POST
 * /api/profile/complete). After completion the gate releases and module
 * access follows the role-based rules configured under Employees → Settings.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getAuthHeaders } from '@/lib/token-storage';
import { useAuthStore } from '@/store/authStore';
import { FiUser, FiCalendar, FiPhone, FiMapPin, FiAlertTriangle, FiCheck } from 'react-icons/fi';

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
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-slate-700">
        {props.icon}
        {props.label}
        {props.required && <span className="text-rose-500">*</span>}
      </span>
      {props.children}
      {props.error && <span className="mt-1 block text-[12px] font-medium text-rose-600">{props.error}</span>}
    </label>
  );
}

const inputCls =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-[14px] text-slate-900 outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20';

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

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setFieldErrors({});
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
        const fe: Record<string, string> = {};
        if (msg.includes('Phone number is required')) fe.phone = 'Required';
        if (msg.includes('Phone number format')) fe.phone = 'Invalid format';
        if (msg.includes('Date of birth is required')) fe.dateOfBirth = 'Required';
        if (msg.includes('Date of birth')) fe.dateOfBirth = fe.dateOfBirth || 'Invalid';
        if (msg.includes('Gender is required')) fe.gender = 'Required';
        if (msg.includes('Address is required')) fe.address = 'Required';
        if (msg.includes('Alternate phone')) fe.alternatePhone = 'Invalid format';
        if (msg.includes('Personal email')) fe.personalEmail = 'Invalid format';
        if (msg.includes('Emergency contact phone')) fe.emergencyContactPhone = 'Invalid format';
        setFieldErrors(fe);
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

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-emerald-50/60 py-8 px-4">
      <div className="mx-auto w-full max-w-3xl">
        {/* Brand row */}
        <div className="mb-6 flex items-center justify-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-green-500 via-emerald-500 to-teal-600 shadow-lg shadow-green-500/25 ring-2 ring-green-400/20">
            <svg viewBox="0 0 30 30" className="h-6 w-6" fill="none">
              <path d="M15 2L3 8V16C3 24 8.1 31.2 15 33C21.9 31.2 27 24 27 16V8L15 2Z" fill="rgba(255,255,255,0.2)" stroke="white" strokeWidth="0.5" />
              <path d="M9 23V11H12.5L20 20V11H23V23H19.5L12 14V23H9Z" fill="white" />
            </svg>
          </div>
          <div>
            <div className="text-[15px] font-bold text-slate-900">3Boxes HRMS</div>
            {employee?.company?.name && <div className="text-[12px] text-slate-500">{employee.company.name}</div>}
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl shadow-slate-200/50">
          {/* Header */}
          <div className="border-b border-slate-100 bg-gradient-to-r from-emerald-50 via-white to-teal-50 px-6 py-7 sm:px-9">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-emerald-700">
              <FiAlertTriangle className="h-3 w-3" /> Action required
            </span>
            <h1 className="mt-3 text-[22px] font-extrabold text-slate-900">
              {done ? 'Profile completed!' : 'Welcome — complete your profile to continue'}
            </h1>
            <p className="mt-1.5 max-w-xl text-[14px] leading-relaxed text-slate-600">
              {done
                ? 'Your profile has been saved. Taking you to your dashboard — your access is set up according to your role and the company settings.'
                : fullName
                  ? `Hi ${fullName} — your account was created by your HR team. Fill in your personal details below to activate your access.`
                  : 'Your account was created by your HR team. Fill in your personal details below to activate your access.'}
            </p>
            {!done && (
              <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-[12px] text-slate-500">
                {employee?.employeeId && (
                  <span>Employee ID: <b className="text-slate-700">{employee.employeeId}</b></span>
                )}
                {employee?.department?.name && (
                  <span>Department: <b className="text-slate-700">{employee.department.name}</b></span>
                )}
                {employee?.designation?.title && (
                  <span>Designation: <b className="text-slate-700">{employee.designation.title}</b></span>
                )}
              </div>
            )}
          </div>

          {/* Body */}
          {loading ? (
            <div className="px-6 py-16 text-center text-[14px] text-slate-500 sm:px-9">Loading your profile…</div>
          ) : (
            <form onSubmit={submit} className="px-6 py-7 sm:px-9">
              {!employee && !done && (
                <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-800">
                  Your login is not linked to an employee record yet. Click Continue below to activate your
                  account — for your personal details, contact your HR team.
                </div>
              )}

              {error && (
                <div className="mb-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] font-medium text-rose-700">
                  {error}
                </div>
              )}

              {!done && (
                <>
                  {/* ─── Personal details ─── */}
                  <div className="mb-3 text-[12px] font-bold uppercase tracking-wide text-slate-400">Personal details</div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field label="Phone number" required error={fieldErrors.phone} icon={<FiPhone className="h-3.5 w-3.5" />}>
                      <input className={inputCls} value={form.phone} onChange={set('phone')} placeholder="e.g. +91 98765 43210" inputMode="tel" />
                    </Field>
                    <Field label="Alternate phone" error={fieldErrors.alternatePhone}>
                      <input className={inputCls} value={form.alternatePhone} onChange={set('alternatePhone')} placeholder="Optional" inputMode="tel" />
                    </Field>
                    <Field label="Personal email" error={fieldErrors.personalEmail}>
                      <input className={inputCls} type="email" value={form.personalEmail} onChange={set('personalEmail')} placeholder="you@personal.com (optional)" />
                    </Field>
                    <Field label="Date of birth" required error={fieldErrors.dateOfBirth} icon={<FiCalendar className="h-3.5 w-3.5" />}>
                      <input className={inputCls} type="date" value={form.dateOfBirth ? form.dateOfBirth.slice(0, 10) : ''} onChange={set('dateOfBirth')} max={new Date().toISOString().slice(0, 10)} />
                    </Field>
                    <Field label="Gender" required error={fieldErrors.gender}>
                      <select className={inputCls} value={form.gender} onChange={set('gender')}>
                        <option value="">Select…</option>
                        {GENDERS.map((g) => <option key={g} value={g}>{g}</option>)}
                      </select>
                    </Field>
                    <Field label="Blood group">
                      <select className={inputCls} value={form.bloodGroup} onChange={set('bloodGroup')}>
                        <option value="">Select…</option>
                        {BLOOD_GROUPS.map((b) => <option key={b} value={b}>{b}</option>)}
                      </select>
                    </Field>
                  </div>

                  {/* ─── Address ─── */}
                  <div className="mb-3 mt-7 text-[12px] font-bold uppercase tracking-wide text-slate-400">Address</div>
                  <Field label="Current address" required error={fieldErrors.address} icon={<FiMapPin className="h-3.5 w-3.5" />}>
                    <textarea className={inputCls + ' min-h-[76px] resize-y'} value={form.address} onChange={set('address')} placeholder="House / street / city / state / PIN" />
                  </Field>

                  {/* ─── Emergency contact ─── */}
                  <div className="mb-3 mt-7 text-[12px] font-bold uppercase tracking-wide text-slate-400">Emergency contact (optional)</div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <Field label="Contact name">
                      <input className={inputCls} value={form.emergencyContactName} onChange={set('emergencyContactName')} placeholder="Full name" />
                    </Field>
                    <Field label="Contact phone" error={fieldErrors.emergencyContactPhone}>
                      <input className={inputCls} value={form.emergencyContactPhone} onChange={set('emergencyContactPhone')} placeholder="Phone number" inputMode="tel" />
                    </Field>
                    <Field label="Relationship">
                      <input className={inputCls} value={form.emergencyContactRelation} onChange={set('emergencyContactRelation')} placeholder="e.g. Parent / Spouse" />
                    </Field>
                  </div>

                  <button
                    type="submit"
                    disabled={saving}
                    className="mt-8 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-green-600 via-emerald-600 to-teal-600 px-6 py-3.5 text-[15px] font-bold text-white shadow-lg shadow-emerald-500/25 transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-70 sm:w-auto sm:min-w-[240px]"
                  >
                    {saving ? 'Saving…' : 'Save & continue to dashboard'}
                  </button>
                  <p className="mt-3 text-[12px] text-slate-500">
                    Your access to the HRMS unlocks right after this — modules and permissions follow your
                    role and the settings configured by your administrator.
                  </p>
                </>
              )}

              {done && (
                <div className="flex flex-col items-center gap-3 py-6 text-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                    <FiCheck className="h-7 w-7" />
                  </span>
                  <div className="text-[15px] font-bold text-slate-900">You&apos;re all set</div>
                  <div className="text-[13px] text-slate-500">Redirecting to your dashboard…</div>
                </div>
              )}

              {!done && employee && (
                <div className="mt-7 flex items-center gap-2 rounded-xl bg-slate-50 px-4 py-3 text-[12px] text-slate-500">
                  <FiUser className="h-3.5 w-3.5 shrink-0" />
                  Official email on record: <b className="text-slate-700">{employee.email || '—'}</b>. Need anything
                  changed here? Ask your HR team.
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
