import type { Address, Hex } from "viem";
import { errorText } from "@whistle/shared";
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

/** The job's attempts were never included; its nonce was consumed by a 0-value self-transfer instead. */
export class TxStuckError extends Error {
  override name = "TxStuckError";
  constructor(
    readonly label: string,
    readonly nonce: number,
    readonly hashes: Hex[],
  ) {
    super(`${label} with nonce ${nonce} not included after ${hashes.length} attempts; the nonce was cancelled`);
  }
}

/** The manager could not get a stuck nonce consumed and refuses every further send (fail closed). */
export class PublisherHaltedError extends Error {
  override name = "PublisherHaltedError";
  constructor(readonly reason: string) {
    super(`publisher halted: ${reason}`);
  }
}

/** How a nonce stuck past `giveUpAfterMs` ended: a late original attempt, the cancel, or neither (halt). */
export type StuckResolution = "included_late" | "cancelled" | "halted";

export interface NonceManagerOptions {
  /** Receipt poll period. */
  pollMs: number;
  /** Replace with higher fees when an attempt is not included within this time (PRD 15.1.4: 3 s). */
  replaceAfterMs: number;
  /** Fee multiplier per replacement, in percent (PRD: +20%). */
  bumpPercent: number;
  /** Replacements before raising the stuck alert (PRD: 3). */
  maxReplacements: number;
  /** Stop waiting for the job after this long and cancel its nonce with a 0-value self-transfer. */
  giveUpAfterMs: number;
  /** How long the cancel may take to consume the nonce before the manager halts. */
  cancelTimeoutMs: number;
}

export const DEFAULT_NONCE_OPTIONS: NonceManagerOptions = {
  pollMs: 250,
  replaceAfterMs: 3000,
  bumpPercent: 20,
  maxReplacements: 3,
  giveUpAfterMs: 120_000,
  cancelTimeoutMs: 60_000,
};

const CANCEL_GAS = 21_000n;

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
  halted: boolean;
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
 * stuck alert and keeps waiting until `giveUpAfterMs`. Then it cancels the nonce with a 0-value self-transfer priced
 * above the last attempt and waits for the nonce to be consumed before any later job is sent, so no nonce gap opens
 * and a late original attempt is still reported as included. If neither lands within `cancelTimeoutMs`, the manager
 * halts and rejects every job until the process restarts.
 */
export class NonceManager implements TxSubmitter {
  private readonly ordered: Queued[] = [];
  private readonly ticks: Queued[] = [];
  private nonce: number | null = null;
  private running = false;
  private readonly status: NonceManagerStatus = { pending: 0, inFlight: null, replacements: 0, stuck: false, lastError: null, halted: false };
  private haltReason: string | null = null;

  constructor(
    private readonly io: ChainIo,
    private readonly options: NonceManagerOptions = DEFAULT_NONCE_OPTIONS,
    private readonly clock: Clock = systemClock,
    private readonly log: Logger = silentLogger,
    private readonly onStuck: (label: string, nonce: number, hashes: Hex[]) => void = () => undefined,
    private readonly onStuckResolved: (resolution: StuckResolution, label: string, nonce: number) => void = () => undefined,
  ) {}

  get address(): Address {
    return this.io.address;
  }

  snapshot(): NonceManagerStatus {
    return { ...this.status, pending: this.ordered.length + this.ticks.length };
  }

  submit<M>(job: TxJob<M>): Promise<TxOutcome<M> | null> {
    if (this.haltReason !== null) return Promise.reject(new PublisherHaltedError(this.haltReason));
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
        if (this.haltReason !== null) {
          next.reject(new PublisherHaltedError(this.haltReason));
          continue;
        }
        try {
          next.resolve(await this.execute(next.job));
        } catch (err) {
          this.status.lastError = errorText(err);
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
        const included = await this.cancelStuck(job.label, nonce, attempts, fees);
        if (included) {
          this.nonce = nonce + 1;
          this.status.inFlight = null;
          this.status.stuck = false;
          this.onStuckResolved("included_late", job.label, nonce);
          const { attempt, receipt } = included;
          if (receipt.status === "reverted") throw new TxRevertedError(job.label, attempt.hash, receipt.blockNumber);
          return { hash: attempt.hash, meta: attempt.meta, nonce, sentMs: attempt.sentMs, blockNumber: receipt.blockNumber, replacements };
        }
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
        if (!isBenignReplacementError(err)) this.log.warn({ label: job.label, err: errorText(err) }, "replacement send failed");
      }
    }
  }

  /**
   * Consumes a stuck nonce with a 0-value self-transfer, re-priced like a replacement until it lands. Returns the
   * original attempt if that is what got included. Halts the manager (and throws) if the nonce is still open when
   * `cancelTimeoutMs` runs out.
   */
  private async cancelStuck(
    label: string,
    nonce: number,
    attempts: ReadonlyArray<{ hash: Hex; meta: unknown; sentMs: number }>,
    lastFees: Fees,
  ): Promise<{ attempt: { hash: Hex; meta: unknown; sentMs: number }; receipt: Receipt } | null> {
    this.log.error({ alert: "publisher_tx_cancel", label, nonce }, "ALERT cancelling a stuck publisher nonce with a self-transfer");
    let fees = lastFees;
    const cancels: Hex[] = [];
    let cancelReplacements = 0;
    let lastSendMono = Number.NEGATIVE_INFINITY;
    const startMono = this.clock.monoMs();
    for (;;) {
      const now = this.clock.monoMs();
      if (now - startMono >= this.options.cancelTimeoutMs) break;
      if (now - lastSendMono >= this.options.replaceAfterMs && cancelReplacements <= this.options.maxReplacements) {
        const network = await this.io.getFees();
        fees = {
          maxFeePerGas: maxBig(bump(fees.maxFeePerGas, this.options.bumpPercent), network.maxFeePerGas),
          maxPriorityFeePerGas: maxBig(bump(fees.maxPriorityFeePerGas, this.options.bumpPercent), network.maxPriorityFeePerGas),
        };
        lastSendMono = now;
        cancelReplacements += 1;
        try {
          const hash = await this.io.sendSigned({ to: this.io.address, data: "0x", gas: CANCEL_GAS, ...fees, nonce });
          cancels.push(hash);
          this.status.inFlight = hash;
        } catch (err) {
          if (!isNonceTooLow(err) && !isBenignReplacementError(err)) this.log.warn({ label, nonce, err: errorText(err) }, "cancel send failed");
        }
      }
      await new Promise((resolve) => setTimeout(resolve, this.options.pollMs));
      for (const attempt of attempts) {
        const receipt = await this.io.getReceipt(attempt.hash);
        if (receipt) return { attempt, receipt };
      }
      for (const hash of cancels) {
        if (!(await this.io.getReceipt(hash))) continue;
        this.nonce = nonce + 1;
        this.status.inFlight = null;
        this.status.stuck = false;
        this.log.warn({ label, nonce, cancel: hash }, "stuck nonce cancelled; the job was not included");
        this.onStuckResolved("cancelled", label, nonce);
        return null;
      }
    }
    this.halt(`nonce ${nonce} (${label}) neither included nor cancelled within ${this.options.cancelTimeoutMs / 1000} s`);
    this.onStuckResolved("halted", label, nonce);
    throw new PublisherHaltedError(this.haltReason ?? "stuck nonce");
  }

  private halt(reason: string): void {
    this.haltReason = reason;
    this.nonce = null;
    this.status.halted = true;
    this.status.inFlight = null;
    this.log.error({ alert: "publisher_halted", reason }, "ALERT publisher halted: no further transactions until restart");
  }
}
