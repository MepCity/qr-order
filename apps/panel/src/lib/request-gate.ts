export interface GateTicket {
  readonly signal: AbortSignal;
  /** False once the gate was reset after this ticket started (or the request was aborted). */
  readonly isCurrent: () => boolean;
}

export type GatedResult<R> =
  | { readonly status: 'ok'; readonly value: R }
  | { readonly status: 'error'; readonly error: unknown }
  | { readonly status: 'stale' };

/**
 * Tracks request generations for a list view. `reset()` (on filter change, reload or unmount)
 * aborts every in-flight request and makes their results stale, so a slow "load more" page from
 * the previous query can never be merged into the new list.
 */
export class RequestGate {
  private generation = 0;
  private readonly controllers = new Set<AbortController>();

  reset(): void {
    this.generation++;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
  }

  start(): GateTicket {
    const controller = new AbortController();
    this.controllers.add(controller);
    const generation = this.generation;
    return {
      signal: controller.signal,
      isCurrent: () => generation === this.generation && !controller.signal.aborted,
    };
  }

  /** Runs `task` under `ticket`; results and errors of a superseded request report `stale`. */
  async run<R>(
    ticket: GateTicket,
    task: (signal: AbortSignal) => Promise<R>,
  ): Promise<GatedResult<R>> {
    try {
      const value = await task(ticket.signal);
      return ticket.isCurrent() ? { status: 'ok', value } : { status: 'stale' };
    } catch (error) {
      return ticket.isCurrent() ? { status: 'error', error } : { status: 'stale' };
    } finally {
      this.release(ticket);
    }
  }

  private release(ticket: GateTicket): void {
    for (const controller of this.controllers) {
      if (controller.signal === ticket.signal) this.controllers.delete(controller);
    }
  }
}
