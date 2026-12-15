import { run } from './lab.mjs';
await run('test');
if (!process.exitCode) await import('./stage/run-tests.mjs');
