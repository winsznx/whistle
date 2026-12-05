import type { ServerResponse } from "node:http";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { buildEvidence, hopMissing, hopSamples, readOutages, runScope, type EvidenceJson, type Outage } from "@whistle/evidence";
import { summarize, type Deployments } from "@whistle/shared";
import { getActiveGuidedRun, getGuidedRun, getLatestGuidedRun, type Db, type RunRow } from "@whistle/shared/db";
import { allowedOrigins, type ApiConfig } from "./config.js";
import { ApiError, badRequest, notFound } from "./errors.js";
import { GuidedGate } from "./guided.js";
import { healthSnapshot } from "./health.js";
import { listMatches, matchDetail, timeline, type ParamsReader } from "./matches.js";
import type { PublisherClient } from "./publisher-client.js";
import { ScheduleCache } from "./publisher-client.js";
import { betsQuerySchema, guidedRun, listBets, listRuns, listTransactions, runDetail, toRun, transactionsQuerySchema } from "./records.js";
import { DbTailer, type StreamEvent } from "./stream/tailer.js";

export interface AppDeps {
  db: Db;
  config: Pick<
    ApiConfig,
    "WEB_ORIGIN" | "NODE_ENV" | "RATE_LIMIT_PER_MIN" | "MAX_STREAMS_PER_IP" | "GUIDED_COOLDOWN_MS" | "GUIDED_PER_IP_MS" | "GIT_COMMIT" | "LOG_LEVEL"
  >;
  deployments: () => Deployments | null;
  publisher: PublisherClient;
  params: ParamsReader;
  outages?: () => Outage[];
  now?: () => number;
  tailer?: DbTailer;
  logger?: boolean;
  evidenceTtlMs?: number;
  pingMs?: number;
}

const idParam = z.object({ id: z.coerce.number().int().nonnegative() });
const textIdParam = z.object({ id: z.string().min(1).max(128) });
const latencyQuery = z.object({
  run: z.string().max(128).optional(),
  kind: z.enum(["play", "tick"]).default("tick"),
  hop: z.enum(["reactive", "relay_base", "relay_unichain"]).default("relay_base"),
  samples: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === "true" || v === "1"),
});
const MAX_SAMPLES = 10_000;
const MAX_BUFFERED_BYTES = 1_000_000;

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw badRequest(result.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return result.data;
}

function frame(event: Pick<StreamEvent, "id" | "type" | "data">): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

function errorBody(code: string, message: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { error: { code, message }, ...extra };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const now = deps.now ?? Date.now;
  const app = Fastify({
    logger: deps.logger === false ? false : { level: deps.config.LOG_LEVEL, redact: ["req.headers.authorization", "req.headers['x-internal-token']"] },
    trustProxy: true,
    bodyLimit: 16 * 1024,
  });
  const origins = new Set(allowedOrigins(deps.config));
  const tailer = deps.tailer ?? new DbTailer(deps.db, deps.deployments, { onError: (err) => app.log.error({ err }, "stream tailer failed") });
  const guided = new GuidedGate(deps.db, deps.publisher, {
    cooldownMs: deps.config.GUIDED_COOLDOWN_MS,
    perIpMs: deps.config.GUIDED_PER_IP_MS,
    now,
  });
  const schedule = new ScheduleCache(deps.publisher, 5_000, now);
  const streamsByIp = new Map<string, number>();
  let evidenceCache: { at: number; value: EvidenceJson } | null = null;

  await app.register(cors, {
    origin: (origin, cb) => cb(null, origin === undefined || origins.has(origin)),
    methods: ["GET", "POST", "OPTIONS"],
    maxAge: 600,
  });
  await app.register(rateLimit, {
    max: deps.config.RATE_LIMIT_PER_MIN,
    timeWindow: "1 minute",
    errorResponseBuilder: (_req, ctx) => new ApiError(429, "rate_limited", `Rate limit of ${ctx.max} requests per minute exceeded.`, { retryAfterMs: ctx.ttl }),
  });

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("cache-control", "no-store");
    return payload;
  });

  app.setErrorHandler((err: FastifyError | ApiError | ZodError, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof ApiError) {
      if (err.statusCode === 429 && typeof err.extra.retryAfterMs === "number") {
        reply.header("retry-after", Math.ceil(err.extra.retryAfterMs / 1000));
      }
      return reply.code(err.statusCode).send(errorBody(err.code, err.message, err.extra));
    }
    if (err instanceof ZodError) return reply.code(400).send(errorBody("bad_request", err.message));
    const status = typeof err.statusCode === "number" ? err.statusCode : 500;
    if (status === 429) return reply.code(429).send(errorBody("rate_limited", err.message));
    if (status >= 400 && status < 500) return reply.code(status).send(errorBody(status === 404 ? "not_found" : "bad_request", err.message));
    req.log.error({ err }, "request failed");
    return reply.code(500).send(errorBody("internal", "Something went wrong on our side."));
  });

  app.setNotFoundHandler((req, reply) => reply.code(404).send(errorBody("not_found", `No route for ${req.method} ${req.url.split("?")[0]}`)));

  app.get("/v1/healthz", { config: { rateLimit: false } }, async () => {
    deps.db.prepare("SELECT 1").get();
    return { ok: true, streams: tailer.subscriberCount, nowMs: now() };
  });

  app.get("/v1/health", async () => healthSnapshot(deps.db, deps.deployments(), now()));

  app.get("/v1/schedule", async () => schedule.current());

  app.get("/v1/matches", async () => listMatches(deps.db, deps.deployments(), schedule.current().nextStartMs, now()));

  app.get("/v1/matches/:id", async (req) => {
    const { id } = parse(idParam, req.params);
    const detail = await matchDetail(deps.db, id, deps.deployments(), deps.params, schedule.current().nextStartMs);
    if (!detail) throw notFound("match");
    return detail;
  });

  app.get("/v1/matches/:id/timeline", async (req) => {
    const { id } = parse(idParam, req.params);
    const entries = timeline(deps.db, id);
    if (!entries) throw notFound("match");
    return entries;
  });

  app.get("/v1/latency", async (req) => {
    const q = parse(latencyQuery, req.query);
    const scope = runScope(q.run ? [q.run] : "all");
    const samples = hopSamples(deps.db, scope, { from: "feed", to: q.hop }, q.kind);
    return {
      ...summarize(samples),
      missing: hopMissing(deps.db, scope, q.hop, q.kind),
      ...(q.samples ? { samples: samples.slice(-MAX_SAMPLES) } : {}),
    };
  });

  app.get("/v1/evidence", async () => {
    const t = now();
    if (!evidenceCache || t - evidenceCache.at > (deps.evidenceTtlMs ?? 30_000)) {
      evidenceCache = {
        at: t,
        value: buildEvidence(deps.db, {
          runs: "all",
          deployments: deps.deployments(),
          commit: deps.config.GIT_COMMIT ?? null,
          outages: deps.outages?.() ?? [],
          now: t,
        }),
      };
    }
    return evidenceCache.value;
  });

  app.get("/v1/transactions", async (req) => listTransactions(deps.db, parse(transactionsQuerySchema, req.query)));

  app.get("/v1/runs", async () => listRuns(deps.db));

  app.get("/v1/runs/:id", async (req) => {
    const { id } = parse(textIdParam, req.params);
    const run = runDetail(deps.db, id);
    if (!run) throw notFound("run");
    return run;
  });

  app.get("/v1/bets", async (req) => listBets(deps.db, parse(betsQuerySchema, req.query)));

  app.post("/v1/guided-run", async (req, reply) => {
    const result = await guided.start(req.ip);
    return reply.code(result.created ? 201 : 200).send(result.run);
  });

  app.get("/v1/guided-run/current", async () => {
    const row = getActiveGuidedRun(deps.db) ?? getLatestGuidedRun(deps.db);
    if (!row) throw notFound("guided run");
    return guidedRun(deps.db, row);
  });

  app.get("/v1/guided-run/:id", async (req) => {
    const { id } = parse(textIdParam, req.params);
    const row = getGuidedRun(deps.db, id);
    if (!row) throw notFound("guided run");
    return guidedRun(deps.db, row);
  });

  const openStreams = new Set<ServerResponse>();
  app.get("/v1/stream", { config: { rateLimit: false } }, (req, reply) => {
    const ip = req.ip;
    const open = streamsByIp.get(ip) ?? 0;
    if (open >= deps.config.MAX_STREAMS_PER_IP) {
      throw new ApiError(429, "too_many_streams", `At most ${deps.config.MAX_STREAMS_PER_IP} open streams per address.`, { retryAfterMs: 2_000 });
    }
    streamsByIp.set(ip, open + 1);
    reply.hijack();
    const res = reply.raw;
    openStreams.add(res);
    const corsHeaders = Object.fromEntries(
      Object.entries(reply.getHeaders()).filter(([k]) => k.startsWith("access-control-") || k === "vary"),
    );
    res.writeHead(200, {
      ...corsHeaders,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (chunk: string): void => {
      if (res.writableLength > MAX_BUFFERED_BYTES) {
        res.destroy();
        return;
      }
      res.write(chunk);
    };
    send("retry: 2000\n\n");
    const lastHeader = req.headers["last-event-id"];
    const lastId = typeof lastHeader === "string" ? Number.parseInt(lastHeader, 10) : Number.NaN;
    if (Number.isFinite(lastId) && lastId >= 0) {
      for (const event of tailer.since(lastId)) send(frame(event));
    } else {
      const id = tailer.lastEventId;
      send(frame({ id, type: "health", data: healthSnapshot(deps.db, deps.deployments(), now()) }));
      const latestRun = deps.db.prepare("SELECT * FROM runs ORDER BY started_ms DESC LIMIT 1").get() as RunRow | undefined;
      const run = latestRun ? toRun(latestRun) : null;
      if (run) send(frame({ id, type: "run", data: { runId: run.id, mode: run.mode, startedMs: run.startedMs, endedMs: run.endedMs } }));
    }
    const unsubscribe = tailer.subscribe((event) => send(frame(event)));
    const ping = setInterval(() => send(`: ping ${now()}\n\n`), deps.pingMs ?? 15_000);
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      openStreams.delete(res);
      clearInterval(ping);
      unsubscribe();
      const left = (streamsByIp.get(ip) ?? 1) - 1;
      if (left <= 0) streamsByIp.delete(ip);
      else streamsByIp.set(ip, left);
    };
    req.raw.on("close", close);
    res.on("close", close);
    res.on("error", close);
  });

  app.addHook("onReady", async () => {
    tailer.start();
  });
  // Server close waits for open connections, and an SSE stream never ends on its own.
  app.addHook("preClose", async () => {
    for (const res of openStreams) res.end();
  });
  app.addHook("onClose", async () => {
    tailer.stop();
  });

  return app;
}

export function outagesReader(path: string): () => Outage[] {
  return () => {
    try {
      return readOutages(path);
    } catch {
      return [];
    }
  };
}
