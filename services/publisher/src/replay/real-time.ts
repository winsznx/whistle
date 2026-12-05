import { systemClock, type Clock } from "../clock.js";

export interface ScheduledAction {
  /** Offset in ms from the anchor. */
  atMs: number;
  run: () => void;
}

/**
 * Fires actions at fixed offsets from a monotonic anchor. Each wait is recomputed from the monotonic clock, so timer
 * lateness never accumulates across a 90-minute replay. Actions with equal offsets run in insertion order.
 */
export class RealTimeScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cancelled = false;
  private wake: (() => void) | null = null;

  constructor(private readonly clock: Clock = systemClock) {}

  async run(anchorMonoMs: number, actions: readonly ScheduledAction[]): Promise<void> {
    const queue = actions.map((a, i) => ({ ...a, i })).sort((a, b) => a.atMs - b.atMs || a.i - b.i);
    let index = 0;
    while (index < queue.length && !this.cancelled) {
      const next = queue[index]!;
      const delay = anchorMonoMs + next.atMs - this.clock.monoMs();
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          this.timer = setTimeout(resolve, delay);
        });
        this.timer = null;
        this.wake = null;
        continue;
      }
      while (index < queue.length && !this.cancelled && anchorMonoMs + queue[index]!.atMs <= this.clock.monoMs()) {
        queue[index]!.run();
        index += 1;
      }
    }
  }

  cancel(): void {
    this.cancelled = true;
    if (this.timer) clearTimeout(this.timer);
    this.wake?.();
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }
}
