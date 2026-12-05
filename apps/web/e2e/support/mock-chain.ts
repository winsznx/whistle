import type { Page, Route } from "@playwright/test";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionResult,
  erc20Abi,
  getAbiItem,
  keccak256,
  multicall3Abi,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { liquidityVaultAbi, systemContractAbi, whistleBookAbi, whistleExchangeAbi, whistleRelayAbi } from "@whistle/shared/abi";
import deployments from "../fixtures/deployments.json" with { type: "json" };

export const RPC_ORIGIN = "127.0.0.1:8545";
export const WALLET: Address = "0x0000000000000000000000000000000000000c01";
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const SYSTEM = "0x8888888888888888888888888888888888888888";

type ChainKey = "base" | "unichain" | "lasna";
const CHAIN_IDS: Record<ChainKey, number> = { base: 84532, unichain: 1301, lasna: 5318007 };

export interface MockBet {
  bettor: Address;
  matchId: number;
  outcome: number;
  state: number;
  voidReason: number;
  seq: number;
  odds: number;
  stake: bigint;
  queuedAtMs: bigint;
  delayPlusSkewMs: bigint;
  maxWaitMs: bigint;
  settledAtMs: bigint;
}

export interface MockOffer {
  maker: Address;
  matchId: number;
  outcome: number;
  side: number;
  persistence: number;
  state: number;
  odds: number;
  seqPosted: number;
  sizeRemaining: bigint;
  sizeReserved: bigint;
  escrow: bigint;
  sizeMatched: bigint;
  live: boolean;
}

export interface MarketMock {
  mirror: { seq: number; open: boolean; status: number; homeGoals: number; awayGoals: number; minute: number; fairOdds: [number, number, number] };
  heartbeatAgeMs: bigint;
  quotes: [number, number, bigint, boolean][];
  exposure: [bigint, bigint, bigint];
  params: { minStake: bigint; maxStake: bigint; maxExposure: bigint; maxPriceAgeMs: bigint; betDelayMs: bigint; skewMs: bigint; maxWaitMs: bigint };
  vault: { totalAssets: bigint; reserved: bigint; freeAssets: bigint; totalSupply: bigint; shares: bigint; maxWithdraw: bigint };
  control: { totalAssets: bigint; reserved: bigint };
  usdcBalance: bigint;
  allowance: Record<string, bigint>;
  bets: Map<bigint, MockBet>;
  betsOf: bigint[];
  offers: Map<bigint, MockOffer>;
  reclaimable: bigint;
  proxyDebt: bigint;
  proxyReserves: bigint;
  /** What a newly placed bet becomes after `settleAfterPolls` reads of getBet. */
  nextBetResult: "MATCHED" | "VOIDED_PLAY" | "VOIDED_TIMEOUT" | "QUEUED";
  settleAfterPolls: number;
  /** `queuedBy(matchId, wallet)` on the book and on the exchange. */
  queuedBy: { book: bigint; exchange: bigint };
  maxQueuedPerAccount: number;
}

export interface ChainMock {
  markets: Record<"base" | "unichain", MarketMock>;
  lasna: { debt: bigint; reserves: bigint };
  rpcDown: Partial<Record<ChainKey, boolean>>;
  revertNext: string | null;
  rejectNext: boolean;
  walletChainId: number;
  sent: { chain: ChainKey; functionName: string; args: readonly unknown[]; gas: bigint | null }[];
}

const USDC = 1_000_000n;

export function defaultMarket(): MarketMock {
  return {
    mirror: { seq: 10, open: true, status: 2, homeGoals: 2, awayGoals: 1, minute: 67, fairOdds: [24_200, 35_000, 31_900] },
    heartbeatAgeMs: 800n,
    quotes: [
      [23_500, 24_200, 800n, true],
      [33_980, 35_000, 800n, true],
      [30_970, 31_900, 800n, true],
    ],
    exposure: [4n * USDC, 1n * USDC, 2n * USDC],
    params: { minStake: USDC / 2n, maxStake: 5n * USDC, maxExposure: 50n * USDC, maxPriceAgeMs: 4_000n, betDelayMs: 3_000n, skewMs: 500n, maxWaitMs: 15_000n },
    vault: { totalAssets: 112_400_000n, reserved: 18_250_000n, freeAssets: 94_150_000n, totalSupply: 112_000_000_000_000n, shares: 0n, maxWithdraw: 0n },
    control: { totalAssets: 41_800_000n, reserved: 6_000_000n },
    usdcBalance: 20n * USDC,
    allowance: {},
    bets: new Map(),
    betsOf: [],
    offers: new Map(),
    reclaimable: 0n,
    proxyDebt: 0n,
    proxyReserves: 61_000_000_000_000_000n,
    nextBetResult: "MATCHED",
    settleAfterPolls: 4,
    queuedBy: { book: 0n, exchange: 0n },
    maxQueuedPerAccount: 5,
  };
}

export function defaultChain(): ChainMock {
  return {
    markets: { base: defaultMarket(), unichain: defaultMarket() },
    lasna: { debt: 0n, reserves: 41_200_000_000_000_000_000n },
    rpcDown: {},
    revertNext: null,
    rejectNext: false,
    walletChainId: 84532,
    sent: [],
  };
}

interface Contracts {
  relay: string;
  book: string;
  vault: string;
  exchange: string;
  controlVault: string;
  controlBook: string;
  usdc: string;
  proxy: string;
}

function contractsFor(chain: "base" | "unichain"): Contracts {
  const c = deployments.chains[chain === "base" ? "84532" : "1301"];
  return {
    relay: c.relay.toLowerCase(),
    book: c.book.toLowerCase(),
    vault: c.vault.toLowerCase(),
    exchange: c.exchange.toLowerCase(),
    controlVault: c.controlVault.toLowerCase(),
    controlBook: c.controlBook.toLowerCase(),
    usdc: c.usdc.toLowerCase(),
    proxy: c.callbackProxy.toLowerCase(),
  };
}

class RevertError extends Error {
  constructor(readonly data: Hex) {
    super("execution reverted");
  }
}

function revertWith(name: string): never {
  const abis: Abi[] = [whistleBookAbi as Abi, whistleExchangeAbi as Abi, liquidityVaultAbi as Abi];
  for (const abi of abis) {
    const item = getAbiItem({ abi, name });
    if (item && item.type === "error") {
      const args = item.inputs.map((i) => (i.type.startsWith("uint") ? 0n : i.type === "address" ? WALLET : "0x"));
      throw new RevertError(encodeErrorResult({ abi: [item], errorName: name, args } as never));
    }
  }
  throw new RevertError("0x");
}

function betTuple(b: MockBet) {
  return b;
}

function offerTuple(o: MockOffer) {
  const { live: _live, ...rest } = o;
  return rest;
}

interface CallContext {
  chain: "base" | "unichain";
  m: MarketMock;
  c: Contracts;
  from: string;
}

function encode(abi: Abi, functionName: string, result: unknown): Hex {
  return encodeFunctionResult({ abi, functionName, result } as never);
}

function callMarket(ctx: CallContext, to: string, data: Hex, simulate: boolean): Hex {
  const { m, c } = ctx;
  if (to === c.relay) {
    const { functionName, args } = decodeFunctionData({ abi: whistleRelayAbi, data });
    if (functionName === "mirror") {
      const mm = m.mirror;
      return encode(whistleRelayAbi as Abi, "mirror", { ...mm, lastTickPublisherMs: BigInt(Date.now() - Number(m.heartbeatAgeMs)), lastTickLocalMs: BigInt(Date.now() - Number(m.heartbeatAgeMs)), lastPlayLocalMs: BigInt(Date.now() - 60_000), lastPlayPublisherMs: BigInt(Date.now() - 60_000) });
    }
    if (functionName === "heartbeatAgeMs") return encode(whistleRelayAbi as Abi, functionName, m.heartbeatAgeMs);
    if (functionName === "lastAnyTickLocalMs") return encode(whistleRelayAbi as Abi, functionName, BigInt(Date.now() - Number(m.heartbeatAgeMs)));
    if (functionName === "nowMs") return encode(whistleRelayAbi as Abi, functionName, BigInt(Date.now()));
    throw new Error(`relay.${functionName} not mocked (${String(args)})`);
  }
  if (to === c.book || to === c.controlBook) {
    const { functionName, args } = decodeFunctionData({ abi: whistleBookAbi, data });
    const a = (args ?? []) as readonly unknown[];
    switch (functionName) {
      case "quote":
        return encode(whistleBookAbi as Abi, functionName, m.quotes[Number(a[1])]);
      case "exposure":
        return encode(whistleBookAbi as Abi, functionName, m.exposure[Number(a[1])]);
      case "minStake":
        return encode(whistleBookAbi as Abi, functionName, m.params.minStake);
      case "maxStake":
        return encode(whistleBookAbi as Abi, functionName, m.params.maxStake);
      case "maxExposurePerOutcome":
        return encode(whistleBookAbi as Abi, functionName, m.params.maxExposure);
      case "maxPriceAgeMs":
        return encode(whistleBookAbi as Abi, functionName, m.params.maxPriceAgeMs);
      case "betDelayMs":
        return encode(whistleBookAbi as Abi, functionName, m.params.betDelayMs);
      case "skewMs":
        return encode(whistleBookAbi as Abi, functionName, m.params.skewMs);
      case "maxWaitMs":
        return encode(whistleBookAbi as Abi, functionName, m.params.maxWaitMs);
      case "betsOf":
        return encode(whistleBookAbi as Abi, functionName, m.betsOf);
      case "queuedBy":
        return encode(whistleBookAbi as Abi, functionName, m.queuedBy.book);
      case "maxQueuedPerAccount":
        return encode(whistleBookAbi as Abi, functionName, m.maxQueuedPerAccount);
      case "voidedPlayChangedCount":
        return encode(whistleBookAbi as Abi, functionName, 58n);
      case "getBet": {
        const id = a[0] as bigint;
        const b = m.bets.get(id);
        if (!b) revertWith("NotClaimable");
        const polls = (pollCount.get(`${ctx.chain}:${id}`) ?? 0) + 1;
        pollCount.set(`${ctx.chain}:${id}`, polls);
        if (b.state === 1 && polls >= m.settleAfterPolls) {
          if (m.nextBetResult === "MATCHED") b.state = 2;
          if (m.nextBetResult === "VOIDED_PLAY") {
            b.state = 3;
            b.voidReason = 1;
          }
          if (m.nextBetResult === "VOIDED_TIMEOUT") {
            b.state = 3;
            b.voidReason = 2;
          }
        }
        return encode(whistleBookAbi as Abi, functionName, betTuple(b));
      }
      case "placeBet": {
        if (!simulate) throw new Error("placeBet must go through eth_sendTransaction");
        return encode(whistleBookAbi as Abi, functionName, BigInt(m.bets.size + 100));
      }
      case "claim":
      case "processQueue":
        return encode(whistleBookAbi as Abi, functionName, functionName === "processQueue" ? [0, 0] : undefined);
      default:
        throw new Error(`book.${functionName} not mocked`);
    }
  }
  if (to === c.vault || to === c.controlVault) {
    const control = to === c.controlVault;
    const { functionName } = decodeFunctionData({ abi: liquidityVaultAbi, data });
    const v = m.vault;
    const map: Record<string, unknown> = {
      totalAssets: control ? m.control.totalAssets : v.totalAssets,
      reserved: control ? m.control.reserved : v.reserved,
      freeAssets: control ? m.control.totalAssets - m.control.reserved : v.freeAssets,
      totalSupply: v.totalSupply,
      balanceOf: control ? 0n : v.shares,
      maxWithdraw: control ? 0n : v.maxWithdraw,
      convertToAssets: control ? 0n : v.totalSupply === 0n ? 0n : (v.shares * v.totalAssets) / v.totalSupply,
      deposit: 1n,
      withdraw: 1n,
    };
    if (!(functionName in map)) throw new Error(`vault.${functionName} not mocked`);
    return encode(liquidityVaultAbi as Abi, functionName, map[functionName]);
  }
  if (to === c.exchange) {
    const { functionName, args } = decodeFunctionData({ abi: whistleExchangeAbi, data });
    const a = (args ?? []) as readonly unknown[];
    switch (functionName) {
      case "liveOfferIds":
        return encode(whistleExchangeAbi as Abi, functionName, [...m.offers.entries()].filter(([, o]) => o.live && o.matchId === Number(a[0])).map(([id]) => id));
      case "getOffer": {
        const o = m.offers.get(a[0] as bigint);
        if (!o) revertWith("OfferNotLive");
        return encode(whistleExchangeAbi as Abi, functionName, offerTuple(o));
      }
      case "isOfferLive":
        return encode(whistleExchangeAbi as Abi, functionName, m.offers.get(a[0] as bigint)?.live ?? false);
      case "offersOf":
        return encode(whistleExchangeAbi as Abi, functionName, [...m.offers.entries()].filter(([, o]) => o.maker.toLowerCase() === String(a[0]).toLowerCase()).map(([id]) => id));
      case "reclaimable":
        return encode(whistleExchangeAbi as Abi, functionName, m.reclaimable);
      case "queuedBy":
        return encode(whistleExchangeAbi as Abi, functionName, m.queuedBy.exchange);
      case "maxQueuedPerAccount":
        return encode(whistleExchangeAbi as Abi, functionName, m.maxQueuedPerAccount);
      case "postOffer":
      case "take":
        return encode(whistleExchangeAbi as Abi, functionName, 1n);
      case "cancelOffer":
      case "reclaim":
        return "0x";
      default:
        throw new Error(`exchange.${functionName} not mocked`);
    }
  }
  if (to === c.usdc) {
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
    const a = (args ?? []) as readonly unknown[];
    if (functionName === "allowance") return encode(erc20Abi, functionName, m.allowance[String(a[1]).toLowerCase()] ?? 0n);
    if (functionName === "balanceOf") return encode(erc20Abi, functionName, m.usdcBalance);
    if (functionName === "approve") return encode(erc20Abi, functionName, true);
    throw new Error(`usdc.${functionName} not mocked`);
  }
  if (to === c.proxy) {
    const { functionName } = decodeFunctionData({ abi: systemContractAbi, data });
    if (functionName === "debt") return encode(systemContractAbi as Abi, functionName, m.proxyDebt);
    if (functionName === "reserves") return encode(systemContractAbi as Abi, functionName, m.proxyReserves);
  }
  throw new Error(`no mock for call to ${to}`);
}

const pollCount = new Map<string, number>();

let txCounter = 1;
let blockNumber = 1_000n;

interface StoredReceipt {
  chain: ChainKey;
  receipt: Record<string, unknown>;
}
const receipts = new Map<string, StoredReceipt>();

function makeReceipt(chain: ChainKey, from: string, to: string, logs: { address: string; topics: Hex[]; data: Hex }[]): Hex {
  const hash = keccak256(toHex(`tx-${txCounter++}-${Date.now()}`));
  blockNumber += 1n;
  const blockHash = keccak256(toHex(`block-${blockNumber}`));
  receipts.set(hash, {
    chain,
    receipt: {
      transactionHash: hash,
      transactionIndex: "0x0",
      blockHash,
      blockNumber: toHex(blockNumber),
      from,
      to,
      cumulativeGasUsed: "0x5208",
      gasUsed: "0x5208",
      effectiveGasPrice: "0x3b9aca00",
      contractAddress: null,
      logs: logs.map((l, i) => ({ ...l, logIndex: toHex(i), transactionIndex: "0x0", transactionHash: hash, blockHash, blockNumber: toHex(blockNumber), removed: false })),
      logsBloom: `0x${"00".repeat(256)}`,
      status: "0x1",
      type: "0x2",
    },
  });
  return hash;
}

function sendTransaction(mock: ChainMock, chain: ChainKey, tx: { from: string; to: string; data: Hex; value?: Hex; gas?: Hex }): Hex {
  const gas = tx.gas ? BigInt(tx.gas) : null;
  if (chain === "lasna") {
    mock.sent.push({ chain, functionName: "depositTo", args: [], gas });
    mock.lasna.debt = 0n;
    return makeReceipt(chain, tx.from, tx.to, []);
  }
  const m = mock.markets[chain];
  const c = contractsFor(chain);
  const to = tx.to.toLowerCase();
  if (to === c.usdc) {
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: tx.data });
    mock.sent.push({ chain, functionName, args: args ?? [], gas });
    if (functionName === "approve") m.allowance[String(args[0]).toLowerCase()] = args[1] as bigint;
    return makeReceipt(chain, tx.from, tx.to, []);
  }
  if (to === c.book) {
    const { functionName, args } = decodeFunctionData({ abi: whistleBookAbi, data: tx.data });
    mock.sent.push({ chain, functionName, args: args ?? [], gas });
    if (functionName === "placeBet") {
      const [matchId, outcome, stake] = args as readonly [number, number, bigint, number];
      const id = BigInt(m.bets.size + 100);
      const now = BigInt(Date.now());
      const odds = m.quotes[outcome]?.[0] ?? 20_000;
      m.bets.set(id, { bettor: WALLET, matchId, outcome, state: 1, voidReason: 0, seq: m.mirror.seq, odds, stake, queuedAtMs: now, delayPlusSkewMs: 3_500n, maxWaitMs: 15_000n, settledAtMs: 0n });
      m.betsOf.push(id);
      m.usdcBalance -= stake;
      const event = getAbiItem({ abi: whistleBookAbi as Abi, name: "BetQueued" });
      const topics = encodeEventTopics({ abi: whistleBookAbi as Abi, eventName: "BetQueued", args: { betId: id, bettor: WALLET, matchId } } as never) as Hex[];
      const nonIndexed = event && event.type === "event" ? event.inputs.filter((i) => !i.indexed) : [];
      const dataHex = encodeAbiParameters(nonIndexed, [outcome, stake, odds, m.mirror.seq, now, now + 3_500n]);
      return makeReceipt(chain, tx.from, tx.to, [{ address: c.book, topics, data: dataHex }]);
    }
    if (functionName === "claim") {
      for (const id of args[0] as readonly bigint[]) {
        const b = m.bets.get(id);
        if (b) b.state = 6;
      }
    }
    return makeReceipt(chain, tx.from, tx.to, []);
  }
  if (to === c.exchange) {
    const { functionName, args } = decodeFunctionData({ abi: whistleExchangeAbi, data: tx.data });
    mock.sent.push({ chain, functionName, args: args ?? [], gas });
    if (functionName === "postOffer") {
      const [matchId, outcome, side, odds, size, persistence] = args as readonly [number, number, number, number, bigint, number];
      m.offers.set(BigInt(m.offers.size + 50), { maker: WALLET, matchId, outcome, side, persistence, state: 1, odds, seqPosted: m.mirror.seq, sizeRemaining: size, sizeReserved: 0n, escrow: size, sizeMatched: 0n, live: true });
    }
    if (functionName === "cancelOffer") {
      const o = m.offers.get(args[0] as bigint);
      if (o) {
        o.state = 2;
        o.live = false;
      }
    }
    if (functionName === "reclaim") m.reclaimable = 0n;
    return makeReceipt(chain, tx.from, tx.to, []);
  }
  if (to === c.vault) {
    const { functionName, args } = decodeFunctionData({ abi: liquidityVaultAbi, data: tx.data });
    mock.sent.push({ chain, functionName, args: args ?? [], gas });
    if (functionName === "deposit") {
      const assets = args[0] as bigint;
      m.vault.shares += assets * 1_000_000n;
      m.vault.totalSupply += assets * 1_000_000n;
      m.vault.totalAssets += assets;
      m.vault.freeAssets += assets;
      m.vault.maxWithdraw += assets;
      m.usdcBalance -= assets;
    }
    if (functionName === "withdraw") {
      const assets = args[0] as bigint;
      m.vault.shares -= assets * 1_000_000n;
      m.vault.totalSupply -= assets * 1_000_000n;
      m.vault.totalAssets -= assets;
      m.vault.freeAssets -= assets;
      m.vault.maxWithdraw -= assets;
      m.usdcBalance += assets;
    }
    return makeReceipt(chain, tx.from, tx.to, []);
  }
  return makeReceipt(chain, tx.from, tx.to, []);
}

function ethCall(mock: ChainMock, chain: ChainKey, call: { to: string; data: Hex; from?: string }): Hex {
  const to = call.to.toLowerCase();
  if (chain === "lasna") {
    if (to !== SYSTEM) throw new Error(`no lasna mock for ${to}`);
    const { functionName } = decodeFunctionData({ abi: systemContractAbi, data: call.data });
    if (functionName === "debt") return encode(systemContractAbi as Abi, functionName, mock.lasna.debt);
    if (functionName === "reserves") return encode(systemContractAbi as Abi, functionName, mock.lasna.reserves);
    return "0x";
  }
  const ctx: CallContext = { chain, m: mock.markets[chain], c: contractsFor(chain), from: call.from ?? "" };
  if (to === MULTICALL3) {
    const { args } = decodeFunctionData({ abi: multicall3Abi, data: call.data });
    const calls = args[0] as readonly { target: Address; allowFailure: boolean; callData: Hex }[];
    const results = calls.map((cl) => {
      try {
        return { success: true, returnData: callMarket(ctx, cl.target.toLowerCase(), cl.callData, false) };
      } catch (e) {
        if (e instanceof RevertError) return { success: false, returnData: e.data };
        return { success: false, returnData: "0x" as Hex };
      }
    });
    return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
  }
  const isWrite = Boolean(call.from);
  if (isWrite && mock.revertNext) {
    const name = mock.revertNext;
    mock.revertNext = null;
    revertWith(name);
  }
  return callMarket(ctx, to, call.data, isWrite);
}

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: unknown, code: number, message: string, data?: Hex) {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } };
}

function handle(mock: ChainMock, chain: ChainKey, body: { id: unknown; method: string; params?: unknown[] }) {
  const { id, method, params = [] } = body;
  try {
    switch (method) {
      case "eth_chainId":
        return rpcResult(id, toHex(CHAIN_IDS[chain]));
      case "net_version":
        return rpcResult(id, String(CHAIN_IDS[chain]));
      case "eth_blockNumber":
        blockNumber += 1n;
        return rpcResult(id, toHex(blockNumber));
      case "eth_call":
        return rpcResult(id, ethCall(mock, chain, params[0] as { to: string; data: Hex; from?: string }));
      case "eth_estimateGas":
        return rpcResult(id, "0x30d40");
      case "eth_gasPrice":
      case "eth_maxPriorityFeePerGas":
        return rpcResult(id, "0x3b9aca00");
      case "eth_getTransactionCount":
        return rpcResult(id, toHex(txCounter));
      case "eth_getBalance":
        return rpcResult(id, toHex(10n ** 18n));
      case "eth_getBlockByNumber":
        return rpcResult(id, { number: toHex(blockNumber), hash: keccak256(toHex(`block-${blockNumber}`)), timestamp: toHex(Math.floor(Date.now() / 1000)), baseFeePerGas: "0x3b9aca00", gasLimit: "0x1c9c380", gasUsed: "0x0", transactions: [] });
      case "eth_feeHistory":
        return rpcResult(id, { oldestBlock: toHex(blockNumber), baseFeePerGas: ["0x3b9aca00", "0x3b9aca00"], gasUsedRatio: [0.5], reward: [["0x3b9aca00"]] });
      case "eth_getTransactionReceipt": {
        const r = receipts.get(String(params[0]));
        return rpcResult(id, r ? r.receipt : null);
      }
      case "eth_getTransactionByHash": {
        const r = receipts.get(String(params[0]));
        return rpcResult(id, r ? { hash: params[0], blockNumber: r.receipt.blockNumber, blockHash: r.receipt.blockHash, from: r.receipt.from, to: r.receipt.to, input: "0x", value: "0x0", nonce: "0x1", gas: "0x30d40", type: "0x2", chainId: toHex(CHAIN_IDS[r.chain]), transactionIndex: "0x0", maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x3b9aca00", r: "0x1", s: "0x1", v: "0x0", yParity: "0x0", accessList: [] } : null);
      }
      case "eth_sendTransaction": {
        if (mock.rejectNext) {
          mock.rejectNext = false;
          return rpcError(id, 4001, "User rejected the request.");
        }
        if (mock.revertNext) {
          const name = mock.revertNext;
          mock.revertNext = null;
          revertWith(name);
        }
        return rpcResult(id, sendTransaction(mock, chain, params[0] as { from: string; to: string; data: Hex; gas?: Hex }));
      }
      default:
        return rpcError(id, -32601, `method ${method} not mocked`);
    }
  } catch (e) {
    if (e instanceof RevertError) return rpcError(id, 3, "execution reverted", e.data);
    return rpcError(id, -32000, e instanceof Error ? e.message : "mock error");
  }
}

function chainFromPath(path: string): ChainKey | null {
  if (path.startsWith("/base")) return "base";
  if (path.startsWith("/unichain")) return "unichain";
  if (path.startsWith("/lasna")) return "lasna";
  return null;
}

/** Routes the three RPC URLs and a `/wallet` endpoint used by the injected test wallet. */
export async function mockChain(page: Page, mock: ChainMock, opts: { wallet?: boolean } = {}): Promise<void> {
  const handler = async (route: Route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST" } });
    const url = new URL(req.url());
    let chain = chainFromPath(url.pathname);
    if (url.pathname.startsWith("/wallet")) chain = mock.walletChainId === 1301 ? "unichain" : mock.walletChainId === 5318007 ? "lasna" : "base";
    if (!chain) return route.fulfill({ status: 404, body: "unknown chain" });
    if (mock.rpcDown[chain] && !url.pathname.startsWith("/wallet")) return route.abort("connectionrefused");
    const payload = req.postDataJSON() as { id: unknown; method: string; params?: unknown[] } | { id: unknown; method: string; params?: unknown[] }[];
    const out = Array.isArray(payload) ? payload.map((p) => handle(mock, chain, p)) : handle(mock, chain, payload);
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? toHex(v) : v)) });
  };
  await page.route(`**://${RPC_ORIGIN}/**`, handler);
  if (opts.wallet) await injectWallet(page, mock);
}

/** EIP-1193 provider that forwards to the mock RPC. Account and chain switching live in the page. */
export async function injectWallet(page: Page, mock: ChainMock): Promise<void> {
  const chainId = mock.walletChainId;
  await page.exposeFunction("__whistleWalletChain", (id: number) => {
    mock.walletChainId = id;
  });
  await page.addInitScript(
    ({ account, initialChain, origin }) => {
      let chain = initialChain;
      const listeners: Record<string, ((arg: unknown) => void)[]> = {};
      const emit = (event: string, arg: unknown) => (listeners[event] ?? []).forEach((l) => l(arg));
      const provider = {
        isMetaMask: false,
        request: async ({ method, params }: { method: string; params?: unknown[] }) => {
          if (method === "eth_requestAccounts" || method === "eth_accounts") return [account];
          if (method === "eth_chainId") return `0x${chain.toString(16)}`;
          if (method === "wallet_switchEthereumChain") {
            chain = parseInt((params?.[0] as { chainId: string }).chainId, 16);
            (window as unknown as { __whistleWalletChain: (id: number) => Promise<void> }).__whistleWalletChain(chain);
            emit("chainChanged", `0x${chain.toString(16)}`);
            return null;
          }
          if (method === "wallet_requestPermissions" || method === "wallet_getPermissions") return [{ parentCapability: "eth_accounts" }];
          const res = await fetch(`http://${origin}/wallet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
          const json = (await res.json()) as { result?: unknown; error?: { code: number; message: string; data?: string } };
          if (json.error) throw Object.assign(new Error(json.error.message), json.error);
          return json.result;
        },
        on: (event: string, l: (arg: unknown) => void) => {
          (listeners[event] ??= []).push(l);
        },
        removeListener: (event: string, l: (arg: unknown) => void) => {
          listeners[event] = (listeners[event] ?? []).filter((x) => x !== l);
        },
      };
      Object.defineProperty(window, "ethereum", { value: provider, configurable: true });
    },
    { account: WALLET, initialChain: chainId, origin: RPC_ORIGIN },
  );
}
