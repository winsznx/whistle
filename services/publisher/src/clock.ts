/** Wall clock in Unix ms and a monotonic clock for scheduling. Both come from globals so fake timers can drive them. */
export interface Clock {
  nowMs(): number;
  monoMs(): number;
}

export const systemClock: Clock = {
  nowMs: () => Date.now(),
  monoMs: () => performance.now(),
};

/** Resolves after `ms` using the global timer, so tests can advance it with fake timers. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
