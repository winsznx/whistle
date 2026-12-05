import { z } from "zod";
import { guidedRunSchema, type GuidedRun } from "@whistle/shared";
import { getActiveGuidedRun, getLatestGuidedRun, type Db } from "@whistle/shared/db";
import { ApiError } from "./errors.js";
import type { PublisherClient } from "./publisher-client.js";
import { guidedRun } from "./records.js";

export interface GuidedGateOptions {
  cooldownMs: number;
  perIpMs: number;
  now?: () => number;
}

export interface GuidedStartResult {
  created: boolean;
  run: GuidedRun;
}

const retryBodySchema = z.object({ retryAfterMs: z.number().nonnegative() });

function rateLimited(retryAfterMs: number, message: string): ApiError {
  return new ApiError(429, "rate_limited", message, { retryAfterMs: Math.max(0, Math.ceil(retryAfterMs)) });
}

/**
 * Starts a guided run or joins the one in progress (BUILD_SPEC). A new run is forwarded to the publisher only
 * after the global cooldown since the last run ended and at most once per IP every few minutes. Concurrent
 * requests share one forward.
 */
export class GuidedGate {
  private readonly lastStartByIp = new Map<string, number>();
  private inFlight: Promise<GuidedStartResult> | null = null;
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    private readonly publisher: PublisherClient,
    private readonly opts: GuidedGateOptions,
  ) {
    this.now = opts.now ?? Date.now;
  }

  async start(ip: string): Promise<GuidedStartResult> {
    const active = getActiveGuidedRun(this.db);
    if (active) return { created: false, run: guidedRun(this.db, active) };
    if (this.inFlight) return this.inFlight;
    const now = this.now();
    const latest = getLatestGuidedRun(this.db);
    const endedMs = latest?.ended_ms ?? null;
    if (endedMs !== null && now - endedMs < this.opts.cooldownMs) {
      throw rateLimited(endedMs + this.opts.cooldownMs - now, "A guided run just finished. The next one can start shortly.");
    }
    const lastForIp = this.lastStartByIp.get(ip);
    if (lastForIp !== undefined && now - lastForIp < this.opts.perIpMs) {
      throw rateLimited(lastForIp + this.opts.perIpMs - now, "You started a guided run a moment ago. Try again shortly.");
    }
    this.inFlight = this.forward(ip).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async forward(ip: string): Promise<GuidedStartResult> {
    let response;
    try {
      response = await this.publisher.startGuided();
    } catch {
      throw new ApiError(503, "publisher_unavailable", "The guided run service is not reachable right now.");
    }
    if (response.status === 429) {
      const retry = retryBodySchema.safeParse(response.body);
      throw rateLimited(retry.success ? retry.data.retryAfterMs : this.opts.cooldownMs, "A guided run cannot start yet.");
    }
    if (response.status >= 400) {
      throw new ApiError(502, "publisher_error", `The guided run service answered ${response.status}.`);
    }
    const parsed = guidedRunSchema.safeParse(response.body);
    if (!parsed.success) throw new ApiError(502, "publisher_error", "The guided run service sent an unexpected response.");
    this.lastStartByIp.set(ip, this.now());
    this.prune();
    return { created: true, run: parsed.data };
  }

  private prune(): void {
    const cutoff = this.now() - this.opts.perIpMs;
    for (const [ip, at] of this.lastStartByIp) if (at < cutoff) this.lastStartByIp.delete(ip);
  }
}
