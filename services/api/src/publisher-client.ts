import { publisherStatusSchema, type PublisherStatus } from "@whistle/shared";

export interface PublisherResponse {
  status: number;
  body: unknown;
}

/** The publisher's internal HTTP API (BUILD_SPEC guided run). Faked in tests. */
export interface PublisherClient {
  startGuided(): Promise<PublisherResponse>;
  status(): Promise<PublisherStatus | null>;
}

export class HttpPublisherClient implements PublisherClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly timeoutMs = 8_000,
  ) {}

  async startGuided(): Promise<PublisherResponse> {
    const res = await fetch(new URL("/internal/guided", this.baseUrl), {
      method: "POST",
      headers: { "x-internal-token": this.token, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { error: { code: "bad_gateway", message: "publisher returned a non-JSON response" } };
    }
    return { status: res.status, body };
  }

  async status(): Promise<PublisherStatus | null> {
    const res = await fetch(new URL("/internal/status", this.baseUrl), {
      headers: { "x-internal-token": this.token },
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return null;
    const parsed = publisherStatusSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  }
}

/** Caches the scheduler's next start time so list endpoints never wait on the publisher. */
export class ScheduleCache {
  private value: { nextStartMs: number | null; enabled: boolean } = { nextStartMs: null, enabled: false };
  private fetchedAt = 0;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly client: PublisherClient,
    private readonly ttlMs = 5_000,
    private readonly now: () => number = Date.now,
  ) {}

  current(): { nextStartMs: number | null; enabled: boolean } {
    if (this.now() - this.fetchedAt > this.ttlMs && !this.inFlight) {
      this.inFlight = this.client
        .status()
        .then((s) => {
          this.value = s ? { nextStartMs: s.scheduler.nextStartMs, enabled: s.scheduler.enabled } : { nextStartMs: null, enabled: false };
        })
        .catch(() => {
          this.value = { nextStartMs: null, enabled: false };
        })
        .finally(() => {
          this.fetchedAt = this.now();
          this.inFlight = null;
        });
    }
    return this.value;
  }
}
