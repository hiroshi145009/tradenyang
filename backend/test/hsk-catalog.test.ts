import assert from 'node:assert/strict';
import test from 'node:test';
import { type Address, type Hash } from 'viem';
import { indexedPoolMetrics, matchesCatalogToken, searchCatalog, type CatalogPool, type CatalogSnapshot } from '../src/market-data/hsk-catalog.js';
import { analysisConfig as cfg } from '../src/blockchain/hskSwap.js';
import { readGraphPools } from '../src/market-data/hsk-index.js';

const address = (n: number): Address => ('0x' + n.toString(16).padStart(40, '0')) as Address;
const hash = ('0x' + '1'.repeat(64)) as Hash;
const left = { address: address(1), name: 'Synthetic Dollar', symbol: 'USD', decimals: 6 };
const right = { address: address(2), name: 'Fixture Asset', symbol: 'FX', decimals: 18 };
function pool(id: number, fee: number, tvlUsd: number | null, lower: number | null): CatalogPool {
  return { chainId: 177, dexId: 'hskswap-v3', dexName: 'test', poolAddress: address(id), token0: left, token1: right,
    feeTier: fee, createdAtBlockNumber: String(id), activeLiquidity: id % 2 ? '0' : '213', activity: id % 2 ? 'inactive' : 'active',
    tvlUsd, pricedReserveUsd: lower, pricedTokenCount: tvlUsd === null ? 1 : 2, volume24hUsd: null, volume24hToken0: null, volume24hToken1: null,
    estimatedApyPct: null, blockNumber: '42', dataSource: 'fixture', reserveSource: null, volumeSource: null };
}
function snapshot(pools: CatalogPool[]): CatalogSnapshot {
  return { pools, chainId: 177, factoryAddress: '0x972cA9D1662F5e029cD18327D29026532E84c742', blockNumber: '42', blockHash: hash,
    blockTime: 'fixture', queriedAt: 'fixture', dataSource: 'fixture', coverage: { complete: true, scope: 'test', factoryIndex: 'fixture',
      factoryEventCount: pools.length, graphCount: null, rejectedCandidates: 0, subgraph: null }, priceFeeds: [], volumeWindow: null };
}

test('searches with token identity, orders before pagination and separates USD TVL from partial marked reserves', () => {
  const catalog = snapshot([pool(10, 500, null, null), pool(11, 3000, 2, 2), pool(12, 10000, null, 4)]);
  const full = searchCatalog(catalog, { query: 'FX / synthetic dol', tokenA: right.address, tokenB: 'USD' });
  assert.equal(full.total, 3);
  assert.deepEqual(full.pools.map(p => p.feeTier), [3000, 10000, 500]);
  assert.equal(full.rankingAvailable, false);
  assert.equal(searchCatalog(catalog, { minLiquidityUsd: 3 }).total, 0);
  assert.equal(searchCatalog(catalog, { tokenA: 'FX', tokenB: 'FX' }).total, 0);
  assert.equal(searchCatalog(catalog, { query: address(12) }).total, 1);
  assert.equal(searchCatalog(catalog, { feeTier: 500, activity: 'active' }).total, 1);
  assert.equal(searchCatalog(catalog, { sortBy: 'newest', page: 2, limit: 1 }).pools[0].poolAddress, address(11));
  assert.equal(searchCatalog(catalog, { sortBy: 'pricedReserves' }).pools[0].poolAddress, address(12));
  assert.throws(() => searchCatalog(catalog, { limit: 0 }));
});

test('a measured nonzero token volume of unknown USD value precedes inactive and unknown pools', () => {
  const unknown = pool(10, 500, null, null);
  const zero = { ...pool(11, 3000, null, null), volume24hUsd: 0, volume24hToken0: '0', volume24hToken1: '0' };
  const traded = { ...pool(12, 10000, null, null), volume24hToken0: '0.00001', volume24hToken1: '12' };
  const result = searchCatalog(snapshot([unknown, zero, traded]), { sortBy: 'volume24h' });
  assert.deepEqual(result.pools.map(row => row.poolAddress), [address(12), address(11), address(10)]);
  assert.equal(result.rankingAvailable, false);
});

test('official symbol aliases resolve by address and optional index outages preserve direct analysis', async () => {
  const canonical = { ...left, symbol: 'USDC.e', address: cfg.chain.tokens.USDC };
  assert.ok(matchesCatalogToken(canonical, 'USDC'));
  assert.ok(!matchesCatalogToken({ ...left, symbol: 'USDC' }, 'USDC'));
  const item = pool(10, 500, null, null);
  assert.equal(await indexedPoolMetrics(address(10), async () => snapshot([item])), item);
  assert.equal(await indexedPoolMetrics(address(10), async () => { throw new Error('Unavailable'); }), null);
});

test('subgraph enumeration pins every page to the canonical hash and advances an ID cursor', async t => {
  const dataset = Array.from({ length: 104 }, (_, i) => ({ id: address(1000 + i), token0: { id: left.address }, token1: { id: right.address },
    feeTier: '3000', createdAtBlockNumber: '10', volumeToken0: '0', volumeToken1: '0' }));
  const cursors: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const { variables } = JSON.parse(String(options.body));
    assert.equal(variables.hash, hash);
    cursors.push(variables.after);
    return Response.json({ data: { _meta: { hasIndexingErrors: false, deployment: 'fixture', block: { number: 42, hash } },
      pools: dataset.filter(row => row.id > variables.after).slice(0, 100) } });
  });
  const rows = await readGraphPools({ number: 42n, hash }, 'fixture');
  assert.equal(rows.size, 104);
  assert.deepEqual(cursors, ['0x', dataset[99].id]);
  await assert.rejects(readGraphPools({ number: 43n, hash }, 'fixture'), /identity/);
});
