import type { Logger } from "pino";
import WebSocket from "ws";
import { truthMessageSchema, type TruthMessage } from "@whistle/shared";

const MAX_BACKOFF_MS = 15_000;

/**
 * Client for the publisher's truth channel (`/truth`, token in the Authorization header). Reconnects with backoff
 * and hands every valid message to `onMessage`.
 */
export class TruthClient {
  private socket: WebSocket | null = null;
  private stopped = true;
  private attempts = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly onMessage: (message: TruthMessage) => void,
    private readonly log: Logger,
  ) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.close();
    this.socket = null;
  }

  private connect(): void {
    if (this.stopped) return;
    const socket = new WebSocket(this.url, { headers: { authorization: `Bearer ${this.token}` }, handshakeTimeout: 10_000 });
    this.socket = socket;
    socket.on("open", () => {
      this.attempts = 0;
      this.log.info({ url: this.url }, "truth channel connected");
    });
    socket.on("message", (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        this.log.warn("truth channel sent non-JSON");
        return;
      }
      const message = truthMessageSchema.safeParse(parsed);
      if (message.success) this.onMessage(message.data);
      else this.log.warn({ issues: message.error.issues.length }, "unknown truth message");
    });
    socket.on("error", (err) => this.log.warn({ err: err.message }, "truth channel error"));
    socket.on("close", () => {
      this.socket = null;
      if (this.stopped) return;
      this.attempts += 1;
      const backoff = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempts);
      this.timer = setTimeout(() => this.connect(), backoff);
    });
  }
}
