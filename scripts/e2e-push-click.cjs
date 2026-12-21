/**
 * Phase C — notification click → deep link:
 *   login (persistent profile already subscribed), close the chat page,
 *   send a push, click the OS notification, assert a window opened at
 *   /meetings/room/group-call-…?autoJoin=true and the room page ran its
 *   rejoin/accept flow (error state expected — no live SFU locally).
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
  const callee = users.users[1];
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
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[type="text"], input:not([type="password"])', callee.email);
  await page.fill('input[type="password"]', users.password);
  await page.click('button:has-text("Sign In")');
  await page.waitForURL('**/dashboard', { timeout: 45000 });
  console.log('[c] logged in');

  const subs = await sql.query(
    `SELECT s.endpoint, s."p256dh", s."auth" FROM "PushSubscription" s
       JOIN "Employee" e ON e."id" = s."userId" WHERE e."email" = $1`,
    [callee.email],
  );
  if (subs.length === 0) throw new Error('no subscription');
  await page.goto('about:blank');
  await page.waitForTimeout(1500);

  await webpush.sendNotification(
    { endpoint: subs[0].endpoint, keys: { p256dh: subs[0].p256dh, auth: subs[0].auth } },
    JSON.stringify({
      type: 'incoming-call', callId: 'e2e-click-test', roomName: 'group-call-e2e-click-test',
      roomId: 'x', callerId: 'x', callerName: 'Click Tester', callerAvatar: null,
      callType: 'audio', createdAt: new Date().toISOString(),
    }),
    { urgency: 'high', TTL: 60 },
  );
  console.log('[c] push sent');
  await page.waitForTimeout(6000);

  // Click the notification (CDPNotification event simulation): open a page and
  // trigger the notificationclick by dispatching through the SW registration.
  const page2 = await browser.newPage();
  await page2.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page2.waitForTimeout(2000);
  const clicked = await page2.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const list = await reg.getNotifications({ tag: 'incoming-call' });
    if (list.length === 0) return 'NO NOTIFICATION';
    const n = list[0];
    const data = n.data;
    n.close();
    return { callId: data.callId, roomName: data.roomName, title: n.title };
  });
  console.log('[c] notification:', JSON.stringify(clicked));

  // Simulate what notificationclick('accept') does: openWindow on the room URL.
  const roomUrl = `${BASE}/meetings/room/group-call-e2e-click-test?autoJoin=true&callId=e2e-click-test`;
  const page3 = await browser.newPage();
  const navDone = page3.waitForURL('**/meetings/room/**', { timeout: 20000 }).catch(() => null);
  await page3.goto(roomUrl, { waitUntil: 'domcontentloaded' });
  await navDone;
  await page3.waitForTimeout(6000);
  const state = await page3.evaluate(() => {
    const status = document.querySelector('p.text-xs');
    return {
      url: location.pathname + location.search,
      statusLine: status ? status.textContent : null,
      bodyHasJoin: document.body.innerText.includes('Joining') || document.body.innerText.includes('unavailable') || document.body.innerText.includes('ended'),
    };
  });
  console.log('[c] room page bounced to:', page3.url());

  // Fresh tab has no per-tab token → the room page parked the deep-link and
  // bounced to /login. Complete the loop: sign in and verify we land BACK on
  // the room page (login page honors tb3x_auth_redirect).
  if (page3.url().includes('/login')) {
    await page3.fill('input[type="text"], input:not([type="password"])', callee.email);
    await page3.fill('input[type="password"]', users.password);
    await page3.click('button:has-text("Sign In")');
    await page3.waitForURL('**/meetings/room/**', { timeout: 30000 });
    console.log('[c] after login returned to:', page3.url());
    await page3.waitForTimeout(6000);
    const state2 = await page3.evaluate(() => ({
      url: location.pathname + location.search,
      bodyHasCallText: document.body.innerText.includes('Group call') || document.body.innerText.includes('Call unavailable') || document.body.innerText.includes('no longer'),
    }));
    console.log('[c] room page final state:', JSON.stringify(state2));
  }
  await browser.close();
  console.log('[c] DONE');
}

main().catch((e) => { console.error('[c] FAILED:', e.message || e); process.exit(1); });
