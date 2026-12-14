import { escapeHtml } from './http-util.js';
import type { SimulatorScenario } from './protocol.js';
import type { Session } from './state.js';

/**
 * The simulator's hosted payment page, in Turkish and English. There are no card fields at all:
 * each button chooses how the payment ends (docs/tahsilat.md, principle 1: card data never reach
 * us, and the simulator has none to ask for).
 */

const LABELS: Readonly<Record<SimulatorScenario, readonly [string, string]>> = {
  SUCCESS: ['Ödemeyi onayla', 'Approve the payment'],
  DECLINED: ['Kart reddedildi', 'Card declined'],
  ABANDONED: ['Sayfayı bırak (ödemeden çık)', 'Abandon the page (leave unpaid)'],
  NOTIFY_DELAYED: ['Onayla, bildirim gecikir', 'Approve, notification delayed'],
  NOTIFY_TWICE: ['Onayla, bildirim iki kez gelir', 'Approve, notification sent twice'],
  NOTIFY_NEVER: ['Onayla, bildirim hiç gelmez', 'Approve, no notification'],
  FORGED_SIGNATURE: ['Sahte imzalı bildirim (ödenmez)', 'Forged notification (unpaid)'],
  AMOUNT_MORE: ['Fazla tutar tahsil et', 'Capture a larger amount'],
  AMOUNT_LESS: ['Eksik tutar tahsil et', 'Capture a smaller amount'],
  CURRENCY_MISMATCH: ['Başka para biriminde tahsil et', 'Capture in another currency'],
  CAPTURE_AFTER_EXPIRY: ['Süre dolduktan sonra tahsil et', 'Capture after expiry'],
  REFUND_FAILS: ['Onayla, iadeler başarısız olur', 'Approve, refunds fail'],
  REFUND_UNKNOWN_THEN_SUCCEEDS: [
    'Onayla, iade yanıtı kaybolur (gerçekleşir)',
    'Approve, refund answer lost (it succeeds)',
  ],
  REFUND_UNKNOWN_THEN_NOT_FOUND: [
    'Onayla, iade yanıtı kaybolur (gerçekleşmez)',
    'Approve, refund answer lost (never made)',
  ],
};

const STYLE = `body{font-family:system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem;
color:#1b1b1b;background:#fafaf7}h1{font-size:1.3rem}p.amount{font-size:2rem;margin:.5rem 0}
form{display:grid;gap:.5rem}button{font:inherit;padding:.75rem 1rem;border-radius:.5rem;
border:1px solid #888;background:#fff;text-align:left;cursor:pointer}
button.main{background:#1d5b3a;color:#fff;border-color:#1d5b3a}small{color:#555}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}`;

const layout = (title: string, body: string) =>
  `<!doctype html><html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;

const money = (minor: number, currency: string) =>
  `${(minor / 100).toFixed(2)} ${escapeHtml(currency)}`;

export function paymentPage(session: Session, expired: boolean): string {
  const header =
    `<h1>Ödeme simülatörü <small lang="en">· Payment simulator</small></h1>` +
    `<p class="amount">${money(session.amountMinor, session.currency)}</p>` +
    `<p><small>Sipariş / Order ${escapeHtml(session.orderCode)}</small></p>` +
    `<p><small>Bu bir deneme sayfasıdır; gerçek para hareket etmez. ` +
    `<span lang="en">This is a test page; no real money moves.</span></small></p>`;
  if (session.state !== 'PENDING' && !expired)
    return layout('Ödeme simülatörü', header + `<p>Durum / State: ${session.state}</p>`);
  const choices = (Object.keys(LABELS) as SimulatorScenario[])
    .filter((scenario) => (expired ? scenario === 'CAPTURE_AFTER_EXPIRY' : true))
    .map((scenario, index) => {
      const [tr, en] = LABELS[scenario];
      return (
        `<button type="submit" name="scenario" value="${scenario}"` +
        `${index === 0 ? ' class="main"' : ''}>${escapeHtml(tr)}` +
        `<br><small lang="en">${escapeHtml(en)}</small></button>`
      );
    })
    .join('');
  const action = '/pay/' + encodeURIComponent(session.reference);
  return layout(
    'Ödeme simülatörü',
    header +
      (expired ? '<p>Oturumun süresi doldu. <span lang="en">The session expired.</span></p>' : '') +
      `<form method="post" action="${action}">${choices}</form>`,
  );
}

export const abandonedPage = () =>
  layout(
    'Ödeme simülatörü',
    '<h1>Sayfa bırakıldı <small lang="en">· Page abandoned</small></h1>' +
      '<p>Ödeme yapılmadı; bu sekmeyi kapatabilirsiniz. ' +
      '<span lang="en">Nothing was paid; you may close this tab.</span></p>',
  );

export const messagePage = (tr: string, en: string) =>
  layout('Ödeme simülatörü', `<p>${escapeHtml(tr)} <span lang="en">${escapeHtml(en)}</span></p>`);
