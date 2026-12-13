import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InitialMenu } from '../../../components/menuLoad';
import type { MenuData } from '../../../types';

const state = vi.hoisted((): { menu: unknown; browser: string[] } => ({
  menu: {},
  browser: ['tr-TR'],
}));
vi.mock('../../../server/request-menu', () => ({
  requestMenu: () => Promise.resolve(state.menu),
}));
vi.mock('../../../i18n/request', () => ({
  requestPreferences: () => Promise.resolve({ browser: state.browser }),
}));
vi.mock('../../../components/Storefront', () => ({ default: () => null }));

const { generateMetadata } = await import('./page');

const TOKEN = 'Abcdefghijklmnopqrstuv';
const data = (locale: string): MenuData => ({
  venue: 'Luwi House Coffee · Ataşehir',
  brand: 'luwi',
  point: 'Masa 1',
  currency: 'TRY',
  locale,
  locales: ['tr', 'en'],
  defaultLocale: 'tr',
  policy: { methods: ['PAY_LATER'], version: 'a'.repeat(32) },
  notes: true,
  categories: [],
  items: [],
});

async function metadataFor(menu: InitialMenu, browser = ['tr-TR']) {
  state.menu = menu;
  state.browser = browser;
  return generateMetadata({ params: Promise.resolve({ token: TOKEN }) });
}

describe('guest page metadata', () => {
  beforeEach(() => {
    state.menu = {};
  });

  it('names the venue in the menu language, never the token, and is never indexed', async () => {
    const tr = await metadataFor({ kind: 'menu', data: data('tr'), slot: 'x' });
    expect(tr.title).toBe('Luwi House Coffee · Ataşehir · Menü');
    expect(tr.robots).toEqual({ index: false, follow: false });
    expect(tr.referrer).toBe('no-referrer');
    expect(tr.openGraph).toBeUndefined();
    const en = await metadataFor({ kind: 'menu', data: data('en'), slot: 'x' });
    expect(en.title).toBe('Luwi House Coffee · Ataşehir · Menu');
    expect(JSON.stringify([tr, en])).not.toContain(TOKEN);
  });

  it('has a generic title in the guest language when there is no menu', async () => {
    expect((await metadataFor({ kind: 'busy', retryAfter: null }, ['en-US'])).title).toBe(
      'Menu · QR',
    );
    expect((await metadataFor({ kind: 'unavailable' })).title).toBe('Menü · QR');
    const unknown = await metadataFor({ kind: 'invalid' });
    expect(unknown.title).toMatch(/QR/);
    expect(unknown.robots).toEqual({ index: false, follow: false });
    expect(JSON.stringify(unknown)).not.toContain(TOKEN);
  });
});
