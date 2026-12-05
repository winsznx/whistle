import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NonceManager,
  PublisherHaltedError,
  TxRevertedError,
  TxStuckError,
  type ChainIo,
  type Fees,
  type NonceManagerOptions,
  type Receipt,
  type SignedSend,
} from "../src/chain/nonce-manager.js";

const FEED = "0x00000000000000000000000000000000000000f1" as const;

/** Fake transport: records every broadcast, includes transactions when told to. */
class FakeIo implements ChainIo {
  readonly address = "0x00000000000000000000000000000000000000aa" as const;
  readonly sent: Array<SignedSend & { hash: Hex }> = [];
  private readonly mined = new Map<Hex, Receipt>();
  chainNonce = 7;
  fees: Fees = { maxFeePerGas: 1_000n, maxPriorityFeePerGas: 100n };
  autoMineAfter: number | null = 1;
  revertData: Hex | null = null;

  async getPendingNonce(): Promise<number> {
    return this.chainNonce;
  }
  async getFees(): Promise<Fees> {
    return this.fees;
  }
  async sendSigned(tx: SignedSend): Promise<Hex> {
    if (tx.nonce < this.chainNonce) throw new Error("nonce too low");
    const hash = `0x${(this.sent.length + 1).toString(16).padStart(64, "0")}` as Hex;
    this.sent.push({ ...tx, hash });
    return hash;
  }
  async getReceipt(hash: Hex): Promise<Receipt | null> {
    const existing = this.mined.get(hash);
    if (existing) return existing;
    const tx = this.sent.find((s) => s.hash === hash);
    if (!tx || this.autoMineAfter === null) return null;
    this.mine(hash, tx.data === this.revertData ? "reverted" : "success");
    return this.mined.get(hash) ?? null;
  }
  mine(hash: Hex, status: Receipt["status"] = "success"): void {
    const tx = this.sent.find((s) => s.hash === hash)!;
    this.mined.set(hash, { status, blockNumber: BigInt(100 + tx.nonce) });
    this.chainNonce = Math.max(this.chainNonce, tx.nonce + 1);
  }
}

function job(label: string, data: Hex, lane: "ordered" | "tick" = "ordered", onBuild?: () => void) {
  let builds = 0;
  return {
    label,
    lane,
    build: () => {
      builds += 1;
      onBuild?.();
      return { request: { to: FEED, data, gas: 100_000n }, meta: { label, builds } };
    },
  };
}

const FAST_GIVE_UP: NonceManagerOptions = {
  pollMs: 250,
  replaceAfterMs: 3_000,
  bumpPercent: 20,
  maxReplacements: 3,
  giveUpAfterMs: 20_000,
  cancelTimeoutMs: 10_000,
};

describe("nonce manager", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends one transaction at a time, in submission order, with consecutive nonces", async () => {
    const io = new FakeIo();
    io.autoMineAfter = null;
    const nm = new NonceManager(io);
    const results = Promise.all([nm.submit(job("a", "0x01")), nm.submit(job("b", "0x02")), nm.submit(job("c", "0x03"))]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(io.sent).toHaveLength(1);
    io.autoMineAfter = 1;
    await vi.advanceTimersByTimeAsync(1_000);
    const outcomes = await results;
    expect(io.sent.map((s) => [s.data, s.nonce])).toEqual([["0x01", 7], ["0x02", 8], ["0x03", 9]]);
    expect(outcomes.map((o) => o?.nonce)).toEqual([7, 8, 9]);
  });

  it("puts ordered jobs ahead of queued heartbeats", async () => {
    const io = new FakeIo();
    const nm = new NonceManager(io);
    const first = nm.submit(job("play-1", "0x01"));
    const tick = nm.submit(job("tick", "0x0f", "tick"));
    const second = nm.submit(job("play-2", "0x02"));
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all([first, tick, second]);
    expect(io.sent.map((s) => s.data)).toEqual(["0x01", "0x02", "0x0f"]);
  });

  it("replaces a stuck transaction after 3 s with fees raised 20% at the same nonce, rebuilding calldata", async () => {
    const io = new FakeIo();
    io.autoMineAfter = null;
    const nm = new NonceManager(io);
    const pending = nm.submit(job("play", "0x01"));
    await vi.advanceTimersByTimeAsync(3_100);
    expect(io.sent).toHaveLength(2);
    expect(io.sent[1]!.nonce).toBe(io.sent[0]!.nonce);
    expect(io.sent[1]!.maxFeePerGas).toBe(1_200n);
    expect(io.sent[1]!.maxPriorityFeePerGas).toBe(120n);
    io.mine(io.sent[1]!.hash);
    await vi.advanceTimersByTimeAsync(300);
    const outcome = await pending;
    expect(outcome?.hash).toBe(io.sent[1]!.hash);
    expect(outcome?.replacements).toBe(1);
    expect(outcome?.meta).toMatchObject({ builds: 2 });
  });

  it("returns whichever attempt was included, even an earlier one", async () => {
    const io = new FakeIo();
    io.autoMineAfter = null;
    const nm = new NonceManager(io);
    const pending = nm.submit(job("play", "0x01"));
    await vi.advanceTimersByTimeAsync(3_100);
    io.mine(io.sent[0]!.hash);
    await vi.advanceTimersByTimeAsync(300);
    expect((await pending)?.hash).toBe(io.sent[0]!.hash);
  });

  it("stops after 3 replacements and raises the stuck alert once", async () => {
    const io = new FakeIo();
    io.autoMineAfter = null;
    const onStuck = vi.fn();
    const nm = new NonceManager(io, undefined, undefined, undefined, onStuck);
    const pending = nm.submit(job("play", "0x01"));
    pending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(io.sent).toHaveLength(4);
    expect(io.sent.map((s) => s.maxFeePerGas)).toEqual([1_000n, 1_200n, 1_440n, 1_728n]);
    expect(onStuck).toHaveBeenCalledTimes(1);
    expect(nm.snapshot().stuck).toBe(true);
    io.mine(io.sent[3]!.hash);
    await vi.advanceTimersByTimeAsync(300);
    expect((await pending)?.replacements).toBe(3);
    expect(nm.snapshot().stuck).toBe(false);
  });

  it("rejects a reverted transaction, consumes its nonce and continues with the next job", async () => {
    const io = new FakeIo();
    io.revertData = "0xdead";
    const nm = new NonceManager(io);
    const bad = nm.submit(job("bad", "0xdead"));
    const good = nm.submit(job("good", "0x02"));
    const badResult = bad.catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await badResult).toBeInstanceOf(TxRevertedError);
    expect((await good)?.nonce).toBe(8);
  });

  it("resyncs the nonce from chain when the node reports nonce too low", async () => {
    const io = new FakeIo();
    const nm = new NonceManager(io);
    await (async () => {
      const p = nm.submit(job("a", "0x01"));
      await vi.advanceTimersByTimeAsync(300);
      await p;
    })();
    io.chainNonce = 20;
    const p = nm.submit(job("b", "0x02"));
    await vi.advanceTimersByTimeAsync(300);
    expect((await p)?.nonce).toBe(20);
  });

  it("skips a job whose build returns null", async () => {
    const io = new FakeIo();
    const nm = new NonceManager(io);
    expect(await nm.submit({ label: "empty tick", lane: "tick", build: () => null })).toBeNull();
    expect(io.sent).toHaveLength(0);
  });

  it("cancels a nonce stuck past the give-up time with a pricier self-transfer before sending the next job", async () => {
    // #given
    const io = new FakeIo();
    io.autoMineAfter = null;
    const resolved = vi.fn();
    const nm = new NonceManager(io, FAST_GIVE_UP, undefined, undefined, undefined, resolved);
    const stuck = nm.submit(job("play", "0x01")).catch((err: unknown) => err);
    const next = nm.submit(job("next", "0x02"));

    // #when
    await vi.advanceTimersByTimeAsync(20_500);
    const cancel = io.sent.at(-1)!;
    const sentBeforeCancelMined = io.sent.map((s) => s.data);
    io.mine(cancel.hash);
    await vi.advanceTimersByTimeAsync(500);
    io.autoMineAfter = 1;
    await vi.advanceTimersByTimeAsync(1_000);

    // #then
    const lastAttempt = io.sent[3]!;
    expect({
      cancel: { to: cancel.to, data: cancel.data, nonce: cancel.nonce, gas: cancel.gas, pricier: cancel.maxFeePerGas > lastAttempt.maxFeePerGas },
      noLaterJobBeforeCancel: sentBeforeCancelMined.includes("0x02"),
      stuck: (await stuck) instanceof TxStuckError,
      next: (await next)?.nonce,
      resolution: resolved.mock.calls[0]?.[0],
    }).toEqual({
      cancel: { to: io.address, data: "0x", nonce: 7, gas: 21_000n, pricier: true },
      noLaterJobBeforeCancel: false,
      stuck: true,
      next: 8,
      resolution: "cancelled",
    });
  });

  it("reports the original attempt as included when it lands while the cancel is pending", async () => {
    const io = new FakeIo();
    io.autoMineAfter = null;
    const resolved = vi.fn();
    const nm = new NonceManager(io, FAST_GIVE_UP, undefined, undefined, undefined, resolved);
    const pending = nm.submit(job("play", "0x01"));
    await vi.advanceTimersByTimeAsync(20_500);
    io.mine(io.sent[0]!.hash);
    await vi.advanceTimersByTimeAsync(500);
    expect([(await pending)?.hash, resolved.mock.calls[0]?.[0]]).toEqual([io.sent[0]!.hash, "included_late"]);
  });

  it("halts and refuses every later job when neither the job nor the cancel consumes the nonce", async () => {
    // #given
    const io = new FakeIo();
    io.autoMineAfter = null;
    const resolved = vi.fn();
    const nm = new NonceManager(io, FAST_GIVE_UP, undefined, undefined, undefined, resolved);
    const stuck = nm.submit(job("play", "0x01")).catch((err: unknown) => err);
    const queued = nm.submit(job("queued", "0x02")).catch((err: unknown) => err);

    // #when
    await vi.advanceTimersByTimeAsync(40_000);
    const sends = io.sent.length;
    const later = await nm.submit(job("later", "0x03")).catch((err: unknown) => err);

    // #then
    expect({
      stuck: (await stuck) instanceof PublisherHaltedError,
      queued: (await queued) instanceof PublisherHaltedError,
      later: later instanceof PublisherHaltedError,
      laterSent: io.sent.length > sends,
      neverSentQueued: io.sent.some((s) => s.data === "0x02"),
      halted: nm.snapshot().halted,
      resolution: resolved.mock.calls[0]?.[0],
    }).toEqual({ stuck: true, queued: true, later: true, laterSent: false, neverSentQueued: false, halted: true, resolution: "halted" });
  });
});
