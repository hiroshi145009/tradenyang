import assert from 'node:assert/strict';
import test from 'node:test';
import { mockMarketData } from '../src/market-data/provider.js';
import { mockAgent } from '../src/agents/agent.js';
import { mockRisk } from '../src/risk/engine.js';
import { mockDex } from '../src/execution/adapter.js';

test('only a reviewed hold reaches the simulator', async () => {
  const proposal = await mockAgent.propose(await mockMarketData.snapshot());
  const review = mockRisk.review(proposal);
  assert.ok(review.approved);
  assert.deepEqual(await mockDex.simulate(review), { mode: 'mock', action: 'hold' });
  assert.equal(mockRisk.review({ ...proposal, action: 'rebalance' }).approved, false);
});
