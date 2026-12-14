/**
 * Optional new-ticket chime synthesised with the Web Audio API (zero asset files).
 * Never autoplays before an explicit user gesture calls `unlock()`.
 */
export class TicketChime {
  private ctx: AudioContext | null = null;
  private enabled = false;

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Must be called inside a user gesture (click/key) to enable sound and unlock AudioContext. */
  setEnabled(next: boolean): boolean {
    this.enabled = next;
    if (!next) return false;
    const Ctor =
      typeof window !== 'undefined'
        ? (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!Ctor) {
      this.enabled = false;
      return false;
    }
    try {
      if (!this.ctx) this.ctx = new Ctor();
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      this.enabled = false;
      return false;
    }
    return true;
  }

  play(): void {
    if (!this.enabled || !this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.23);
    } catch {
      // Audio playback blocked or closed.
    }
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.enabled = false;
  }
}
