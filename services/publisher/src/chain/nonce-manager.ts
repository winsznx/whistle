import type { Address, Hex } from "viem";
import { systemClock, type Clock } from "../clock.js";
import { silentLogger, type Logger } from "../log.js";

export interface TxRequest {
  to: Address;
  data: Hex;
  gas: bigint;
}

export interface Fees {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

export interface SignedSend extends TxRequest, Fees {
  nonce: number;
}

export interface Receipt {
  status: "success" | "reverted";
  blockNumber: bigint;
}

/** The chain operations the nonce manager needs. `ViemChainIo` implements it; tests use a fake. */
export interface ChainIo {
  readonly address: Address;
  getPendingNonce(): Promise<number>;
  getFees(): Promise<Fees>;
  /** Signs locally and broadcasts with eth_sendRawTransaction; resolves with the tx hash. */
  sendSigned(tx: SignedSend): Promise<Hex>;
  getReceipt(hash: Hex): Promise<Receipt | null>;
}

/**
 * One unit of work. `build` runs at send time (and again for each fee replacement) so calldata can carry a fresh
 * publisher timestamp and the latest confirmed state. Returning null skips the job.
 */
export interface TxJob<M> {
  label: string;
  /** Plays and admin calls go before heartbeats; within a lane, strict FIFO. */
  lane: "ordered" | "tick";
  build(): { request: TxRequest; meta: M } | null;
}

export interface TxOutcome<M> {
  hash: Hex;
  meta: M;
  nonce: number;
  /** Wall time the included attempt was broadcast. */
  sentMs: number;
  blockNumber: bigint;
  replacements: number;
}

export interface TxSubmitter {
  submit<M>(job: TxJob<M>): Promise<TxOutcome<M> | null>;
}

export class TxRevertedError extends Error {
  override name = "TxRevertedError";
  constructor(
    readonly label: string,
    readonly hash: Hex,
    readonly blockNumber: bigint,
  ) {
    super(`${label} reverted in block ${blockNumber} (${hash})`);
  }
}

export class TxStuckError extends Error {
  override name = "TxStuckError";
  constructor(
    readonly label: string,
    readonly nonce: number,
    readonly hashes: Hex[],
  ) {
    super(`${label} with nonce ${nonce} not included after ${hashes.length} attempts`);
  }
}

export interface NonceManagerOptions {
  /** Receipt poll period. */
  pollMs: number;
  /** Replace with higher fees when an attempt is not included within this time (PRD 15.1.4: 3 s). */
  replaceAfterMs: number;
  /** Fee multiplier per replacement, in percent (PRD: +20%). */
  bumpPercent: number;
  /** Replacements before raising the stuck alert (PRD: 3). */
  maxReplacements: number;
  /** Give up waiting for the last attempt after this long and move on. */
  giveUpAfterMs: number;
}

export const DEFAULT_NONCE_OPTIONS: NonceManagerOptions = {
  pollMs: 250,
  replaceAfterMs: 3000,
  bumpPercent: 20,
  maxReplacements: 3,
  giveUpAfterMs: 120_000,
};

interface Queued {
  job: TxJob<unknown>;
  resolve: (outcome: TxOutcome<unknown> | null) => void;
  reject: (err: unknown) => void;
}

export interface NonceManagerStatus {
  pending: number;
  inFlight: Hex | null;
  replacements: number;
  stuck: boolean;
  lastError: string | null;
}

function bump(value: bigint, percent: number): bigint {
  return (value * BigInt(100 + percent) + 99n) / 100n;
}

function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

function isNonceTooLow(err: unknown): boolean {
  return /nonce too low|nonce has already been used|NONCE_EXPIRED/i.test(String(err));
}

function isBenignReplacementError(err: unknown): boolean {
  return /already known|replacement transaction underpriced|known transaction/i.test(String(err));
}

/**
 * Local nonce, single in-flight transaction, ordered sends (PRD 15.1.4). A job is built, signed and broadcast; the next
 * job waits until it is included. An attempt not included within `replaceAfterMs` is replaced at the same nonce with
 * fees raised by `bumpPercent`, rebuilt so its timestamp stays fresh. After `maxReplacements` the manager raises the
 * stuck alert and keeps waiting until `giveUpAfterMs`.
 */
export class NonceManager implements TxSubmitter {
  private readonly ordered: Queued[] = [];
  private readonly ticks: Queued[] = [];
  private nonce: number | null = null;
  private running = false;
  private readonly status: NonceManagerStatus = { pending: 0, inFlight: null, replacements: 0, stuck: false, lastError: null };

  constructor(
    private readonly io: ChainIo,
    private readonly options: NonceManagerOptions = DEFAULT_NONCE_OPTIONS,
    private readonly clock: Clock = systemClock,
    private readonly log: Logger = silentLogger,
    private readonly onStuck: (label: string, nonce: number, hashes: Hex[]) => void = () => undefined,
  ) {}

  get address(): Address {
    return this.io.address;
  }

  snapshot(): NonceManagerStatus {
    return { ...this.status, pending: this.ordered.length + this.ticks.length };
  }

  submit<M>(job: TxJob<M>): Promise<TxOutcome<M> | null> {
    return new Promise<TxOutcome<M> | null>((resolve, reject) => {
      const entry: Queued = {
        job: job as TxJob<unknown>,
        resolve: resolve as (outcome: TxOutcome<unknown> | null) => void,
        reject,
      };
      (job.lane === "tick" ? this.ticks : this.ordered).push(entry);
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const next = this.ordered.shift() ?? this.ticks.shift();
        if (!next) break;
        try {
          next.resolve(await this.execute(next.job));
        } catch (err) {
          this.status.lastError = err instanceof Error ? err.message : String(err);
          next.reject(err);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async execute(job: TxJob<unknown>): Promise<TxOutcome<unknown> | null> {
    const first = job.build();
    if (!first) return null;
    if (this.nonce === null) this.nonce = await this.io.getPendingNonce();
    const nonce = this.nonce;

    let fees = await this.io.getFees();
    const attempts: Array<{ hash: Hex; meta: unknown; sentMs: number }> = [];
    const send = async (built: { request: TxRequest; meta: unknown }): Promise<void> => {
      const hash = await this.io.sendSigned({ ...built.request, ...fees, nonce });
      attempts.push({ hash, meta: built.meta, sentMs: this.clock.nowMs() });
      this.status.inFlight = hash;
    };

    try {
      await send(first);
    } catch (err) {
      if (!isNonceTooLow(err)) throw err;
      this.nonce = await this.io.getPendingNonce();
      this.log.warn({ label: job.label, nonce: this.nonce }, "nonce too low, resynced");
      return this.execute(job);
    }

    let replacements = 0;
    let lastSendMono = this.clock.monoMs();
    const startMono = lastSendMono;
    this.status.replacements = 0;
    this.status.stuck = false;

    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, this.options.pollMs));
      for (const attempt of attempts) {
        const receipt = await this.io.getReceipt(attempt.hash);
        if (!receipt) continue;
        this.nonce = nonce + 1;
        this.status.inFlight = null;
        this.status.stuck = false;
        if (receipt.status === "reverted") throw new TxRevertedError(job.label, attempt.hash, receipt.blockNumber);
        return { hash: attempt.hash, meta: attempt.meta, nonce, sentMs: attempt.sentMs, blockNumber: receipt.blockNumber, replacements };
      }

      const now = this.clock.monoMs();
      if (now - startMono >= this.options.giveUpAfterMs) {
        this.nonce = null;
        this.status.inFlight = null;
        throw new TxStuckError(job.label, nonce, attempts.map((a) => a.hash));
      }
      if (now - lastSendMono < this.options.replaceAfterMs) continue;
      if (replacements >= this.options.maxReplacements) {
        if (!this.status.stuck) {
          this.status.stuck = true;
          this.log.error({ label: job.label, nonce, attempts: attempts.length }, "transaction stuck after max replacements");
          this.onStuck(job.label, nonce, attempts.map((a) => a.hash));
        }
        continue;
      }

      const network = await this.io.getFees();
      fees = {
        maxFeePerGas: maxBig(bump(fees.maxFeePerGas, this.options.bumpPercent), network.maxFeePerGas),
        maxPriorityFeePerGas: maxBig(bump(fees.maxPriorityFeePerGas, this.options.bumpPercent), network.maxPriorityFeePerGas),
      };
      const rebuilt = job.build() ?? first;
      replacements += 1;
      this.status.replacements = replacements;
      lastSendMono = this.clock.monoMs();
      try {
        await send(rebuilt);
        this.log.warn({ label: job.label, nonce, replacements }, "replaced transaction with higher fees");
      } catch (err) {
        if (isNonceTooLow(err)) continue;
        if (!isBenignReplacementError(err)) this.log.warn({ label: job.label, err: String(err) }, "replacement send failed");
      }
    }
  }
}
