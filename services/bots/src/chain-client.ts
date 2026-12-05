import type { Logger } from "pino";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  encodeFunctionData,
  erc20Abi,
  http,
  isHex,
  maxUint256,
  parseEventLogs,
  type Abi,
  type Address,
  type Chain,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";
import { CHAIN, errorText, redactUrls, type MarketChainId } from "@whistle/shared";
import { whistleBookAbi, whistleExchangeAbi, whistleRelayAbi } from "@whistle/shared/abi";
import {
  TxRejected,
  type BetArgs,
  type ChainMarkets,
  type MarketOps,
  type MirrorView,
  type OfferArgs,
  type PendingTx,
  type QueueKind,
  type QuoteView,
  type SendMode,
  type TakeArgs,
  type TxResult,
} from "./market-ops.js";
import type { OfferView, OutcomeIndex } from "./strategy.js";

const FEE_TTL_MS = 15_000;
const RECEIPT_TIMEOUT_MS = 60_000;
const FAST_GAS = 700_000n;
/**
 * `processQueue`, `settleMatched` and `settle` stop their loop once gas left drops under the markets' per-item reserve
 * (90,000), so an `eth_estimateGas` result is the gas for doing nothing and succeeding. These calls get this floor.
 */
const LOOP_GAS = 3_000_000n;
const ALLOWANCE_FLOOR = 1_000_000_000n;
const ERROR_ABI: Abi = [...whistleBookAbi, ...whistleExchangeAbi, ...erc20Abi];

const CHAINS: Record<MarketChainId, Chain> = {
  [CHAIN.baseSepolia]: baseSepolia,
  [CHAIN.unichainSepolia]: unichainSepolia,
};

function revertData(e: unknown): Hex | null {
  if (typeof e !== "object" || e === null || !("data" in e)) return null;
  const data = e.data;
  return typeof data === "string" && isHex(data) && data.length >= 10 ? data : null;
}

/** Best readable reason for a failed call: the decoded custom error when the revert data is ours. */
export function revertReason(err: unknown): string {
  if (!(err instanceof BaseError)) return errorText(err);
  const data = revertData(err.walk((e) => revertData(e) !== null));
  if (!data) return redactUrls(err.shortMessage);
  try {
    const decoded = decodeErrorResult({ abi: ERROR_ABI, data });
    return decoded.args && decoded.args.length > 0 ? `${decoded.errorName}(${decoded.args.map(String).join(", ")})` : decoded.errorName;
  } catch {
    return redactUrls(err.shortMessage);
  }
}

/** Serialises sends per account so nonces are allocated locally in order, without waiting for receipts. */
class NonceLane {
  private tail: Promise<unknown> = Promise.resolve();
  private next: number | null = null;

  run<T>(fn: (nonce: () => Promise<number>, reset: () => void) => Promise<T>, fetchNonce: () => Promise<number>): Promise<T> {
    const result = this.tail.then(() =>
      fn(
        async () => {
          if (this.next === null) this.next = await fetchNonce();
          return this.next++;
        },
        () => {
          this.next = null;
        },
      ),
    );
    this.tail = result.catch(() => undefined);
    return result;
  }
}

/** viem implementation of `MarketOps` for Base Sepolia or Unichain Sepolia. */
export class ChainClient implements MarketOps {
  private readonly client: PublicClient;
  private readonly lanes = new Map<string, NonceLane>();
  private fees: { at: number; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | null = null;
  private readonly approved = new Set<string>();

  constructor(
    readonly chainId: MarketChainId,
    private readonly rpcUrl: string,
    readonly markets: ChainMarkets,
    private readonly log: Logger,
  ) {
    this.client = createPublicClient({ chain: CHAINS[chainId], transport: http(rpcUrl, { timeout: 10_000 }) });
  }

  private wallet(account: LocalAccount) {
    return createWalletClient({ account, chain: CHAINS[this.chainId], transport: http(this.rpcUrl, { timeout: 10_000 }) });
  }

  private async feeParams(): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
    if (this.fees && Date.now() - this.fees.at < FEE_TTL_MS) return this.fees;
    const est = await this.client.estimateFeesPerGas();
    this.fees = { at: Date.now(), maxFeePerGas: est.maxFeePerGas * 2n, maxPriorityFeePerGas: est.maxPriorityFeePerGas };
    return this.fees;
  }

  private lane(account: LocalAccount): NonceLane {
    const key = account.address.toLowerCase();
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = new NonceLane();
      this.lanes.set(key, lane);
    }
    return lane;
  }

  /** Sends calldata to `to`. `checked` estimates gas first and throws `TxRejected` if it would revert. */
  private async send(
    account: LocalAccount,
    to: Address,
    data: Hex,
    mode: SendMode,
    parse: (r: TransactionReceipt) => bigint | null,
    minGas = 0n,
  ): Promise<PendingTx> {
    let gas = FAST_GAS;
    if (mode === "checked") {
      try {
        gas = ((await this.client.estimateGas({ account, to, data })) * 13n) / 10n;
      } catch (err) {
        throw new TxRejected(revertReason(err));
      }
    }
    if (gas < minGas) gas = minGas;
    const fees = await this.feeParams();
    const wallet = this.wallet(account);
    const hash = await this.lane(account).run(
      async (nonce, reset) => {
        try {
          return await wallet.sendTransaction({ to, data, gas, nonce: await nonce(), ...fees });
        } catch (err) {
          reset();
          throw new TxRejected(revertReason(err));
        }
      },
      () => this.client.getTransactionCount({ address: account.address, blockTag: "pending" }),
    );
    const sentMs = Date.now();
    const done = this.client
      .waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 500 })
      .then(
        (receipt): TxResult =>
          receipt.status === "success"
            ? { hash, ok: true, id: parse(receipt), error: null }
            : { hash, ok: false, id: null, error: "reverted" },
      )
      .catch((err: unknown): TxResult => ({ hash, ok: false, id: null, error: revertReason(err) }));
    return { hash, sentMs, done };
  }

  async mirror(matchId: number): Promise<MirrorView> {
    const m = await this.client.readContract({ address: this.markets.relay, abi: whistleRelayAbi, functionName: "mirror", args: [matchId] });
    return {
      seq: m.seq,
      open: m.open,
      status: m.status,
      fairOdds: [m.fairOdds[0], m.fairOdds[1], m.fairOdds[2]],
      lastTickPublisherMs: Number(m.lastTickPublisherMs),
    };
  }

  async heartbeatAgeMs(matchId: number): Promise<number> {
    const age = await this.client.readContract({ address: this.markets.relay, abi: whistleRelayAbi, functionName: "heartbeatAgeMs", args: [matchId] });
    return age > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(age);
  }

  async quote(book: Address, matchId: number, outcome: OutcomeIndex): Promise<QuoteView> {
    const [bookOdds, fairOdds, priceAgeMs, open] = await this.client.readContract({
      address: book,
      abi: whistleBookAbi,
      functionName: "quote",
      args: [matchId, outcome],
    });
    return { bookOdds, fairOdds, priceAgeMs: Number(priceAgeMs), open };
  }

  usdcBalance(owner: Address): Promise<bigint> {
    return this.client.readContract({ address: this.markets.usdc, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
  }

  /** Approves `spender` once per wallet; later calls are free. */
  async ensureAllowance(account: LocalAccount, spender: Address): Promise<void> {
    const key = `${account.address}:${spender}`.toLowerCase();
    if (this.approved.has(key)) return;
    const current = await this.client.readContract({
      address: this.markets.usdc,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account.address, spender],
    });
    if (current < ALLOWANCE_FLOOR) {
      const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, maxUint256] });
      const tx = await this.send(account, this.markets.usdc, data, "checked", () => null);
      const result = await tx.done;
      if (!result.ok) throw new Error(`approve ${spender} failed: ${result.error ?? "unknown"}`);
      this.log.info({ chainId: this.chainId, spender, tx: tx.hash }, "approved USDC");
    }
    this.approved.add(key);
  }

  placeBet(account: LocalAccount, book: Address, args: BetArgs, mode: SendMode): Promise<PendingTx> {
    const data = encodeFunctionData({
      abi: whistleBookAbi,
      functionName: "placeBet",
      args: [args.matchId, args.outcome, args.stake, args.minOdds],
    });
    return this.send(account, book, data, mode, (r) => {
      const [ev] = parseEventLogs({ abi: whistleBookAbi, logs: r.logs, eventName: "BetQueued" });
      return ev?.args.betId ?? null;
    });
  }

  take(account: LocalAccount, exchange: Address, args: TakeArgs, mode: SendMode): Promise<PendingTx> {
    const data = encodeFunctionData({ abi: whistleExchangeAbi, functionName: "take", args: [args.offerId, args.size, args.expectedOdds] });
    return this.send(account, exchange, data, mode, (r) => {
      const [ev] = parseEventLogs({ abi: whistleExchangeAbi, logs: r.logs, eventName: "TakeQueued" });
      return ev?.args.takeId ?? null;
    });
  }

  postOffer(account: LocalAccount, exchange: Address, args: OfferArgs): Promise<PendingTx> {
    const data = encodeFunctionData({
      abi: whistleExchangeAbi,
      functionName: "postOffer",
      args: [args.matchId, args.outcome, args.side, args.odds, args.size, args.persistence],
    });
    return this.send(account, exchange, data, "checked", (r) => {
      const [ev] = parseEventLogs({ abi: whistleExchangeAbi, logs: r.logs, eventName: "OfferPosted" });
      return ev?.args.offerId ?? null;
    });
  }

  reclaim(account: LocalAccount, exchange: Address): Promise<PendingTx> {
    return this.send(account, exchange, encodeFunctionData({ abi: whistleExchangeAbi, functionName: "reclaim" }), "checked", () => null);
  }

  reclaimable(exchange: Address, owner: Address): Promise<bigint> {
    return this.client.readContract({ address: exchange, abi: whistleExchangeAbi, functionName: "reclaimable", args: [owner] });
  }

  async offer(exchange: Address, offerId: bigint): Promise<OfferView> {
    const [o, live] = await Promise.all([
      this.client.readContract({ address: exchange, abi: whistleExchangeAbi, functionName: "getOffer", args: [offerId] }),
      this.client.readContract({ address: exchange, abi: whistleExchangeAbi, functionName: "isOfferLive", args: [offerId] }),
    ]);
    return { offerId, maker: o.maker, outcome: o.outcome, side: o.side, odds: o.odds, sizeRemaining: o.sizeRemaining, live };
  }

  async liveOffers(exchange: Address, matchId: number): Promise<OfferView[]> {
    const ids = await this.client.readContract({ address: exchange, abi: whistleExchangeAbi, functionName: "liveOfferIds", args: [matchId] });
    return Promise.all(ids.map((id) => this.offer(exchange, id)));
  }

  settleMatched(account: LocalAccount, book: Address, matchId: number, maxItems: number): Promise<PendingTx> {
    const data = encodeFunctionData({ abi: whistleBookAbi, functionName: "settleMatched", args: [matchId, maxItems] });
    return this.send(account, book, data, "checked", () => null, LOOP_GAS);
  }

  settleExchange(account: LocalAccount, exchange: Address, matchId: number, maxItems: number): Promise<PendingTx> {
    const data = encodeFunctionData({ abi: whistleExchangeAbi, functionName: "settle", args: [matchId, maxItems] });
    return this.send(account, exchange, data, "checked", () => null, LOOP_GAS);
  }

  async betState(book: Address, betId: bigint): Promise<number> {
    const bet = await this.client.readContract({ address: book, abi: whistleBookAbi, functionName: "getBet", args: [betId] });
    return bet.state;
  }

  claim(account: LocalAccount, book: Address, betIds: readonly bigint[]): Promise<PendingTx> {
    const data = encodeFunctionData({ abi: whistleBookAbi, functionName: "claim", args: [[...betIds]] });
    return this.send(account, book, data, "checked", () => null);
  }

  async queueLength(market: Address, kind: QueueKind, matchId: number): Promise<number> {
    const abi = kind === "book" ? whistleBookAbi : whistleExchangeAbi;
    return Number(await this.client.readContract({ address: market, abi, functionName: "queueLength", args: [matchId] }));
  }

  async queueRoom(market: Address, kind: QueueKind, matchId: number, account: Address): Promise<number> {
    const abi = kind === "book" ? whistleBookAbi : whistleExchangeAbi;
    const [max, queued] = await Promise.all([
      this.client.readContract({ address: market, abi, functionName: "maxQueuedPerAccount" }),
      this.client.readContract({ address: market, abi, functionName: "queuedBy", args: [matchId, account] }),
    ]);
    return Number(max) - Number(queued);
  }

  async maxWaitMs(market: Address, kind: QueueKind): Promise<number> {
    const abi = kind === "book" ? whistleBookAbi : whistleExchangeAbi;
    return Number(await this.client.readContract({ address: market, abi, functionName: "maxWaitMs" }));
  }

  processQueue(account: LocalAccount, market: Address, kind: QueueKind, matchId: number, maxItems: number): Promise<PendingTx> {
    const abi = kind === "book" ? whistleBookAbi : whistleExchangeAbi;
    const data = encodeFunctionData({ abi, functionName: "processQueue", args: [matchId, maxItems] });
    return this.send(account, market, data, "checked", () => null, LOOP_GAS);
  }
}
