import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const GLOBALS_REL = 'app/globals.css';

function collectCssFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectCssFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      results.push(full);
    }
  }
  return results.sort();
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('panel CSS design rules (T1)', () => {
  const cssFiles = collectCssFiles(SRC_DIR);

  it('finds all panel CSS files including globals.css', () => {
    const rels = cssFiles.map((f) => relative(SRC_DIR, f).replace(/\\/g, '/'));
    expect(rels).toContain(GLOBALS_REL);
    expect(rels.length).toBeGreaterThanOrEqual(9);
  });

  it('forbids hex/rgb/rgba/hsl colour literals outside app/globals.css', () => {
    const violations: string[] = [];
    const hexRe = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi;
    const fnRe = /\b(?:rgba?|hsla?)\s*\(/gi;

    for (const file of cssFiles) {
      const rel = relative(SRC_DIR, file).replace(/\\/g, '/');
      if (rel === GLOBALS_REL) continue;
      const body = stripComments(readFileSync(file, 'utf8'));
      for (const match of body.matchAll(hexRe)) {
        violations.push(`${rel}: hex literal ${match[0]}`);
      }
      for (const match of body.matchAll(fnRe)) {
        violations.push(`${rel}: colour function ${match[0]}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('forbids pill radii (999px/9999px) and box-shadow across all panel CSS', () => {
    const violations: string[] = [];
    const pillRe = /border-radius\s*:\s*[^;]*\b9999?px\b/gi;
    const shadowRe = /\bbox-shadow\s*:/gi;

    for (const file of cssFiles) {
      const rel = relative(SRC_DIR, file).replace(/\\/g, '/');
      const body = stripComments(readFileSync(file, 'utf8'));
      for (const match of body.matchAll(pillRe)) {
        violations.push(`${rel}: pill radius ${match[0]}`);
      }
      for (const match of body.matchAll(shadowRe)) {
        violations.push(`${rel}: box-shadow declaration (${match[0]})`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('defines all required design tokens and font imports in app/globals.css', () => {
    const globals = readFileSync(join(SRC_DIR, GLOBALS_REL), 'utf8');
    expect(globals).toContain("@import '@fontsource-variable/manrope/index.css';");
    expect(globals).toContain("@import '@fontsource/barlow-condensed/700.css';");
    for (const token of [
      '--paper',
      '--ink',
      '--accent',
      '--accent-strong',
      '--accent-soft',
      '--band',
      '--line',
      '--muted',
      '--danger',
      '--warn',
      '--display',
      '--sans',
      '--ease',
    ]) {
      expect(globals).toContain(`${token}:`);
    }
  });
});
