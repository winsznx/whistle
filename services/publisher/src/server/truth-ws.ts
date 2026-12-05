import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { TruthMessage } from "@whistle/shared";
import { WebSocketServer, type WebSocket } from "ws";
import { silentLogger, type Logger } from "../log.js";
import type { TruthSink } from "../engine/replay-runner.js";

export function tokenMatches(expected: string, given: string | null | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

function tokenFrom(req: IncomingMessage): string | null {
  const url = new URL(req.url ?? "/", "http://localhost");
  const fromQuery = url.searchParams.get("token");
  if (fromQuery) return fromQuery;
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  const header = req.headers["x-truth-token"];
  return typeof header === "string" ? header : null;
}

/**
 * The truth channel (PRD 15.1.2): real event times, sent the moment they happen in the replay, for the courtside bot
 * only. Bound to localhost or the internal container network, path `/truth`, token required.
 */
export class TruthServer implements TruthSink {
  private wss: WebSocketServer | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private readonly alive = new WeakMap<WebSocket, boolean>();

  constructor(
    private readonly options: { host: string; port: number; token: string },
    private readonly log: Logger = silentLogger,
  ) {}

  async start(): Promise<void> {
    if (!this.options.token) throw new Error("TRUTH_WS_TOKEN is required to serve the truth channel");
    const wss = new WebSocketServer({
      host: this.options.host,
      port: this.options.port,
      path: "/truth",
      maxPayload: 1024,
      verifyClient: ({ req }: { req: IncomingMessage }) => tokenMatches(this.options.token, tokenFrom(req)),
    });
    this.wss = wss;
    wss.on("connection", (socket) => {
      this.alive.set(socket, true);
      socket.on("pong", () => this.alive.set(socket, true));
      socket.on("message", () => socket.close(1008, "read-only channel"));
      socket.send(JSON.stringify({ type: "hello", serverMs: Date.now() } satisfies TruthMessage));
    });
    this.pinger = setInterval(() => {
      for (const socket of wss.clients) {
        if (!this.alive.get(socket)) {
          socket.terminate();
          continue;
        }
        this.alive.set(socket, false);
        socket.ping();
      }
    }, 15_000);
    await new Promise<void>((resolve, reject) => {
      wss.once("listening", resolve);
      wss.once("error", reject);
    });
    this.log.info({ host: this.options.host, port: this.options.port }, "truth channel listening");
  }

  /** Bound port (useful when started with port 0). */
  get port(): number | null {
    const address = this.wss?.address();
    return address && typeof address === "object" ? address.port : null;
  }

  get clientCount(): number {
    return this.wss?.clients.size ?? 0;
  }

  broadcast(message: TruthMessage): void {
    const data = JSON.stringify(message);
    for (const socket of this.wss?.clients ?? []) {
      if (socket.readyState === socket.OPEN) socket.send(data);
    }
    this.log.debug({ type: message.type }, "truth broadcast");
  }

  async stop(): Promise<void> {
    if (this.pinger) clearInterval(this.pinger);
    const wss = this.wss;
    this.wss = null;
    if (!wss) return;
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
}

/** Truth sink for CLI runs without a server: logs each message. */
export class LoggingTruthSink implements TruthSink {
  constructor(private readonly log: Logger) {}

  broadcast(message: TruthMessage): void {
    this.log.info({ truth: message }, "truth");
  }
}
