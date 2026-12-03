import { formatUnits, parseUnits, type Address } from 'viem';
import type { MarketSnapshot } from './liquidity.js';
import { quality } from './pool-analysis.js';

type Balances = Awaited<ReturnType<MarketSnapshot['walletBalances']>>;

export function valueHoldings(balances: Balances, stale: boolean) {
  // All oracle products are decimal strings. Use a common scale to retain token dust.
  const decimals = Math.max(0, ...balances.map(row => row.estimatedValueUsd?.split('.')[1]?.length ?? 0));
  const values = balances.map(row => row.estimatedValueUsd === null || stale ? null : parseUnits(row.estimatedValueUsd, decimals));
  const total = values.reduce<bigint | null>((sum, value) => sum === null || value === null ? null : sum + value, 0n);
  const holdings = balances.map((row, i) => {
    const value = values[i];
    return { ...row, estimatedValueUsd: stale ? null : row.estimatedValueUsd,
      allocationPct: total !== null && total > 0n && value !== null ? Number(value * 10000n / total) / 100 : null };
  });
  return { holdings, estimatedSupportedValueUsd: total === null ? null : formatUnits(total, decimals) };
}

export async function analyzeWallet(snapshot: MarketSnapshot, address: Address) {
  const { pool } = snapshot;
  const balances = await snapshot.walletBalances(address);
  const dataQuality = quality(pool);
  const valuation = valueHoldings(balances, dataQuality.staleBlock);
  const held = balances.filter(row => row.balance !== '0');
  return {
    status: 'OK', walletAddress: address, chainId: pool.chainId, blockNumber: pool.block, blockHash: pool.blockHash,
    blockTime: pool.blockTime, queriedAt: new Date().toISOString(), dataSource: pool.source,
    valuationSource: 'APRO USD feeds at the balance block', dataQuality, usdFeeds: pool.feeds,
    coverage: 'WHSK and USDT ERC-20 balances only. Native HSK, other tokens, LP positions and assets on other chains are outside this view.',
    ...valuation, supportedAssetsHeld: held.length,
    concentrationRisk: held.length === 0 ? 'No supported balance at this address.' :
      held.length === 1 ? 'All observed holdings are in a single token.' : 'Observed holdings are limited to two assets on one chain.',
    liquidityExposure: { dex: 'HSKSwap V3', poolAddress: pool.poolAddress, activeLiquidity: pool.active, poolTvlUsd: dataQuality.staleBlock ? null : pool.tvlUsd },
    pnl: null, pnlReason: 'Historical fills, transfers and cost basis are unavailable.',
    rebalancingSuggestions: held.length ? ['Choose an objective and budget in plan_portfolio, then request an exact-size quote before considering a rebalance.'] : [],
    liveExecution: false
  };
}
