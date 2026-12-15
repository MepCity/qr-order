import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const storefrontSrc = __dirname;
const themeStyles = join(__dirname, '../../../packages/guest-theme/styles');

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(full);
    return entry.name.endsWith('.css') ? [full] : [];
  });
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

const HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/;
const FUNC_COLOR = /\b(?:rgb|rgba|hsl|hsla)\s*\(/i;
const PILL_RADIUS = /border-radius\s*:[^;]*\b999px\b/i;
const BOX_SHADOW = /\bbox-shadow\s*:/i;
const UPPERCASE_TRANSFORM = /text-transform\s*:\s*uppercase\b/i;

const globalBanned: readonly [RegExp, string][] = [
  [PILL_RADIUS, 'pill border-radius: 999px'],
  [BOX_SHADOW, 'box-shadow'],
];

const outsideBaseBanned: readonly [RegExp, string][] = [
  [HEX_COLOR, 'hex colour literal'],
  [FUNC_COLOR, 'rgb()/rgba()/hsl() colour literal'],
  [UPPERCASE_TRANSFORM, 'text-transform: uppercase'],
];

describe('guest storefront CSS design tokens and rules', () => {
  const files = [
    ...cssFiles(themeStyles).map((path) => ({
      label: 'guest-theme/styles/' + relative(themeStyles, path),
      isBase: relative(themeStyles, path) === 'base.css',
      text: stripComments(readFileSync(path, 'utf8')),
    })),
    ...cssFiles(storefrontSrc).map((path) => ({
      label: 'storefront/src/' + relative(storefrontSrc, path),
      isBase: false,
      text: stripComments(readFileSync(path, 'utf8')),
    })),
  ];

  it('finds every guest CSS file it guards and no removed legacy CSS modules', () => {
    const labels = files.map((f) => f.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        'guest-theme/styles/base.css',
        'guest-theme/styles/Menu.module.css',
        'guest-theme/styles/CartBar.module.css',
        'guest-theme/styles/CartSheet.module.css',
        'guest-theme/styles/Service.module.css',
        'guest-theme/styles/OrdersDock.module.css',
        'guest-theme/styles/Orders.module.css',
        'guest-theme/styles/Bill.module.css',
        'guest-theme/styles/PayReturn.module.css',
      ]),
    );
    expect(labels).not.toContain('storefront/src/components/GuestOps.module.css');
    expect(labels).not.toContain('storefront/src/components/PayReturn.module.css');
  });

  it('catches each banned CSS pattern', () => {
    expect(HEX_COLOR.test('color: #101828;')).toBe(true);
    expect(HEX_COLOR.test('color: #fff;')).toBe(true);
    expect(FUNC_COLOR.test('background: rgb(0 0 0 / 50%);')).toBe(true);
    expect(FUNC_COLOR.test('color: rgba(16, 24, 40, 0.5);')).toBe(true);
    expect(FUNC_COLOR.test('color: hsl(180 50% 40%);')).toBe(true);
    expect(PILL_RADIUS.test('border-radius: 999px;')).toBe(true);
    expect(BOX_SHADOW.test('box-shadow: 0 2px 10px black;')).toBe(true);
    expect(UPPERCASE_TRANSFORM.test('text-transform: uppercase;')).toBe(true);
  });

  it('has no colour literals or uppercase transforms outside base.css, and no pills or shadows anywhere', () => {
    const violations: string[] = [];
    for (const file of files) {
      for (const [pattern, name] of globalBanned) {
        if (pattern.test(file.text)) violations.push(`${file.label}: ${name}`);
      }
      if (!file.isBase) {
        for (const [pattern, name] of outsideBaseBanned) {
          if (pattern.test(file.text)) violations.push(`${file.label}: ${name}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
