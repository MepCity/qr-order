import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Client, type Notification } from 'pg';
import type { DatabaseConfig } from '../config.js';
import { describeError, type LogSink } from '../logging.js';
import type { FeedHub } from './feed-hub.js';

/** Branch feed changes (0009_operations.sql feed_assign): payload is a branch uuid. */
export const FEED_CHANNEL = 'qr_feed';
/** Session ends and membership changes (0006_identity.sql session_changed). */
export const SESSION_CHANNEL = 'qr_staff_session';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const BRANCH_PAYLOAD = new RegExp(`^${UUID}$`, 'i');
const SESSION_PAYLOAD = new RegExp(`^(session|user):(${UUID})$`, 'i');
const DEFAULT_BASE_BACKOFF_MS = 250;
const DEFAULT_MAX_BACKOFF_MS = 10_000;
/** TCP keepalive on the LISTEN socket, so a silently dropped connection is noticed. */
const KEEPALIVE_INITIAL_DELAY_MS = 10_000;

/** Minimal client contract so unit tests can drive reconnects without a socket. */
export interface ListenClient {
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  end(): Promise<unknown>;
  on(event: 'notification', listener: (msg: Notification) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  removeAllListeners(): unknown;
}

export interface FeedListenerOptions {
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly createClient?: () => ListenClient;
  /** Disables automatic LISTEN startup (for tests probing fallback polling without LISTEN). */
  readonly disabled?: boolean;
}

/**
 * idle → connecting → listening; any loss → waiting (backoff timer) → connecting; stopped is final.
 * The timer runs only in `waiting`, where no attempt is in flight, and every attempt carries a
 * generation: whatever a superseded attempt or client reports later is ignored.
 */
export type ListenerState = 'idle' | 'connecting' | 'listening' | 'waiting' | 'stopped';

/**
 * One dedicated PostgreSQL connection per API process running `LISTEN qr_feed` and
 * `LISTEN qr_staff_session`. A feed notification wakes the streams of that branch; a session
 * notification makes the streams of that session (or user) check it now. On (re)connect every
 * stream re-reads, spread over the hub's jitter, so nothing missed waits for the fallback poll.
 */
export class FeedListener implements OnModuleInit, OnModuleDestroy {
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly createClient: () => ListenClient;
  private readonly disabled: boolean;
  private state: ListenerState = 'idle';
  private generation = 0;
  private client: ListenClient | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private connectedOnce = false;

  constructor(
    config: DatabaseConfig,
    private readonly hub: FeedHub,
    private readonly log: LogSink,
    options: FeedListenerOptions = {},
  ) {
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.disabled = options.disabled ?? false;
    this.createClient =
      options.createClient ??
      (() =>
        new Client({
          connectionString: config.url,
          connectionTimeoutMillis: config.connectionTimeoutMs,
          application_name: 'qr-feed-listener',
          keepAlive: true,
          keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
        }));
  }

  get currentState(): ListenerState {
    return this.state;
  }

  onModuleInit(): void {
    if (this.disabled || this.state !== 'idle') return;
    this.attempt();
  }

  async onModuleDestroy(): Promise<void> {
    this.state = 'stopped';
    this.generation += 1;
    this.hub.closeAll();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const current = this.client;
    this.client = null;
    if (current) await retire(current);
  }

  /** Drops the current LISTEN connection (tests: reconnect and fallback behaviour). */
  async dropConnection(): Promise<void> {
    await this.client?.end().catch(() => undefined);
  }

  private attempt(): void {
    if (this.state === 'stopped') return;
    this.state = 'connecting';
    const generation = ++this.generation;
    const client = this.createClient();
    this.client = client;
    const lost = (error?: Error) => this.lost(generation, client, error);
    client.on('error', lost);
    client.on('end', () => lost());
    client.on('notification', (msg) => this.route(msg));
    void (async () => {
      try {
        await client.connect();
        if (generation !== this.generation) return;
        await client.query(`LISTEN ${FEED_CHANNEL}`);
        await client.query(`LISTEN ${SESSION_CHANNEL}`);
        if (generation !== this.generation) return;
        this.state = 'listening';
        this.failures = 0;
        const reconnected = this.connectedOnce;
        this.connectedOnce = true;
        if (reconnected || this.hub.stats().total > 0) this.hub.wakeAll();
      } catch (error) {
        lost(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  }

  private lost(generation: number, client: ListenClient, error?: Error): void {
    if (generation !== this.generation) return;
    this.generation += 1;
    if (this.client === client) this.client = null;
    void retire(client);
    if (this.state === 'stopped') return;
    if (error) {
      this.log({ level: 'error', event: 'feed_listener_error', error: describeError(error) });
    }
    this.state = 'waiting';
    const delay = Math.min(this.baseBackoffMs * 2 ** this.failures, this.maxBackoffMs);
    this.failures += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.state === 'waiting') this.attempt();
    }, delay);
  }

  private route(msg: Notification): void {
    const payload = msg.payload ?? '';
    if (msg.channel === FEED_CHANNEL) {
      if (BRANCH_PAYLOAD.test(payload)) this.hub.wakeBranch(payload.toLowerCase());
      return;
    }
    if (msg.channel !== SESSION_CHANNEL) return;
    const match = SESSION_PAYLOAD.exec(payload);
    const id = match?.[2]?.toLowerCase();
    if (!match || !id) return;
    if (match[1]?.toLowerCase() === 'session') this.hub.sessionChanged(id);
    else this.hub.userChanged(id);
  }
}

/** Ends a client nobody listens to any more; its late errors are swallowed, never unhandled. */
async function retire(client: ListenClient): Promise<void> {
  client.removeAllListeners();
  client.on('error', () => undefined);
  await client.end().catch(() => undefined);
}
