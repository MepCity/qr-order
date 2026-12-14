/**
 * Loads one record at a time for a selection that can change while a request is in flight (the
 * open check on the checks screen). Every load aborts the one before it and carries a
 * generation number; an answer is delivered only when it is the latest load, its selection is
 * still the current one, and the record it returned is that selection (`idOf`). So choosing
 * visit A then B can never leave A's detail on screen, or let an action meant for B reach A.
 */
export interface LatestLoaderOptions<D> {
  readonly fetch: (id: string, signal: AbortSignal) => Promise<D>;
  /** The id of the record an answer holds, checked against the selection. */
  readonly idOf: (data: D) => string;
  readonly onData: (id: string, data: D) => void;
  readonly onError: (id: string, error: unknown) => void;
  readonly onLoading: (loading: boolean) => void;
}

export class LatestLoader<D> {
  private generation = 0;
  private controller: AbortController | null = null;
  private current: string | null = null;
  private disposed = false;

  constructor(private readonly opts: LatestLoaderOptions<D>) {}

  get selected(): string | null {
    return this.current;
  }

  /** Changes the selection (null clears it) and loads it. */
  select(id: string | null): Promise<void> {
    this.current = id;
    return this.load();
  }

  /** Loads the current selection again (after a change on the server). */
  reload(): Promise<void> {
    return this.load();
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.controller?.abort();
    this.controller = null;
  }

  private async load(): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.generation;
    this.controller?.abort();
    this.controller = null;
    const id = this.current;
    if (id === null) {
      this.opts.onLoading(false);
      return;
    }
    const controller = new AbortController();
    this.controller = controller;
    const latest = () => !this.disposed && generation === this.generation && this.current === id;
    this.opts.onLoading(true);
    try {
      const data = await this.opts.fetch(id, controller.signal);
      if (!latest() || this.opts.idOf(data) !== id) return;
      this.opts.onData(id, data);
    } catch (error) {
      if (!latest() || controller.signal.aborted) return;
      this.opts.onError(id, error);
    } finally {
      if (generation === this.generation && !this.disposed) {
        this.controller = null;
        this.opts.onLoading(false);
      }
    }
  }
}
