import { describe, expect, it } from 'vitest';
import type { Product } from '../types';
import type { Receipt } from './cart';
import type { ApiMenu } from './menuData';
import { loadMenu, type MenuIo } from './menuLoad';
import { MENU_RETRIES } from './menuRetry';
import { IDLE, requestRefresh, requestSwitch, settle } from './menuSwitch';
import { receiptLabels } from './receiptLabels';

describe('menu requests during a language switch', () => {
  it('applies a switch that is still the newest and announces it', () => {
    const started = requestSwitch(IDLE, 'en', 'tr');
    expect(started.fetch).toBe(true);
    expect(started.state.switching).toBe('en');
    const done = settle(started.state, started.state.generation, {
      kind: 'switch',
      ok: true,
      locale: 'en',
    });
    expect(done.apply).toBe(true);
    expect(done.state).toMatchObject({ switching: undefined, failed: false, announced: 'en' });
  });

  it('lets the latest choice win and drops every older answer unchanged', () => {
    const first = requestSwitch(IDLE, 'en', 'tr');
    const second = requestSwitch(first.state, 'de', 'tr');
    expect(second.state.switching).toBe('de');
    const late = settle(second.state, first.state.generation, { kind: 'switch', ok: true });
    expect(late.apply).toBe(false);
    expect(late.state).toBe(second.state);
    // A failed older answer does not raise the warning either.
    expect(settle(second.state, first.state.generation, { kind: 'switch', ok: false }).state).toBe(
      second.state,
    );
  });

  it('cancels a pending switch when the shown language is chosen again', () => {
    const pending = requestSwitch(IDLE, 'en', 'tr');
    const back = requestSwitch(pending.state, 'tr', 'tr');
    expect(back.fetch).toBe(false);
    expect(back.state.switching).toBeUndefined();
    expect(settle(back.state, pending.state.generation, { kind: 'switch', ok: true }).apply).toBe(
      false,
    );
  });

  it('keeps the previous language and warns when the newest switch fails', () => {
    const started = requestSwitch(IDLE, 'en', 'tr');
    const failed = settle(started.state, started.state.generation, { kind: 'switch', ok: false });
    expect(failed.apply).toBe(false);
    expect(failed.state).toMatchObject({ switching: undefined, failed: true });
  });

  it('lets a refresh supersede a switch: the selector shows the language on screen', () => {
    const switching = requestSwitch(IDLE, 'en', 'tr');
    const refreshing = requestRefresh(switching.state);
    expect(refreshing.switching).toBeUndefined();
    // The switch answer arrives late: nothing of it is applied or kept.
    expect(settle(refreshing, switching.state.generation, { kind: 'switch', ok: true })).toEqual({
      state: refreshing,
      apply: false,
    });
    for (const ok of [true, false]) {
      const done = settle(refreshing, refreshing.generation, { kind: 'refresh', ok });
      expect(done.apply).toBe(ok);
      expect(done.state).toMatchObject({ switching: undefined, failed: false });
    }
  });

  it('drops a refresh superseded by a newer switch', () => {
    const refreshing = requestRefresh(IDLE);
    const switching = requestSwitch(refreshing, 'en', 'tr');
    const late = settle(switching.state, refreshing.generation, { kind: 'refresh', ok: true });
    expect(late).toEqual({ state: switching.state, apply: false });
    expect(late.state.switching).toBe('en');
  });
});

const apiMenu = (locale: string): ApiMenu => ({
  brand: { name: 'Luwi', theme: 'luwi' },
  branch: { name: 'Ataşehir' },
  point: { label: locale === 'tr' ? 'Masa 1' : 'Table 1', kind: 'TABLE' },
  currency: 'TRY',
  locale,
  locales: ['tr', 'en'],
  defaultLocale: 'tr',
  ordering: { open: true },
  settings: {
    version: 'a'.repeat(32),
    payment: { methods: ['PAY_LATER'] },
    ordering: { notes: true },
  },
  sections: [],
});

/** Answers menu requests in order; records the `?locale=` of each. */
function scripted(answers: ((locale: string | null) => Response)[]) {
  const seen: (string | null)[] = [];
  const io: MenuIo = {
    fetch: (url) => {
      const locale = new URL(url, 'http://storefront').searchParams.get('locale');
      seen.push(locale);
      const answer = answers[Math.min(seen.length - 1, answers.length - 1)];
      return answer ? Promise.resolve(answer(locale)) : Promise.reject(Error('no answer'));
    },
    pause: () => Promise.resolve(),
  };
  return { io, seen };
}
const ok = (locale: string | null) =>
  new Response(JSON.stringify(apiMenu(locale ?? 'tr')), { status: 200 });
const limited = () => new Response('{}', { status: 429, headers: { 'Retry-After': '1' } });

describe('loading the menu in the guest language', () => {
  const signal = new AbortController().signal;

  it('needs one request when the API negotiated the same language', async () => {
    const { io, seen } = scripted([() => ok('en')]);
    const menu = await loadMenu('x', { browser: ['en-US'] }, signal, io);
    expect(typeof menu === 'object' && menu.locale).toBe('en');
    expect(seen).toEqual([null]);
  });

  it('fetches again when the header was missing and the browser list says otherwise', async () => {
    // No Accept-Language reached the API (it answered in the branch default); the browser's own
    // languages ask for English.
    const { io, seen } = scripted([() => ok('tr'), ok]);
    const menu = await loadMenu('x', { browser: ['en-US'] }, signal, io);
    expect(typeof menu === 'object' && menu.locale).toBe('en');
    expect(seen).toEqual([null, 'en']);
  });

  it('sends a stored choice the branch lacks and lets the browser language decide', async () => {
    const { io, seen } = scripted([() => ok('en')]);
    const menu = await loadMenu('x', { stored: 'ar', browser: ['en-US'] }, signal, io);
    expect(typeof menu === 'object' && menu.locale).toBe('en');
    expect(seen).toEqual(['ar']);
  });

  it('retries the second, renegotiated request a bounded number of times under 429', async () => {
    const { io, seen } = scripted([() => ok('tr'), limited]);
    expect(await loadMenu('x', { browser: ['en'] }, signal, io)).toBe('busy');
    expect(seen).toEqual([null, ...Array<string>(MENU_RETRIES + 1).fill('en')]);
  });

  it('counts attempts made elsewhere: the server tries once, the browser continues after it', async () => {
    const server = scripted([limited]);
    expect(
      await loadMenu('x', { browser: ['en'] }, signal, server.io, { firstAttempt: MENU_RETRIES }),
    ).toBe('busy');
    expect(server.seen).toEqual([null]);
    const browser = scripted([limited]);
    expect(await loadMenu('x', { browser: ['en'] }, signal, browser.io, { firstAttempt: 1 })).toBe(
      'busy',
    );
    // One request by the server, these by the browser: as many as one page alone would make.
    expect(1 + browser.seen.length).toBe(MENU_RETRIES + 1);
  });

  it("gives the second locale its own retry budget, not the first request's firstAttempt", async () => {
    const { io, seen } = scripted([() => ok('tr'), limited, limited, limited, limited]);
    expect(
      await loadMenu('x', { browser: ['en'] }, signal, io, { firstAttempt: MENU_RETRIES }),
    ).toBe('busy');
    // One request for the first menu, then the second locale retried in full.
    expect(seen).toEqual([null, ...Array<string>(MENU_RETRIES + 1).fill('en')]);
  });
});

describe('receipt labels', () => {
  const burger: Product = {
    id: 'klasik-burger',
    categoryId: 'burger',
    name: 'Classic Burger',
    priceMinor: 37000,
    available: true,
    optionGroups: [
      {
        id: 'pisirme-derecesi',
        name: 'Doneness',
        min: 1,
        max: 1,
        choices: [{ id: 'orta', name: 'Medium', priceDeltaMinor: 0, available: true }],
      },
    ],
  };
  const line: Receipt['items'][number] = {
    productId: 'klasik-burger',
    name: 'Klasik Burger',
    quantity: 1,
    unitMinor: 37500,
    note: '',
    selections: [
      {
        groupId: 'pisirme-derecesi',
        choiceId: 'orta',
        groupName: 'Pişirme derecesi',
        choiceName: 'Orta pişmiş',
        priceDeltaMinor: 0,
      },
      {
        groupId: 'sos',
        choiceId: 'aci',
        groupName: 'Sos',
        choiceName: 'Acı sos',
        priceDeltaMinor: 500,
      },
    ],
  };
  const english = { locale: 'en', defaultLocale: 'tr' };

  it('shows today’s names in the menu language while the menu has them', () => {
    const labels = receiptLabels(line, burger, english);
    expect(labels.name).toEqual({ text: 'Classic Burger', lang: 'en' });
    expect(labels.options[0]).toMatchObject({
      group: { text: 'Doneness', lang: 'en' },
      choice: { text: 'Medium', lang: 'en' },
      deltaMinor: 0,
    });
  });

  it('falls back to the stored copy, marked with the branch language', () => {
    // The sauce group is gone from the menu: its stored names stay, with the receipt's amount.
    expect(receiptLabels(line, burger, english).options[1]).toMatchObject({
      group: { text: 'Sos', lang: 'tr' },
      choice: { text: 'Acı sos', lang: 'tr' },
      deltaMinor: 500,
    });
    // The product itself is gone: every name is the stored one.
    const gone = receiptLabels(line, undefined, english);
    expect(gone.name).toEqual({ text: 'Klasik Burger', lang: 'tr' });
    expect(gone.options.map((o) => o.choice.lang)).toEqual(['tr', 'tr']);
  });

  it('uses the stored names when an older receipt carries no ids', () => {
    const old = {
      ...line,
      selections: [
        { groupName: 'Pişirme derecesi', choiceName: 'Orta pişmiş', priceDeltaMinor: 0 },
      ],
    };
    expect(receiptLabels(old, burger, english).options[0]?.choice).toEqual({
      text: 'Orta pişmiş',
      lang: 'tr',
    });
  });
});
