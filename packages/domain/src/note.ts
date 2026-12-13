import { ORDER_LIMITS } from './limits.js';

/**
 * Canonical form for every free-text note (line notes and round notes): NFC, LF line breaks,
 * no surrounding whitespace. Rejects NUL and anything longer than the limit in Unicode code
 * points, so a supplementary character counts once and a decomposed letter is not counted twice.
 * Never truncates.
 */
export function normalizeNote(raw: string): string {
  if (typeof raw !== 'string') throw new TypeError('Not metin olmalıdır.');
  if (raw.includes('\0')) throw new RangeError('Not NUL karakteri içeremez.');
  const note = raw.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (Array.from(note).length > ORDER_LIMITS.maxNoteCodePoints) {
    throw new RangeError(`Not en fazla ${ORDER_LIMITS.maxNoteCodePoints} karakter olabilir.`);
  }
  return note;
}
