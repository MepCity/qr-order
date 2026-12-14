/** Named one-shot and repeating timers of one owner; at most one timer per name. */
export class TimerBag<K extends string> {
  private readonly handles = new Map<
    K,
    { readonly id: ReturnType<typeof setTimeout>; readonly repeat: boolean }
  >();

  /** (Re)arms `name` to run `fn` once after `ms`. */
  timeout(name: K, ms: number, fn: () => void): void {
    this.clear(name);
    const id = setTimeout(() => {
      this.handles.delete(name);
      fn();
    }, ms);
    this.handles.set(name, { id, repeat: false });
  }

  /** (Re)arms `name` to run `fn` every `ms`. */
  interval(name: K, ms: number, fn: () => void): void {
    this.clear(name);
    this.handles.set(name, { id: setInterval(fn, ms), repeat: true });
  }

  has(name: K): boolean {
    return this.handles.has(name);
  }

  clear(...names: K[]): void {
    for (const name of names) {
      const handle = this.handles.get(name);
      if (!handle) continue;
      if (handle.repeat) clearInterval(handle.id);
      else clearTimeout(handle.id);
      this.handles.delete(name);
    }
  }

  clearAll(): void {
    this.clear(...this.handles.keys());
  }
}
