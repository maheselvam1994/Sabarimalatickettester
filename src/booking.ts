import fs from 'node:fs';
import type { Browser, Page } from 'playwright';
import { notify } from './notify.js';

const ATTEMPT_FILE = '.state/booking-attempt.json';
const LOCK_FILE = '.state/booking.lock';
const PILGRIMS = 4;

type BookingHelpers = {
  login: (page: Page, username: string, password: string) => Promise<void>;
  goToCalendar: (page: Page) => Promise<void>;
  showTargetMonth: (page: Page, year: number, month: number) => Promise<void>;
};

/** A recorded submission has an unknown outcome until the portal confirms it.
 * Keep it on disk so scheduled retries cannot submit a duplicate booking. */
export async function bookAvailableDate(browser: Browser, dates: string[], helpers: BookingHelpers): Promise<void> {
  const username = process.env.BOOKING_PORTAL_USERNAME;
  const password = process.env.BOOKING_PORTAL_PASSWORD;
  if (!username || !password) throw new Error('Second account credentials are missing');
  fs.mkdirSync('.state', { recursive: true });
  if (fs.existsSync(ATTEMPT_FILE)) return;

  let lock: number;
  try {
    lock = fs.openSync(LOCK_FILE, 'wx');
    fs.writeFileSync(lock, String(process.pid));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('Another booking is running or a previous booking lock requires review');
    }
    throw error;
  }

  let context: Awaited<ReturnType<Browser['newContext']>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    await helpers.login(page, username, password);
    await helpers.goToCalendar(page);
    if (await page.getByRole('button', { name: /^proceed$/i }).isVisible().catch(() => false)) {
      throw new Error('An existing wishlist needs to be reviewed before automatic booking');
    }
    const first = new Date(`${dates[0]}T00:00:00Z`);
    await helpers.showTargetMonth(page, first.getUTCFullYear(), first.getUTCMonth());
    for (const date of dates) {
      const day = Number(date.slice(-2));
      const cell = page.locator('mat-calendar td, mat-calendar [role="gridcell"]')
        .filter({ hasText: new RegExp(`^\\s*${day}\\s*$`) }).first();
      await cell.click();
      await page.locator('select[name="reportingPlace"]').selectOption({ label: 'Pamba - Marakkoottam - 4 Kms' });
      const slots = page.getByText(/Availability\s*:\s*\d+/i);
      await slots.first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
      let selected = false;
      for (const slot of await slots.all()) {
        const label = await slot.innerText();
        const available = Number(label.match(/Availability\s*:\s*(\d+)/i)?.[1] ?? 0);
        if (available >= PILGRIMS && await slot.isVisible()) {
          await slot.click();
          selected = true;
          break;
        }
      }
      if (!selected) {
        await page.locator('mat-datepicker-toggle button').first().click();
        await helpers.showTargetMonth(page, first.getUTCFullYear(), first.getUTCMonth());
        continue;
      }

      await page.getByText(/Others\s*\(\s*Upto\s*5\s*Pilgrims\s*\)/i).first().click();
      await page.getByRole('button', { name: /select pilgrim/i }).click();
      const rows = page.locator('mat-row, .mat-row, tr.mat-row');
      await rows.first().waitFor({ state: 'visible', timeout: 20_000 });
      if (await rows.count() !== PILGRIMS) throw new Error('Expected exactly four saved pilgrims');
      for (const row of await rows.all()) await row.locator('mat-checkbox').first().click();
      await page.getByRole('button', { name: /^submit$/i }).click();
      const nomineeNames = page.getByPlaceholder(/enter nominee name/i);
      await nomineeNames.first().waitFor({ state: 'visible', timeout: 20_000 });
      const nomineeCount = await nomineeNames.count();
      let nominees: Record<string, { name: string; age: number; relationship: string }> = {};
      if (process.env.BOOKING_NOMINEES) {
        try {
          nominees = JSON.parse(process.env.BOOKING_NOMINEES);
        } catch {
          throw new Error('BOOKING_NOMINEES must contain valid JSON');
        }
      }
      for (const field of await nomineeNames.all()) {
        const row = field.locator('xpath=ancestor::tr[1]');
        const pilgrim = await row.locator('input').first().inputValue();
        const nominee = nominees[pilgrim] ?? (nomineeCount === 1
          ? { name: 'Agasthiya', age: 32, relationship: 'Spouse' }
          : undefined);
        if (!nominee || !nominee.name || !Number.isInteger(nominee.age) || nominee.age < 1 || !nominee.relationship) {
          throw new Error('Nominee details are required for each of the four pilgrims in BOOKING_NOMINEES');
        }
        await field.fill(nominee.name);
        await row.getByPlaceholder(/enter age/i).fill(String(nominee.age));
        const relationship = /^wife$/i.test(nominee.relationship) ? 'Spouse' : nominee.relationship;
        await row.locator('select').selectOption({ label: relationship });
      }
      const noOptions = page.getByText('No', { exact: true });
      if (await noOptions.count() >= 2) {
        await noOptions.nth(0).click();
        await noOptions.nth(1).click();
      }
      fs.writeFileSync(ATTEMPT_FILE, JSON.stringify({ date, at: new Date().toISOString(), status: 'adding to wishlist' }));
      await page.getByRole('button', { name: /add to wishlist/i }).click();
      const proceed = page.getByRole('button', { name: /^proceed$/i });
      await proceed.waitFor({ state: 'visible', timeout: 20_000 });
      const body = await page.locator('body').innerText();
      const expectedDate = `${date.slice(8, 10)}-${date.slice(5, 7)}-${date.slice(0, 4)}`;
      if (!body.includes(expectedDate) || !/No\.\s*of\s*Pilgrims\s*4\b/i.test(body) ||
          !/Relief Fund Amount\s*\(?₹\)?\s*0\b/i.test(body) ||
          !/Clean Sabarimala Fund\s*\(?₹\)?\s*0\b/i.test(body)) {
        throw new Error('Wishlist details need review before proceeding');
      }
      fs.writeFileSync(ATTEMPT_FILE, JSON.stringify({ date, at: new Date().toISOString(), status: 'proceeding' }));
      await proceed.click();
      await page.waitForTimeout(5000);
      await notify(`Sabarimala: Proceed clicked for ${date}, Pamba, four pilgrims. Check the portal for booking confirmation.`, { urgent: true });
      return;
    }
    await notify(`Sabarimala: No Pamba slot with four places found for ${dates.join(', ')}.`, { urgent: true });
  } finally {
    await context?.close();
    fs.closeSync(lock);
    fs.unlinkSync(LOCK_FILE);
  }
}
