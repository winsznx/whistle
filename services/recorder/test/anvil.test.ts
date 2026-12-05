import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, http, keccak256, toHex, type Address, type Hex } from "viem";
import { CHAIN, resolveFromAncestors } from "@whistle/shared";
import { whistleFeedAbi } from "@whistle/shared/abi";
import { openDb } from "@whistle/shared/db";
import { BlockTimeResolver } from "../src/block-time.js";
import { EventRecorder } from "../src/event-recorder.js";
import { HttpChainRpc } from "../src/json-rpc.js";
import { MissTracker } from "../src/misses.js";
import { LogPoller } from "../src/poller.js";
import { RecorderStore } from "../src/store.js";
import { silentLog } from "./helpers.js";

const ARTIFACT = join(resolveFromAncestors("contracts/out"), "WhistleFeed.sol", "WhistleFeed.json");
const DEPLOYER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const HAVE_ANVIL = spawnSync("anvil", ["--version"], { stdio: "ignore" }).status === 0;

async function rpcReady(url: string): Promise<void> {
  for (let i = 0; i < 150; i++) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' });
      if (res.ok) return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("anvil did not start");
}

describe.skipIf(!existsSync(ARTIFACT) || !HAVE_ANVIL)("recorder against a local node", () => {
  let anvil: ChildProcess;
  let url: string;
  let feed: Address;

  beforeAll(async () => {
    const port = 40_000 + Math.floor(Math.random() * 10_000);
    url = `http://127.0.0.1:${port}`;
    anvil = spawn("anvil", ["--chain-id", "1301", "--port", String(port), "--silent"], { stdio: "ignore" });
    await rpcReady(url);
    const wallet = createWalletClient({ account: DEPLOYER, transport: http(url) });
    const client = createPublicClient({ transport: http(url), pollingInterval: 50 });
    const bytecode = (JSON.parse(readFileSync(ARTIFACT, "utf8")) as { bytecode: { object: Hex } }).bytecode.object;
    const deployed = await client.waitForTransactionReceipt({ hash: await wallet.deployContract({ chain: null, abi: whistleFeedAbi, bytecode, args: [DEPLOYER] }) });
    if (!deployed.contractAddress) throw new Error("feed not deployed");
    feed = deployed.contractAddress;
    const ts = Math.floor(Date.now() / 1000) * 1000;
    for (const hash of [
      await wallet.writeContract({ chain: null, address: feed, abi: whistleFeedAbi, functionName: "listMatch", args: [9, "H", "A", BigInt(ts), keccak256(toHex("x")), [20_000, 30_000, 50_000], BigInt(ts)] }),
      await wallet.writeContract({ chain: null, address: feed, abi: whistleFeedAbi, functionName: "tick", args: [BigInt(ts + 1), [{ matchId: 9, seq: 1, open: true, fairOdds: [20_000, 30_000, 50_000] }]] }),
    ]) {
      await client.waitForTransactionReceipt({ hash });
    }
  }, 30_000);

  afterAll(() => anvil?.kill("SIGTERM"));

  it("polls real eth_getLogs responses into plays, ticks and feed hops with block times", async () => {
    // #given
    const db = openDb(":memory:");
    const store = new RecorderStore(db);
    const rpc = new HttpChainRpc(CHAIN.unichainSepolia, url);
    const misses = new MissTracker({ store, expectedHops: [], missAfterMs: 30_000, scannedHeadMs: () => null, log: silentLog });
    const recorder = new EventRecorder(
      store,
      new Map([[CHAIN.unichainSepolia, new BlockTimeResolver(rpc, false, silentLog)]]),
      [{ chainId: CHAIN.unichainSepolia, address: feed, role: "feed" }],
      () => null,
      misses,
      silentLog,
    );
    const poller = new LogPoller({
      rpc,
      addresses: [feed],
      intervalMs: 500,
      reorgDepth: 5,
      maxRange: 500,
      deployBlock: 1,
      savedCursor: null,
      onLogs: (logs, seenMs) => recorder.handleLogs(CHAIN.unichainSepolia, logs, seenMs),
      onCursor: () => undefined,
      log: silentLog,
    });

    // #when
    await poller.pollOnce();

    // #then
    const play = db.prepare("SELECT kind, status, feed_block_ms > 0 AS timed FROM plays WHERE match_id = 9").get();
    const tick = db.prepare("SELECT match_count, entries IS NOT NULL AS has_entries FROM ticks").get();
    const match = db.prepare("SELECT home, away, pre_home FROM matches WHERE id = 9").get();
    const hops = db.prepare("SELECT kind FROM hops WHERE hop = 'feed' ORDER BY id").all();
    expect({ play, tick, match, hops }).toEqual({
      play: { kind: "LISTED", status: "SCHEDULED", timed: 1 },
      tick: { match_count: 1, has_entries: 1 },
      match: { home: "H", away: "A", pre_home: 20_000 },
      hops: [{ kind: "play" }, { kind: "tick" }],
    });
  });
});
