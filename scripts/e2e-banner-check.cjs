/** Quick banner check: login fresh → dashboard → the CallNotificationsBanner bar should appear. */
const { chromium } = require('playwright');
const fs = require('fs');

(async () => {
  const users = JSON.parse(fs.readFileSync('/tmp/zqa-users.json', 'utf8'));
  const callee = users.users[1];
  const browser = await chromium.launchPersistentContext('/tmp/pw-banner-check', {
    headless: false,
    permissions: ['camera', 'microphone'], // NO notifications — banner should offer them
    viewport: { width: 1440, height: 900 },
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.goto('http://localhost:3000/login', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input', { timeout: 45000 });
  await page.fill('input[type="text"], input:not([type="password"])', callee.email);
  await page.fill('input[type="password"]', users.password);
  await page.click('button:has-text("Sign In")');
  await page.waitForURL('**/dashboard', { timeout: 60000 });
  // Dismiss the first-login Welcome modal + tour, then wait for the banner.
  for (const label of ["Let's Get Started", 'Skip Tour', 'Next', 'Got it', 'Done']) {
    try {
      await page.locator(`button:has-text("${label}")`).first().click({ timeout: 2000 });
      await page.waitForTimeout(800);
    } catch { /* not showing */ }
  }
  // Banner shows after ~3.5s settle (+ compile time on a cold dev server).
  await page.waitForTimeout(12000);
  const banner = await page.evaluate(() => {
    const el = document.querySelector('[aria-label="Enable desktop call notifications"]');
    return el ? el.textContent.slice(0, 220) : null;
  });
  console.log('[banner] visible:', Boolean(banner));
  console.log('[banner] text:', banner);
  await page.screenshot({ path: '/tmp/e2e-banner.png' });
  // Click Enable → permission granted (context grants notifications? we did NOT grant it —
  // so the prompt path runs; headless auto-handling may deny, banner should then persist/dismiss with a toast)
  browser.close().catch(() => {});
  console.log('[banner] DONE');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
