import { formatUnits, maxInt256, parseUnits, type Address } from 'viem';
import { analysisConfig as cfg } from '../blockchain/hskSwap.js';
import type { MarketSnapshot } from './liquidity.js';
import { blockFreshness } from './liquidity-math.js';

export const market = {
  chainId: cfg.chain.id, dexId: 'hskswap-v3', dexName: 'HSKSwap V3', poolAddress: cfg.pool,
  feeTier: cfg.fee, factory: cfg.factory, router: cfg.router, quoter: cfg.quoter,
  tokens: [cfg.base, cfg.quote].map(({ symbol, address }) => ({ symbol, address }))
};
type Pool = MarketSnapshot['pool'];
export class MarketInputError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export function resolveToken(value: string) {
  const id = value.toLowerCase();
  const token = market.tokens.find(t => t.symbol.toLowerCase() === id || t.address.toLowerCase() === id);
  if (!token) throw new MarketInputError('UNSUPPORTED_TOKEN', 'Supported inputs on chain 177 are WHSK and USDT, or their listed contract addresses.');
  return token;
}

export function exactUnits(value: string, decimals: number) {
  if (value.length > 116 || !/^(0|[1-9]\d*)(\.\d+)?$/.test(value) || (value.split('.')[1]?.length ?? 0) > decimals)
    throw new MarketInputError('INVALID_AMOUNT', `Use a positive decimal string with at most ${decimals} fractional digits.`);
  const units = parseUnits(value, decimals);
  if (units <= 0n || units > maxInt256)
    throw new MarketInputError('INVALID_AMOUNT', 'The input must fit the positive signed 256-bit amount accepted by the V3 pool.');
  return units;
}

// Latest-block RPCs may be lagging even when the reads within a snapshot agree.
export function quality(pool: Pool, now = Date.now()) {
  const freshness = blockFreshness(pool.blockTime, now);
  const warnings = pool.feeds.filter(f => !f.available).map(f => ({ source: f.feed, reason: f.value }));
  return { status: freshness.staleBlock ? 'STALE_BLOCK' : warnings.length ? 'PARTIAL' : 'VERIFIED', ...freshness, warnings };
}

export function describePool(pool: Pool) {
  const dataQuality = quality(pool);
  const orderedTokens = [pool.token0, pool.token1].map(address =>
    address.toLowerCase() === pool.base.address.toLowerCase() ? pool.base : pool.quote);
  const unreviewedTokens = orderedTokens.filter(t => !market.tokens.some(known => known.address.toLowerCase() === t.address.toLowerCase()));
  return {
    ...market, poolAddress: pool.poolAddress, feeTier: pool.fee, tokens: [pool.base, pool.quote].map(({ symbol, address }) => ({ symbol, address })),
    blockNumber: pool.block, blockHash: pool.blockHash, blockTime: pool.blockTime,
    queriedAt: pool.queriedAt, dataSource: pool.source, dataQuality,
    tokenPair: [pool.base.symbol, pool.quote.symbol], token0: orderedTokens[0], token1: orderedTokens[1],
    feePct: pool.fee / 10000, spotPrice: { value: pool.spot, unit: pool.quote.symbol + '/' + pool.base.symbol },
    initialized: pool.initialized, activeAtCurrentTick: BigInt(pool.active) > 0n,
    riskWarnings: [
      ...unreviewedTokens.map(t => ({ code: 'OUTSIDE_PORTFOLIO_ALLOWLIST', token: t.address,
        detail: 'Token transfer restrictions, contract controls and suitability for allocation are unverified.' })),
      ...(BigInt(pool.active) === 0n ? [{ code: 'EMPTY_CURRENT_RANGE', detail: 'The current tick has no active liquidity.' }] : [])
    ],
    activeLiquidity: pool.active, tick: pool.tick, tickSpacing: pool.spacing,
    tvlUsd: dataQuality.staleBlock ? null : pool.tvlUsd, usdFeeds: pool.feeds, volume24hUsd: null, estimatedApyPct: null, poolAgeSeconds: null
  };
}

export function resolvePoolToken(pool: Pool, value: string) {
  const tokenId = value.toLowerCase();
  const sides = [pool.base, pool.quote];
  const exact = sides.find(t => t.address.toLowerCase() === tokenId);
  if (exact) return exact;
  const bySymbol = sides.filter(t => t.symbol.toLowerCase() === tokenId);
  const known = Object.entries(cfg.chain.tokens).find(([symbol]) => symbol.toLowerCase() === tokenId);
  if (bySymbol.length > 1 || (bySymbol.length === 1 && known && known[1].toLowerCase() !== bySymbol[0].address.toLowerCase()))
    throw new MarketInputError('AMBIGUOUS_TOKEN', 'Use the contract address to identify this token.');
  const canonical = known && sides.find(t => t.address.toLowerCase() === known[1].toLowerCase());
  if (canonical) return canonical;
  if (!bySymbol.length) throw new MarketInputError('UNSUPPORTED_TOKEN', 'The input token is outside the selected pool.');
  return bySymbol[0];
}
export async function swapQuote(snapshot: MarketSnapshot, tokenIn: string, amountIn: string, tolerance?: number,
  options: { now?: () => number; quoter?: Address } = {}) {
  const { pool } = snapshot;
  const buy = resolvePoolToken(pool, tokenIn).address.toLowerCase() === pool.quote.address.toLowerCase();
  const [input, output] = buy ? [pool.quote, pool.base] : [pool.base, pool.quote];
  const units = exactUnits(amountIn, input.decimals);
  const context = { dexId: market.dexId, dexName: market.dexName, poolAddress: pool.poolAddress, route: [input.address, pool.poolAddress, output.address],
    inputToken: input.symbol, outputToken: output.symbol, amountIn, feeTier: pool.fee, swapFeePct: pool.fee / 10000,
    activeLiquidity: pool.active, activeAtCurrentTick: BigInt(pool.active) > 0n,
    blockNumber: pool.block, blockHash: pool.blockHash, blockTime: pool.blockTime, dataSource: pool.source, quoter: options.quoter ?? cfg.quoter,
    slippageToleranceBps: tolerance ?? null, estimatedGasCost: null, netExpectedOutput: null, liveExecution: false };
  const unavailable = { expectedAmountOut: null, minimumAmountOut: null, priceImpactPct: null, estimatedGasUnits: null };
  const stale = () => ({ ...context, ...unavailable, availability: 'STALE_BLOCK',
    quoteTimestamp: null, reason: 'The latest RPC block is outside the freshness window.' } as const);
  const now = options.now ?? Date.now;
  if (quality(pool, now()).staleBlock) return stale();
  const quote = await snapshot.quote(units, buy);
  if (quality(pool, now()).staleBlock) return stale();
  const quoteTimestamp = new Date(now()).toISOString();
  if (quote.status !== 'Quoted') return { ...context, ...unavailable, availability: quote.status,
    quoteTimestamp, reason: quote.reason } as const;
  const out = parseUnits(quote.received, output.decimals);
  const minimum = tolerance === undefined ? null : formatUnits(out * BigInt(10000 - tolerance) / 10000n, output.decimals);
  return { ...context, availability: 'QUOTED', quoteTimestamp, expectedAmountOut: quote.received,
    minimumAmountOut: minimum, totalImpactIncludingFeePct: quote.totalImpact, priceImpactPct: quote.curveImpact,
    estimatedGasUnits: quote.gasUnits, gasEstimateScope: 'QuoterV2 swap simulation only', initializedTicksCrossed: quote.crossed,
    riskWarnings: quote.totalImpact > 1 ? ['Total impact including the fee exceeds the 1% draft policy.'] : [],
    reason: 'Direct HSKSwap V3 Quoter simulation. Network fees in output-token units are unavailable.' } as const;
}
