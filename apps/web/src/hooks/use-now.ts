"use client";

import { useCallback, useSyncExternalStore } from "react";

interface Ticker {
  now: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
}

const tickers = new Map<number, Ticker>();

function tickerFor(intervalMs: number): Ticker {
  let ticker = tickers.get(intervalMs);
  if (!ticker) {
    ticker = { now: Date.now(), listeners: new Set(), timer: null };
    tickers.set(intervalMs, ticker);
  }
  return ticker;
}

function subscribe(intervalMs: number, listener: () => void): () => void {
  const ticker = tickerFor(intervalMs);
  ticker.listeners.add(listener);
  if (!ticker.timer) {
    ticker.now = Date.now();
    ticker.timer = setInterval(() => {
      ticker.now = Date.now();
      for (const l of ticker.listeners) l();
    }, intervalMs);
  }
  return () => {
    ticker.listeners.delete(listener);
    if (ticker.listeners.size === 0 && ticker.timer) {
      clearInterval(ticker.timer);
      ticker.timer = null;
    }
  };
}

const noop = () => undefined;
const serverNow = () => 0;

/**
 * Wall clock that re-renders every `intervalMs`. Returns 0 during SSR and hydration so time-relative text never mismatches.
 * `subscribe` must keep its identity across renders: React resubscribes whenever it changes, and starting an idle
 * ticker refreshes `now`, which would re-render, resubscribe and refresh again until the update-depth limit.
 */
export function useNow(intervalMs = 1000, enabled = true): number {
  const subscribeToTicker = useCallback((listener: () => void) => (enabled ? subscribe(intervalMs, listener) : noop), [intervalMs, enabled]);
  const getSnapshot = useCallback(() => (enabled ? tickerFor(intervalMs).now : 0), [intervalMs, enabled]);
  return useSyncExternalStore(subscribeToTicker, getSnapshot, serverNow);
}
