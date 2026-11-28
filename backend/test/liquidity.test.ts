import test from 'node:test';
import assert from 'node:assert/strict';
import { activeBands, atPriceLimit, executionMetrics, validRound } from '../src/market-data/liquidity-math.js';
import { cachedReader } from '../src/market-data/liquidity.js';

test('a fee-only quote has zero curve impact in both unit systems', () => {
  for (const spot of [0.08,12.5]) {
    const result = executionMetrics(100, 100*spot*0.997, spot, 3000);
    assert.ok(Math.abs(result.totalImpact - 0.3) < 1e-10);
    assert.ok(Math.abs(result.curveImpact) < 1e-10);
  }
  assert.throws(() => executionMetrics(0,1,1,3000));
});

test('negative tick floors and signed liquidityNet reconstruct both sides of the pivot', () => {
  const rows = activeBands(-180,60,-61,60,100n,new Map([[-120,20n],[-60,-40n]]));
  assert.deepEqual(rows.map(r=>r.liquidity), ['80','100','60','60']);
  assert.throws(() => activeBands(-120,0,-61,60,1n,new Map([[-60,-2n]])));
});

test('stale, future or invalid prices cannot size quotes', () => {
  assert.ok(validRound(1n,900n,1000n,100));
  for (const [price,time] of [[1n,899n],[1n,1001n],[0n,999n]]) assert.ok(!validRound(price,time,1000n,100));
});
test('a default limit hit cannot substantiate an exact-input fill', () => {
  assert.ok(atPriceLimit(4295128740n));
  assert.ok(atPriceLimit(1461446703485210103287273052203988822378723970341n));
  assert.ok(!atPriceLimit(2n**96n));
});
test('three simultaneous routes share one RPC snapshot', async () => {
  let loads = 0;
  const get = cachedReader(async () => ++loads);
  assert.deepEqual(await Promise.all([get(),get(),get()]),[1,1,1]);
  assert.equal(await get(),1);
});
