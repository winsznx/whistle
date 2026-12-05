import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

const REASONS: Record<string, string> = {
  MarketClosed: "the market is closed",
  TooManyQueued: "you already have the most bets allowed queued on this match",
  QueueFull: "this match has too many bets queued right now",
  PriceStale: "prices are updating",
  StakeOutOfRange: "the stake is outside the limits",
  OddsBelowMin: "the odds moved below your minimum",
  ExposureLimit: "the house limit on this outcome is reached",
  HouseCannotCover: "the house can't cover this bet",
  NotClaimable: "this bet can't be claimed yet",
  NotBettor: "this bet belongs to another wallet",
  EnforcedPause: "the market is paused",
  InsufficientFree: "the amount is above the free balance",
  ERC20InsufficientBalance: "not enough test USDC in this wallet",
  ERC20InsufficientAllowance: "USDC approval is too low",
  ERC4626ExceededMaxWithdraw: "the amount is above the free balance",
  ERC4626ExceededMaxDeposit: "the vault can't take that deposit",
  SafeERC20FailedOperation: "the USDC transfer failed",
  OfferNotLive: "the offer is no longer live",
  OddsChanged: "the offer's odds changed",
};

export function isUserRejection(error: unknown): boolean {
  if (error instanceof BaseError) {
    const found = error.walk((e) => e instanceof UserRejectedRequestError || (typeof e === "object" && e !== null && "code" in e && (e as { code: unknown }).code === 4001));
    if (found) return true;
  }
  return error instanceof Error && /user (rejected|denied)|rejected the request/i.test(error.message);
}

export function decodeRevertReason(error: unknown): string {
  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name && REASONS[name]) return REASONS[name];
      if (name) return name;
      if (revert.reason) return revert.reason;
    }
    if (/insufficient funds/i.test(error.message)) return "not enough testnet ETH for gas";
    return error.shortMessage.replace(/\.$/, "");
  }
  return error instanceof Error ? error.message : "unknown error";
}

export class TxRevertedError extends Error {
  constructor() {
    super("the transaction reverted on-chain");
    this.name = "TxRevertedError";
  }
}
