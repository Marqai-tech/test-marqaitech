/**
 * Web Push (browser) — registers /sw.js and grants a PushSubscription
 * against the HRMS VAPID key so the user can be RUNG even when the app is
 * closed or minimized (Issue 2, Teams-style incoming calls).
 *
 * Call `registerIncomingCallPush()` once per authenticated session (the chat
 * page mounts it; that is where calls are received anyway). Every failure
 * mode is non-fatal: no SW, no PushManager, permission denied, VAPID not
 * configured — the in-app + polling call flow keeps working regardless.
 */
import { getAuthHeaders } from '@/lib/token-storage';

export type PushSetupStatus =
  | 'subscribed'
  | 'unsupported'
  | 'permission-denied'
  | 'not-configured'
  | 'error';

/** Standard Web Push VAPID key is Base64url — convert to the Uint8Array the
 *  PushManager API demands for applicationServerKey. */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

/**
 * Register /sw.js + subscribe this browser to incoming-call pushes and store
 * the subscription server-side. Safe to call repeatedly (upsert).
 */
export async function registerIncomingCallPush(): Promise<PushSetupStatus> {
  try {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      return 'unsupported';
    }
    // Web Push requires a secure context (HTTPS — true on Vercel, localhost).
    if (!window.isSecureContext) return 'unsupported';

    // 1. The service worker (already globally registered at /sw.js by
    //    ServiceWorkerRegistration) — wait for it to be READY, not just
    //    registering, or pushManager.subscribe fails on first visit.
    const registration = await navigator.serviceWorker.ready;
    if (!registration || !registration.pushManager) return 'unsupported';

    // 2. Ask the backend for the VAPID public key. Not configured → skip
    //    silently (the call flow still works in-app).
    const cfgRes = await fetch('/api/push/config', { headers: getAuthHeaders() });
    if (!cfgRes.ok) return 'error';
    const cfg = (await cfgRes.json()) as { publicKey?: string | null; pushEnabled?: boolean };
    if (!cfg.pushEnabled || !cfg.publicKey) return 'not-configured';

    // 3. Permission. Ask only when undecided; never nag on 'denied'. The
    //    authoritative gate is pushManager.subscribe itself — it throws
    //    NotAllowedError when permission is denied, which maps to
    //    'permission-denied' below. (Querying the Permissions API instead of
    //    trusting Notification.permission also avoids the headless-Chromium
    //    quirk where the static reports 'denied' while the browser-level
    //    grant is 'granted'.)
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        await Notification.requestPermission();
      }
    } catch { /* ignore — subscribe decides */ }

    // 4. Subscribe (reuses the existing subscription when the key matches).
    const applicationServerKey = urlBase64ToUint8Array(cfg.publicKey);
    let subscription: PushSubscription;
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    } catch (err) {
      if ((err as { name?: string }).name === 'NotAllowedError') return 'permission-denied';
      return 'error';
    }
    const json = subscription.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return 'error';

    // 5. Persist per user (upsert — re-subscription just refreshes keys).
    const saveRes = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
    });
    return saveRes.ok ? 'subscribed' : 'error';
  } catch {
    return 'error';
  }
}

/** Best-effort unsubscribe — used before sign-out so dead endpoints do not pile up. */
export async function unregisterIncomingCallPush(): Promise<void> {
  try {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }).catch(() => null);
    await subscription.unsubscribe().catch(() => null);
  } catch {
    /* non-fatal */
  }
}

/**
 * Cheap probe — does the backend have VAPID keys configured (i.e. can this
 * deployment push at all)? Used by the opt-in banner before it offers the
 * permission prompt. No subscription side effects.
 */
export async function checkPushConfigured(): Promise<boolean> {
  try {
    if (typeof window === 'undefined') return false;
    const token = localStorage.getItem('tb_token');
    if (!token) return false;
    const res = await fetch('/api/push/config', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return false;
    const cfg = (await res.json()) as { pushEnabled?: boolean; publicKey?: string | null };
    return Boolean(cfg.pushEnabled && cfg.publicKey);
  } catch {
    return false;
  }
}
