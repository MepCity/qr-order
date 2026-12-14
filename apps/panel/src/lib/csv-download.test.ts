import { describe, expect, it } from 'vitest';
import { attachmentFilename, readCsvResponse } from './csv-download';
import { AdminApiError } from './errors';

describe('CSV download', () => {
  it('saves only a successful text/csv answer, under the name the server gives', async () => {
    const res = new Response('﻿section;key\r\n', {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="day-report-ata-2026-04-10.csv"',
      },
    });
    const result = await readCsvResponse(res, 'fallback.csv');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.filename).toBe('day-report-ata-2026-04-10.csv');
      expect(await result.blob.text()).toContain('section;key');
    }
  });

  it('turns an error answer into the API error instead of a file', async () => {
    const res = new Response(JSON.stringify({ message: 'PERMISSION_DENIED' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });
    const result = await readCsvResponse(res, 'fallback.csv');
    expect(result.ok).toBe(false);
    if (!result.ok && !result.notCsv) {
      expect(result.error).toBeInstanceOf(AdminApiError);
      expect((result.error as AdminApiError).code).toBe('PERMISSION_DENIED');
      expect((result.error as AdminApiError).status).toBe(403);
    } else {
      throw new Error('expected an API error');
    }
  });

  it('refuses a successful answer that is not CSV (an HTML error page, JSON)', async () => {
    const res = new Response('<html></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    expect(await readCsvResponse(res, 'fallback.csv')).toEqual({ ok: false, notCsv: true });
  });

  it('falls back to a safe name when the header is missing or names a path', () => {
    expect(attachmentFilename(null, 'x.csv')).toBe('x.csv');
    expect(attachmentFilename('attachment; filename="../etc/passwd"', 'x.csv')).toBe('x.csv');
    expect(attachmentFilename('attachment; filename="a.csv"', 'x.csv')).toBe('a.csv');
  });
});
