import { analysisConfig as cfg } from '../../src/blockchain/hskSwap.js';
import { type Address, type Hash } from 'viem';
import type { PoolAccess } from '../../src/market-data/direct-quotes.js';
import type { CatalogSnapshot } from '../../src/market-data/hsk-catalog.js';
import type { MarketSnapshot } from '../../src/market-data/liquidity.js';
import { market } from '../../src/market-data/pool-analysis.js';

export function fixture(observedAt = new Date()) {
  const usdt = { ...market.tokens[1], decimals: 6, balance: '10000', name: 'fixture USDT', onchainSymbol: 'USDT' };
  const whsk = { ...market.tokens[0], decimals: 18, balance: '10000', name: 'fixture WHSK', onchainSymbol: 'WHSK' };
  const pool: MarketSnapshot['pool'] = { source: 'unit-test fixture', block: '7', chainId: 177,
    blockHash: '0x1234', blockTime: observedAt.toISOString(), queriedAt: observedAt.toISOString(),
    poolAddress: cfg.pool, base: whsk, quote: usdt, token0: whsk.address, token1: usdt.address,
    spot: 0.1, initialized: true, active: '1234', fee: cfg.fee, tick: 0, spacing: 60, tvlUsd: null,
    feeds: [{ feed: cfg.base.feed, tokenAddress: cfg.base.address, available: false, value: 'Stale or invalid oracle round', updated: '1' }] };
  const requests: [bigint, boolean][] = [];
  const snapshot: MarketSnapshot = { pool, walletBalances: async () => [
    { ...usdt, balance: '100', estimatedValueUsd: null }, { ...whsk, balance: '100', estimatedValueUsd: null }
  ], allowance: async () => 0n, analysis: async () => ({
    pool, depth: { ...pool, quoter: cfg.quoter, rows: [] }, distribution: { ...pool, bands: [], error: null }
  }), quote: async (amount, buy) => {
    requests.push([amount, buy]);
    return { input: buy ? 'USDT' : 'WHSK', output: buy ? 'WHSK' : 'USDT', amount: amount.toString(),
      inputAddress: buy ? usdt.address : whsk.address, outputAddress: buy ? whsk.address : usdt.address,
      status: 'Quoted', received: buy ? '1.000000000000000003' : '1.234567', gasUnits: '30000',
      crossed: 0, afterPrice: 0.1, activeAfter: '1234', average: 0.1, totalImpact: 0.3, curveImpact: 0 };
  } };
  return { snapshot, requests };
}

export function fixturePoolAccess(snapshots: MarketSnapshot[]): PoolAccess {
  const head = snapshots[0].pool;
  const block = { chainId: head.chainId, number: BigInt(head.block), hash: head.blockHash as Hash,
    timestamp: BigInt(Math.floor(Date.parse(head.blockTime) / 1000)) };
  const catalog: CatalogSnapshot = {
    chainId: head.chainId, factoryAddress: cfg.factory, blockHash: block.hash, blockNumber: head.block,
    blockTime: head.blockTime, queriedAt: head.queriedAt, dataSource: 'unit-test fixture',
    coverage: { complete: true, scope: 'unit-test fixture', factoryIndex: null, factoryEventCount: snapshots.length,
      graphCount: null, rejectedCandidates: 0, subgraph: null }, volumeWindow: null, priceFeeds: [],
    pools: snapshots.map(({ pool }) => {
      const token = (address: Address) => [pool.base, pool.quote].find(t => t.address === address)!;
      return { chainId: pool.chainId, dexId: 'hskswap-v3', dexName: 'HSKSwap V3', poolAddress: pool.poolAddress,
        feeTier: pool.fee, createdAtBlockNumber: '1', blockNumber: pool.block, dataSource: pool.source,
        token0: token(pool.token0), token1: token(pool.token1), activeLiquidity: pool.active,
        activity: BigInt(pool.active) > 0n ? 'active' : 'inactive', tvlUsd: pool.tvlUsd, estimatedApyPct: null,
        volume24hUsd: null, volume24hToken0: null, volume24hToken1: null, volumeSource: null,
        pricedTokenCount: 0, pricedReserveUsd: null, reserveSource: null };
    })
  };
  return { loadCatalog: async () => catalog, pin: async () => block, assertBlock: async pinned => {
    if (pinned.hash !== block.hash) throw Error('Unrecognized fixture block');
  }, readPool: async (address, pinned) => {
    if (pinned && pinned.hash !== block.hash) throw Error('Unrecognized fixture block');
    const found = snapshots.find(s => s.pool.poolAddress.toLowerCase() === address.toLowerCase());
    if (!found) throw Error('Unrecognized fixture address');
    return found;
  } };
}
