// 3Boxes HRMS Service Worker v1.1
// Enables offline support and auto-updates for the PWA.
// v1.1 — Task 58: bump cache version to force-clear any stale cached
// bundles / login page states that could cause "Failed to fetch" errors
// on the login API for super admin (or any other role).
// v1.2 — Task 80: bump cache version again to guarantee post-deploy
// clients drop any cached assets from before the export-filter fixes.
// v1.3 — Enterprise call alerts: manifest start_url "/", new Teams-style
// WAV ringtones, resilient push notification actions (Accept / Decline).
// v1.4 — Zero-login call accepts: the push payload now carries the
// recipient's own 3-minute callToken joinUrl — Accept opens the live
// meeting DIRECTLY (no login redirect, no stuck loading).
// v1.5 — Issue 6: chat-message desktop notifications. A message sent while
// the recipient is NOT viewing that chat pops a Windows notification
// (title = sender display name, body = preview, tag chat-msg-<senderId>);
// clicking it focuses the existing HRMS tab (navigate-to-chat) or opens
// the conversation deep link directly.

const CACHE_NAME = '3boxes-hrms-v10';
const STATIC_ASSETS = [
  '/login',
  '/icon.png',
  '/apple-icon.png',
  '/favicon.ico',
  '/icons/favicon-32x32.png',
  '/icons/favicon-16x16.png',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/icons/apple-touch-icon.png',
  '/manifest.json',
];

// Install event - cache static assets
self.addEventListener('install', (event) => {
  console.log('[3Boxes SW] Installing service worker v1...');
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[3Boxes SW] Caching static assets');
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('[3Boxes SW] Some assets failed to cache:', err);
        // Don't fail install if some assets can't be cached
        return Promise.resolve();
      });
    })
  );
  // Activate immediately without waiting
  self.skipWaiting();
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  console.log(`[3Boxes SW] Activating service worker ${CACHE_NAME}...`);
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => {
            console.log('[3Boxes SW] Deleting old cache:', name);
            return caches.delete(name);
          })
      );
    })
  );
  // Do not call clients.claim(). Taking control mid-load makes Chrome
  // replace the page with "This page couldn't load".
});

// Fetch event - network-first strategy with cache fallback
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET requests
  if (request.method !== 'GET') return;

  // Never intercept page loads. A failed or empty service-worker response
  // makes Chrome show "This page couldn't load".
  if (request.mode === 'navigate' || request.destination === 'document') return;

  // Skip API calls and authentication - always use network
  if (url.pathname.startsWith('/api/')) return;

  // Skip Next.js bundles and data requests
  if (url.pathname.startsWith('/_next/')) return;

  // For static assets - cache first, network fallback
  if (
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.jpg') ||
    url.pathname.endsWith('.svg') ||
    url.pathname.endsWith('.ico') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js') ||
    url.pathname === '/manifest.json'
  ) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        if (cachedResponse) {
          // Return cache, but also update cache in background
          fetch(request)
            .then((response) => {
              if (response.ok) {
                caches.open(CACHE_NAME).then((cache) => {
                  cache.put(request, response);
                });
              }
            })
            .catch(() => {});
          return cachedResponse;
        }
        // Not in cache, fetch from network
        return fetch(request).then((response) => {
          if (response.ok) {
            const responseClone = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return response;
        });
      })
    );
    return;
  }
});

// Handle messages from the app
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data && event.data.type === 'CLEAR_CACHE') {
    caches.delete(CACHE_NAME).then(() => {
      console.log('[3Boxes SW] Cache cleared');
    });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   INCOMING CALL — Web Push (Issue: ring even when the HRMS tab is closed)
   ═══════════════════════════════════════════════════════════════════════════

   Flow:
     push event (payload: { type:'incoming-call', callId, roomName, roomId,
     callerName, callerAvatar, callType, createdAt, joinUrl? })
       ├─ an HRMS window IS open and ACKs within 1.2s → the in-app incoming
       │  call modal takes over (rings + shows Accept/Decline) — NO OS popup.
       └─ no window (app/tab closed or minimized) → PERSISTENT system
          notification: requireInteraction, ringtone where supported,
          vibration, and "Accept Call" / "Decline" action buttons.
             Accept (or tapping the notification) →
               joinUrl when present (zero-login callToken deep link), else
               clients.openWindow('/meetings/room/<roomName>?autoJoin=true')
             Decline →
               clients.openWindow('/meetings/room/<roomName>?decline=1') */

const CALL_NOTIFICATION_TAG_PREFIX = 'incoming-call';
// Mirrors RINGING_TTL_MS on the server (30s) — auto-dismiss so a missed call
// does not linger on screen for hours.
const CALL_RING_WINDOW_MS = 30_000;
// Issue 6 spec icon — /logo192.png (Windows toast + Action Center)
const NOTIFICATION_ICON = '/logo192.png';
const NOTIFICATION_BADGE = '/icons/icon-192x192.png';

/** Windows Action Center tag — per ROOM so a second call in the same room
 *  replaces the first banner (Teams behavior); renotify re-alerts it. */
function callNotificationTag(data) {
  return `${CALL_NOTIFICATION_TAG_PREFIX}-${data.roomId || data.callId || 'unknown'}`;
}

function callRoomUrl(data, decline) {
  // Zero-login fast path: the payload embeds the RECIPIENT's own
  // callToken deep link (/meetings/room/<room>?callToken=…&callType=…).
  // Accept → open it directly; the room page fast-joins the live MiroTalk
  // meeting and restores the HRMS session with NO login prompt.
  if (!decline && typeof data.joinUrl === 'string' && data.joinUrl.startsWith('/')) {
    return data.joinUrl;
  }
  const room = encodeURIComponent(data.roomName || 'group-call-unknown');
  const params = new URLSearchParams();
  if (data.callId) params.set('callId', data.callId);
  if (!decline) params.set('autoJoin', 'true');
  if (decline) params.set('decline', '1');
  return `/meetings/room/${room}?${params.toString()}`;
}

/**
 * Ask every open HRMS window whether it can show the in-app incoming call
 * modal right now (chat page open + idle). Resolves true as soon as ONE
 * window ACKs; false after the 1.2s grace window with no ACK.
 */
function offerToOpenWindows(payload) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (handled) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(handled);
    };
    const timer = setTimeout(() => done(false), 1200);

    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        if (clientList.length === 0) return done(false);
        for (const client of clientList) {
          try {
            const channel = new MessageChannel();
            channel.port1.onmessage = (event) => {
              if (event.data && event.data.ack === true) done(true);
            };
            client.postMessage({ type: 'incoming-call', payload }, [channel.port2]);
          } catch {
            /* this client is dead — the timeout decides */
          }
        }
      })
      .catch(() => done(false));
  });
}

async function showIncomingCallNotification(data) {
  const callerName = data.callerName || 'Unknown caller';
  const callKind = data.callType === 'video' ? 'Video call' : 'Audio call';
  const options = {
    body: `${callKind} from ${callerName}`,
    icon: NOTIFICATION_ICON,
    badge: NOTIFICATION_BADGE,
    tag: callNotificationTag(data),
    // re-alert when a NEW call replaces the old one under the same tag
    renotify: true,
    // stays on screen until the user accepts / declines / we auto-dismiss
    requireInteraction: true,
    silent: false,
    // Chromium Android honors custom notification sound; desktop Chrome uses
    // the OS default — the Accept page + in-app modal play the full
    // enterprise ringtone (teams-pro-ringtone.wav).
    sound: '/sounds/teams-pro-ringtone.wav',
    vibrate: [300, 100, 300, 100, 300],
    data,
    actions: [
      { action: 'accept', title: 'Accept Call' },
      { action: 'decline', title: 'Decline' },
    ],
  };
  // ISSUE-4 — Windows push title follows the enterprise convention:
  // "Incoming Audio Call from <Full Name>" (callerName is produced by the
  // backend's getEmployeeDisplayName helper — never an email or raw id).
  const title = `Incoming ${callKind} from ${callerName}`;
  await self.registration.showNotification(title, options);

  // Auto-dismiss after the ringing window unless already handled.
  const dismissAt = Date.now() + CALL_RING_WINDOW_MS + 2000;
  await new Promise((resolve) => {
    const tick = async () => {
      try {
        const list = await self.registration.getNotifications({ tag: callNotificationTag(data) });
        const mine = list.filter((n) => n.data && n.data.callId === data.callId);
        if (mine.length === 0) return resolve(); // handled (accepted/declined/closed)
        if (Date.now() >= dismissAt) {
          mine.forEach((n) => n.close());
          return resolve();
        }
      } catch {
        return resolve();
      }
      setTimeout(tick, 2000);
    };
    setTimeout(tick, 2000);
  });
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try { data = { raw: event.data ? event.data.text() : '' }; } catch { data = {}; }
  }
  // ─── Issue 6 — incoming CHAT MESSAGE desktop notification ───
  // Delivered only to recipients who are NOT actively viewing the
  // conversation (the messages API subtracts the realtime service's
  // room viewers / live sockets before firing this push). Fixed spec title
  // "You got a HRMS message" with "<Sender>: <text>" body; clicking it
  // opens the sender's conversation directly.
  // Fires with ZERO HRMS tabs open too — the SW itself shows the toast.
  if (data && data.type === 'new-message' && (data.conversationId || data.senderId)) {
    event.waitUntil((async () => {
      // Issue 6 spec — server sends the fixed title + "<Sender>: <text>" body.
      const title = data.title || 'You got a HRMS message';
      let body = (typeof data.body === 'string' && data.body.trim()) ? data.body.trim() : 'Sent you a message';
      if (data.mentioned) body = `${body} (@mentioned you)`;
      await self.registration.showNotification(title, {
        body,
        icon: NOTIFICATION_ICON,
        badge: NOTIFICATION_BADGE,
        // Windows Action Center groups per SENDER (spec tag hrms-chat-<senderId>)
        // — a burst from one person replaces the previous banner.
        tag: data.tag || `hrms-chat-${data.senderId || data.conversationId || 'unknown'}`,
        renotify: true,
        data,
        // A message is not as demanding as a ringing call — auto-dismiss.
        requireInteraction: false,
        silent: false,
      });
    })());
    return;
  }
  if (!data || data.type !== 'incoming-call' || !data.callId) return; // not a call push
  event.waitUntil(
    (async () => {
      // In-app first (Teams behavior inside an open HRMS); OS notification
      // only when no window handles it (app closed / minimized).
      const handled = await offerToOpenWindows(data);
      if (!handled) await showIncomingCallNotification(data);
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  const data = (notification.data || {});
  notification.close();

  // ─── Issue 6 — chat-message click → straight into the sender's chat ───
  if (data.type === 'new-message' && typeof data.url === 'string' && data.url.startsWith('/')) {
    event.waitUntil((async () => {
      const targetUrl = new URL(data.url, self.location.origin).toString();
      // Focus an already-open HRMS tab and tell it to navigate into the
      // conversation (the chat page listens for 'navigate-to-chat' and
      // selects the conversation from the URL query). No matching tab →
      // open a new one at the deep link.
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const hrmsClient = clientList.find((c) => {
        try {
          const u = new URL(c.url, self.location.origin);
          return u.origin === self.location.origin
            && !u.pathname.startsWith('/meetings/room/');
        } catch { return false; }
      });
      if (hrmsClient && 'focus' in hrmsClient) {
        try {
          await hrmsClient.focus();
          if (hrmsClient.url !== targetUrl) {
            hrmsClient.postMessage({ type: 'navigate-to-chat', url: data.url });
          }
          return;
        } catch { /* fall through to openWindow */ }
      }
      await self.clients.openWindow(targetUrl);
    })());
    return;
  }

  const targetUrl = callRoomUrl(data, event.action === 'decline');

  event.waitUntil(
    (async () => {
      // Reuse an already-open room window if there is one; otherwise launch.
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const roomClient = clientList.find((c) => (c.url || '').includes('/meetings/room/'));
      if (roomClient && 'focus' in roomClient) {
        try {
          await roomClient.focus();
          if (roomClient.url !== new URL(targetUrl, self.location.origin).toString()) {
            roomClient.postMessage({ type: 'navigate-to-call', url: targetUrl, callId: data.callId });
          }
          return;
        } catch { /* fall through to openWindow */ }
      }
      await self.clients.openWindow(targetUrl);
    })(),
  );
});

// The subscription was rotated by the push service — drop the stale row so
// the next app open re-subscribes cleanly (best effort, no auth from SW).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(Promise.resolve());
});

