import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  keccak256,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { CHAIN, resolveFromAncestors } from "@whistle/shared";
import { whistleFeedAbi, whistleReactiveAbi, whistleRelayAbi } from "@whistle/shared/abi";
import { startAnvils, type AnvilSet } from "../src/anvil.js";
import { DeliveryHarness, REACTIVE_IGNORE, matches, withSender } from "../src/delivery.js";

const OUT = resolveFromAncestors("contracts/out");
const NEEDED = ["WhistleFeed", "WhistleReactive", "WhistleRelay", "BlockClock", "BaseClock"];
const haveArtifacts = NEEDED.every((n) => existsSync(join(OUT, `${n}.sol`, `${n}.json`)));
const haveAnvil = spawnSync("anvil", ["--version"], { stdio: "ignore" }).status === 0;
const DEPLOYER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const PROXY_UNI: Address = "0x775c9B990ADe401060B78D0e98684eEf8d2466C1";
const PROXY_BASE: Address = "0x476F44b11F5C942c58f4c8E3d0300E5710743585";
const log = pino({ level: "silent" });

function bytecode(name: string): Hex {
  const parsed = JSON.parse(readFileSync(join(OUT, `${name}.sol`, `${name}.json`), "utf8")) as { bytecode: { object: Hex } };
  return parsed.bytecode.object;
}

async function deploy(rpc: string, name: string, abi: Abi, args: readonly unknown[]): Promise<Address> {
  const wallet = createWalletClient({ account: DEPLOYER, transport: http(rpc) });
  const client = createPublicClient({ transport: http(rpc), pollingInterval: 50 });
  const hash = await wallet.deployContract({ chain: null, abi, bytecode: bytecode(name), args });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (!receipt.contractAddress) throw new Error(`${name} not deployed`);
  return receipt.contractAddress;
}

async function send(rpc: string, to: Address, abi: Abi, functionName: string, args: readonly unknown[]): Promise<void> {
  const wallet = createWalletClient({ account: DEPLOYER, transport: http(rpc) });
  const client = createPublicClient({ transport: http(rpc), pollingInterval: 50 });
  const hash = await wallet.writeContract({ chain: null, address: to, abi, functionName, args });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} reverted`);
}

describe("delivery helpers", () => {
  it("puts the reactive contract address in the payload's first argument", () => {
    const payload = `0x12345678${"00".repeat(32)}${"ab".repeat(32)}` as Hex;
    expect(withSender(payload, "0x00000000000000000000000000000000000000c1")).toBe(`0x12345678${"00".repeat(31)}c1${"ab".repeat(32)}`);
  });

  it("matches subscriptions with REACTIVE_IGNORE wildcards", () => {
    const sub = { reactive: DEPLOYER, chainId: 1301n, origin: DEPLOYER, topics: [5n, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE] as [bigint, bigint, bigint, bigint] };
    const log5 = { address: DEPLOYER, topics: [toHex(5n, { size: 32 }), toHex(9n, { size: 32 })] as [Hex, ...Hex[]] };
    const log6 = { address: DEPLOYER, topics: [toHex(6n, { size: 32 })] as [Hex, ...Hex[]] };
    expect([matches(sub, 1301, log5), matches(sub, 84532, log5), matches(sub, 1301, log6)]).toEqual([true, false, false]);
  });
});

describe.skipIf(!haveArtifacts || !haveAnvil)("three-chain delivery with the real feed, reactive contract and relays", () => {
  let chains: AnvilSet;
  let feed: Address;
  let rc: Address;
  let relayUni: Address;
  let relayBase: Address;
  let ts = 0;

  beforeAll(async () => {
    const offset = 20_000 + Math.floor(Math.random() * 20_000);
    chains = await startAnvils({ unichain: offset, lasna: offset + 1, base: offset + 2 });
    feed = await deploy(chains.unichain.rpcUrl, "WhistleFeed", whistleFeedAbi, [DEPLOYER]);
    rc = await deploy(chains.lasna.rpcUrl, "WhistleReactive", whistleReactiveAbi, [BigInt(CHAIN.unichainSepolia), feed]);
    const clockUni = await deploy(chains.unichain.rpcUrl, "BlockClock", [], []);
    const clockBase = await deploy(chains.base.rpcUrl, "BaseClock", [], []);
    relayUni = await deploy(chains.unichain.rpcUrl, "WhistleRelay", whistleRelayAbi, [PROXY_UNI, rc, clockUni]);
    relayBase = await deploy(chains.base.rpcUrl, "WhistleRelay", whistleRelayAbi, [PROXY_BASE, rc, clockBase]);
    await send(chains.lasna.rpcUrl, rc, whistleReactiveAbi, "setRelay", [BigInt(CHAIN.baseSepolia), relayBase]);
    await send(chains.lasna.rpcUrl, rc, whistleReactiveAbi, "setRelay", [BigInt(CHAIN.unichainSepolia), relayUni]);
    ts = Math.floor(Date.now() / 1000) * 1000;
  }, 60_000);

  afterAll(() => chains?.stop());

  function harness(proxies: Record<number, Address>): DeliveryHarness {
    return new DeliveryHarness({
      lasnaRpc: chains.lasna.rpcUrl,
      originRpcs: { [CHAIN.unichainSepolia]: chains.unichain.rpcUrl },
      destinationRpcs: { [CHAIN.unichainSepolia]: chains.unichain.rpcUrl, [CHAIN.baseSepolia]: chains.base.rpcUrl },
      proxies,
      log,
    });
  }

  async function mirrorOf(rpc: string, relay: Address) {
    return createPublicClient({ transport: http(rpc) }).readContract({ address: relay, abi: whistleRelayAbi, functionName: "mirror", args: [7] });
  }

  it("delivers a Play from the feed to both relays and a heartbeat after it", async () => {
    // #given
    const h = harness({ [CHAIN.unichainSepolia]: PROXY_UNI, [CHAIN.baseSepolia]: PROXY_BASE });
    await send(chains.unichain.rpcUrl, feed, whistleFeedAbi, "listMatch", [7, "Home", "Away", BigInt(ts + 60_000), keccak256(toHex("m7")), [20_000, 35_000, 40_000], BigInt(ts)]);

    // #when
    const playDeliveries = await h.step();
    await send(chains.unichain.rpcUrl, feed, whistleFeedAbi, "tick", [BigInt(ts + 1), [{ matchId: 7, seq: 1, open: true, fairOdds: [21_000, 34_000, 39_000] }]]);
    const tickDeliveries = await h.step();
    const base = await mirrorOf(chains.base.rpcUrl, relayBase);
    const uni = await mirrorOf(chains.unichain.rpcUrl, relayUni);

    // #then
    expect({
      subscriptions: h.subscriptions.length,
      plays: playDeliveries.map((d) => [d.reactOk, d.callbacks.map((c) => [c.chainId, c.ok])]),
      ticks: tickDeliveries.map((d) => [d.reactOk, d.callbacks.map((c) => [c.chainId, c.ok])]),
      base: [base.seq, base.open, Number(base.lastTickPublisherMs), [...base.fairOdds]],
      uni: [uni.seq, Number(uni.lastTickPublisherMs)],
      reactive: getAddress(playDeliveries[0]?.reactive ?? DEPLOYER),
    }).toEqual({
      subscriptions: 2,
      plays: [[true, [[84532, true], [1301, true]]]],
      ticks: [[true, [[84532, true], [1301, true]]]],
      base: [1, true, ts + 1, [21_000, 34_000, 39_000]],
      uni: [1, ts + 1],
      reactive: getAddress(rc),
    });
  });

  it("reports a failed callback when the caller is not the relay's callback proxy", async () => {
    const h = harness({ [CHAIN.unichainSepolia]: PROXY_UNI, [CHAIN.baseSepolia]: DEPLOYER });
    await h.step();
    await send(chains.unichain.rpcUrl, feed, whistleFeedAbi, "tick", [BigInt(ts + 2), [{ matchId: 7, seq: 1, open: true, fairOdds: [21_000, 34_000, 39_000] }]]);
    const [delivery] = await h.step();
    expect(delivery?.callbacks.map((c) => [c.chainId, c.ok])).toEqual([
      [84532, false],
      [1301, true],
    ]);
  });

  it("starts at the current head after skipHistory, so a restart does not replay old logs", async () => {
    const h = harness({ [CHAIN.unichainSepolia]: PROXY_UNI, [CHAIN.baseSepolia]: PROXY_BASE });
    await h.skipHistory();
    expect(await h.step()).toEqual([]);
    await send(chains.unichain.rpcUrl, feed, whistleFeedAbi, "tick", [BigInt(ts + 3), [{ matchId: 7, seq: 1, open: true, fairOdds: [21_000, 34_000, 39_000] }]]);
    const deliveries = await h.step();
    expect(deliveries.map((d) => [d.reactOk, d.callbacks.map((c) => c.ok)])).toEqual([[true, [true, true]]]);
  });
});
