import 'dotenv/config';
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { chromium, type Page } from 'playwright';
import { notify } from './notify.js';

const INSPECT = process.argv.includes('--inspect');
const MANUAL = process.argv.includes('--manual');
const HEADED = (process.env.HEADED || (MANUAL ? '1' : '0')) === '1';
const MANUAL_NAV = process.env.MANUAL_NAV === '1';
const REPORT_NO_SLOTS = MANUAL || MANUAL_NAV || process.env.REPORT_NO_SLOTS === '1';
const URL_ = process.env.TARGET_URL || 'https://sabarimalaonline.org/#/login';
const START = process.env.WATCH_START || '2027-01-10';
const END = process.env.WATCH_END || '2027-01-15';
const STATE_FILE = '.state/last.json';
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];

type Cell = { day: number; color: string; green: boolean; disabled: boolean };

const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

function die(msg: string): never {
  throw new Error(msg); // handled once at the bottom so failures can be reported
}

async function login(page: Page) {
  const user = process.env.PORTAL_USERNAME;
  const pass = process.env.PORTAL_PASSWORD;
  if (!user || !pass) die('PORTAL_USERNAME / PORTAL_PASSWORD not set');

  const resp = await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  if (resp && resp.status() >= 400) {
    die(`site returned HTTP ${resp.status()} (likely geo/bot blocked from this network)`);
  }
  const pwd = page.locator('input[type="password"]').first();
  await pwd.waitFor({ state: 'visible', timeout: 30_000 });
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

  // Never try to defeat OTP/CAPTCHA. Locally you can complete it by hand; in the cloud we stop.
  const needsHuman = await page
    .getByText(/otp|captcha|verification code|i'?m not a robot/i)
    .first()
    .isVisible()
    .catch(() => false);
  const stillOnLogin = await pwd.isVisible().catch(() => false);
  if (needsHuman || stillOnLogin) {
    if (!HEADED) die('login needs OTP/CAPTCHA or was rejected; cannot continue unattended');
    console.log('Complete the OTP/CAPTCHA in the browser window (waiting up to 3 minutes)...');
    await pwd.waitFor({ state: 'hidden', timeout: 180_000 }).catch(() => die('login not completed'));
  }
}

async function goToCalendar(page: Page) {
  if (MANUAL_NAV) {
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

async function main() {
  const browser = await chromium.launch({
    headless: !HEADED,
    // Background runs keep the window off-screen so it doesn't steal focus.
    args: process.env.OFFSCREEN === '1' ? ['--window-position=-2400,-2400'] : [],
  });
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  try {
    log('opening portal and logging in...');
    await login(page);
    log('opening Virtual-Q calendar...');
    await goToCalendar(page);
    log('calendar open, reading dates...');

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
    const greens: string[] = [];
    let cells: Cell[] = [];
    while (date <= end) {
      const year = date.getUTCFullYear();
      const month = date.getUTCMonth();
      const day = date.getUTCDate();
      if (cells.length === 0 || day === 1) {
        await showTargetMonth(page, year, month);
        cells = await readCells(page);
      }
      const iso = date.toISOString().slice(0, 10);
      const matches = cells.filter((cell) => cell.day === day);
      if (matches.length !== 1) die(`could not verify calendar date ${iso} (run npm run inspect)`);
      if (matches[0].green && !matches[0].disabled) greens.push(iso);
      date.setUTCDate(day + 1);
    }
    console.log(`Watching ${START}..${END}: ${greens.length} green date(s): ${greens.join(', ') || 'none'}`);

    const prev: string[] = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).greens ?? [] : [];
    const fresh = greens.filter((d) => !prev.includes(d));
    if (fresh.length > 0) {
      await notify(`Sabarimala: SLOT OPEN (green) for ${fresh.join(', ')}. BOOK NOW: https://sabarimalaonline.org`, { urgent: true });
    } else if (REPORT_NO_SLOTS && greens.length === 0) {
      await notify(`Sabarimala: No slots open (no green dates) for ${START} to ${END}.`);
    }
    fs.mkdirSync('.state', { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ greens, at: new Date().toISOString() }));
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
