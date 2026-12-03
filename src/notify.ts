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
  const numbers = (process.env.NOTIFY_NUMBERS ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
    .map(normalizeIndianNumber);
  if (!apikey || numbers.length === 0) {
    throw new Error('TEXTMEBOT_APIKEY / NOTIFY_NUMBERS not set');
  }
  for (const recipient of numbers) {
    const u = new URL('https://api.textmebot.com/send.php');
    u.searchParams.set('recipient', recipient);
    u.searchParams.set('apikey', apikey);
    u.searchParams.set('text', text);
    const res = await fetch(u, { signal: AbortSignal.timeout(20_000) });
    // Log only the status, never the URL (it contains the key and number).
    console.log(`notify: recipient ending ${recipient.slice(-3)} -> HTTP ${res.status}`);
    if (!res.ok) throw new Error(`textmebot returned HTTP ${res.status}`);
  }
}
