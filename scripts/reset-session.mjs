// Forgets the saved login and any verification pause, so the next run logs in from scratch.
import fs from 'node:fs';
for (const f of ['.session/storage.json', '.state/verify.json']) fs.rmSync(f, { force: true });
console.log('Saved session cleared. The next run will log in again.');
