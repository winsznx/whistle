"use client";

import { useQuery, type QueryKey } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { useNow } from "./use-now";

const RETRY_STEPS_MS = [5_000, 10_000, 20_000, 30_000];

export function retryDelayMs(failureCount: number): number {
  return RETRY_STEPS_MS[Math.min(Math.max(failureCount - 1, 0), RETRY_STEPS_MS.length - 1)] ?? 30_000;
}

interface ApiQueryOptions<T> {
  queryKey: QueryKey;
  queryFn: () => Promise<T>;
  refetchIntervalMs?: number | false;
  enabled?: boolean;
}

export function useApiQuery<T>({ queryKey, queryFn, refetchIntervalMs = false, enabled = true }: ApiQueryOptions<T>) {
  const query = useQuery({
    queryKey,
    queryFn,
    enabled,
    retry: false,
    refetchInterval: (q) => (q.state.status === "error" ? retryDelayMs(q.state.fetchFailureCount) : refetchIntervalMs),
  });
  const isError = query.status === "error";
  const now = useNow(1000, isError);
  const retryAt = isError ? query.errorUpdatedAt + retryDelayMs(query.failureCount) : 0;
  const retryInSeconds = isError && now > 0 ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : null;
  const notFound = query.error instanceof ApiError && query.error.status === 404;
  return { ...query, retryInSeconds, notFound };
}
