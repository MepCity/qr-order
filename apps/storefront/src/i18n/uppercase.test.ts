import { describe, expect, it } from 'vitest';
import { DEFAULT_LATIN_WORDS, upperName, upperUi } from './uppercase';

describe('content-locale uppercase', () => {
  it('upper-cases Turkish menu names with Turkish rules while keeping Latin cafe words in Latin form', () => {
    expect(upperName('Cevizli Brownie', 'tr')).toBe('CEVİZLİ BROWNIE');
    expect(upperName('Klasik Burger', 'tr')).toBe('KLASİK BURGER');
    expect(upperName('Flat White', 'tr')).toBe('FLAT WHITE');
    expect(upperName('Flat White', 'tr-TR')).toBe('FLAT WHITE');
    expect(upperName('Iced Latte', 'tr')).toBe('ICED LATTE');
    expect(upperName('Filtre Kahve', 'tr')).toBe('FİLTRE KAHVE');
    expect(upperName('Sıcak Çikolata', 'tr')).toBe('SICAK ÇİKOLATA');
    expect(upperName('Limonlu Cheesecake', 'tr')).toBe('LİMONLU CHEESECAKE');
    expect(upperName('Izgara Hellim Salata', 'tr')).toBe('IZGARA HELLİM SALATA');
    expect(upperName('Margarita Pizza', 'tr')).toBe('MARGARİTA PİZZA');
    expect(upperName('Frambuazlı Cheesecake', 'tr')).toBe('FRAMBUAZLI CHEESECAKE');
    expect(upperName('Çay', 'tr')).toBe('ÇAY');
    expect(upperName('İskender', 'tr')).toBe('İSKENDER');
  });

  it('applies the same word-level rule for Azerbaijani, strips punctuation, and preserves whitespace', () => {
    expect(upperName('Cevizli  (Brownie),', 'az')).toBe('CEVİZLİ  (BROWNIE),');
    expect(upperName('Özel Tiramisu', 'tr', ['tiramisu'])).toBe('ÖZEL TIRAMISU');
    expect(DEFAULT_LATIN_WORDS.has('brownie')).toBe(true);
    expect(DEFAULT_LATIN_WORDS.has('white')).toBe(true);
  });

  it('uses the content locale rules directly for English and German menus', () => {
    expect(upperName('Classic Burger', 'en')).toBe('CLASSIC BURGER');
    expect(upperName('Flat White', 'en')).toBe('FLAT WHITE');
    expect(upperName('Iced Latte', 'en-GB')).toBe('ICED LATTE');
    expect(upperName('Straße', 'de')).toBe('Straße'.toLocaleUpperCase('de'));
  });

  it('splits words on hyphens, plus signs and other separators', () => {
    expect(upperName('Iced-Latte', 'tr')).toBe('ICED-LATTE');
    expect(upperName('Brownie+Dondurma', 'tr')).toBe('BROWNIE+DONDURMA');
    expect(upperName("Kid's Menü", 'tr')).toBe("KID'S MENÜ");
    expect(upperName('Luwi seçkisi', 'tr', ['luwi'])).toBe('LUWI SEÇKİSİ');
  });

  it('upper-cases untranslated Turkish words with Turkish rules on non-Turkish menus', () => {
    expect(upperName('Sıcak Çikolata', 'en')).toBe('SICAK ÇİKOLATA');
    expect(upperName('Flat White', 'en')).toBe('FLAT WHITE');
    expect(upperName('Müsli', 'de')).toBe('MÜSLI');
  });

  it('upper-cases UI strings according to the active UI locale', () => {
    expect(upperUi('Sepeti gör', 'tr')).toBe('SEPETİ GÖR');
    expect(upperUi('Sipariş ver', 'tr')).toBe('SİPARİŞ VER');
    expect(upperUi('View bag', 'en')).toBe('VIEW BAG');
  });

  it('keeps Italian coffee names in Latin capitals on a Turkish menu', () => {
    expect(upperName('Cappuccino', 'tr')).toBe('CAPPUCCINO');
    expect(upperName('Americano', 'tr')).toBe('AMERICANO');
    expect(upperName('Karamel Macchiato', 'tr')).toBe('KARAMEL MACCHIATO');
    expect(upperName('Filtre Kahve', 'tr')).toBe('FİLTRE KAHVE');
    expect(upperName('Pumpkin Spice Latte', 'tr')).toBe('PUMPKIN SPICE LATTE');
  });

  it('treats a word with q, w or x as Latin on a Turkish menu', () => {
    expect(upperName('Quesadilla', 'tr')).toBe('QUESADILLA');
    expect(upperName('Tavuklu Wrap Menü', 'tr')).toBe('TAVUKLU WRAP MENÜ');
    expect(upperName('Mix Pizza', 'tr')).toBe('MIX PİZZA');
    // Azerbaijani has q and x of its own.
    expect(upperName('Qızardılmış Xingal', 'az')).toBe('QIZARDILMIŞ XİNGAL');
  });
});
