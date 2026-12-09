import fs from 'node:fs';
import path from 'node:path';
import WhatsApp from 'whatsapp-web.js';

const { Client, LocalAuth } = WhatsApp;
const AUTH_PATH = path.resolve('.wwebjs_auth');

function chromePath(): string | undefined {
  const paths = [
    process.env.WHATSAPP_CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
  ];
  return paths.find((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
}

async function openClient(setup: boolean): Promise<InstanceType<typeof Client>> {
  const executablePath = chromePath();
  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: AUTH_PATH }),
    puppeteer: {
      headless: !setup,
      ...(executablePath ? { executablePath } : {}),
    },
  });
  let timeout: NodeJS.Timeout;
  const ready = new Promise<void>((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('WhatsApp connection timed out')), setup ? 300_000 : 120_000);
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    client.once('ready', () => finish());
    client.once('auth_failure', () => finish(new Error('WhatsApp authentication failed; run npm run whatsapp:setup again')));
    client.on('qr', () => {
      if (setup) console.log('Scan the QR code in the Chrome window with WhatsApp Linked Devices.');
      else finish(new Error('WhatsApp needs to be linked again; run npm run whatsapp:setup'));
    });
  });
  try {
    await Promise.all([client.initialize(), ready]);
    return client;
  } catch (error) {
    clearTimeout(timeout!);
    await client.destroy().catch(() => {});
    throw error;
  }
}

export async function setupWhatsApp(): Promise<void> {
  const client = await openClient(true);
  try {
    console.log('WhatsApp is linked. The session is saved locally.');
  } finally {
    await client.destroy();
  }
}

export async function sendWhatsApp(text: string, numbers: string[]): Promise<void> {
  const client = await openClient(false);
  const failed: string[] = [];
  try {
    for (const number of numbers) {
      try {
        const chatId = `${number.slice(1)}@c.us`;
        if (!await client.isRegisteredUser(chatId)) throw new Error('not registered');
        await client.sendMessage(chatId, text);
        console.log(`WhatsApp message sent to number ending ${number.slice(-3)}`);
      } catch {
        failed.push(number.slice(-3));
      }
    }
  } finally {
    await client.destroy();
  }
  if (failed.length) throw new Error(`WhatsApp failed for number(s) ending ${failed.join(', ')}`);
}
