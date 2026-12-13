import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig(process.env);
const app = await createApp(config);
app.enableShutdownHooks();
await app.listen(config.port, config.host);
// Demo links carry per-run QR tokens; scripts/lab.mjs prints them from the seed record.
console.log('QR API: ' + (await app.getUrl()));
