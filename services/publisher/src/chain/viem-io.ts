import {
  createPublicClient,
  http,
  keccak256,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { ChainIo, Fees, Receipt, SignedSend } from "./nonce-manager.js";

export function makeChain(id: number, name: string, rpcUrl: string, symbol: string): Chain {
  return {
    id,
    name,
    nativeCurrency: { name: symbol, symbol, decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  };
}

export function makePublicClient(chain: Chain): PublicClient {
  return createPublicClient({ chain, transport: http(chain.rpcUrls.default.http[0], { retryCount: 2, timeout: 10_000 }) });
}

/** Fees are refreshed at most this often; replacements always re-read them. */
const FEE_CACHE_MS = 5_000;

/** Local signing plus raw broadcast: no account RPCs, one round trip per send. */
export class ViemChainIo implements ChainIo {
  readonly address: Address;
  private readonly account: PrivateKeyAccount;
  private cachedFees: { at: number; fees: Fees } | null = null;

  constructor(
    private readonly client: PublicClient,
    private readonly chainId: number,
    privateKey: Hex,
  ) {
    this.account = privateKeyToAccount(privateKey);
    this.address = this.account.address;
  }

  getPendingNonce(): Promise<number> {
    return this.client.getTransactionCount({ address: this.address, blockTag: "pending" });
  }

  async getFees(): Promise<Fees> {
    const now = Date.now();
    if (this.cachedFees && now - this.cachedFees.at < FEE_CACHE_MS) return this.cachedFees.fees;
    const estimate = await this.client.estimateFeesPerGas({ type: "eip1559", chain: null });
    const fees = { maxFeePerGas: estimate.maxFeePerGas, maxPriorityFeePerGas: estimate.maxPriorityFeePerGas };
    this.cachedFees = { at: now, fees };
    return fees;
  }

  async sendSigned(tx: SignedSend): Promise<Hex> {
    const serialized = await this.account.signTransaction({
      type: "eip1559",
      chainId: this.chainId,
      to: tx.to,
      data: tx.data,
      gas: tx.gas,
      nonce: tx.nonce,
      maxFeePerGas: tx.maxFeePerGas,
      maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
      value: 0n,
    });
    const hash = keccak256(serialized);
    const returned = await this.client.sendRawTransaction({ serializedTransaction: serialized });
    return returned ?? hash;
  }

  async getReceipt(hash: Hex): Promise<Receipt | null> {
    try {
      const receipt = await this.client.getTransactionReceipt({ hash });
      return { status: receipt.status, blockNumber: receipt.blockNumber };
    } catch (err) {
      if (err instanceof Error && err.name === "TransactionReceiptNotFoundError") return null;
      throw err;
    }
  }
}
