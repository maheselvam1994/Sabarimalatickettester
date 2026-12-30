import 'dotenv/config';
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { chromium, type Page } from 'playwright';
import { notify } from './notify.js';
import { bookAvailableDate } from './booking.js';

const INSPECT = process.argv.includes('--inspect');
const MANUAL = process.argv.includes('--manual');
const HEADED = (process.env.HEADED || (MANUAL ? '1' : '0')) === '1';
const MANUAL_NAV = process.env.MANUAL_NAV === '1';
const REPORT_NO_SLOTS = MANUAL || MANUAL_NAV || process.env.REPORT_NO_SLOTS === '1';
const URL_ = process.env.TARGET_URL || 'https://sabarimalaonline.org/#/login';
const START = process.env.WATCH_START || '2027-01-10';
const END = process.env.WATCH_END || '2027-01-15';
const EXTRA_DATES = ['2027-01-04', '2027-01-05'];
const STATE_FILE = '.state/last.json';
const SESSION_FILE = '.session/storage.json'; // saved cookies so we log in rarely (git-ignored)
const VERIFY_FILE = '.state/verify.json';      // set when the portal asked for human verification
const PAUSE_MIN = Number(process.env.VERIFY_PAUSE_MINUTES || 180);
const WAIT_MIN = Number(process.env.VERIFY_WAIT_MINUTES || 3); // how long to wait for you to finish a verification
const HUMAN_RE = /otp|confirm you are human|complete the security check|you are not a bot|captcha|verification code|human verification|verify (that )?you('| a)re (a )?human|are you human|i'?m not a robot/i;
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];

type Cell = { day: number; color: string; green: boolean; disabled: boolean };

const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

// Portal wants a person (OTP/CAPTCHA/human check). We never solve it: alert, bring the window forward, wait for you.
async function askHuman(page: Page, where: string) {
  // Remember it: scheduled runs then pause instead of logging in again every few minutes.
  fs.mkdirSync('.state', { recursive: true });
  fs.writeFileSync(VERIFY_FILE, JSON.stringify({ at: new Date().toISOString() }));
  log(`human verification needed (${where}); waiting up to ${WAIT_MIN} min for you`);
  await notify(`Sabarimala: human verification needed. Open the browser window and complete it within ${WAIT_MIN} minutes.`, { urgent: true }).catch(() => {});
  if (!HEADED) die('login needs OTP/CAPTCHA or was rejected; cannot continue unattended');
  try {
    const session = await page.context().newCDPSession(page);
    const window = await session.send('Browser.getWindowForTarget');
    await session.send('Browser.setWindowBounds', { windowId: window.windowId, bounds: { left: 50, top: 50, width: 1366, height: 900 } });
    await session.detach();
  } catch { /* window stays where it is */ }
  await page.bringToFront().catch(() => {});
}

function die(msg: string): never {
  throw new Error(msg); // handled once at the bottom so failures can be reported
}

// The portal shows an "Important" pop-up (button "Click-Here", now "OK") over the login form: close it, then scroll back to the top.
async function dismissPopup(page: Page) {
  const btn = page.getByRole('button', { name: /click.?here|^\s*ok\s*$/i }).first();
  const shown = await btn.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false);
  if (shown) {
    await btn.click().catch(() => {});
    await btn.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
  }
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
}

async function login(page: Page, user = process.env.PORTAL_USERNAME, pass = process.env.PORTAL_PASSWORD, reuse = false) {
  if (!user || !pass) die('PORTAL_USERNAME / PORTAL_PASSWORD not set');

  // A saved session means no new login (fewer logins -> fewer human-verification prompts).
  if (reuse && new URL(URL_).hostname === 'sabarimalaonline.org') {
    const r = await page.goto(new URL('/#/darshan', URL_).href, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (r && r.status() >= 400) die(`site returned HTTP ${r.status()} (likely geo/bot blocked from this network)`);
    const ok = await page.locator('mat-datepicker-toggle button').first()
      .waitFor({ state: 'visible', timeout: 10_000 }).then(() => true).catch(() => false);
    if (ok) { log('reusing saved session (no login needed)'); return; }
    log('saved session expired; logging in again');
    await page.context().clearCookies();
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); }).catch(() => {});
  }

  let status = 0;
  try {
    status = (await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 45_000 }))?.status() ?? 0;
  } catch (e) {
    if (!/ERR_HTTP_RESPONSE_CODE_FAILURE/.test(String(e))) throw e;
    status = 405; // error status served by the portal's security check
  }
  if (status >= 400) {
    // The portal's security check ("confirm you are human") answers with an error status; that is handled below.
    // The security page renders a moment after load; give it up to 6 s before deciding it is a plain block.
    const seen = async () => page.getByText(HUMAN_RE).first().isVisible().catch(() => false);
    for (let i = 0; i < 12 && !(await seen()); i++) await page.waitForTimeout(500);
    if (!(await seen())) {
      die(`site returned HTTP ${status} (likely geo/bot blocked from this network)`);
    }
  }
  if (reuse) await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  await dismissPopup(page);
  const pwd = page.locator('input[type="password"]').first();
  const formShown = await pwd.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
  if (!formShown) {
    // A verification page can appear before the login form; wait for the person to finish it.
    if (!(await page.getByText(HUMAN_RE).first().isVisible().catch(() => false))) die('login page did not load');
    await askHuman(page, 'before the login form');
    await pwd.waitFor({ state: 'visible', timeout: WAIT_MIN * 60_000 }).catch(() => die('verification not completed in time'));
  }
  const userInput = page
    .locator('input[type="email"], input[type="text"], input[type="tel"], input:not([type])')
    .first();
  await userInput.fill(user!);
  await pwd.fill(pass!);
  await page.getByRole('button', { name: /log\s*in|sign\s*in|submit/i }).first().click();
  // Portal is an SPA with background polling, so 'networkidle' never settles; wait for the post-login route instead.
  await Promise.race([
    page.waitForURL((u) => !/login/i.test(u.hash), { timeout: 20_000 }),
    pwd.waitFor({ state: 'hidden', timeout: 20_000 }),
  ]).catch(() => {});
  log('login submitted');

  // Never try to defeat OTP/CAPTCHA. Locally you can complete it by hand; unattended we stop.
  const needsHuman = await page.getByText(HUMAN_RE).first().isVisible().catch(() => false);
  const stillOnLogin = await pwd.isVisible().catch(() => false);
  if (needsHuman || stillOnLogin) {
    await askHuman(page, 'after sign-in');
    await page.waitForURL((url) => !/login/i.test(url.hash), { timeout: WAIT_MIN * 60_000 })
      .catch(() => die('login not completed (verification not finished in time)'));
    log('verification completed, continuing');
  }
}

async function goToCalendar(page: Page, manual = MANUAL_NAV) {
  if (manual) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    log('MANUAL_NAV=1: the script is WAITING for you.');
    await rl.question('Open Virtual-Q and click Select Date, then press Enter here... ');
    rl.close();
    console.log(`Calendar page URL: ${page.url()}  (set as CALENDAR_URL to skip this step)`);
    return;
  }
  if (process.env.CALENDAR_URL) await page.goto(process.env.CALENDAR_URL, { waitUntil: 'networkidle' });
  if (process.env.CALENDAR_NAV_TEXT) {
    await page.getByText(process.env.CALENDAR_NAV_TEXT, { exact: false }).first().click();
    await page.waitForLoadState('networkidle').catch(() => {});
  }
  if (!process.env.CALENDAR_URL && !process.env.CALENDAR_NAV_TEXT &&
      new URL(URL_).hostname === 'sabarimalaonline.org') {
    await page.goto(new URL('/#/darshan', URL_).href, { waitUntil: 'domcontentloaded' });
    await page.locator('mat-datepicker-toggle button').first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
  }
  if (!(await calendar(page).isVisible())) {
    const toggle = process.env.CALENDAR_TOGGLE_SELECTOR ??
      'mat-datepicker-toggle button, button[aria-label="Open calendar" i]';
    await page.locator(toggle).filter({ visible: true }).first().click();
  }
}

function calendar(page: Page) {
  return page.locator('mat-calendar, [role="grid"]:not(mat-calendar *)').filter({ visible: true }).first();
}

async function showTargetMonth(page: Page, year: number, monthIdx: number) {
  const next = process.env.NEXT_SELECTOR ??
    'button[aria-label*="next" i], button.mat-calendar-next-button, button:has-text(">"), button:has-text("›"), button:has-text("»")';
  const month = MONTHS[monthIdx];
  const header = calendar(page).locator('.mat-calendar-period-button, caption, [role="heading"], h2, h3').first();
  const want = new RegExp(`\\b(?:${month}|${month.slice(0, 3)})\\s*,?\\s*(?:\\d{1,2}\\s+)?${year}\\b`, 'i');
  for (let i = 0; i < 18; i++) {
    if (want.test(await header.innerText({ timeout: 10_000 }))) return;
    const btn = calendar(page).locator(next).first();
    if (!(await btn.isVisible()) || !(await btn.isEnabled())) break;
    await btn.click();
    await page.waitForTimeout(600);
  }
  die(`could not display ${MONTHS[monthIdx]} ${year}; set CALENDAR_NAV_TEXT / NEXT_SELECTOR (run npm run inspect)`);
}

// Reads day cells and their computed colours. Green = G clearly dominates R and B.
async function readCells(page: Page): Promise<Cell[]> {
  return calendar(page).evaluate((root) => {
    const out: { day: number; color: string; green: boolean; disabled: boolean }[] = [];
    const cellSelector = 'td, [role="gridcell"], .mat-calendar-body-cell';
    for (const cell of Array.from(root.querySelectorAll(cellSelector))) {
      if (cell.parentElement?.closest(cellSelector)) continue;
      if (cell.getClientRects().length === 0 || getComputedStyle(cell).visibility !== 'visible') continue;
      const t = (cell.textContent ?? '').trim();
      if (!/^\d{1,2}$/.test(t)) continue;
      const day = Number(t);
      if (day < 1 || day > 31) continue;
      let color = '';
      let green = false;
      for (const node of [cell, ...Array.from(cell.querySelectorAll('*'))]) {
        if (node.getClientRects().length === 0 || getComputedStyle(node).visibility !== 'visible') continue;
        const cs = getComputedStyle(node);
        for (const c of [cs.backgroundColor, cs.borderTopColor, cs.color]) {
          const [r, g, b, alpha = 1] = (c.match(/[\d.]+/g) ?? []).map(Number);
          if (alpha > 0 && g >= 110 && g > r * 1.25 && g > b * 1.25) {
            green = true;
            color = c;
            break;
          }
        }
        if (green) break;
        if (!color && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') color = cs.backgroundColor;
      }
      const disabledSelector = '[disabled], [aria-disabled="true"], .disabled, .mat-calendar-body-disabled';
      const disabled = !!cell.closest(disabledSelector) || !!cell.querySelector(disabledSelector);
      out.push({ day, color, green, disabled });
    }
    return out;
  });
}

function pausedForVerification(): boolean {
  if (MANUAL || INSPECT || !fs.existsSync(VERIFY_FILE)) return false; // manual runs always try
  try {
    const at = Date.parse(JSON.parse(fs.readFileSync(VERIFY_FILE, 'utf8')).at);
    const left = PAUSE_MIN - (Date.now() - at) / 60_000;
    if (left > 0) {
      log(`paused: portal asked for human verification; next attempt in ~${Math.ceil(left)} min (or run: npm run check)`);
      return true;
    }
  } catch { /* unreadable marker: ignore it */ }
  return false;
}

async function main() {
  if (pausedForVerification()) return;
  const browser = await chromium.launch({
    headless: !HEADED,
    // Background runs keep the window off-screen so it doesn't steal focus.
    args: process.env.OFFSCREEN === '1' ? ['--window-position=-2400,-2400'] : [],
  });
  let storageState: string | undefined;
  try {
    if (fs.existsSync(SESSION_FILE)) { JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')); storageState = SESSION_FILE; }
  } catch { /* corrupt session file: start fresh */ }
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, storageState });
  const page = await context.newPage();
  try {
    log('opening portal and logging in...');
    await login(page, undefined, undefined, !!storageState);
    log('opening Virtual-Q calendar...');
    await goToCalendar(page);
    log('calendar open, reading dates...');
    fs.mkdirSync('.session', { recursive: true });
    await context.storageState({ path: SESSION_FILE }).catch(() => {});
    fs.rmSync(VERIFY_FILE, { force: true }); // a working login clears any verification pause

    if (INSPECT) {
      fs.mkdirSync('artifacts', { recursive: true });
      await page.screenshot({ path: 'artifacts/calendar.png', fullPage: true });
      fs.writeFileSync('artifacts/calendar.html', await page.content());
      const cells = await readCells(page);
      console.log(`URL: ${page.url()}`);
      console.log(`Found ${cells.length} day cells; green: ${cells.filter((c) => c.green).map((c) => c.day).join(', ') || 'none'}`);
      console.table(cells.slice(0, 40));
      console.log('Saved artifacts/calendar.png and artifacts/calendar.html (local only, git-ignored).');
      return;
    }

    const date = new Date(`${START}T00:00:00Z`);
    const end = new Date(`${END}T00:00:00Z`);
    const validDate = (value: Date, iso: string) =>
      !Number.isNaN(value.getTime()) && value.toISOString().slice(0, 10) === iso;
    if (!validDate(date, START) || !validDate(end, END) || date > end) {
      die('WATCH_START and WATCH_END must be valid dates in ascending YYYY-MM-DD order');
    }
    const watchedDates = [...EXTRA_DATES];
    while (date <= end) {
      watchedDates.push(date.toISOString().slice(0, 10));
      date.setUTCDate(date.getUTCDate() + 1);
    }
    const uniqueDates = [...new Set(watchedDates)].sort();
    const greens: string[] = [];
    let currentMonth = '';
    let cells: Cell[] = [];
    for (const iso of uniqueDates) {
      const target = new Date(`${iso}T00:00:00Z`);
      const year = target.getUTCFullYear();
      const month = target.getUTCMonth();
      const day = target.getUTCDate();
      const monthKey = `${year}-${month}`;
      if (monthKey !== currentMonth) {
        await showTargetMonth(page, year, month);
        cells = await readCells(page);
        currentMonth = monthKey;
      }
      const matches = cells.filter((cell) => cell.day === day);
      if (matches.length !== 1) die(`could not verify calendar date ${iso} (run npm run inspect)`);
      if (matches[0].green && !matches[0].disabled) greens.push(iso);
    }
    console.log(`Watching ${EXTRA_DATES.join(', ')} and ${START}..${END}: ${greens.length} green date(s): ${greens.join(', ') || 'none'}`);

    const prev: string[] = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).greens ?? [] : [];
    const fresh = greens.filter((d) => !prev.includes(d));
    let notificationSent = true;
    try {
      if (fresh.length > 0) {
        await notify(`Sabarimala: SLOT OPEN (green) for ${greens.join(', ')}. BOOK NOW: https://sabarimalaonline.org`, { urgent: true });
      } else if (REPORT_NO_SLOTS && greens.length === 0) {
        await notify(`Sabarimala: No slots open (no green dates) for ${EXTRA_DATES.join(', ')} and ${START} to ${END}.`);
      }
    } catch (error) {
      notificationSent = false;
      console.error('Availability notification failed:', error instanceof Error ? error.message : String(error));
    }
    fs.mkdirSync('.state', { recursive: true });
    if (notificationSent) fs.writeFileSync(STATE_FILE, JSON.stringify({ greens, at: new Date().toISOString() }));
    const bookingDates = EXTRA_DATES.filter((date) => greens.includes(date));
    if (bookingDates.length > 0) {
      try {
        await bookAvailableDate(browser, bookingDates, {
          login: (bookingPage, user, pass) => login(bookingPage, user, pass),
          goToCalendar: (bookingPage) => goToCalendar(bookingPage, false),
          showTargetMonth,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('Booking could not finish:', message);
        await notify(`Sabarimala: automatic booking needs attention. ${message}`, { urgent: true }).catch(() => {});
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch(async (e) => {
  const msg = e instanceof Error ? e.message : String(e);
  // On report runs (manual / daily 8 PM), tell the user the checker itself failed instead of staying silent.
  // Skip when the failure was WhatsApp delivery itself: a second send would only hit TextMeBot's rate limit.
  if (REPORT_NO_SLOTS && !msg.startsWith('textmebot')) await notify(`Sabarimala checker FAILED: ${msg}`).catch(() => {});
  console.error(`ERROR: ${msg}`);
  process.exit(1);
});
