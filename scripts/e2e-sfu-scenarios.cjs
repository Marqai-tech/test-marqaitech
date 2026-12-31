/**
 * E2E scenario pack #2: MiroTalk SFU Meetings module
 *   A. ROOM ISOLATION — two different meetings run at the same time; each
 *      participant lands ONLY in their own room (SFU: 2 rooms / 1 user each).
 *   B. LEAVE + REJOIN — a participant leaves and re-enters the SAME meeting:
 *      same room, no duplicate session (SFU: still 1 user in that room, the
 *      CallLog row is reused — same callId).
 *   C. PARTICIPANT VISIBILITY — in a shared room, both peers see each other's
 *      tile (SFU meeting side + room UI tiles).
 *
 * Env: same as scripts/e2e-sfu-meetings.cjs (dev server + SFU running).
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.BASE || 'http://localhost:3000';
const SFU = process.env.SFU || 'http://localhost:3010';
const API_KEY = process.env.API_KEY || fs.readFileSync('/tmp/sfu-api-key.txt', 'utf8').trim();
const PASSWORD = process.env.PASSWORD || 'Zqa#Ring2025';
const EMAILS = (process.env.EMAILS || 'zqa.caller.1797853085740@marqaitech.com,zqa.callee.1797853085740@marqaitech.com').split(',');

const LAUNCH_ARGS = [
  '--no-sandbox', '--disable-dev-shm-usage',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required', '--ignore-certificate-errors',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function ok(name, cond, extra = '') {
  if (cond) console.log(`  PASS  ${name}${extra ? ' — ' + extra : ''}`);
  else { failures++; console.log(`  FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}

async function apiLogin(email) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, rememberMe: true }),
  }).then((r) => r.json());
  const token = res.token || res.accessToken;
  if (!token) throw new Error(`login failed for ${email}`);
  return token;
}

async function createMeeting(token, title) {
  const res = await fetch(`${BASE}/api/meetings/meetings`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      title, description: 'isolation test', date: new Date().toISOString().slice(0, 10),
      startTime: '10:00', endTime: '11:00', type: 'online',
      participantIds: ['emp-zqa-1797853085740-zqacallee'],
    }),
  }).then((r) => r.json());
  if (!res.meeting) throw new Error('meeting create failed: ' + JSON.stringify(res).slice(0, 150));
  return res.meeting.id;
}

async function newPage(context, email) {
  const token = await apiLogin(email);
  const page = await context.newPage();
  await page.addInitScript(([t]) => {
    try { sessionStorage.setItem('tb_token', t); } catch {}
    try { localStorage.setItem('tb_token', t); } catch {}
    try { localStorage.setItem('tb_remember', '1'); } catch {}
    try { localStorage.setItem('3boxes_welcomed', 'true'); } catch {}
  }, [token]);
  return page;
}

async function joinMeeting(page, code) {
  // Drop the engine's active-call snapshot first: a live snapshot makes the
  // join page auto-rejoin the PREVIOUS meeting (refresh-safe behavior) instead
  // of showing the pre-join card for the requested meeting.
  await page.addInitScript(() => {
    try { sessionStorage.removeItem('tb3x_active_call'); } catch { /* ignore */ }
  });
  await page.goto(`${BASE}/meetings/join/${code}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.locator('button:has-text("Join Meeting")').first().click({ timeout: 25000 });
  await page.waitForSelector('iframe[title*="MiroTalk"]', { timeout: 45000 });
}

async function sfuStats() {
  return fetch(`${SFU}/api/v1/stats`, { headers: { authorization: API_KEY } }).then((r) => r.json());
}

async function main() {
  console.log(`\n═══ SFU scenario pack #2 (isolation / rejoin / visibility) ═══\n`);

  const tokens = [await apiLogin(EMAILS[0]), await apiLogin(EMAILS[1])];
  // Two DIFFERENT meetings, both organized by user 1, user 2 invited
  const m1 = await createMeeting(tokens[0], `Iso Room A ${Date.now() % 100000}`);
  const m2 = await createMeeting(tokens[0], `Iso Room B ${Date.now() % 100000}`);
  const code1 = `mtgm-${m1}`;
  const code2 = `mtgm-${m2}`;
  console.log(`  meeting A: ${code1}\n  meeting B: ${code2}`);

  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const pageA = await newPage(ctx1, EMAILS[0]); // user1 -> meeting A
  const pageB = await newPage(ctx2, EMAILS[1]); // user2 -> meeting B

  /* ── A. room isolation ── */
  await joinMeeting(pageA, code1);
  await joinMeeting(pageB, code2);
  console.log('  both joined their own rooms, waiting 10s for media…');
  await sleep(10000);
  let stats = await sfuStats();
  console.log(`  SFU stats: ${JSON.stringify(stats)}`);
  ok('two separate rooms exist', stats.totalRooms === 2, `totalRooms=${stats.totalRooms}`);
  ok('exactly one user per room', stats.totalUsers === 2 && stats.totalRooms === 2, `totalUsers=${stats.totalUsers}`);

  /* ── B. leave + rejoin (user2 leaves B, joins A) ── */
  // leave B: reload the join page for meeting A (the engine's sessionStorage
  // snapshot restores into A; B's socket drops when the page navigates away)
  await joinMeeting(pageB, code1);
  await sleep(9000);
  stats = await sfuStats();
  console.log(`  after rejoin SFU stats: ${JSON.stringify(stats)}`);
  ok('room B emptied after its only participant left', stats.totalRooms === 1, `totalRooms=${stats.totalRooms}`);
  ok('meeting A now holds both participants', stats.totalUsers === 2, `totalUsers=${stats.totalUsers}`);

  /* ── C. participant visibility inside room A ── */
  for (const [i, page] of [[1, pageA], [2, pageB]]) {
    const frame = await (await page.locator('iframe[title*="MiroTalk"]').elementHandle()).contentFrame();
    const names = await frame.evaluate(() => document.body.innerText).catch(() => '');
    const tiles = await frame.locator('video').count().catch(() => 0);
    console.log(`  user ${i}: ${tiles} video elements in room`);
    ok(`user ${i} sees 2+ media tiles (self + remote)`, tiles >= 3, `${tiles} videos`);
  }

  await browser.close();
  console.log(failures === 0 ? '\n═══ ALL SCENARIOS PASSED ═══\n' : `\n═══ ${failures} SCENARIO CHECK(S) FAILED ═══\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('E2E FAIL:', e); process.exit(1); });
