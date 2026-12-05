import type { GuidedRun, PublisherStatus } from "@whistle/shared";
import { truthMessageSchema } from "@whistle/shared";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { InternalHttpServer } from "../src/server/internal-http.js";
import { TruthServer } from "../src/server/truth-ws.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function open(url: string): Promise<{ socket: WebSocket; first: Promise<unknown> }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const first = new Promise<unknown>((res) => socket.once("message", (data) => res(JSON.parse(String(data)))));
    socket.once("open", () => resolve({ socket, first }));
    socket.once("error", reject);
  });
}

describe("truth WebSocket", () => {
  it("rejects connections without the token and broadcasts to authorised clients", async () => {
    const server = new TruthServer({ host: "127.0.0.1", port: 0, token: "secret" });
    await server.start();
    cleanups.push(() => server.stop());
    const base = `ws://127.0.0.1:${server.port}/truth`;
    await expect(open(base)).rejects.toThrow(/401/);
    await expect(open(`${base}?token=wrong`)).rejects.toThrow(/401/);

    const { socket, first } = await open(`${base}?token=secret`);
    cleanups.push(async () => socket.close());
    expect(truthMessageSchema.parse(await first).type).toBe("hello");
    const next = new Promise<unknown>((res) => socket.once("message", (data) => res(JSON.parse(String(data)))));
    server.broadcast({ type: "truth", runId: "r", matchId: 1, playKind: "GOAL", team: 1, trueMs: 5 });
    expect(await next).toEqual({ type: "truth", runId: "r", matchId: 1, playKind: "GOAL", team: 1, trueMs: 5 });
  });

  it("refuses to start without a token", async () => {
    await expect(new TruthServer({ host: "127.0.0.1", port: 0, token: "" }).start()).rejects.toThrow(/TRUTH_WS_TOKEN/);
  });
});

describe("internal HTTP", () => {
  const guided: GuidedRun = { id: "g", matchId: 900_000, status: "running", startedMs: 1, steps: [] };

  it("requires x-internal-token and serves guided and status routes", async () => {
    const server = new InternalHttpServer(
      { host: "127.0.0.1", port: 0, token: "tok" },
      { startGuided: async () => guided, status: () => ({ ok: true }) as unknown as PublisherStatus },
    );
    await server.start();
    cleanups.push(() => server.stop());
    const url = (path: string) => `http://127.0.0.1:${server.port}${path}`;
    expect((await fetch(url("/internal/status"))).status).toBe(401);
    const started = await fetch(url("/internal/guided"), { method: "POST", headers: { "x-internal-token": "tok" } });
    expect(started.status).toBe(200);
    expect(await started.json()).toEqual(guided);
    const status = await fetch(url("/internal/status"), { headers: { "x-internal-token": "tok" } });
    expect(await status.json()).toEqual({ ok: true });
    expect((await fetch(url("/internal/nope"), { headers: { "x-internal-token": "tok" } })).status).toBe(404);
  });
});
