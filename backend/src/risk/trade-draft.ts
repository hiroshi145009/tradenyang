import { parseUnits } from 'viem';
import { quality, type swapQuote } from '../market-data/pool-analysis.js';
import type { MarketSnapshot } from '../market-data/liquidity.js';

export const draftPolicy = { maxSlippageToleranceBps: 100, maxTotalImpactIncludingFeePct: 1,
  maxShareOfPoolInputBalanceBps: 100, quoteValiditySeconds: 60, maxBlockAgeSeconds: 120 };

export function rejectDraft(code: string, reason: string) {
  return { status: 'RISK_REJECTED', code, reason, riskPolicy: draftPolicy, liveExecution: false };
}
export function checkDraftSize(pool: MarketSnapshot['pool'], input: MarketSnapshot['pool']['base'], amount: bigint, now = Date.now()) {
  const maximum = parseUnits(input.balance, input.decimals) * BigInt(draftPolicy.maxShareOfPoolInputBalanceBps) / 10000n;
  if (quality(pool, now).staleBlock)
    return { accepted: false, reason: rejectDraft('STALE_BLOCK', 'The RPC block is outside the freshness window.') } as const;
  if (amount > maximum)
    return { accepted: false, reason: rejectDraft('TRADE_SIZE_LIMIT', 'The amount exceeds 1% of the pool’s input-token ERC-20 balance.') } as const;
  return { accepted: true, maximum } as const;
}

export function checkMarketQuote(quote: Awaited<ReturnType<typeof swapQuote>>) {
  if (quote.availability !== 'QUOTED' || !quote.minimumAmountOut || !/[1-9]/.test(quote.minimumAmountOut))
    return { accepted: false, reason: rejectDraft('QUOTE_UNAVAILABLE', 'A complete exact-input quote with a positive minimum output is required.') } as const;
  if (!Number.isFinite(quote.totalImpactIncludingFeePct) || !Number.isFinite(quote.priceImpactPct))
    return { accepted: false, reason: rejectDraft('QUOTE_UNAVAILABLE', 'Price impact could not be verified.') } as const;
  if (quote.totalImpactIncludingFeePct > draftPolicy.maxTotalImpactIncludingFeePct)
    return { accepted: false, reason: rejectDraft('PRICE_IMPACT_LIMIT', 'Total price impact including the pool fee exceeds the 1% draft limit.') } as const;
  return { accepted: true, quote } as const;
}

export function checkDraftQuote(walletBalance: string | undefined, decimals: number, units: bigint, quote: Awaited<ReturnType<typeof swapQuote>>) {
  if (walletBalance === undefined || parseUnits(walletBalance, decimals) < units)
    return { accepted: false, reason: rejectDraft('INSUFFICIENT_BALANCE', 'The authenticated wallet has insufficient input-token balance at the quote block.') } as const;
  const review = checkMarketQuote(quote);
  return review.accepted ? { ...review, walletBalance } as const : review;
}
