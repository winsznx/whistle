import { whistleFeedAbi } from "@whistle/shared/abi";
import { decodeFunctionData, keccak256, toHex, type Hex } from "viem";
import { TxRevertedError, type TxJob, type TxOutcome, type TxSubmitter } from "../../src/chain/nonce-manager.js";

export interface SentCall {
  functionName: string;
  args: readonly unknown[];
  atMs: number;
  hash: Hex;
}

/** In-order fake of the nonce manager: each job is built, "included" after `latencyMs`, and decoded for assertions. */
export class FakeSubmitter implements TxSubmitter {
  readonly calls: SentCall[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private counter = 0;
  failWhen: ((functionName: string, args: readonly unknown[]) => boolean) | null = null;

  constructor(private readonly latencyMs = 200) {}

  submit<M>(job: TxJob<M>): Promise<TxOutcome<M> | null> {
    const run = async (): Promise<TxOutcome<M> | null> => {
      const built = job.build();
      if (!built) return null;
      const decoded = decodeFunctionData({ abi: whistleFeedAbi, data: built.request.data });
      const sentMs = Date.now();
      this.counter += 1;
      const hash = keccak256(toHex(`tx-${this.counter}`));
      await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
      const args = (decoded.args ?? []) as readonly unknown[];
      if (this.failWhen?.(decoded.functionName, args)) throw new TxRevertedError(job.label, hash, BigInt(this.counter));
      this.calls.push({ functionName: decoded.functionName, args, atMs: sentMs, hash });
      return { hash, meta: built.meta, nonce: this.counter, sentMs, blockNumber: BigInt(this.counter), replacements: 0 };
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }

  named(name: string): SentCall[] {
    return this.calls.filter((c) => c.functionName === name);
  }
}
