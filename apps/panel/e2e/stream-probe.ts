import type { Page } from '@playwright/test';

/** One live stream request the panel page made, as the page's own fetch saw it. */
export interface ProbedStream {
  readonly url: string;
  /** The Last-Event-ID header the panel sent (null on a first open). */
  readonly lastEventId: string | null;
  /** HTTP status, 0 while pending or when the request failed. */
  readonly status: number;
  /** `id:` values of the events that arrived on this stream, in order. */
  readonly eventIds: number[];
}

declare global {
  interface Window {
    __qrProbedStreams?: ProbedStream[];
  }
}

/**
 * Records every live stream the page opens from now on (install before navigating): the
 * Last-Event-ID it was resumed from and the ids of the events it delivered. The page reads its
 * own copy of the body (a tee), so the panel's live layer runs unchanged.
 */
export async function probeStreams(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const streams: {
      url: string;
      lastEventId: string | null;
      status: number;
      eventIds: number[];
    }[] = [];
    window.__qrProbedStreams = streams;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!/\/api\/admin\/branches\/[^/]+\/stream/.test(url)) return original(input, init);
      const entry = {
        url,
        lastEventId: new Headers(init?.headers).get('last-event-id'),
        status: 0,
        eventIds: [] as number[],
      };
      streams.push(entry);
      const res = await original(input, init);
      entry.status = res.status;
      if (!res.body) return res;
      const [mine, theirs] = res.body.tee();
      void (async () => {
        const reader = mine.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              if (line.startsWith('id:')) entry.eventIds.push(Number(line.slice(3).trim()));
            }
          }
        } catch {
          // The panel closed the stream.
        }
      })();
      return new Response(theirs, { status: res.status, headers: res.headers });
    };
  });
}

export function probedStreams(page: Page): Promise<ProbedStream[]> {
  return page.evaluate(() => (window.__qrProbedStreams ?? []).map((s) => ({ ...s })));
}
