'use client';

/**
 * CallNotificationsBanner — the ONE-TIME desktop-notification opt-in for
 * incoming calls (Issue: Windows Action Center popup + ringtone even when
 * the HRMS tab/app is closed).
 *
 * Shows a slim dismissible bar under the dashboard header while:
 *   - the Web Push subscription has not been granted yet, and
 *   - the user has not dismissed it ("Not now").
 *
 * On "Enable": registers /sw.js + subscribes this browser for incoming-call
 * pushes (VAPID) and stores the subscription server-side (per device —
 * multiple browsers/devices per employee are supported).
 *
 * The fine print covers Chrome/Edge's
 * "Continue running background apps when closed" setting (Windows →
 * browser profile icon → Settings → System) so pushes arrive even when every
 * HRMS window is closed.
 */

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { TbBell, TbX } from 'react-icons/tb';
import { registerIncomingCallPush, checkPushConfigured, type PushSetupStatus } from '@/lib/push-client';

const DISMISS_KEY = 'tb3x_call_push_banner';

export default function CallNotificationsBanner() {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const evaluate = async () => {
      try {
        if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
        if (localStorage.getItem(DISMISS_KEY) === 'dismissed') return;
        // Already granted + subscribed → nothing to ask.
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg && (await reg.pushManager.getSubscription())) return;
        }
        const vapid = await checkPushConfigured();
        if (cancelled) return;
        // Show the banner only when the backend can actually push.
        if (vapid) setVisible(true);
      } catch {
        /* never let the banner break the page */
      }
    };
    const t = setTimeout(evaluate, 3500); // let the app settle first
    return () => { cancelled = true; clearTimeout(t); };
  }, []);

  if (!visible) return null;

  const enable = async () => {
    setBusy(true);
    try {
      const status: PushSetupStatus = await registerIncomingCallPush();
      if (status === 'subscribed') {
        toast.success('Desktop notifications enabled — you will hear incoming calls even with the app closed.');
        setVisible(false);
      } else if (status === 'permission-denied') {
        toast.error('Notification permission is blocked. Allow it from the lock icon in the address bar.');
        localStorage.setItem(DISMISS_KEY, 'dismissed');
        setVisible(false);
      } else if (status === 'not-configured') {
        toast.error('Push notifications are not configured on the server yet.');
        localStorage.setItem(DISMISS_KEY, 'dismissed');
        setVisible(false);
      } else {
        toast.error('Could not enable notifications in this browser.');
      }
    } finally {
      setBusy(false);
    }
  };

  const notNow = () => {
    localStorage.setItem(DISMISS_KEY, 'dismissed');
    setVisible(false);
  };

  return (
    <div
      className="fixed left-1/2 top-16 z-[90] flex w-[min(94vw,720px)] -translate-x-1/2 items-center gap-3 rounded-xl border border-[#EDEBE9] bg-white px-4 py-3 shadow-2xl"
      role="alert"
      aria-label="Enable desktop call notifications"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#5B3FD4]/10">
        <TbBell className="h-5 w-5 text-[#5B3FD4]" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-[#1B1D21]">Never miss a call — enable desktop notifications</p>
        <p className="mt-0.5 text-xs leading-relaxed text-[#6E7079]">
          Rings + shows an Accept / Decline popup even when the HRMS tab is closed.
          <span className="hidden sm:inline"> On Chrome/Edge (Windows) also turn on
          <span className="font-medium text-[#1B1D21]"> “Continue running background apps when closed”</span> in browser Settings → System so calls ring with all windows shut.</span>
        </p>
      </div>
      <button
        type="button"
        onClick={() => void enable()}
        disabled={busy}
        className="shrink-0 rounded-xl bg-[#5B3FD4] px-4 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#4C35B8] disabled:opacity-60"
      >
        {busy ? 'Enabling…' : 'Enable'}
      </button>
      <button
        type="button"
        onClick={notNow}
        className="shrink-0 rounded-lg p-2 text-[#6E7079] transition-colors hover:bg-slate-100 hover:text-[#1B1D21]"
        title="Not now"
        aria-label="Dismiss notification banner"
      >
        <TbX className="h-4 w-4" />
      </button>
    </div>
  );
}
