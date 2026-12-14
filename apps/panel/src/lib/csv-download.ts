import { AdminApiError, parseApiErrorBody } from './errors';

export type CsvDownloadResult =
  | { readonly ok: true; readonly blob: Blob; readonly filename: string }
  | { readonly ok: false; readonly notCsv: true }
  | { readonly ok: false; readonly notCsv: false; readonly error: unknown };

/** The file name a `Content-Disposition: attachment; filename="…"` header names, else `fallback`. */
export function attachmentFilename(disposition: string | null, fallback: string): string {
  const match = disposition ? /filename="([^"]+)"/i.exec(disposition) : null;
  const name = match?.[1]?.trim();
  return name && !/[/\\]/.test(name) ? name : fallback;
}

/**
 * Reads a CSV download answer. Only a 2xx `text/csv` answer becomes a file; an error answer is
 * returned as the API's error (shown on screen), never saved as a file.
 */
export async function readCsvResponse(
  response: Response,
  fallbackName: string,
): Promise<CsvDownloadResult> {
  const type = response.headers.get('content-type') ?? '';
  if (response.ok && /^text\/csv\b/i.test(type)) {
    return {
      ok: true,
      blob: await response.blob(),
      filename: attachmentFilename(response.headers.get('content-disposition'), fallbackName),
    };
  }
  if (response.ok) return { ok: false, notCsv: true };
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(await response.text());
  } catch {
    parsed = null;
  }
  return {
    ok: false,
    notCsv: false,
    error: parseApiErrorBody(response.status, parsed, response.headers.get('retry-after')),
  };
}

/** Fetches a same-origin CSV and saves it through a temporary link; the error otherwise. */
export async function downloadCsv(url: string, fallbackName: string): Promise<CsvDownloadResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'text/csv' },
    });
  } catch {
    return { ok: false, notCsv: false, error: new AdminApiError(0, 'NETWORK') };
  }
  const result = await readCsvResponse(response, fallbackName);
  if (result.ok) {
    const href = URL.createObjectURL(result.blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = result.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 0);
  }
  return result;
}
