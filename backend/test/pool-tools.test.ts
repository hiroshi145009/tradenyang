import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { analysisConfig as cfg } from '../src/blockchain/hskSwap.js';
import { fixture, fixturePoolAccess } from './fixtures/market.js';
import { compareDirect } from '../src/market-data/direct-quotes.js';
import { exactUnits, resolvePoolToken, resolveToken, swapQuote } from '../src/market-data/pool-analysis.js';
import { registerTools } from '../src/mcp/tools.js';
import { planPortfolio } from '../src/strategies/portfolio.js';


test('raw token amounts reject rounding, invalid syntax and signed pool overflow', () => {
  assert.equal(exactUnits('7.000001', 6), 7000001n);
  for (const input of ['0', '0.0000001', '-1', '1e2', '2.25x', (2n ** 255n).toString()])
    assert.throws(() => exactUnits(input, 6));
  assert.equal(resolveToken(cfg.quote.address.toUpperCase()).symbol, 'USDT');
  for (const input of ['HSK', 'USDT.e', '0x' + '1'.repeat(40)]) assert.throws(() => resolveToken(input));
});

test('exact input quotes stay in token units in both directions and floor the minimum output', async () => {
  const { snapshot, requests } = fixture();
  const buy = await swapQuote(snapshot, cfg.quote.address, '17.123456', 50);
  assert.equal(buy.minimumAmountOut, '0.995000000000000002');
  assert.equal(buy.netExpectedOutput, null);
  const sell = await swapQuote(snapshot, 'WHSK', '0.123456789012345678');
  assert.equal(sell.expectedAmountOut, '1.234567');
  assert.equal(sell.minimumAmountOut, null);
  assert.deepEqual(requests, [[17123456n, true], [123456789012345678n, false]]);
});

test('a configured symbol alias resolves to its known address and rejects conflicting token labels', () => {
  const { snapshot } = fixture();
  const asset = { ...snapshot.pool.base, address: cfg.chain.tokens.USDC, symbol: 'USDC.e' };
  const p = { ...snapshot.pool, base: asset };
  assert.equal(resolvePoolToken(p, 'USDC').address, cfg.chain.tokens.USDC);
  assert.equal(resolvePoolToken(p, 'USDC.e').address, cfg.chain.tokens.USDC);
  assert.throws(() => resolvePoolToken({ ...p, quote: { ...p.quote, symbol: 'USDC' } }, 'USDC'), /contract address/);
});

test('aged blocks and incomplete fills withhold expected output', async () => {
  const stale = fixture(new Date(Date.now() - 300000));
  assert.equal((await swapQuote(stale.snapshot, 'USDT', '1')).availability, 'STALE_BLOCK');
  assert.deepEqual(stale.requests, []);
  const { snapshot } = fixture();
  snapshot.quote = async () => ({ input: 'USDT', output: 'WHSK', amount: '1', status: 'Incomplete',
    crossed: 3, reason: 'Price limit reached; full input unconfirmed' });
  assert.equal((await swapQuote(snapshot, 'USDT', '1')).expectedAmountOut, null);
});

test('portfolio planning asks for intent first and gives a conservative reserve scenario without a swap', async () => {
  const { snapshot, requests } = fixture();
  const unclear = await planPortfolio({}, async () => { throw Error('Unexpected read'); });
  assert.equal(unclear.status, 'NEEDS_CLARIFICATION');
  assert.equal((unclear.missingFields as string[])[0], 'objective');
  const proposed = await planPortfolio({ objective: 'low_risk', budget: '1000', budgetToken: 'USDT', chainId: 177 }, async () => snapshot);
  assert.equal(proposed.status, 'OK');
  assert.deepEqual(proposed.assetAllocation, [{ symbol: 'USDT', address: cfg.quote.address, expectedTokenAmount: '1000', budgetShareBps: 10000 }]);
  assert.equal(proposed.liveExecution, false);
  assert.deepEqual(requests, []);
});

test('portfolio scenarios cap token exposure, quote only the required amount, and withhold unverified LP yield', async () => {
  const { snapshot, requests } = fixture();
  const read = async () => snapshot;
  const compare: typeof compareDirect = request => compareDirect(request, fixturePoolAccess([snapshot]));
  const args = { budget: '1000', budgetToken: 'USDT', chainId: 177, riskTolerance: 'medium', investmentHorizon: 'long' } as const;
  const proposed = await planPortfolio({ ...args, objective: 'growth', liquidityPreference: 'high', maxDrawdownTargetPct: 8 }, read, compare);
  assert.equal(proposed.status, 'OK');
  assert.equal((proposed.assetAllocation as { expectedTokenAmount: string }[])[0].expectedTokenAmount, '920');
  assert.equal((proposed.drawdown as { verifiedMaximumLossPct: number | null }).verifiedMaximumLossPct, null);
  assert.deepEqual(requests, [[80000000n, true]]);
  assert.equal((await planPortfolio({ ...args, objective: 'yield' }, read)).status, 'NO_ELIGIBLE_CANDIDATE');
  assert.equal((await planPortfolio({ ...args, objective: 'balanced', assetPreferences: ['WHSK'] }, read)).status, 'NO_ELIGIBLE_CANDIDATE');
  const priced = snapshot.quote;
  snapshot.quote = async (units, buy) => {
    const quote = await priced(units, buy);
    return quote.status === 'Quoted' ? { ...quote, totalImpact: 1.1 } : quote;
  };
  assert.equal((await planPortfolio({ ...args, budget: '10', objective: 'balanced' }, read, compare)).status, 'NO_ELIGIBLE_CANDIDATE');
});

test('MCP filters unknown TVL, exposes LP limitations, and reports unsupported routes', async () => {
  const { snapshot, requests } = fixture();
  const server = new McpServer({ name: 'pool-tool-tests', version: '1' });
  const client = new Client({ name: 'test', version: '1' });
  registerTools(server, async () => snapshot, false, undefined, fixturePoolAccess([snapshot]));
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: { chainId: 177, ...args } }, CallToolResultSchema)).structuredContent!;
  try {
    const filtered = await call('discover_pools', { minLiquidityUsd: 10 });
    assert.deepEqual(filtered.pools, []);
    assert.match(String(filtered.excludedReason), /unavailable TVL/);
    const [pool] = (await call('discover_pools', {})).pools as { dataQuality: { status: string }; volume24hUsd: null }[];
    assert.equal(pool.dataQuality.status, 'PARTIAL');
    assert.equal(pool.volume24hUsd, null);
    const analysis = await call('analyze_pool', { poolAddress: cfg.pool, analysisMode: 'lp' });
    assert.equal((analysis.lp as { estimatedApyPct: number | null }).estimatedApyPct, null);
    assert.equal((await call('analyze_pool', { poolAddress: cfg.pool, tradeAmount: '12' })).status, 'NEEDS_CLARIFICATION');
    assert.equal((await call('compare_swap_quotes', { dexes: ['DODO'] })).code, 'UNSUPPORTED_DEX');
    assert.equal((await call('compare_swap_quotes', { chainId: 1 })).code, 'UNSUPPORTED_CHAIN');
    assert.equal((await call('plan_portfolio', {})).status, 'NEEDS_CLARIFICATION');
    assert.equal((await call('plan_portfolio', { objective: 'low_risk', budget: '1000', budgetToken: 'USDT' })).status, 'OK');
    const quote = await call('compare_swap_quotes', { dexes: ['DODO', 'HSKSwap'], tokenIn: 'USDT', tokenOut: 'WHSK', amountIn: '1000' });
    assert.deepEqual(quote.unsupportedDexes, ['DODO']);
    assert.deepEqual(requests, [[1000000000n, true]]);
  } finally {
    await client.close();
    await server.close();
  }
});

test('direct fee tiers rank by exact output at one block and retain failed routes separately', async () => {
  const first = fixture().snapshot;
  const second = fixture().snapshot;
  const third = fixture().snapshot;
  second.pool = { ...second.pool, poolAddress: '0x0000000000000000000000000000000000000002', fee: 500 };
  third.pool = { ...third.pool, poolAddress: '0x0000000000000000000000000000000000000003', fee: 10000 };
  const original = second.quote;
  second.quote = async (units, buy) => {
    const q = await original(units, buy);
    return q.status === 'Quoted' ? { ...q, received: '1.000000000000000004' } : q;
  };
  third.quote = async () => ({ status: 'Incomplete', input: 'USDT', output: 'WHSK', amount: '1', crossed: 1, reason: 'Partial fill' });
  const access = fixturePoolAccess([first, second, third]);
  const args = { tokenIn: 'USDT', tokenOut: 'WHSK', amountIn: '1' };
  const { result } = await compareDirect(args, access);
  assert.deepEqual(result.routes.map(r => r.feeTier), [500, 3000]);
  assert.equal(result.comparedPoolCount, 3);
  assert.equal(result.multiHop, false);
  assert.deepEqual(result.excludedRoutes.map(r => r.feeTier), [10000]);
  second.pool.quote = { ...second.pool.quote, balance: '1' };
  const plan = await planPortfolio({ objective: 'balanced', budget: '10', budgetToken: 'USDT', chainId: 177,
    riskTolerance: 'medium', investmentHorizon: 'long' }, async () => first, request => compareDirect(request, access));
  assert.equal(plan.status, 'OK');
  assert.equal((plan.quote as { feeTier: number }).feeTier, 3000);
  assert.equal((await compareDirect({ ...args, feeTier: 10000 }, access)).result.status, 'UNAVAILABLE');
  assert.equal((await compareDirect({ ...args, feeTier: 100 }, access)).result.comparedPoolCount, 0);
  await assert.rejects(compareDirect(args, { ...access, assertBlock: async () => { throw Error('reorg'); } }), /reorg/);
  const degraded = await compareDirect(args, { ...access, loadCatalog: async () => { throw Error('unavailable'); } });
  assert.equal(degraded.result.catalogCoverage.complete, false);
  assert.deepEqual(degraded.result.routes.map(r => r.feeTier), [3000]);
  first.quote = async () => ({ status: 'Failed', input: 'USDT', output: 'WHSK', amount: '1', reason: 'RPC rate limit' });
  const transient = await planPortfolio({ objective: 'balanced', budget: '10', budgetToken: 'USDT', chainId: 177,
    riskTolerance: 'medium', investmentHorizon: 'long' }, async () => first, request => compareDirect(request, fixturePoolAccess([first])));
  assert.equal(transient.status, 'UNAVAILABLE');
});
