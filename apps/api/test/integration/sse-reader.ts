import type { Api } from './support.js';

export interface SseFrame {
  readonly id?: string | undefined;
  readonly event?: string | undefined;
  readonly data?: string | undefined;
  readonly comment?: string | undefined;
}

/** A minimal SSE client over fetch for the stream tests. */
export class SseReader {
  private buffer = '';
  private readonly frames: SseFrame[] = [];
  private readonly waiters: (() => void)[] = [];
  private ended = false;
  readonly controller = new AbortController();
  private response?: Response;
  /** When the first chunk of the body arrived (ms since epoch). */
  firstByteAt: number | undefined;

  async connect(
    targetApi: Api,
    branchId: string,
    cookie: string,
    opts: { after?: string | undefined; lastEventId?: string | undefined } = {},
  ) {
    const query = opts.after !== undefined ? `?after=${encodeURIComponent(opts.after)}` : '';
    const r = await fetch(`${targetApi.origin}/v1/admin/branches/${branchId}/stream${query}`, {
      method: 'GET',
      headers: {
        Cookie: '__Host-qr-staff=' + cookie,
        ...(opts.lastEventId !== undefined ? { 'Last-Event-ID': opts.lastEventId } : {}),
      },
      signal: this.controller.signal,
    });
    this.response = r;
    if (r.status === 200 && r.body) {
      void this.pump(r.body.getReader());
    } else {
      this.ended = true;
    }
    return r;
  }

  private async pump(reader: ReadableStreamDefaultReader<Uint8Array>) {
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        this.firstByteAt ??= Date.now();
        this.buffer += dec.decode(value, { stream: true });
        this.parse();
      }
    } catch {
      // Aborted or closed.
    } finally {
      this.ended = true;
      this.flushWaiters();
    }
  }

  private parse() {
    for (;;) {
      const idx = this.buffer.indexOf('\n\n');
      if (idx === -1) return;
      const raw = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      const lines = raw.split('\n');
      let id: string | undefined;
      let event: string | undefined;
      let data: string | undefined;
      let comment: string | undefined;
      for (const line of lines) {
        if (line.startsWith(':')) comment = line.slice(1).trim();
        else if (line.startsWith('id: ')) id = line.slice(4);
        else if (line.startsWith('event: ')) event = line.slice(7);
        else if (line.startsWith('data: ')) data = (data ? data + '\n' : '') + line.slice(6);
      }
      this.frames.push({ id, event, data, comment });
      this.flushWaiters();
    }
  }

  private flushWaiters() {
    while (this.waiters.length) this.waiters.shift()?.();
  }

  async nextMatching(pred: (f: SseFrame) => boolean, timeoutMs = 2000): Promise<SseFrame> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const idx = this.frames.findIndex(pred);
      if (idx !== -1) {
        const [found] = this.frames.splice(idx, 1);
        return found!;
      }
      if (this.ended) throw new Error('stream ended before matching frame');
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('timed out waiting for SSE frame');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async waitEnd(timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.ended) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('timed out waiting for stream end');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async close() {
    this.controller.abort();
    await this.response?.body?.cancel().catch(() => {});
  }
}
