import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const MAX_LINES = 250;
const PANEL_ROOT = join(__dirname, '..');

function walkTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walkTs(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe('panel source file size limit', () => {
  it(`keeps every source file under src/ and e2e/ at or below ${MAX_LINES} lines`, () => {
    const files = [...walkTs(join(PANEL_ROOT, 'src')), ...walkTs(join(PANEL_ROOT, 'e2e'))];
    const violations = files
      .map((file) => {
        const text = readFileSync(file, 'utf8');
        const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
        return { path: relative(PANEL_ROOT, file), lines };
      })
      .filter((entry) => entry.lines > MAX_LINES)
      .sort((a, b) => b.lines - a.lines);

    expect(violations.map((v) => `${v.path}: ${v.lines} lines (max ${MAX_LINES})`)).toEqual([]);
  });
});
