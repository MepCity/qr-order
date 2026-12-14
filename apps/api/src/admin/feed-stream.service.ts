import type { IncomingMessage, ServerResponse } from 'node:http';
import { OPERATION_LIMITS } from '@qr/domain';
import { ApiError, forbidden } from '../errors.js';
import type { LogSink } from '../logging.js';
import type { FeedPageDto } from './boards.service.js';
import type { FeedHub } from './feed-hub.js';
import { FeedSubscription, type SubscriptionTimings } from './feed-subscription.js';
import { callOp, parseSeq, streamQuery } from './operations-validation.js';
import { DEFAULT_MAX_QUEUE_BYTES, DEFAULT_MAX_QUEUE_CHUNKS } from './sse-writer.js';
import type { StaffContext, StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { StreamGate, StreamGateCancelled } from './stream-gate.js';
import { parseAdmin, parseUuid } from './validation.js';

export const DEFAULT_HEARTBEAT_MS = 20_000;
export const DEFAULT_FALLBACK_POLL_MS = 15_000;
export const DEFAULT_REVALIDATE_MS = 60_000;
export const DEFAULT_REVALIDATE_GRACE_MS = 10_000;

export interface FeedStreamOptions {
  readonly heartbeatMs?: number;
  readonly fallbackPollMs?: number;
  readonly revalidateMs?: number;
  readonly revalidateGraceMs?: number;
  readonly maxQueueChunks?: number;
  readonly maxQueueBytes?: number;
  readonly pageSize?: number;
  readonly now?: () => number;
  /** The process's stream read gate; tests pass one to observe it. */
  readonly gate?: StreamGate;
}

interface Opened {
  readonly context: StaffContext & { readonly tenantId: string };
  readonly branchId: string;
  readonly cursor: bigint;
  readonly firstPage: FeedPageDto | null;
}

/**
 * Server-Sent Events stream for `GET /v1/admin/branches/:id/stream` (docs/api.md). Every database
 * access of a stream, the opening included, is a passive staff transaction (withStaffPassive): it
 * checks the session like any request but never keeps it alive, and cannot write. Reads queue at
 * the stream gate so streams never take more than a few of the staff pool's connections.
 */
export class FeedStreamService {
  private readonly timings: SubscriptionTimings;
  private readonly pageSize: number;
  readonly gate: StreamGate;

  constructor(
    private readonly db: StaffDatabase,
    private readonly hub: FeedHub,
    private readonly log: LogSink,
    options: FeedStreamOptions = {},
  ) {
    this.timings = {
      heartbeatMs: options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS,
      fallbackPollMs: options.fallbackPollMs ?? DEFAULT_FALLBACK_POLL_MS,
      revalidateMs: options.revalidateMs ?? DEFAULT_REVALIDATE_MS,
      revalidateGraceMs: options.revalidateGraceMs ?? DEFAULT_REVALIDATE_GRACE_MS,
      maxQueueChunks: options.maxQueueChunks ?? DEFAULT_MAX_QUEUE_CHUNKS,
      maxQueueBytes: options.maxQueueBytes ?? DEFAULT_MAX_QUEUE_BYTES,
      now: options.now ?? Date.now,
    };
    this.pageSize = options.pageSize ?? OPERATION_LIMITS.feedPageDefault;
    this.gate = options.gate ?? new StreamGate();
  }

  /**
   * Opens a stream. Order of answers: a method other than GET 405, then the session (401), its
   * tenant and permission (403), then the request (400), then the branch (404), then the limits
   * (429); only then the 200 and the first byte.
   */
  async open(
    req: IncomingMessage,
    res: ServerResponse,
    token: string | undefined,
    rawBranchId: string,
    rawQuery: unknown,
    lastEventId: string | undefined,
    correlation?: string,
  ): Promise<void> {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      throw new ApiError(405, 'METHOD_NOT_ALLOWED');
    }
    // A client that leaves while the opening read still waits at the gate takes it off the queue
    // (the response closes before it ends only when the connection went away).
    const left = new AbortController();
    const onLeave = () => left.abort();
    res.once('close', onLeave);
    const opened = await this.gate
      .run(
        () =>
          this.db.withStaffPassive(token, correlation, async (db, context): Promise<Opened> => {
            const tenantId = this.authorise(context);
            const branchId = parseUuid(rawBranchId, 'id');
            const query = parseAdmin(streamQuery, rawQuery);
            const after = resolveAfter(lastEventId, query.after);
            if (after === undefined) {
              const position = await callOp<{ seq: number }>(db, 'SELECT feed_position($1) AS r', [
                branchId,
              ]);
              return {
                context: { ...context, tenantId },
                branchId,
                cursor: BigInt(position.seq),
                firstPage: null,
              };
            }
            const page = await callOp<FeedPageDto>(
              db,
              'SELECT feed_read($1, $2::bigint, $3) AS r',
              [branchId, after.toString(), this.pageSize],
            );
            return { context: { ...context, tenantId }, branchId, cursor: after, firstPage: page };
          }),
        left.signal,
      )
      .catch((error: unknown) => {
        // The client left while the read waited: nobody is there to answer.
        if (error instanceof StreamGateCancelled) return null;
        throw error;
      })
      .finally(() => res.off('close', onLeave));
    if (opened === null) return;
    if (req.destroyed || res.destroyed || res.writableEnded) return;
    const { context, branchId } = opened;
    const subscription = new FeedSubscription(
      req,
      res,
      {
        branchId,
        sessionId: context.sessionId,
        userId: context.userId,
        tenantId: context.tenantId,
        cursor: opened.cursor,
        firstPage: opened.firstPage,
      },
      (cursor, signal) =>
        this.readNext(
          token,
          context.sessionId,
          context.tenantId,
          branchId,
          cursor,
          correlation,
          signal,
        ),
      this.timings,
      this.log,
    );
    subscription.start(this.hub);
  }

  private authorise(context: StaffContext): string {
    requirePermission(context, 'orders.read');
    if (context.tenantId === null) throw forbidden('TENANT_REQUIRED');
    return context.tenantId;
  }

  /** One validating read: the same session, still in the same tenant, still allowed to read. */
  private readNext(
    token: string | undefined,
    sessionId: string,
    tenantId: string,
    branchId: string,
    cursor: bigint,
    correlation: string | undefined,
    signal: AbortSignal,
  ): Promise<FeedPageDto> {
    return this.gate.run(
      () =>
        this.db.withStaffPassive(token, correlation, async (db, context) => {
          if (this.authorise(context) !== tenantId || context.sessionId !== sessionId) {
            throw forbidden('PERMISSION_DENIED');
          }
          return callOp<FeedPageDto>(db, 'SELECT feed_read($1, $2::bigint, $3) AS r', [
            branchId,
            cursor.toString(),
            this.pageSize,
          ]);
        }),
      signal,
    );
  }
}

function resolveAfter(lastEventId: string | undefined, queryAfter: string | undefined) {
  if (lastEventId !== undefined && lastEventId.trim() !== '') {
    return parseSeq(lastEventId, 'Last-Event-ID');
  }
  if (queryAfter !== undefined) return parseSeq(queryAfter, 'after');
  return undefined;
}
