import 'dotenv/config';
import { setupWhatsApp } from './whatsapp.js';

setupWhatsApp().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
