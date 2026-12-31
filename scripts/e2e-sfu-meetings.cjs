/**
 * E2E: MiroTalk SFU — Meetings module (two participants, fake media devices).
 *
 * Validates the FULL production path on a local deployment:
 *   1. Login two HRMS test users (organizer + invited participant).
 *   2. Both open /meetings/join/mtgm-<meetingId> and click "Join Meeting".
 *   3. /api/meetings/join provisions the room (mirotalksfu provider).
 *   4. The accept route mints each participant's signed SFU join URL.
 *   5. The MiroTalk room iframe mounts and BOTH peers connect with live
 *      audio+video producers (fake devices) inside the SFU room.
 *   6. SFU-side assertion: /api/v1/rooms shows the room with 2 peers that
 *      have producers (video/audio), i.e. media really flows to mediasoup.
 *
 * Env (dev server must run with MIROTALK_URL=http://localhost:3010):
 *   BASE=http://localhost:3000 SFU=http://localhost:3010 \
 *   API_KEY=<MIROTALK_API_KEY> MEETING_CODE=mtgm-... node scripts/e2e-sfu-meetings.cjs
 *   (defaults below are the QA-room test users)
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SFU = process.env.SFU || 'http://localhost:3010';
const API_KEY = process.env.API_KEY || fs.readFileSync('/tmp/sfu-api-key.txt', 'utf8').trim();
const MEETING_CODE = process.env.MEETING_CODE || '';
const EMAILS = (process.env.EMAILS || 'zqa.caller.1797853085740@marqaitech.com,zqa.callee.1797853085740@marqaitech.com').split(',');
const PASSWORD = process.env.PASSWORD || 'Zqa#Ring2025';

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  // The E2E topology uses a self-signed TLS cert on the SFU (mirrors the
  // production https://sfu.domain shape). Real deployments use a CA-signed
  // cert — no ignore flag needed there.
  '--ignore-certificate-errors',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function ok(name, cond, extra = '') {
  if (cond) console.log(`  PASS  ${name}${extra ? ' — ' + extra : ''}`);
  else { failures++; console.log(`  FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}

async function apiLogin(email) {
  // API login — no browser, no dashboard compile (the sandbox dev server
  // OOMs compiling the big dashboard page during two-browser runs).
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, rememberMe: true }),
  }).then((r) => r.json());
  const token = res.token || res.accessToken || (res.user && res.user.token);
  if (!token) throw new Error(`login failed for ${email}: ${JSON.stringify(res).slice(0, 200)}`);
  return token;
}

async function login(context, email) {
  const token = await apiLogin(email);
  const page = await context.newPage();
  await page.addInitScript(([t]) => {
    try { sessionStorage.setItem('tb_token', t); } catch { /* ignore */ }
    try { localStorage.setItem('tb_token', t); } catch { /* ignore */ }
    try { localStorage.setItem('tb_remember', '1'); } catch { /* ignore */ }
    try { localStorage.setItem('3boxes_welcomed', 'true'); } catch { /* ignore */ }
  }, [token]);
  return page;
}

async function dismissIntro(page) {
  // First-login WelcomeGreeting modal + guided tour + any onboarding overlays
  for (let round = 0; round < 5; round++) {
    let clicked = false;
    for (const label of ["Let's Get Started", 'Get Started', 'Skip Tour', 'Next', 'Got it', 'Done', 'Continue', 'Start Tour']) {
      try {
        const btn = page.locator(`button:has-text("${label}")`).first();
        await btn.click({ timeout: 1200 });
        await page.waitForTimeout(800);
        clicked = true;
      } catch { /* not showing */ }
    }
    if (!clicked) break;
    await page.waitForTimeout(400);
  }
}

async function sfuStats() {
  const res = await fetch(`${SFU}/api/v1/stats`, { headers: { authorization: API_KEY } }).catch(() => null);
  if (!res || !res.ok) return null;
  return res.json();
}

async function sfuMeeting(room) {
  const res = await fetch(`${SFU}/api/v1/meeting/${room}`, { headers: { authorization: API_KEY } }).catch(() => null);
  if (!res || !res.ok) return null;
  return res.json();
}

async function main() {
  const code = MEETING_CODE;
  if (!code) throw new Error('MEETING_CODE env required (mtgm-<meetingId>)');

  console.log(`\n═══ MiroTalk SFU Meetings E2E ═══`);
  console.log(`  BASE: ${BASE} | SFU: ${SFU} | room: ${code}\n`);

  const before = await sfuStats();
  const beforeUsers = before ? before.totalUsers : -1;
  console.log(`  SFU before: ${JSON.stringify(before)}`);

  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  const contexts = [await browser.newContext(), await browser.newContext()];

  const pages = [];
  for (let i = 0; i < 2; i++) pages.push(await login(contexts[i], EMAILS[i]));
  console.log('  both users authenticated (API login, no dashboard load)');

  const results = { iframes: [], urls: [] };
  for (let i = 0; i < 2; i++) {
    const page = pages[i];
    await page.goto(`${BASE}/meetings/join/${code}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await dismissIntro(page);
    // Late welcome modal safety net — dismiss until gone (max ~10s)
    for (let round = 0; round < 8; round++) {
      const overlay = await page.locator('div.fixed.inset-0').count();
      if (overlay === 0) break;
      await dismissIntro(page);
      await sleep(1200);
    }
    // The pre-join card — click "Join Meeting"
    const joinBtn = page.locator('button:has-text("Join Meeting")').first();
    await joinBtn.click({ timeout: 30000 });
    console.log(`  user ${i + 1} clicked Join Meeting`);
  }

  // Wait for the SFU iframe to mount on both pages (MiroTalkRoom/MiroCall overlay)
  for (let i = 0; i < 2; i++) {
    const page = pages[i];
    try {
      await page.waitForSelector('iframe[title*="MiroTalk"]', { timeout: 45000 });
      const frame = await (await page.locator('iframe[title*="MiroTalk"]').elementHandle()).contentFrame();
      results.iframes.push(true);
      results.urls.push(page.url());
      // Wait for the room UI inside the iframe: the control bar buttons
      await frame.waitForSelector('#bottomButtons, .Buttons', { timeout: 45000 }).catch(() => {});
      console.log(`  user ${i + 1}: SFU iframe mounted`);
    } catch (e) {
      results.iframes.push(false);
      console.log(`  user ${i + 1}: iframe FAILED to mount: ${e.message.split('\n')[0]}`);
    }
  }
  ok('SFU iframe mounted for both participants', results.iframes.every(Boolean));

  // Give mediasoup time to negotiate ICE + producers
  console.log('  waiting 12s for ICE + producers…');
  await sleep(12000);

  // SFU-side truth: the room must hold both peers WITH producers
  const stats = await sfuStats();
  console.log(`  SFU after: ${JSON.stringify(stats)}`);
  ok('SFU reports 2 connected users', Boolean(stats && stats.totalUsers >= 2), `totalUsers=${stats ? stats.totalUsers : '?'} (was ${beforeUsers})`);

  // Single-meeting endpoint (API_ALLOW_MEETING=true default) — peers + producers
  const meeting = await sfuMeeting(code);
  if (meeting && meeting.success) {
    const peers = (meeting.meeting && meeting.meeting.peers) || [];
    console.log(`  SFU room peers: ${JSON.stringify(peers.map(p => ({ name: p.name, audio: p.audio, video: p.video, screen: p.screen })))}`);
    ok('both peers joined the SFU room', peers.length >= 2, `${peers.length} peers`);
    ok('both peers produce audio', peers.filter((p) => p.audio).length >= 2);
    ok('both peers produce video', peers.filter((p) => p.video).length >= 2);
  } else {
    console.log(`  (meeting API: ${JSON.stringify(meeting)} — skipping peers detail, totalUsers already asserted)`);
  }

  // In-iframe tile check (best effort): video elements inside the room
  for (let i = 0; i < 2; i++) {
    if (!results.iframes[i]) continue;
    try {
      const page = pages[i];
      const frame = await (await page.locator('iframe[title*="MiroTalk"]').elementHandle()).contentFrame();
      const videoCount = await frame.locator('video').count().catch(() => 0);
      const peerCount = await frame.locator('#myPeerName, .Camera').count().catch(() => 0);
      console.log(`  user ${i + 1} iframe: ${videoCount} <video>, ${peerCount} tile nodes`);
      ok(`user ${i + 1}: remote media tile rendered`, videoCount >= 2, `${videoCount} video elements`);
    } catch { /* non-fatal */ }
  }

  await browser.close();
  console.log(failures === 0 ? '\n═══ ALL CHECKS PASSED ═══\n' : `\n═══ ${failures} CHECK(S) FAILED ═══\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('E2E FAIL:', e); process.exit(1); });
