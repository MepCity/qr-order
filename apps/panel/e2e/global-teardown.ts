import { readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

/** Where fixtures.ts caches the signed-in owner's storage state (a live session cookie). */
export const OWNER_STATE_DIR = resolve(__dirname, '../.local/playwright');

/** Removes the cached owner sessions once every project has run, so none outlives the run. */
export default function globalTeardown(): void {
  let names: string[];
  try {
    names = readdirSync(OWNER_STATE_DIR);
  } catch {
    return;
  }
  for (const name of names) {
    if (/^owner-.*\.json$/.test(name)) rmSync(resolve(OWNER_STATE_DIR, name), { force: true });
  }
}
