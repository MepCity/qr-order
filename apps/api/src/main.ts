import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig(process.env);
const app = await createApp(config);
app.enableShutdownHooks();
await app.listen(config.port, config.host);
console.log('QR demo: ' + (await app.getUrl()) + '/v1/points/salon-12/menu');
