import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './state.mjs';

// The stage scripts' tests (`pnpm test:stage`), also run by `pnpm verify` after the build. The
// Docker smoke test in smoke.test.mjs skips itself unless QR_STAGE_SMOKE=1.
const dir = join(REPO_ROOT, 'scripts/stage');
const files = readdirSync(dir)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => join(dir, name));
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
if (result.status !== 0) process.exitCode = 1;
