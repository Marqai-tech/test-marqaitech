'use client';
/**
 * BUG_352 — Set New Password (first login with temporary credentials).
 *
 * When HR creates an employee, the credentials email carries a temporary
 * password (Settings > Login Credentials → validity 24h / 48h / 7 days).
 * On the FIRST login with that temporary password the employee is forced
 * here to set a real password before the app can be used:
 *
 *   login (mustChangePassword=true) → /set-new-password → change-password API
 *   → flag cleared → continue to the onboarding portal / dashboard.
 *
 * The temporary password typed on the login screen is stashed in
 * sessionStorage (`tb_temp_password`) and pre-filled below so the employee
 * only chooses a new password. After a successful change the session
 * continues exactly like a normal login.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FiLock, FiEye, FiEyeOff, FiShield, FiCheckCircle } from 'react-icons/fi';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import '@/lib/token-storage';
import { getToken } from '@/lib/token-storage';
import { homeHrefForRole } from '@/lib/roleAccess';

export default function SetNewPasswordPage() {
  const router = useRouter();
  const { user, token, fetchUser } = useAuthStore();

  const [ready, setReady] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCur, setShowCur] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConf, setShowConf] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  // Auth gate — the employee just logged in, so a token must exist.
  // FIX (live bug): the gate used to read `(window as any).getToken?.()` — a
  // global that is NEVER assigned anywhere — so after a page refresh or a
  // hard navigation the gate saw no token and bounced the joiner back to
  // /login in a loop (login → set-new-password → login …). Read the real
  // per-tab token from the token-storage module instead.
  useEffect(() => {
    let t: string | null = null;
    try { t = getToken(); } catch { /* ignore */ }
    if (!t && token) t = token;
    if (!t) {
      router.replace('/login');
      return;
    }
    // Pre-fill the temporary password captured on the login screen.
    try {
      const temp = sessionStorage.getItem('tb_temp_password');
      if (temp) setCurrentPassword(temp);
    } catch { /* ignore */ }
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rules = [
    { ok: newPassword.length >= 8, label: 'At least 8 characters' },
    { ok: /[A-Z]/.test(newPassword), label: 'One uppercase letter' },
    { ok: /[0-9]/.test(newPassword), label: 'One number' },
    { ok: /[^A-Za-z0-9]/.test(newPassword), label: 'One special character' },
  ];
  const allRulesOk = rules.every(r => r.ok);
  const matchOk = confirmPassword.length > 0 && newPassword === confirmPassword;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) { toast.error('Enter the temporary password from your email'); return; }
    if (!allRulesOk) { toast.error('The new password does not meet all the rules yet'); return; }
    if (newPassword === currentPassword) { toast.error('The new password must be different from the temporary one'); return; }
    if (!matchOk) { toast.error('New password and confirmation do not match'); return; }
    setSubmitting(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      try {
        const t = getToken();
        if (t) headers['Authorization'] = `Bearer ${t}`;
      } catch { /* ignore */ }
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers,
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'Could not set the new password');
        return;
      }
      try { sessionStorage.removeItem('tb_temp_password'); } catch { /* ignore */ }
      setDone(true);
      toast.success('Password updated — welcome aboard!');
      // Refresh the stored user (clears mustChangePassword) then continue.
      await fetchUser().catch(() => null);
      const role = useAuthStore.getState().user?.role;
      setTimeout(() => {
        // Joiners still have onboarding to complete → the portal / dashboard
        // gating decides where they land.
        if (role && role !== 'super_admin' && ['employee', 'manager', 'hr_executive', 'hr_admin'].includes(role)) {
          router.replace('/onboarding-portal');
        } else {
          router.replace(role ? homeHrefForRole(role) : '/dashboard');
        }
      }, 900);
    } catch {
      toast.error('Network error — please try again');
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-50 via-white to-slate-100 p-6">
        <div className="bg-white rounded-2xl shadow-xl border border-slate-200 p-8 max-w-md w-full text-center">
          <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto mb-4">
            <FiCheckCircle size={30} />
          </div>
          <h1 className="text-xl font-bold text-slate-800">Password updated</h1>
          <p className="text-slate-500 text-sm mt-2">Your new password is active. Taking you to your onboarding…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-50 via-white to-slate-100 p-6">
      <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-md overflow-hidden">
        <div className="bg-emerald-900 text-white px-7 py-5">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center"><FiShield size={20} /></span>
            <div>
              <h1 className="text-lg font-bold leading-tight">Set your new password</h1>
              <p className="text-emerald-100 text-xs mt-0.5">Security step · first sign-in with HR-issued credentials</p>
            </div>
          </div>
        </div>

        <form onSubmit={submit} className="px-7 py-6 space-y-4">
          <p className="text-slate-600 text-sm leading-relaxed">
            Welcome{user?.name ? `, ${user.name.split(' ')[0]}` : ''}! Your account was created with a
            temporary password. Choose a strong new password — you will use it every time you sign in.
          </p>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wide">Temporary password</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"><FiLock size={16} /></span>
              <input
                type={showCur ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="From your login email"
                className="w-full pl-9 pr-10 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
              />
              <button type="button" onClick={() => setShowCur(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" aria-label="Toggle temporary password visibility">
                {showCur ? <FiEyeOff size={16} /> : <FiEye size={16} />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wide">New password</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"><FiLock size={16} /></span>
              <input
                type={showNew ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Choose a strong password"
                className="w-full pl-9 pr-10 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
              />
              <button type="button" onClick={() => setShowNew(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" aria-label="Toggle new password visibility">
                {showNew ? <FiEyeOff size={16} /> : <FiEye size={16} />}
              </button>
            </div>
            <ul className="mt-2.5 grid grid-cols-1 gap-1">
              {rules.map((r) => (
                <li key={r.label} className={`text-xs flex items-center gap-1.5 ${r.ok ? 'text-emerald-600' : 'text-slate-400'}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${r.ok ? 'bg-emerald-500' : 'bg-slate-300'}`} />{r.label}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wide">Confirm new password</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"><FiLock size={16} /></span>
              <input
                type={showConf ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter the new password"
                className={`w-full pl-9 pr-10 py-2.5 rounded-lg border text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 ${confirmPassword && !matchOk ? 'border-red-300' : 'border-slate-300'}`}
              />
              <button type="button" onClick={() => setShowConf(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" aria-label="Toggle confirm password visibility">
                {showConf ? <FiEyeOff size={16} /> : <FiEye size={16} />}
              </button>
            </div>
            {confirmPassword && !matchOk && <p className="text-xs text-red-500 mt-1.5">Passwords do not match</p>}
          </div>

          <button
            type="submit"
            disabled={submitting || !ready}
            className="w-full mt-2 py-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
          >
            {submitting ? 'Updating…' : 'Set password & continue'}
          </button>
          <p className="text-[11px] text-slate-400 text-center">Your temporary password stops working after the validity HR set (24 h – 7 days).</p>
        </form>
      </div>
    </div>
  );
}
