import type { ServerResponse } from 'node:http';
import type { FeedEventDto, FeedPageDto } from './boards.service.js';

export const DEFAULT_MAX_QUEUE_CHUNKS = 256;
export const DEFAULT_MAX_QUEUE_BYTES = 256 * 1024;

export interface SseWriterOptions {
  readonly maxQueueChunks: number;
  readonly maxQueueBytes: number;
  readonly onOverflow: () => void;
  readonly onClosed: () => void;
}

export const formatChangedEvent = (ev: FeedEventDto) =>
  `id: ${ev.seq}\nevent: changed\ndata: ${JSON.stringify(ev)}\n\n`;

export const formatResetEvent = (seq: number) =>
  `event: reset\ndata: ${JSON.stringify({ seq })}\n\n`;

export function writeSseHeaders(res: ServerResponse): void {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  // no-transform: no proxy or compression middleware may rewrite (and so buffer) the stream.
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
}

export function emitFeedPage(
  writer: SseWriter,
  page: FeedPageDto,
  isClosed: () => boolean,
): bigint | null {
  if (page.reset) {
    writer.write(formatResetEvent(page.seq));
    return BigInt(page.seq);
  }
  for (const ev of page.events) {
    if (!writer.write(formatChangedEvent(ev)) || isClosed()) return null;
  }
  return BigInt(page.seq);
}

/**
 * Bounded SSE chunk writer for one HTTP response. Under socket backpressure it queues chunks up
 * to `maxQueueChunks` / `maxQueueBytes`; beyond that it invokes `onOverflow` so slow consumers are
 * dropped rather than buffering without limit.
 */
export class SseWriter {
  private backpressured = false;
  private queuedBytes = 0;
  private readonly queue: string[] = [];
  private disposed = false;

  constructor(
    private readonly res: ServerResponse,
    private readonly options: SseWriterOptions,
  ) {}

  private readonly onDrain = () => {
    this.backpressured = false;
    while (!this.disposed && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next === undefined) break;
      this.queuedBytes -= Buffer.byteLength(next, 'utf8');
      if (!this.res.write(next)) {
        this.backpressured = true;
        this.res.once('drain', this.onDrain);
        return;
      }
    }
  };

  write(chunk: string): boolean {
    if (this.disposed) return false;
    if (this.res.writableEnded || this.res.destroyed) {
      this.options.onClosed();
      return false;
    }
    if (!this.backpressured) {
      if (!this.res.write(chunk)) {
        this.backpressured = true;
        this.res.once('drain', this.onDrain);
      }
      return true;
    }
    const bytes = Buffer.byteLength(chunk, 'utf8');
    if (
      this.queue.length + 1 > this.options.maxQueueChunks ||
      this.queuedBytes + bytes > this.options.maxQueueBytes
    ) {
      this.options.onOverflow();
      return false;
    }
    this.queue.push(chunk);
    this.queuedBytes += bytes;
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queue.length = 0;
    this.queuedBytes = 0;
    this.res.off('drain', this.onDrain);
  }
}
