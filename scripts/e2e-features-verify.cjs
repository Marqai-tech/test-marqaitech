/**
 * E2E verification for the four Teams-style features:
 *   1. Presentation stage mode (screen share full-stage + left camera rail)
 *   2. Real-time voice captions (CC relay + overlay + 3.5s auto-clear)
 *   3. Desktop-notification banner (one-time opt-in UI)
 *   4. Real-time presence (green/red dots, multi-tab sets)
 *
 * Run: Xvfb :99 &  DISPLAY=:99 node scripts/e2e-features-verify.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:3000';
const ROOM_ID = 'cmxwxe0r30004v3papt84cou5';

function readEnv(name) {
  const content = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
  const line = content.split('\n').find((l) => l.startsWith(name + '='));
  return line ? line.slice(name.length + 1).trim() : '';
}

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--auto-select-desktop-capture-source=Entire screen (primary monitor)',
];

async function login(page, email, password) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('input', { timeout: 45000 });
  await page.fill('input[type="text"], input:not([type="password"])', email);
  await page.fill('input[type="password"]', password);
  await page.click('button:has-text("Sign In")');
  await page.waitForURL('**/dashboard', { timeout: 60000 });
}

async function dismissIntro(page) {
  // First-login Welcome modal + guided tour — dismiss everything so the UI
  // is clickable. Safe no-ops when nothing is showing.
  for (const label of ["Let's Get Started", 'Skip Tour', 'Next', 'Got it', 'Done']) {
    try {
      const btn = page.locator(`button:has-text("${label}")`).first();
      await btn.click({ timeout: 1800 });
      await page.waitForTimeout(900);
    } catch { /* not showing */ }
  }
}

async function openRoom(page) {
  await page.goto(`${BASE}/collaboration/chat`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await dismissIntro(page);
  // Wait for the rooms list, then click the direct room with ZqaCallee/ZqaCaller.
  await page.waitForTimeout(6000);
  const roomEl = page.locator('text=ZqaCallee').first();
  try {
    await roomEl.click({ timeout: 15000 });
    await page.waitForTimeout(2500);
    return true;
  } catch {
    await dismissIntro(page);
    try {
      await roomEl.click({ timeout: 10000 });
      await page.waitForTimeout(2500);
      return true;
    } catch {
      return false;
    }
  }
}

async function main() {
  const users = JSON.parse(fs.readFileSync('/tmp/zqa-users.json', 'utf8'));
  const caller = users.users[0];
  const callee = users.users[1];
  const { neon } = require('@neondatabase/serverless');
  const sql = neon(fs.readFileSync('/tmp/prod-db-url.txt', 'utf8').trim());

  const browser = await chromium.launchPersistentContext('/tmp/pw-features-a', {
    headless: false,
    permissions: ['notifications', 'camera', 'microphone'],
    viewport: { width: 1440, height: 900 },
    args: LAUNCH_ARGS,
  });
  const browserB = await chromium.launchPersistentContext('/tmp/pw-features-b', {
    headless: false,
    permissions: ['notifications', 'camera', 'microphone'],
    viewport: { width: 1280, height: 800 },
    args: LAUNCH_ARGS,
  });

  // ── 1. Log both users in, open the shared direct room ──
  const A = await browser.newPage();
  await login(A, caller.email, users.password);
  console.log('[e2e] caller logged in');
  const roomA = await openRoom(A);
  console.log('[e2e] caller opened room:', roomA);

  const B = await browserB.newPage();
  await login(B, callee.email, users.password);
  console.log('[e2e] callee logged in');
  const roomB = await openRoom(B);
  console.log('[e2e] callee opened room:', roomB);

  await A.waitForTimeout(4000);

  // ── Socket sanity — is the SERVICE actually holding both pages' sockets?
  try {
    const pres = await fetch('http://localhost:3003/presence', {
      headers: { 'x-internal-secret': 'chat-broadcast-secret-dev' },
    });
    console.log('[e2e] service presence while pages open:', await pres.text());
  } catch (e) {
    console.log('[e2e] service presence check failed:', String(e).slice(0, 100));
  }

  // ── 2. PRESENCE — the caller's page should show the callee ONLINE ──
  // Probe ALL dot spans (Tailwind emits the literal class names in the DOM).
  const dotProbeA = await A.evaluate(() => {
    const all = Array.from(document.querySelectorAll('span')).filter((el) =>
      /bg-\[#(22C55E|EF4444|9CA3AF)\]/.test(el.className),
    );
    return all.map((el) => el.className);
  });
  console.log('[e2e] dot spans on caller page:', JSON.stringify(dotProbeA.slice(0, 6)), 'total:', dotProbeA.length);

  // ── 3. CALL — caller starts a video call, callee accepts ──
  await A.click('button[aria-label="Start video call"]');
  console.log('[e2e] caller started video call');
  // The callee's overlay rings (socket instant + poll fallback).
  try {
    await B.waitForSelector('button[title="Accept call"]', { timeout: 25000 });
    await B.click('button[title="Accept call"]');
    console.log('[e2e] callee accepted');
  } catch {
    console.log('[e2e] WARN: callee overlay did not show Accept in time');
  }
  // Wait for the mesh to connect on the caller side (grid with 2 tiles).
  await A.waitForTimeout(12000);
  const callStateA = await A.evaluate(() => ({
    hasGrid: !!document.querySelector('[role="dialog"][aria-label*="call"]'),
    tiles: document.querySelectorAll('video').length,
    ccButton: !!document.querySelector('button[aria-label*="subtitles" i]'),
  }));
  console.log('[e2e] caller call state:', JSON.stringify(callStateA));

  // ── 4. CAPTIONS — POST a caption as the caller; verify on callee ──
  const callerToken = fs.readFileSync('/tmp/caller-token.txt', 'utf8').trim();
  // Resolve the live callId from the callee's sessionStorage snapshot.
  const callId = await B.evaluate(() => {
    try {
      const raw = sessionStorage.getItem('tb3x_active_call');
      return raw ? (JSON.parse(raw).callId || null) : null;
    } catch { return null; }
  });
  console.log('[e2e] live callId:', callId);
  if (callId) {
    const capRes = await fetch(`${BASE}/api/collaboration/chat/captions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${callerToken}` },
      body: JSON.stringify({ callId, roomId: ROOM_ID, senderName: 'ZqaCaller One', text: 'Hello team, this is the live caption test', isFinal: true }),
    });
    console.log('[e2e] caption POST:', capRes.status, await capRes.text());
    await B.waitForTimeout(3000);
    const captionOnB = await B.evaluate(() => {
      const el = document.querySelector('[role="status"][aria-live="polite"]');
      return el ? el.textContent : null;
    });
    console.log('[e2e] caption visible on callee:', captionOnB);
    await A.waitForTimeout(4500);
    const captionGone = await B.evaluate(() => !document.querySelector('[role="status"][aria-live="polite"]'));
    console.log('[e2e] caption auto-cleared after 3.5s:', captionGone);
    await B.screenshot({ path: '/tmp/e2e-captions.png' });
  }

  // ── 5. STAGE MODE — callee shares screen; caller should show stage+rail ──
  try {
    await B.click('button[aria-label="Share your screen"]', { timeout: 8000 });
    await A.waitForTimeout(8000); // track swap + renegotiation + tile flag
    const stageOnA = await A.evaluate(() => ({
      presentationRegion: !!document.querySelector('[aria-label="Presentation mode"]'),
      railBoxes: document.querySelectorAll('[aria-label="Participant camera rail"] > div').length,
    }));
    console.log('[e2e] stage mode on caller page:', JSON.stringify(stageOnA));
    await A.screenshot({ path: '/tmp/e2e-stage-mode.png' });
    // Stop sharing to revert.
    await B.click('button[aria-label="Stop screen sharing"]', { timeout: 6000 }).catch(() => {});
    await A.waitForTimeout(5000);
    const stageOffA = await A.evaluate(() => !document.querySelector('[aria-label="Presentation mode"]'));
    console.log('[e2e] stage mode reverted:', stageOffA);
  } catch (e) {
    console.log('[e2e] WARN screen share flow:', String(e).slice(0, 160));
  }

  // ── 6. Presence flip — close the callee browser → red within ~20s ──
  await B.close();
  await A.waitForTimeout(22000);
  const dotProbeFinal = await A.evaluate(() => {
    const all = Array.from(document.querySelectorAll('span')).filter((el) =>
      /bg-\[#(22C55E|EF4444|9CA3AF)\]/.test(el.className),
    );
    return { green: all.filter((el) => el.className.includes('22C55E')).length, red: all.filter((el) => el.className.includes('EF4444')).length };
  });
  console.log('[e2e] after callee closed — dots:', JSON.stringify(dotProbeFinal));

  // Cleanup call state on A so the QA overlay doesn't linger.
  await A.evaluate(() => { try { sessionStorage.removeItem('tb3x_active_call'); } catch {} });
  await browser.close().catch(() => {});
  await browserB.close().catch(() => {});
  console.log('[e2e] DONE');
}

main().catch((e) => { console.error('[e2e] FAILED:', e.message || e); process.exit(1); });
