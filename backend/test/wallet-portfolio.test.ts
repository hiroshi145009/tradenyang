import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisConfig } from '../src/blockchain/hskSwap.js';
import { valueHoldings } from '../src/market-data/wallet-portfolio.js';

const whsk = { symbol: 'WHSK', address: analysisConfig.base.address, decimals: 18, balance: '1', estimatedValueUsd: '0.100000000000000001' };
const usdt = { symbol: 'USDT', address: analysisConfig.quote.address, decimals: 6, balance: '1', estimatedValueUsd: '1' };

test('wallet value retains dust, and a missing oracle never becomes zero', () => {
  const full = valueHoldings([whsk, usdt], false);
  assert.equal(full.estimatedSupportedValueUsd, '1.100000000000000001');
  assert.deepEqual(full.holdings.map(row => row.allocationPct), [9.09, 90.9]);
  const partial = valueHoldings([{ ...whsk, estimatedValueUsd: null }, usdt], false);
  assert.equal(partial.estimatedSupportedValueUsd, null);
  assert.equal(partial.holdings[1].estimatedValueUsd, '1');
  assert.ok(partial.holdings.every(row => row.allocationPct === null));
});

test('stale blocks withhold current USD valuations and empty balances have no allocations', () => {
  const stale = valueHoldings([whsk, usdt], true);
  assert.equal(stale.estimatedSupportedValueUsd, null);
  assert.ok(stale.holdings.every(row => row.estimatedValueUsd === null && row.allocationPct === null));
  const empty = valueHoldings([{ ...whsk, balance: '0', estimatedValueUsd: '0' }], false);
  assert.equal(empty.estimatedSupportedValueUsd, '0');
  assert.equal(empty.holdings[0].allocationPct, null);
});
