/**
 * E2E scenario pack #3: THREE participants in one MiroTalk SFU meeting.
 * Validates the SFU fan-out (mediasoup router consumers): with 3 peers, every
 * participant receives BOTH remote streams (2 remote tiles + own = 3+ videos
 * per room) and the SFU reports 3 connected users in ONE room.
 *
 * Env: EMAILS (comma-separated, 3 emails), PASSWORD, MEETING_CODE optional
 * (auto-creates a meeting as the first user).
 */
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SFU = process.env.SFU || 'http://localhost:3010';
const API_KEY = process.env.API_KEY || require('fs').readFileSync('/tmp/sfu-api-key.txt', 'utf8').trim();
const PASSWORD = process.env.PASSWORD || 'Zqa#Ring2025';
// Third peer: /tmp/zqa-third.json ({ email, employeeId }) — created by
// scripts/qa-create-call-users.cjs-style insert (User+Employee, role employee,
// tenant 3boxes-recruitment-qa), or pass THIRD_EMAIL/THIRD_EMPLOYEE_ID envs.
let THIRD = { email: process.env.THIRD_EMAIL || '', employeeId: process.env.THIRD_EMPLOYEE_ID || '' };
if (!THIRD.email && fs.existsSync('/tmp/zqa-third.json')) {
  THIRD = JSON.parse(fs.readFileSync('/tmp/zqa-third.json', 'utf8'));
}
if (!THIRD.email || !THIRD.employeeId) {
  console.error('Missing third peer — create a QA user and pass THIRD_EMAIL + THIRD_EMPLOYEE_ID (or write /tmp/zqa-third.json).');
  process.exit(1);
}
const EMAILS = (process.env.EMAILS ||
  `zqa.caller.1797853085740@marqaitech.com,zqa.callee.1797853085740@marqaitech.com,${THIRD.email}`).split(',');

const LAUNCH_ARGS = [
  '--no-sandbox', '--disable-dev-shm-usage',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required', '--ignore-certificate-errors', '--disable-gpu', '--renderer-process-limit=4',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function ok(name, cond, extra = '') {
  if (cond) console.log(`  PASS  ${name}${extra ? ' — ' + extra : ''}`);
  else { failures++; console.log(`  FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}

async function dismissIntro(page) {
  for (let round = 0; round < 5; round++) {
    let clicked = false;
    for (const label of ["Let's Get Started", 'Get Started', 'Skip Tour', 'Next', 'Got it', 'Done', 'Continue', 'Start Tour']) {
      try {
        const btn = page.locator(`button:has-text("${label}")`).first();
        await btn.click({ timeout: 1000 });
        await page.waitForTimeout(600);
        clicked = true;
      } catch { /* not showing */ }
    }
    if (!clicked) break;
    await page.waitForTimeout(300);
  }
}

async function apiLogin(email) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, rememberMe: true }),
  }).then((r) => r.json());
  const token = res.token || res.accessToken;
  if (!token) throw new Error('login failed for ' + email);
  return token;
}

async function main() {
  console.log(`\n═══ SFU scenario #3: three participants ═══\n`);

  const token0 = await apiLogin(EMAILS[0]);
  // meeting with 2 invited participants (+ organizer = 3)
  const created = await fetch(`${BASE}/api/meetings/meetings`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token0}` },
    body: JSON.stringify({
      title: `3P Room ${Date.now() % 100000}`, description: 'three-peer test',
      date: new Date().toISOString().slice(0, 10), startTime: '10:00', endTime: '11:00',
      type: 'online',
      participantIds: ['emp-zqa-1797853085740-zqacallee', THIRD.employeeId],
    }),
  }).then((r) => r.json());
  if (!created.meeting) throw new Error('meeting create failed');
  const code = `mtgm-${created.meeting.id}`;
  console.log(`  meeting: ${code} (organizer + 2 participants)`);

  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  const pages = [];
  for (let i = 0; i < EMAILS.length; i++) {
    const email = EMAILS[i];
    const token = await apiLogin(email);
    // Peers 1-2: full HRMS join page (auth → join API → accept → iframe).
    // Peer 3: mint the SFU join URL via the SAME authenticated accept API and
    // load it directly (identical SFU room/protocol — the sandbox cannot hold
    // three full HRMS pages + dev server + SFU without OOM).
    if (i < 2) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.addInitScript(([t]) => {
        try { sessionStorage.setItem('tb_token', t); } catch {}
        try { localStorage.setItem('tb_token', t); } catch {}
        try { localStorage.setItem('tb_remember', '1'); } catch {}
        try { localStorage.setItem('3boxes_welcomed', 'true'); } catch {}
        try { sessionStorage.removeItem('tb3x_active_call'); } catch {}
      }, [token]);
      await page.goto(`${BASE}/meetings/join/${code}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(1200);
      await dismissIntro(page);
      for (let round = 0; round < 8; round++) {
        const overlay = await page.locator('div.fixed.inset-0').count();
        if (overlay === 0) break;
        await dismissIntro(page);
        await sleep(1000);
      }
      await page.locator('button:has-text("Join Meeting")').first().click({ timeout: 25000 });
      await page.waitForSelector('iframe[title*="MiroTalk"]', { timeout: 45000 });
      pages.push(page);
      console.log(`  ${email.split('@')[0]} joined (HRMS join page)`);
    } else {
      // Resolve the call id for this meeting, then mint peer 3's own URL
      const jr = await fetch(`${BASE}/api/meetings/join`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ room: code }),
      }).then((r) => r.json());
      if (!jr.callId) throw new Error('join API failed for peer 3: ' + JSON.stringify(jr).slice(0, 150));
      const ar = await fetch(`${BASE}/api/collaboration/chat/calls/${jr.callId}/accept`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: '{}',
      }).then((r) => r.json());
      const url = ar.call && ar.call.meetingUrl;
      if (!url) throw new Error('accept API returned no meetingUrl for peer 3');
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForSelector('#bottomButtons, .Buttons, video', { timeout: 45000 }).catch(() => {});
      pages.push(page);
      console.log(`  ${email.split('@')[0]} joined (direct SFU URL via accept API)`);
    }
    await sleep(1500);
  }

  console.log('  waiting 14s for ICE + fan-out…');
  await sleep(14000);

  const stats = await fetch(`${SFU}/api/v1/stats`, { headers: { authorization: API_KEY } }).then((r) => r.json());
  console.log(`  SFU stats: ${JSON.stringify(stats)}`);
  ok('one room holds all three participants', stats.totalRooms === 1 && stats.totalUsers === 3, `rooms=${stats.totalRooms} users=${stats.totalUsers}`);

  for (let i = 0; i < pages.length; i++) {
    const isDirect = i >= 2;
    const videos = isDirect
      ? await pages[i].locator('video').count().catch(() => 0)
      : await (await pages[i].locator('iframe[title*="MiroTalk"]').elementHandle()).contentFrame().then((f) => f.locator('video').count()).catch(() => 0);
    console.log(`  participant ${i + 1}: ${videos} video elements`);
    ok(`participant ${i + 1} receives both remote streams`, videos >= 5, `${videos} videos`);
  }

  await browser.close();
  console.log(failures === 0 ? '\n═══ THREE-PERSON MEETING PASSED ═══\n' : `\n═══ ${failures} CHECK(S) FAILED ═══\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('E2E FAIL:', e); process.exit(1); });
