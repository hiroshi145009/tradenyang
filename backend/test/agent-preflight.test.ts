import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { analysisConfig as cfg } from '../src/blockchain/hskSwap.js';
import { handleAgentPreflight } from '../src/preflight-api.js';
import { agentPreflight } from '../src/risk/agent-preflight.js';
import { fixture } from './fixtures/market.js';

const buy = { chainId: 177, poolAddress: cfg.pool, feeTier: 3000, direction: 'buy',
  tokenIn: cfg.quote.address, tokenOut: cfg.base.address, amountInRaw: '100000000', slippageToleranceBps: 50 };
function setup(date = new Date()) {
  const f = fixture(date);
  f.snapshot.pool.blockHash = ('0x' + 'ab'.repeat(32)) as `0x${string}`;
  return { ...f, read: async () => f.snapshot };
}

test('100 USDT preflight binds the quote to the exact verified route and chooses the stricter integer floor', async () => {
  const f = setup();
  const floor = '998000000000000001';
  const p = await agentPreflight({ ...buy, twapMinimumOutRaw: floor }, f.read);
  assert.equal(p.status, 'PASSED');
  if (p.status !== 'PASSED') assert.fail(p.reason);
  assert.equal(p.minimumOutRaw, floor);
  assert.equal(p.quoterMinimumOutRaw, '995000000000000002');
  assert.equal(p.expectedOutRaw, '1000000000000000003');
  assert.equal(p.twapChecked, true);
  assert.equal(p.liveExecution, false);
  assert.equal(p.blockHash, f.snapshot.pool.blockHash);
  assert.ok(p.expiresAt > p.quotedAt && p.expiresAt <= p.blockTimestamp + 120);
  assert.deepEqual(f.requests, [[100000000n, true]]);
  const sell = await agentPreflight({ ...buy, direction: 'sell', tokenIn: buy.tokenOut, tokenOut: buy.tokenIn,
    amountInRaw: '123456789012345678' }, f.read);
  assert.equal(sell.status, 'PASSED');
  if (sell.status === 'PASSED') {
    assert.equal(sell.twapChecked, false);
    assert.equal(sell.expectedOutRaw, '1234567');
    assert.equal(sell.minimumOutRaw, '1228394');
  }
  assert.deepEqual(f.requests[1], [123456789012345678n, false]);
});

test('route mismatch, stale or missing liquidity, oversized orders, impact and TWAP failures always deny', async () => {
  const f = setup();
  const verify = async (args: object, code: string, read = f.read) => {
    const out = await agentPreflight({ ...buy, ...args }, read);
    assert.equal(out.status, 'REJECTED');
    if (out.status === 'REJECTED') { assert.equal(out.code, code); assert.equal(out.approved, false); }
  };
  await verify({ chainId: 31337 }, 'ROUTE_MISMATCH');
  await verify({ feeTier: 500 }, 'ROUTE_MISMATCH');
  await verify({ direction: 'sell' }, 'ROUTE_MISMATCH');
  await verify({ slippageToleranceBps: 101 }, 'SLIPPAGE_LIMIT');
  await verify({ amountInRaw: '100000001' }, 'TRADE_SIZE_LIMIT');
  await verify({}, 'STALE_BLOCK', setup(new Date(Date.now() - 180000)).read);
  assert.deepEqual(f.requests, []);
  await verify({ twapMinimumOutRaw: '2000000000000000000' }, 'TWAP_MINIMUM_UNMET');
  const real = f.snapshot.quote;
  f.snapshot.quote = async (units, buy) => {
    const quote = await real(units, buy);
    return quote.status === 'Quoted' ? { ...quote, totalImpact: 1.01 } : quote;
  };
  await verify({}, 'PRICE_IMPACT_LIMIT');
  f.snapshot.pool.active = '0';
  await verify({}, 'NO_ACTIVE_LIQUIDITY');
  for (const value of ['0', '1e7', '1.0', '01', 100000000, '9'.repeat(78)])
    await assert.rejects(agentPreflight({ ...buy, amountInRaw: value }, f.read));
});

test('preflight HTTP validates JSON and replies without approval if the RPC is unavailable', async t => {
  const server = createServer((req, res) => handleAgentPreflight(req, res, async () => { throw Error('internal transport error'); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/agent/preflight';
  assert.equal((await fetch(url)).status, 405);
  const post = (body: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  assert.equal((await post('{}')).status, 400);
  assert.equal((await post('a'.repeat(4097))).status, 413);
  const failed = await post(JSON.stringify(buy));
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).approved, false);
});
