import { ethers } from "ethers";

/**
 * Format 18-decimal native Arc USDC into a compact human-readable string (up to 6 decimals),
 * never displaying "0 USDC" for a tiny non-zero fee.
 */
export function formatCompactNativeUsdc(wei: bigint): string {
  if (wei === 0n) return "0 USDC";
  const exact = ethers.formatUnits(wei, 18);
  const [whole, fraction = ""] = exact.split(".");
  if (whole === "0" && BigInt(wei) < 10n ** 12n) {
    return "< 0.000001 USDC";
  }
  const trimmed = fraction.slice(0, 6).replace(/0+$/, "");
  if (!trimmed) return `${whole} USDC`;
  const padded = trimmed.length === 1 ? `${trimmed}0` : trimmed;
  return `${whole}.${padded} USDC`;
}

export function formatExactNativeUsdc(wei: bigint): string {
  return `${ethers.formatUnits(wei, 18)} USDC`;
}
