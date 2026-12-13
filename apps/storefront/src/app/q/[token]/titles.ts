import { everyLanguage } from '../../../components/StaticNotice';
import { FALLBACK_UI, translate } from '../../../i18n/messages';

/** The title of an unknown point: no branch language is known, so every catalog names it. */
export const UNKNOWN_POINT_TITLE =
  everyLanguage(FALLBACK_UI, (locale) => translate(locale, 'point.invalid.title')) + ' · QR';
