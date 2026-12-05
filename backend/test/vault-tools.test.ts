import assert from 'node:assert/strict';
import test from 'node:test';
import { observeVault, readVaultRounds, readVaultStatus, type VaultClient, type VaultRpc } from '../src/vault/qc-vault.js';
import { analysisConfig as market } from '../src/blockchain/hskSwap.js';

const vault = '0x3333333333333333333333333333333333333333';
const policy = { horizon: 7200, twapWindow: 600, resolveGrace: 21600, deadbandTicks: 5, tier1Rounds: 30, tier1MinEvents: 8, tier1ZX1000: 1645,
  tier1CapBps: 2000, tier2Rounds: 60, tier2MinEvents: 16, tier2ZX1000: 2326, cusumKX1000: 500, cusumHX1000: 4000, probationCapBps: 500 };

function fake(values: Record<string, unknown>, rounds: unknown[] = []): VaultClient {
  return { readContract: async ({ functionName, args }) => {
    if (functionName === 'getRound') return rounds[Number((args as bigint[])[0])];
    if (!(functionName in values)) throw new Error(`unexpected read ${functionName}`);
    return values[functionName];
  } };
}
const base = { getPolicy: policy, stage: 0, paused: false, owner: vault, agent: vault, scoredRounds: 0n, eventRounds: 0n, looksTaken: 0,
  sumDiff: 0n, sumDiffSquared: 0n, cusum: 0n, cusumLimit: 0n, tradeCapBase: 1_000_000n, nav: 40_000_000n, roundCount: 0n, hasOpenRound: false,
  currentBaseline: [1359, 7671, 970] };

test('an unqualified vault reports the probation allowance and what the first look needs', async () => {
  const s = await readVaultStatus(vault, fake(base));
  assert.equal(s.stage, 'Unqualified');
  assert.equal(s.tradeCapUsdt, 1);
  assert.equal(s.vaultValueUsdt, 40);
  assert.equal(s.canAddRiskNow, true);
  assert.equal(s.record.tStatistic, null);
  assert.deepEqual(s.nextLook, { look: 1, roundsRequired: 30, eventRoundsRequired: 8, tThreshold: 1.645, capIfPassedPct: 20 });
  assert.match(s.notes[0], /수습 한도/);
});

test('the t statistic matches the textbook value computed from the on-chain sums', async () => {
  // score differences 0.1, 0.3, -0.1, 0.2 → mean 0.125, sample sd 0.170783, t = 1.46385
  const d = [0.1, 0.3, -0.1, 0.2].map(v => BigInt(Math.round(v * 1e8)));
  const s = await readVaultStatus(vault, fake({ ...base, scoredRounds: 4n, sumDiff: d.reduce((a, b) => a + b, 0n), sumDiffSquared: d.reduce((a, b) => a + b * b, 0n) }));
  assert.ok(Math.abs(s.record.meanScoreDiff! - 0.125) < 1e-12);
  assert.ok(Math.abs(s.record.tStatistic! - 1.46385) < 1e-4);
});

test('a halted, paused vault with an open round lists every reason it cannot add risk', async () => {
  const s = await readVaultStatus(vault, fake({ ...base, stage: 3, paused: true, hasOpenRound: true, tradeCapBase: 0n, looksTaken: 2, cusum: 90_000_000n, cusumLimit: 80_000_000n }));
  assert.equal(s.stage, 'Halted');
  assert.equal(s.canAddRiskNow, false);
  assert.equal(s.blockers.length, 3);
  assert.equal(s.nextLook, null);
  assert.deepEqual(s.controlChart, { cusum: 0.9, limit: 0.8 });
});

test('rounds come back newest first, with scores only for settled rounds', async () => {
  const round = (status: number, outcome: number, scoreDiff: bigint) => ({ startTime: 1_800_000_000, startTick: -301560, endTick: -301500, status, outcome,
    traded: false, scoreDiff, forecast: [1727, 7725, 548], baseline: [1359, 7671, 970], rationaleHash: '0x' + '00'.repeat(32) });
  const r = await readVaultRounds(vault, 10, fake({ roundCount: 2n }, [round(2, 2, -46_840_000n), round(1, 0, 0n)]));
  assert.equal(r.rounds.length, 2);
  assert.deepEqual(r.rounds.map(x => [x.id, x.state, x.outcome, x.scoreDiff]), [[1, 'Open', null, null], [0, 'Scored', 'up', -0.4684]]);
  assert.equal(r.rounds[1].tickChange, 60);
  assert.deepEqual(r.rounds[0].forecastPct, { down: 17.27, flat: 77.25, up: 5.48 });
});

test('live authority observations use a canonical HashKey block and check cooldown and the daily loss', async () => {
  const time = BigInt(Math.floor(Date.now() / 1000));
  const block = { number: 100n, hash: ('0x' + 'ab'.repeat(32)) as `0x${string}`, timestamp: time };
  const fixture = fake({ ...base, pool: market.pool, router: market.router, base: market.quote.address, asset: market.base.address,
    poolFee: market.fee, limits: [100_000_000n, 60, 50, 100, 100, 100], lastTradeTime: time - 1n,
    dayIndex: time / 86400n, dayStartNav: 80_000_000n });
  const rpc: VaultRpc = { getChainId: async () => 177, getBlock: async () => block, readContract: args => {
    assert.equal(args.blockNumber, block.number);
    return fixture.readContract(args);
  } };
  const observed = await observeVault(vault, undefined, rpc);
  assert.ok('canAddRiskNow' in observed && !observed.canAddRiskNow);
  assert.ok('blockers' in observed && observed.blockers.some(m => m.includes('손실')));
  assert.ok('blockers' in observed && observed.blockers.some(m => m.includes('대기')));
  await assert.rejects(observeVault(vault, undefined, { ...rpc, getChainId: async () => 1 }));
  await assert.rejects(observeVault(vault, undefined, { ...rpc, readContract: async args =>
    args.functionName === 'asset' ? vault : rpc.readContract(args) }));
  await assert.rejects(observeVault(vault, undefined, { ...rpc, getBlock: async args =>
    args.blockNumber ? { ...block, hash: '0xba' } : block }));
});
