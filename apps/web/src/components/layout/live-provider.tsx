"use client";

import { createContext, useContext, useEffect, useEffectEvent, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { STREAM_URL } from "@/lib/api";
import { LIVE_EVENT_TYPES, LiveStore, type LiveEventType, type LiveState } from "@/lib/live-store";

const RECONNECT_MS = 3_000;

const LiveContext = createContext<LiveStore | null>(null);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new LiveStore());
  const queryClient = useQueryClient();

  useEffect(() => {
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const onMessage = (type: (typeof LIVE_EVENT_TYPES)[number]) => (event: MessageEvent<string>) => {
      let data: unknown;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      store.dispatch(type, data);
    };

    const connect = () => {
      source = new EventSource(STREAM_URL);
      source.onopen = () => store.setStatus("open");
      source.onerror = () => {
        if (!source || source.readyState !== EventSource.CLOSED) {
          store.setStatus("connecting");
          return;
        }
        store.setStatus("reconnecting");
        source.close();
        if (!disposed) reconnectTimer = setTimeout(connect, RECONNECT_MS);
      };
      for (const type of LIVE_EVENT_TYPES) source.addEventListener(type, onMessage(type));
    };

    connect();

    const unsubscribe = store.onEvent((type) => {
      if (type === "play" || type === "run") {
        void queryClient.invalidateQueries({ queryKey: ["matches"] });
        void queryClient.invalidateQueries({ queryKey: ["timeline"] });
      }
      if (type === "guided") void queryClient.invalidateQueries({ queryKey: ["guided"] });
    });

    return () => {
      disposed = true;
      unsubscribe();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      source?.close();
    };
  }, [store, queryClient]);

  return <LiveContext.Provider value={store}>{children}</LiveContext.Provider>;
}

function useLiveStore(): LiveStore {
  const store = useContext(LiveContext);
  if (!store) throw new Error("useLive must be used inside LiveProvider");
  return store;
}

/** Selectors must return a slice of state (stable reference), not a newly built value. Derive with useMemo in the caller. */
export function useLive<T>(selector: (state: LiveState) => T): T {
  const store = useLiveStore();
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getSnapshot()),
    () => selector(store.getServerSnapshot()),
  );
}

/** Runs `handler` for every SSE event after it is applied to the store. */
export function useLiveEvent(handler: (type: LiveEventType, state: LiveState) => void, enabled = true): void {
  const store = useLiveStore();
  const onEvent = useEffectEvent(handler);
  useEffect(() => {
    if (!enabled) return;
    return store.onEvent((type, state) => onEvent(type, state));
  }, [store, enabled]);
}
