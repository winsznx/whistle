import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { whistleFeedAbi } from "@whistle/shared/abi";
import { LogPoller } from "../src/poller.js";
import type { RawLog } from "../src/raw-log.js";
import { FakeChainRpc, makeLog, silentLog, txHash } from "./helpers.js";

const FEED = getAddress("0x00000000000000000000000000000000000000f1");

function tickAt(block: number, label: string, blockHash?: `0x${string}`): RawLog {
  return makeLog(
    whistleFeedAbi,
    "Tick",
    { publisherTsMs: BigInt(block), ticks: [] },
    { address: FEED, block, tx: txHash(label), ...(blockHash ? { blockHash } : {}) },
  );
}

function poller(rpc: FakeChainRpc, received: RawLog[][], opts: { deployBlock?: number; savedCursor?: number | null; maxRange?: number; headLagBlocks?: number } = {}) {
  const cursors: number[] = [];
  const p = new LogPoller({
    rpc,
    addresses: [FEED],
    intervalMs: 250,
    reorgDepth: 5,
    maxRange: opts.maxRange ?? 500,
    ...(opts.headLagBlocks === undefined ? {} : { headLagBlocks: opts.headLagBlocks }),
    deployBlock: opts.deployBlock ?? 0,
    savedCursor: opts.savedCursor ?? null,
    onLogs: async (logs) => {
      received.push(logs);
    },
    onCursor: (block) => cursors.push(block),
    log: silentLog,
    now: () => 1_000,
  });
  return { p, cursors };
}

describe("LogPoller", () => {
  it("stays headLagBlocks behind the reported head so a lagging RPC node never sees a range past its head", async () => {
    // #given
    const rpc = new FakeChainRpc(1301);
    rpc.head = 1_000;
    rpc.logs = [tickAt(997, "a"), tickAt(999, "b")];
    const received: RawLog[][] = [];
    const { p, cursors } = poller(rpc, received, { deployBlock: 990, headLagBlocks: 2 });

    // #when
    await p.pollOnce();

    // #then
    expect({ calls: rpc.getLogsCalls, cursor: cursors.at(-1), logs: received.flat().length }).toEqual({
      calls: [{ from: 990, to: 998 }],
      cursor: 998,
      logs: 1,
    });
  });

  it("starts at the deploy block and walks to the head in bounded ranges", async () => {
    // #given
    const rpc = new FakeChainRpc(1301);
    rpc.head = 1_200;
    rpc.logs = [tickAt(100, "a"), tickAt(1_150, "b")];
    const received: RawLog[][] = [];
    const { p, cursors } = poller(rpc, received, { deployBlock: 100, maxRange: 500 });

    // #when
    await p.pollOnce();

    // #then
    expect({ calls: rpc.getLogsCalls, cursor: cursors.at(-1), logs: received.flat().length }).toEqual({
      calls: [
        { from: 100, to: 599 },
        { from: 600, to: 1_099 },
        { from: 1_100, to: 1_200 },
      ],
      cursor: 1_200,
      logs: 2,
    });
  });

  it("re-reads the reorg window but hands each log to the handler once", async () => {
    // #given
    const rpc = new FakeChainRpc(1301);
    rpc.head = 50;
    rpc.logs = [tickAt(49, "x")];
    const received: RawLog[][] = [];
    const { p } = poller(rpc, received, { savedCursor: 40 });

    // #when
    await p.pollOnce();
    rpc.head = 51;
    await p.pollOnce();

    // #then
    expect({ secondFrom: rpc.getLogsCalls[1]?.from, handled: received.flat().length }).toEqual({ secondFrom: 46, handled: 1 });
  });

  it("hands a log over again when a reorg moved it into a different block", async () => {
    // #given
    const rpc = new FakeChainRpc(1301);
    rpc.head = 50;
    rpc.logs = [tickAt(49, "y")];
    const received: RawLog[][] = [];
    const { p } = poller(rpc, received, { savedCursor: 45 });
    await p.pollOnce();

    // #when
    rpc.logs = [tickAt(50, "y", txHash("other-block"))];
    await p.pollOnce();

    // #then
    expect(received.map((batch) => batch.map((l) => Number.parseInt(l.blockNumber, 16)))).toEqual([[49], [50]]);
  });

  it("hands a batch over again after the handler failed instead of treating it as seen", async () => {
    // #given
    const rpc = new FakeChainRpc(1301);
    rpc.head = 50;
    rpc.logs = [tickAt(49, "retry")];
    const handled: RawLog[][] = [];
    let failNext = true;
    const p = new LogPoller({
      rpc,
      addresses: [FEED],
      intervalMs: 250,
      reorgDepth: 5,
      maxRange: 500,
      deployBlock: 0,
      savedCursor: 45,
      onLogs: async (logs) => {
        if (failNext) {
          failNext = false;
          throw new Error("block header fetch failed");
        }
        handled.push(logs);
      },
      onCursor: () => undefined,
      log: silentLog,
      now: () => 1_000,
    });

    // #when
    await expect(p.pollOnce()).rejects.toThrow("block header fetch failed");
    await p.pollOnce();
    await p.pollOnce();

    // #then
    expect(handled.map((batch) => batch.length)).toEqual([1]);
  });

  it("records when it last reached the head so missing hops are judged against scanned time", async () => {
    // #given
    const rpc = new FakeChainRpc(84532);
    rpc.head = 10;
    const { p } = poller(rpc, []);

    // #when
    const before = p.scannedToMs;
    await p.pollOnce();

    // #then
    expect({ before, after: p.scannedToMs, block: p.scannedToBlock }).toEqual({ before: null, after: 1_000, block: 10 });
  });
});
