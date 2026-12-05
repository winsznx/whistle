/** Decimal odds are stored on-chain as odds x 10_000 (2.35 -> 23_500). */
export const ODDS_SCALE = 10_000;
/** USDC has 6 decimals on both chains. */
export const USDC_DECIMALS = 6;

export function oddsToDecimal(scaled: number): number {
  return scaled / ODDS_SCALE;
}

export function decimalToOdds(decimal: number): number {
  return Math.round(decimal * ODDS_SCALE);
}
