/**
 * End-to-end Web Push verification (real Chromium + Xvfb, real push service):
 *   1. Login as the QA callee; open /collaboration/chat.
 *   2. Diagnose the app's auto-registration flow step by step.
 *   3. Read the subscription from the DB and send a REAL incoming-call push.
 *   Phase A — chat page OPEN:  in-app modal (no OS popup).
 *   Phase B — page closed:     persistent OS notification (Accept/Decline).
 * Run under Xvfb:  Xvfb :99 &  DISPLAY=:99 node scripts/e2e-push-verify.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:3000';

function readEnv(name) {
  const content = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
  const line = content.split('\n').find((l) => l.startsWith(name + '='));
  return line ? line.slice(name.length + 1).trim() : '';
}

async function main() {
  const users = JSON.parse(fs.readFileSync('/tmp/zqa-users.json', 'utf8'));
  const callee = users.users[1]; // zqa.callee

  const { neon } = require('@neondatabase/serverless');
  const sql = neon(fs.readFileSync('/tmp/prod-db-url.txt', 'utf8').trim());
  const webpush = require('web-push');
  webpush.setVapidDetails('mailto:hrms@3boxes.example', readEnv('VAPID_PUBLIC_KEY'), readEnv('VAPID_PRIVATE_KEY'));

  const browser = await chromium.launchPersistentContext('/tmp/pw-push-profile', {
    headless: false,
    permissions: ['notifications', 'camera', 'microphone'],
    viewport: { width: 1440, height: 900 },
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 220)));
  page.on('console', (m) => {
    const t = m.text();
    if (t.includes('SW registered') || t.toLowerCase().includes('push')) console.log('[console]', t.slice(0, 160));
  });

  // ── 1. Login through the UI ──
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[type="text"], input:not([type="password"])', callee.email);
  await page.fill('input[type="password"]', users.password);
  await page.click('button:has-text("Sign In")');
  await page.waitForURL('**/dashboard', { timeout: 45000 });
  console.log('[e2e] logged in as', callee.email);

  // ── 2. Open chat ──
  await page.goto(`${BASE}/collaboration/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(10000);

  // ── 3. Diagnostics: did the app auto-register? ──
  const diag = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const token = localStorage.getItem('tb_token') || sessionStorage.getItem('tb_token');
    const permQ = (await navigator.permissions.query({ name: 'notifications' })).state;
    let cfg = null, cfgErr = null;
    try {
      cfg = await fetch('/api/push/config', { headers: token ? { Authorization: `Bearer ${token}` } : {} }).then(r => r.json());
    } catch (e) { cfgErr = String(e); }
    // manual subscribe (same as the app) to isolate failures
    let sub = null, subErr = null;
    if (cfg && cfg.publicKey) {
      try {
        const b64 = cfg.publicKey.replace(/-/g, '+').replace(/_/g, '/');
        const key = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), c => c.charCodeAt(0));
        sub = (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })).toJSON();
      } catch (e) { subErr = String(e && e.message || e); }
    }
    // persist it exactly like the app does
    let saved = null;
    if (sub) {
      saved = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys }),
      }).then(r => r.status).catch(() => 'network');
    }
    return { permQ, hasToken: Boolean(token), cfg, cfgErr, subEndpoint: sub ? sub.endpoint.slice(0, 50) : null, subErr, savedStatus: saved };
  });
  console.log('[e2e] diag:', JSON.stringify(diag, null, 1));

  // ── 4. Subscriptions in DB? ──
  await page.waitForTimeout(1500);
  const subs = await sql.query(
    `SELECT s.endpoint, s."p256dh", s."auth" FROM "PushSubscription" s
       JOIN "Employee" e ON e."id" = s."userId" WHERE e."email" = $1`,
    [callee.email],
  );
  console.log('[e2e] stored subscriptions for callee:', subs.length);
  if (subs.length === 0) throw new Error('No push subscription stored');

  const payload = {
    type: 'incoming-call',
    callId: 'e2e-push-test',
    roomName: 'group-call-e2e-push-test',
    roomId: 'e2e-none',
    callerId: 'e2e-caller',
    callerName: 'E2E Caller',
    callerAvatar: null,
    callType: 'video',
    createdAt: new Date().toISOString(),
  };
  const subJson = { endpoint: subs[0].endpoint, keys: { p256dh: subs[0].p256dh, auth: subs[0].auth } };

  // ── Phase A: page OPEN → in-app modal ──
  await webpush.sendNotification(subJson, JSON.stringify(payload), { urgency: 'high', TTL: 60 });
  console.log('[e2e] push A accepted by the push service');
  await page.waitForTimeout(6000);
  const modal = await page.evaluate(() => {
    const dlg = document.querySelector('[role="dialog"][aria-label*="video call"], [role="dialog"][aria-label*="audio call"]');
    return dlg ? (dlg.getAttribute('aria-label') || 'dialog') : null;
  });
  const osWhileOpen = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return (await reg.getNotifications()).map((n) => ({ title: n.title, data: n.data && n.data.callId }));
  });
  console.log('[e2e] Phase A in-app modal:', modal || 'NOT FOUND', '| OS notifs while page open:', osWhileOpen.length);

  // ── Phase B: page closed → OS notification ──
  await page.goto('about:blank');
  await page.waitForTimeout(2500);
  await webpush.sendNotification(subJson, JSON.stringify({ ...payload, callId: 'e2e-push-test-b' }), { urgency: 'high', TTL: 60 });
  console.log('[e2e] push B accepted by the push service');
  await page.waitForTimeout(7000);

  const page2 = await browser.newPage();
  await page2.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page2.waitForTimeout(2500);
  const notifs = await page2.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return [{ error: 'no registration' }];
    return (await reg.getNotifications()).map((n) => ({
      title: n.title,
      tag: n.tag,
      requireInteraction: n.requireInteraction,
      actions: (n.actions || []).map((a) => a.title),
      data: { callId: n.data && n.data.callId, roomName: n.data && n.data.roomName },
    }));
  });
  console.log('[e2e] Phase B OS notifications:', JSON.stringify(notifs, null, 1));
  fs.writeFileSync('/tmp/e2e-notifs.json', JSON.stringify(notifs, null, 2));

  console.log('[e2e] page errors:', pageErrors.length ? pageErrors : 'none');
  await browser.close();
  console.log('[e2e] DONE');
}

main().catch((e) => { console.error('[e2e] FAILED:', e.message || e); process.exit(1); });
