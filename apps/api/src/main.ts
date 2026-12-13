import { createApp } from './app.js';
if (!process.env.QR_DEMO_DATABASE || process.env.QR_MODE !== 'local')
  throw Error('Use pnpm demo for local use.');
const app = await createApp(process.env.QR_DEMO_DATABASE);
app.enableShutdownHooks();
await app.listen(Number(process.env.PORT || 3180), '127.0.0.1');
console.log('QR demo: ' + (await app.getUrl()) + '/v1/points/salon-12/menu');
