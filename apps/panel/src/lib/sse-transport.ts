import { parseApiErrorBody, type AdminApiError } from './errors';

export interface SseEvent {
  readonly event: string;
  readonly id: string | null;
  readonly data: string;
}

export interface StreamHandlers {
  readonly onOpen: () => void;
  readonly onHeartbeat: () => void;
  readonly onEvent: (event: SseEvent) => void;
  readonly onHttpError: (error: AdminApiError) => void;
  readonly onDisconnect: () => void;
}

export interface StreamConnection {
  readonly close: () => void;
}

export type StreamFactory = (
  url: string,
  lastEventId: string | null,
  handlers: StreamHandlers,
) => StreamConnection;

/**
 * Incremental Server-Sent Events parser. Calls `onHeartbeat` on comment lines (`: heartbeat`,
 * `: connected`) so the client silence detector resets even when the branch has no mutations.
 */
export function createSseParser(
  onHeartbeat: () => void,
  onEvent: (event: SseEvent) => void,
): { readonly push: (chunk: string) => void } {
  let buffer = '';
  let eventName = 'message';
  let eventId: string | null = null;
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length === 0) {
      eventName = 'message';
      return;
    }
    onEvent({ event: eventName, id: eventId, data: dataLines.join('\n') });
    eventName = 'message';
    dataLines = [];
  };

  const processLine = (line: string) => {
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) {
      onHeartbeat();
      return;
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value || 'message';
    else if (field === 'data') dataLines.push(value);
    else if (field === 'id' && !value.includes('\0')) eventId = value;
  };

  return {
    push(chunk: string) {
      buffer += chunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        processLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    },
  };
}

/**
 * Fetch-backed SSE transport for `/api/admin/branches/:id/stream`.
 * Unlike browser `window.EventSource`, this observes HTTP status codes (401, 403, 404, 429
 * STREAM_LIMIT), reads SSE comment heartbeats for the 45 s silence watchdog, and sends
 * `Last-Event-ID` across controlled backoff-with-jitter reconnects.
 */
export const fetchStreamFactory: StreamFactory = (url, lastEventId, handlers) => {
  const controller = new AbortController();
  let closed = false;

  const headers = new Headers({ accept: 'text/event-stream' });
  if (lastEventId !== null) headers.set('last-event-id', lastEventId);

  void (async () => {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch {
      if (!closed) handlers.onDisconnect();
      return;
    }
    if (closed) return;

    if (!response.ok) {
      let body: unknown = null;
      try {
        const text = await response.text();
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      if (closed) return;
      const err = parseApiErrorBody(response.status, body, response.headers.get('retry-after'));
      if ([401, 403, 404, 429].includes(response.status)) {
        handlers.onHttpError(err);
      } else {
        handlers.onDisconnect();
      }
      return;
    }

    if (!response.body) {
      handlers.onDisconnect();
      return;
    }

    handlers.onOpen();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = createSseParser(
      () => {
        if (!closed) handlers.onHeartbeat();
      },
      (ev) => {
        if (!closed) handlers.onEvent(ev);
      },
    );

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (closed) return;
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } catch {
      // Aborted or broken socket; handled below if still open.
    } finally {
      void reader.cancel().catch(() => {});
    }
    if (!closed) handlers.onDisconnect();
  })();

  return {
    close() {
      if (closed) return;
      closed = true;
      controller.abort();
    },
  };
};
