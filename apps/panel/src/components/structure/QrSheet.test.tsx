import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/context';
import { translate } from '../../i18n/messages';
import { QrSheet } from './QrSheet';

const render = (url: string, ui: string) =>
  renderToStaticMarkup(
    <I18nProvider initialLocale={ui}>
      <QrSheet label="Masa 1" url={url} />
    </I18nProvider>,
  );

describe('QrSheet', () => {
  it('draws the QR code for a link that fits', () => {
    const html = render('https://menu.example.com/q/abc', 'tr');
    expect(html).toContain('data-testid="qr-svg"');
    expect(html).not.toContain('qr-encode-error');
  });

  it.each(['tr', 'en'])('explains an over-long link from the %s catalogue', (ui) => {
    const html = render('https://menu.example.com/q/' + 'a'.repeat(300), ui);
    expect(html).not.toContain('data-testid="qr-svg"');
    expect(html).toContain('data-testid="qr-encode-error"');
    expect(html).toContain(translate(ui, 'qr.encodeFailed', { max: 213 }).replace(/'/g, '&#x27;'));
  });
});
