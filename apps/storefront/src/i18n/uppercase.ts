import { primaryLanguage } from './locale';

/**
 * Words containing the letter `i` that appear in Latin/English form on Turkish/Azerbaijani cafe
 * menus. Menu data carries no per-name language, so this list is a presentation-level workaround
 * to keep names like "Flat White" or "Cevizli Brownie" readable when upper-cased.
 */
export const DEFAULT_LATIN_WORDS: ReadonlySet<string> = new Set([
  'white',
  'iced',
  'ice',
  'brownie',
  'cookie',
  'drip',
  'irish',
  'spanish',
  'chai',
  'milkshake',
  'milk',
  'mini',
  'mix',
  'kids',
  'drink',
  'spring',
  'crispy',
  'chicken',
  'fries',
  'chips',
  'light',
  'wine',
  'gin',
  'spirit',
  'sprite',
  // Italian coffee names keep their Italian spelling on menus.
  'cappuccino',
  'americano',
  'macchiato',
  'ristretto',
  'doppio',
  'piccolo',
  'misto',
  'mocaccino',
  'frappuccino',
  'arabiatta',
  'fettuccine',
  'spaghetti',
  'pepperoni',
  'fungi',
  'chilli',
  'chili',
  'churchill',
  'sebastian',
  'hibiscus',
  'lime',
  'mint',
  'pumpkin',
  'spice',
  'milkshakeler',
]);

/** Letters the Turkish alphabet does not have; Azerbaijani has q and x, so only w counts there. */
const NON_TURKISH_LETTER = /[qwx]/;
const NON_AZERBAIJANI_LETTER = /w/;

const PUNCTUATION = /[\p{P}\p{S}]/gu;

function hasLatinWord(word: string, lang: string, extra?: ReadonlySet<string>): boolean {
  const normalized = word.toLocaleLowerCase('en').replace(PUNCTUATION, '');
  if (!normalized) return false;
  if ((lang === 'az' ? NON_AZERBAIJANI_LETTER : NON_TURKISH_LETTER).test(normalized)) return true;
  return DEFAULT_LATIN_WORDS.has(normalized) || (extra !== undefined && extra.has(normalized));
}

/** Word boundaries inside a name; separators are kept so the name is rebuilt unchanged. */
const WORD_SEPARATORS = /([\s\-+/&()]+)/;
const SEPARATOR_ONLY = /^[\s\-+/&()]+$/;
/** Letters Turkish uses that German and English do not. */
const TURKISH_ONLY = /[çğışÇĞŞİ]/;

/**
 * Upper-cases a menu/product/category name by the menu's content locale without CSS
 * `text-transform`. Menu data carries no per-name language, so this is a presentation-level
 * workaround applied word by word:
 * - `tr`/`az` content: words in the Latin-word set use `'en'` rules, the rest the content locale's.
 * - other content: the API sends the untranslated Turkish name when a translation is missing, so a
 *   word with a Turkish-only letter (ç ğ ı ş İ) uses `'tr'` rules and every other word the
 *   content locale's.
 */
export function upperName(
  name: string,
  contentLocale: string,
  latinWords?: readonly string[],
): string {
  const lang = primaryLanguage(contentLocale);
  const turkic = lang === 'tr' || lang === 'az';
  const extra =
    turkic && latinWords && latinWords.length > 0
      ? new Set(latinWords.map((word) => word.toLocaleLowerCase('en').replace(PUNCTUATION, '')))
      : undefined;
  return name
    .split(WORD_SEPARATORS)
    .map((part) => {
      if (!part || SEPARATOR_ONLY.test(part)) return part;
      if (turkic) {
        return hasLatinWord(part, lang, extra)
          ? part.toLocaleUpperCase('en')
          : part.toLocaleUpperCase(contentLocale);
      }
      return TURKISH_ONLY.test(part)
        ? part.toLocaleUpperCase('tr')
        : part.toLocaleUpperCase(contentLocale);
    })
    .join('');
}

/** Upper-cases an interface string according to the active UI locale. */
export function upperUi(text: string, uiLocale: string): string {
  const lang = primaryLanguage(uiLocale);
  return text.toLocaleUpperCase(lang === 'tr' || lang === 'az' ? lang : uiLocale);
}
