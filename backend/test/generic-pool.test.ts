import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeFunctionData, encodeFunctionResult, maxInt256, RpcRequestError, zeroAddress, type Address, type Hex } from 'viem';
import { abi, analysisConfig as cfg } from '../src/blockchain/hskSwap.js';
import { assertMarketBlock, failure, getPoolSnapshot, pinMarketBlock } from '../src/market-data/liquidity.js';
import { describePool, resolvePoolToken, swapQuote } from '../src/market-data/pool-analysis.js';

test('HashKey JSON-RPC eth_call throttling is recognized even with HTTP 200', () => {
  const rpcError = (message: string) => new RpcRequestError({ url: 'http://localhost', body: { method: 'eth_call' },
    error: { code: -32000, message } });
  assert.equal(failure(rpcError('too many requests: eth_call')), 'RPC rate limit');
  assert.equal(failure(rpcError('header not found')), 'RPC or invalid response');
});

// Exercise the viem ABI encoding and block tags using a simulated RPC transport, with no network dependency.
test('a factory-registered non-WHSK pool uses actual decimals, contract identities, block tags and exact-input Quoter results', async t => {
  const token0: Address = '0x0000000000000000000000000000000000000100';
  const token1: Address = '0x0000000000000000000000000000000000000200';
  const pool: Address = '0x0000000000000000000000000000000000000300';
  const unregistered: Address = '0x0000000000000000000000000000000000000311';
  const observed: { tokenIn: Address; tokenOut: Address; amountIn: bigint; fee: number }[] = [];
  const pinnedHash = '0x' + '7'.repeat(64);
  let canonicalHash = pinnedHash;
  const timestamp = '0x' + Math.floor(Date.now() / 1000).toString(16);
  const sqrt = 2n ** 96n;
  function respond(request: { id: number; method: string; params: unknown[] }) {
    const { id, method, params } = request;
    let result: unknown;
    if (method === 'eth_chainId') result = '0xb1';
    else if (method === 'eth_getBlockByNumber') {
      assert.ok(params[0] === 'latest' || params[0] === '0x47');
      result = { hash: canonicalHash, number: '0x47', timestamp, transactions: [] };
    } else {
      assert.equal(method, 'eth_call');
      const [{ to, data }, block] = params as [{ to: Address; data: Hex }, string];
      assert.equal(block, '0x47');
      const call = decodeFunctionData({ abi, data });
      const isFirst = to.toLowerCase() === token0.toLowerCase();
      let value: unknown;
      switch (call.functionName) {
        case 'factory': value = cfg.factory; break;
        case 'getPool':
          assert.deepEqual(call.args, [token0, token1, 500]); value = pool; break;
        case 'token0': value = token0; break;
        case 'token1': value = token1; break;
        case 'fee': value = 500; break;
        case 'tickSpacing': value = 10; break;
        case 'liquidity': value = 15n; break;
        case 'slot0': value = [sqrt, 0, 0, 0, 0, 0, true]; break;
        case 'symbol': value = 'SAME'; break;
        case 'name': value = isFirst ? 'First token' : 'Second token'; break;
        case 'decimals': value = isFirst ? 6 : 18; break;
        case 'balanceOf': assert.deepEqual(call.args, [pool]); value = 1000000000000000000n; break;
        case 'tickBitmap': value = 0n; break;
        case 'quoteExactInputSingle': {
          const [order] = call.args;
          assert.equal(to.toLowerCase(), cfg.quoter.toLowerCase());
          assert.equal(order.sqrtPriceLimitX96, 0n);
          assert.ok(order.amountIn <= maxInt256);
          observed.push(order);
          value = [order.amountIn * 9995n / 10000n, sqrt, 0, 30000n];
          break;
        }
        default: throw Error('Unexpected method ' + call.functionName);
      }
      result = encodeFunctionResult({ abi, functionName: call.functionName, result: value as never });
    }
    return { jsonrpc: '2.0', id, result };
  }
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const payload = JSON.parse(String(options.body));
    return Response.json(Array.isArray(payload) ? payload.map(respond) : respond(payload));
  });
  const head = await pinMarketBlock();
  const snapshot = await getPoolSnapshot(pool, head);
  assert.equal(snapshot.pool.spot, 1e-12);
  assert.deepEqual(snapshot.pool.feeds.map(f => f.feed), [null, null]);
  assert.equal(snapshot.pool.tvlUsd, null);
  const described = describePool(snapshot.pool);
  assert.equal(described.feeTier, 500);
  assert.equal(described.poolAddress, pool);
  assert.throws(() => resolvePoolToken(snapshot.pool, 'SAME'), /contract address/);
  const quoted = await swapQuote(snapshot, token0, '1.000001', 50);
  assert.deepEqual(quoted.route, [token0, pool, token1]);
  assert.equal(quoted.expectedAmountOut, '0.0000000000009995');
  assert.deepEqual(observed[0], { tokenIn: token0, tokenOut: token1, amountIn: 1000001n, fee: 500, sqrtPriceLimitX96: 0n });
  const full = await snapshot.analysis();
  assert.equal(full.distribution.bands.length, 25);
  assert.equal(full.depth.rows.length, 18);
  assert.ok(full.depth.rows.every(row => row.status === 'Quoted' && row.sizeUnit === 'SAME'));
  assert.equal(full.depth.rows.filter(row => row.inputAddress === token1).length, 9);
  assert.equal(full.depth.blockHash, pinnedHash);
  assert.equal(await getPoolSnapshot(pool, head), snapshot);
  const later = Date.now() + 1500;
  t.mock.method(Date, 'now', () => later);
  const refreshed = await getPoolSnapshot(pool, head, { refresh: true });
  assert.notEqual(refreshed, snapshot);
  assert.equal(refreshed.pool.blockHash, full.depth.blockHash);
  await assert.rejects(getPoolSnapshot(unregistered, head), /Factory.getPool/);
  assert.throws(() => getPoolSnapshot(zeroAddress), /nonzero/);
  canonicalHash = '0x' + '8'.repeat(64);
  await assert.rejects(assertMarketBlock(head), /validation/);
});
