import { sendWhatsApp } from './whatsapp.js';

// Indian numbers: accepts "7904022198", "07904022198", "91 79040 22198", "+91-7904022198", "0091..." -> "+917904022198".
export function normalizeIndianNumber(raw: string): string {
  let d = raw.replace(/[^\d]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) throw new Error('invalid Indian mobile number in NOTIFY_NUMBERS');
  return `+91${d}`;
}

// WhatsApp notifications via textmebot. Key and numbers come from env only; never logged.
export async function notify(text: string, opts: { urgent?: boolean } = {}): Promise<void> {
  if (opts.urgent) text = `🚨🚨 HIGH PRIORITY 🚨🚨\n${text}`;
  const apikey = process.env.TEXTMEBOT_APIKEY;
  const numbers = [
    ...new Set(
      (process.env.NOTIFY_NUMBERS ?? '')
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
        .map(normalizeIndianNumber),
    ),
  ]; // de-duplicated: the same number twice would be sent twice and hit rate limits
  if (numbers.length === 0) throw new Error('NOTIFY_NUMBERS not set');
  if (process.env.NOTIFY_PROVIDER === 'whatsapp-web') {
    await sendWhatsApp(text, numbers);
    return;
  }
  if (!apikey) {
    throw new Error('TEXTMEBOT_APIKEY / NOTIFY_NUMBERS not set');
  }
  const failed: string[] = [];
  for (const [i, recipient] of numbers.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, 6_000)); // TextMeBot rejects rapid back-to-back sends
    const u = new URL('https://api.textmebot.com/send.php');
    u.searchParams.set('recipient', recipient);
    u.searchParams.set('apikey', apikey);
    u.searchParams.set('text', text);
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(20_000) });
      const body = (await res.text()).replace(/<[^>]*>/g, ' ').replace(/\d{6,}/g, '#').replace(/\s+/g, ' ').trim().slice(0, 160);
      // Never log the URL (it has the key and number); response text has digits masked.
      console.log(`notify: recipient ending ${recipient.slice(-3)} -> HTTP ${res.status} ${body}`);
      if (!res.ok) failed.push(recipient.slice(-3));
    } catch {
      console.log(`notify: recipient ending ${recipient.slice(-3)} -> request failed`);
      failed.push(recipient.slice(-3));
    }
  }
  // Every number is attempted; report failures only after all have been tried.
  if (failed.length > 0) throw new Error(`textmebot failed for recipient(s) ending ${failed.join(', ')}`);
}
