/**
 * When the payments loop runs its next cycle (main.ts): after its wait, earlier when the database
 * notifies (LISTEN) or the service is told to stop.
 *
 * - A nudge during a cycle is kept: the next wait is skipped, the work it announced is not lost.
 * - A nudge during a wait ends the wait.
 * - While the loop backs off after failures, nudges neither end nor skip the back-off: the cycle
 *   after it sees the work anyway, and a failing database is not hammered.
 * - Stop wins: it ends any wait, back-off included, and every later wait returns at once.
 */
export class LoopSignal {
  private wake: (() => void) | null = null;
  private wakeOnNudge = false;
  private nudged = false;
  private stopped = false;

  /** Whether stop() was called. */
  get stopping(): boolean {
    return this.stopped;
  }

  /** The database has work (a notification) or the loop must look again (a lost listener). */
  nudge(): void {
    if (!this.wake) this.nudged = true;
    else if (this.wakeOnNudge) this.wake();
  }

  /** The service is stopping. */
  stop(): void {
    this.stopped = true;
    this.wake?.();
  }

  /**
   * Waits `delayMs` before the next cycle. `backingOff`: the loop waits after failures; nudges
   * do not shorten it. Resolves at once when stopping or, outside a back-off, when nudged since
   * the last wait.
   */
  async wait(delayMs: number, backingOff: boolean): Promise<void> {
    const skip = this.nudged && !backingOff;
    this.nudged = false;
    if (this.stopped || skip || delayMs <= 0) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, delayMs);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = done;
      this.wakeOnNudge = !backingOff;
    });
    this.wake = null;
  }
}
