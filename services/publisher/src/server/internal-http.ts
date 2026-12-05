import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { GuidedRun, PublisherStatus } from "@whistle/shared";
import { silentLogger, type Logger } from "../log.js";
import { tokenMatches } from "./truth-ws.js";

export interface InternalHandlers {
  startGuided(): Promise<GuidedRun>;
  status(): PublisherStatus;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "content-length": Buffer.byteLength(json) });
  res.end(json);
}

function error(res: ServerResponse, status: number, code: string, message: string): void {
  send(res, status, { error: { code, message } });
}

/**
 * Internal HTTP for the API container only (port 8788, internal network): `POST /internal/guided` starts or joins the
 * guided run, `GET /internal/status` reports live matches, the tx queue and the scheduler. Header `x-internal-token`.
 */
export class InternalHttpServer {
  private server: Server | null = null;

  constructor(
    private readonly options: { host: string; port: number; token: string },
    private readonly handlers: InternalHandlers,
    private readonly log: Logger = silentLogger,
  ) {}

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const header = req.headers["x-internal-token"];
    if (!tokenMatches(this.options.token, typeof header === "string" ? header : null)) {
      error(res, 401, "unauthorized", "missing or wrong x-internal-token");
      return;
    }
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    try {
      if (req.method === "POST" && path === "/internal/guided") {
        req.resume();
        send(res, 200, await this.handlers.startGuided());
        return;
      }
      if (req.method === "GET" && path === "/internal/status") {
        send(res, 200, this.handlers.status());
        return;
      }
      error(res, 404, "not_found", `${req.method ?? "GET"} ${path} is not a route`);
    } catch (err) {
      this.log.error({ err: String(err), path }, "internal request failed");
      error(res, 503, "unavailable", err instanceof Error ? err.message : String(err));
    }
  }

  async start(): Promise<void> {
    if (!this.options.token) throw new Error("INTERNAL_TOKEN is required to serve internal HTTP");
    const server = createServer((req, res) => void this.handle(req, res));
    server.requestTimeout = 10_000;
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.options.port, this.options.host, () => resolve());
    });
    this.log.info({ host: this.options.host, port: this.options.port }, "internal HTTP listening");
  }

  get port(): number | null {
    const address = this.server?.address();
    return address && typeof address === "object" ? address.port : null;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
