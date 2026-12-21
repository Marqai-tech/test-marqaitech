'use client';

/**
 * DesktopCallAlertsSetup — the "Enable Desktop Call Alerts" setup modal
 * (Feature: Windows desktop call notifications when the HRMS tab/window is
 * CLOSED).
 *
 * Opened from the header's bell-ring button via the `tb3x:open-call-alerts`
 * window event (and mountable anywhere). It is the one-stop surface that:
 *
 *   1. Checks `Notification.permission` and, on Enable, registers /sw.js +
 *      subscribes this browser to incoming-call Web Push (VAPID) and stores
 *      the PushSubscription server-side (per device — multiple browsers per
 *      employee supported).
 *   2. Gets the HRMS INSTALLED as a PWA (display: standalone, start_url "/"):
 *      a real in-modal "Install HRMS App" button when the browser offers
 *      `beforeinstallprompt`, otherwise the exact Chrome/Edge address-bar
 *      steps. The installed app runs its service worker independently of any
 *      tab, which is what lets Windows Action Center ring with every window
 *      closed.
 *   3. Walks the user through Chrome/Edge's
 *      "Continue running background apps when Google Chrome/Edge is closed"
 *      setting (browser Settings → System) — the second half of the
 *      Windows-closed-app delivery story.
 */

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  TbBell, TbBellRinging, TbCheck, TbCircleCheck, TbCircleX, TbDownload,
  TbAlertTriangle, TbX, TbAppWindow, TbSettings,
} from 'react-icons/tb';
import {
  registerIncomingCallPush,
  checkPushConfigured,
  type PushSetupStatus,
} from '@/lib/push-client';

/** Window event that opens this modal (dispatched by the header button). */
export const OPEN_CALL_ALERTS_EVENT = 'tb3x:open-call-alerts';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type PermState = 'granted' | 'denied' | 'default' | 'unsupported';
type SubState = 'unknown' | 'active' | 'inactive';

function detectPlatform(): 'chromium' | 'other' {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  return /Chrome|Edg|Chromium/.test(ua) && !/Android/i.test(ua) ? 'chromium' : 'other';
}

/** One status line — permission / subscription / install state. */
function StatusRow({ ok, label, detail }: { ok: boolean | null; label: string; detail: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg bg-slate-50 px-3 py-2.5">
      {ok === null ? (
        <TbAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
      ) : ok ? (
        <TbCircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
      ) : (
        <TbCircleX className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
      )}
      <div className="min-w-0">
        <p className="text-sm font-semibold text-[#1B1D21]">{label}</p>
        <p className="text-xs leading-relaxed text-[#6E7079]">{detail}</p>
      </div>
    </div>
  );
}

export default function DesktopCallAlertsSetup() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [perm, setPerm] = useState<PermState>('default');
  const [sub, setSub] = useState<SubState>('unknown');
  const [configured, setConfigured] = useState(true);
  const [installed, setInstalled] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const platform = detectPlatform();

  /* ─── Open trigger (header button) + live status refresh ─── */
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_CALL_ALERTS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CALL_ALERTS_EVENT, onOpen);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      if (typeof Notification === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
        setPerm('unsupported');
        setSub('inactive');
        return;
      }
      setPerm(Notification.permission as PermState);
      setConfigured(await checkPushConfigured());
      const reg = await navigator.serviceWorker.getRegistration();
      const subscription = reg ? await reg.pushManager.getSubscription() : null;
      setSub(subscription ? 'active' : 'inactive');
    } catch {
      /* never let the panel crash the app */
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    // Deferred status probe — never synchronously inside the effect body.
    const t = setTimeout(() => { void refreshStatus(); }, 50);
    try {
      const standalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as unknown as { standalone?: boolean }).standalone === true;
      setTimeout(() => setInstalled(standalone), 0);
    } catch { /* ignore */ }
    const onInstallAvailable = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onInstallAvailable);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      clearTimeout(t);
      window.removeEventListener('beforeinstallprompt', onInstallAvailable);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [open, refreshStatus]);

  /* ─── Actions ─── */
  const enable = async () => {
    setBusy(true);
    try {
      const status: PushSetupStatus = await registerIncomingCallPush();
      if (status === 'subscribed') {
        toast.success('Desktop call alerts enabled — calls will ring even with the app closed.');
      } else if (status === 'permission-denied') {
        toast.error('Notification permission is blocked. Allow it from the lock icon in the address bar.');
      } else if (status === 'not-configured') {
        toast.error('Push is not configured on the server yet (VAPID keys missing).');
      } else if (status === 'unsupported') {
        toast.error('This browser does not support Web Push notifications.');
      } else {
        toast.error('Could not enable notifications in this browser.');
      }
    } finally {
      setBusy(false);
      void refreshStatus();
    }
  };

  const installApp = async () => {
    if (installPrompt) {
      try {
        await installPrompt.prompt();
        const { outcome } = await installPrompt.userChoice;
        if (outcome === 'accepted') toast.success('HRMS app installed — desktop call alerts are now stronger.');
        setInstallPrompt(null);
      } catch { /* user dismissed */ }
      return;
    }
    // No beforeinstallprompt — guide the user through the address-bar flow.
    toast('Use the install icon in the browser address bar (steps below).');
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Enable desktop call alerts"
      onClick={() => setOpen(false)}
    >
      <div
        className="max-h-[90vh] w-[min(96vw,560px)] overflow-y-auto rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#5B3FD4]/10">
            <TbBellRinging className="h-5 w-5 text-[#5B3FD4]" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-[#1B1D21]">Enable Desktop Call Alerts</h2>
            <p className="text-xs text-[#6E7079]">Ring in Windows Action Center even when every HRMS window is closed.</p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg p-2 text-[#6E7079] transition-colors hover:bg-slate-100 hover:text-[#1B1D21]"
            aria-label="Close dialog"
          >
            <TbX className="h-4 w-4" />
          </button>
        </div>

        {/* Current status */}
        <div className="flex flex-col gap-2 px-5 pt-4">
          <StatusRow
            ok={perm === 'granted' ? true : perm === 'denied' ? false : null}
            label={`Notifications permission: ${perm === 'unsupported' ? 'unsupported browser' : perm}`}
            detail={perm === 'granted'
              ? 'This browser may show system notifications.'
              : perm === 'denied'
                ? 'Blocked — re-allow from the lock icon in the address bar → Site settings → Notifications.'
                : 'Click “Enable Desktop Call Alerts” below to grant it.'}
          />
          <StatusRow
            ok={configured ? sub === 'active' : false}
            label={sub === 'active' ? 'Call push subscription: active on this device' : 'Call push subscription: not active'}
            detail={sub === 'active'
              ? 'Incoming calls wake this device via Web Push (VAPID).'
              : 'Each browser / device subscribes separately — repeat this on your work laptop.'}
          />
          <StatusRow
            ok={installed}
            label={installed ? 'HRMS installed as an app (PWA)' : 'HRMS app not installed'}
            detail={installed
              ? 'The installed app keeps its service worker alive independently of tabs.'
              : 'Installing the app makes closed-window call alerts far more reliable.'}
          />
        </div>

        {/* Actions */}
        <div className="flex flex-col gap-2.5 px-5 py-4">
          <button
            type="button"
            onClick={() => void enable()}
            disabled={busy || perm === 'unsupported'}
            className="flex items-center justify-center gap-2 rounded-xl bg-[#5B3FD4] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#4C35B8] disabled:opacity-60"
          >
            <TbBell className="h-4 w-4" />
            {busy ? 'Enabling…' : perm === 'granted' && sub === 'active' ? 'Re-check / re-register this device' : 'Enable Desktop Call Alerts'}
          </button>

          {!installed && (
            <button
              type="button"
              onClick={() => void installApp()}
              className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-[#1B1D21] transition-all hover:bg-slate-50"
            >
              <TbDownload className="h-4 w-4" />
              Install HRMS App
            </button>
          )}
        </div>

        {/* Windows setup guide */}
        <div className="mx-5 mb-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <p className="mb-2 flex items-center gap-2 text-sm font-bold text-[#1B1D21]">
            <TbAppWindow className="h-4 w-4 text-[#5B3FD4]" />
            Windows setup (Chrome / Edge) — do both once
          </p>
          <ol className="list-decimal space-y-2.5 pl-5 text-xs leading-relaxed text-[#4B4E58]">
            <li>
              <span className="font-semibold text-[#1B1D21]">Install the HRMS app:</span>{' '}
              click the <TbDownload className="inline h-3 w-3 align-[-1px]" /> install icon at the RIGHT end of the
              Chrome/Edge <span className="font-medium">address bar</span> (or ⋮ menu →
              <span className="font-medium"> Cast, save and share → Install page as app…</span> / <span className="font-medium">Apps → Install this site as an app</span>),
              then confirm <span className="font-medium">Install</span>.
            </li>
            <li>
              <span className="font-semibold text-[#1B1D21]">Let the browser run in the background:</span>{' '}
              open browser <TbSettings className="inline h-3 w-3 align-[-1px]" /> <span className="font-medium">Settings → System</span> and turn ON
              <span className="font-medium"> “Continue running background apps when Google Chrome {platform === 'chromium' ? '' : ''}is closed”</span>{' '}
              (Edge: <span className="font-medium">“Continue running background extensions and apps when Microsoft Edge is closed”</span>).
              With this on, Windows Action Center rings even when ALL HRMS windows are shut.
            </li>
            <li>
              Keep OS notifications allowed for the browser:
              <span className="font-medium"> Windows Settings → System → Notifications</span> → enable notifications for Chrome/Edge.
            </li>
          </ol>
          <p className="mt-3 flex items-center gap-1.5 text-[11px] text-[#6E7079]">
            <TbCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            Incoming calls then pop a persistent <span className="font-medium">Accept / Decline</span> notification with the enterprise ringtone.
          </p>
        </div>
      </div>
    </div>
  );
}
