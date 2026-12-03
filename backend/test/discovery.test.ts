import assert from 'node:assert/strict';
import test from 'node:test';
import type { Address } from 'viem';
import { searchCatalog } from '../src/market-data/hsk-catalog.js';
import { fixture, fixturePoolAccess } from './fixtures/market.js';

test('catalog ranks all matching fee tiers before applying the page limit and excludes unverified TVL from minimums', async () => {
  const catalog = await fixturePoolAccess([fixture().snapshot]).loadCatalog();
  const [base] = catalog.pools;
  function tier(feeTier: number, tvlUsd: number | null) {
    const poolAddress = ('0x' + feeTier.toString(16).padStart(40, '0')) as Address;
    return { ...base, poolAddress, feeTier, tvlUsd };
  }
  catalog.pools = [tier(3000, null), tier(500, 40), tier(10000, 80)];
  const filter = { tokenA: base.token1.address, tokenB: base.token0.address, sortBy: 'liquidity' as const, limit: 1 };
  const ranked = searchCatalog(catalog, filter);
  assert.equal(ranked.total, 3);
  assert.equal(ranked.pools.length, 1);
  assert.equal(ranked.pools[0].feeTier, 10000);
  assert.equal(ranked.rankingAvailable, false);

  const filtered = searchCatalog(catalog, { ...filter, minLiquidityUsd: 45 });
  assert.equal(filtered.excludedCount, 2);
  assert.deepEqual(filtered.pools.map(p => p.feeTier), [10000]);
  assert.equal(filtered.rankingAvailable, true);
  assert.match(String(filtered.excludedReason), /unavailable TVL/);

  const single = searchCatalog(catalog, { ...filter, feeTier: 500, sortBy: 'fee' });
  assert.equal(single.candidateCount, 1);
  assert.equal(single.pools[0].feeTier, 500);
  assert.equal(searchCatalog(catalog, { ...filter, sortBy: 'fee' }).pools[0].feeTier, 500);
});
