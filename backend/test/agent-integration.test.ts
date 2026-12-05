import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeTradeIntent } from '../src/mcp/trade-intent.js';
import { agentDecision, vaultObservation } from '../src/vault/agent-observations.js';
import { fixture } from './fixtures/market.js';

test('direct requests ask for slippage and exclude excessive size without a vault read', async () => {
  const { snapshot } = fixture();
  const read = async () => snapshot;
  const noVault = async () => { throw Error('direct order must never look up Vault authority'); };
  const input = { intent: 'direct_order', tokenIn: 'USDT', tokenOut: 'WHSK', amountIn: '100' } as const;
  const incomplete = await analyzeTradeIntent(input, read, false, noVault);
  assert.deepEqual(incomplete.missingFields, ['slippageToleranceBps']);
  assert.ok(incomplete.quote);
  const risk = await analyzeTradeIntent({ ...input, amountIn: '101' }, read, false, noVault);
  assert.equal(risk.code, 'TRADE_SIZE_LIMIT');
  const guest = await analyzeTradeIntent({ ...input, slippageToleranceBps: 50 }, read, false, noVault);
  assert.equal(guest.status, 'QUOTED');
  assert.equal(guest.nextTool, null);
});

test('unsupported signals are design only and vault budgets remain separate from order authority', async () => {
  const empty = () => vaultObservation(undefined, undefined, {});
  const read = async () => { throw Error('vault planning must not request a user swap'); };
  const unsupported = await analyzeTradeIntent({ intent: 'vault_strategy', strategy: 'rebound_dca' }, read, false, empty);
  assert.equal(unsupported.status, 'DESIGN_ONLY');
  assert.equal(unsupported.executionAuthorized, false);
  assert.ok((unsupported.questions as unknown[]).length);
  const fields = { intent: 'vault_strategy', strategy: 'gongjeong_gap', tokenIn: 'USDT', tokenOut: 'WHSK',
    operatingBudgetUsdt: '1000', wantsAutomation: true, riskConditions: '가격 충격 1% 이내' } as const;
  const missing = await analyzeTradeIntent(fields, read, false, empty);
  assert.deepEqual(missing.missingFields, ['maxTradeUsdt']);
  const draft = await analyzeTradeIntent({ ...fields, maxTradeUsdt: '4' }, read, false, empty);
  assert.equal(draft.status, 'POLICY_DRAFT');
  assert.equal(draft.fundsDeposited, false);
  assert.equal(draft.exceedsCurrentVaultCap, null);
  assert.equal((draft.vault as { status: string }).status, 'UNCONFIGURED');
  assert.equal((await empty()).status, 'UNCONFIGURED');
  assert.equal((await vaultObservation(undefined, undefined, { QC_VAULT_ADDRESS: 'invalid' })).status, 'UNAVAILABLE');
});

test('decision reader binds the journal to the configured market and exposes only defined evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tradenyang-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'decision.json');
  const env = { QC_VAULT_ADDRESS: '0x' + '11'.repeat(20), VAULT_DECISION_FILE: path };
  const now = Math.floor(Date.now() / 1000);
  const record = { schemaVersion: 1, chainId: 177, vaultAddress: env.QC_VAULT_ADDRESS, roundId: 3, recordedAt: now,
    marketTimestamp: now, marketBlock: '10', forecastBps: { down: 1500, flat: 6000, up: 2500 }, referenceSource: 'kucoin',
    gapTicks: 60, stage: 'Tier1', paused: false, tradeCapBaseRaw: '4000000', tradingEnabled: true, signal: 'buy',
    amountInRaw: '4000000', status: 'BLOCKED', reasonCode: 'PRICE_IMPACT_LIMIT', sent: false, transactionHash: null,
    preflight: { status: 'REJECTED', totalImpactPct: 1.23, code: 'PRICE_IMPACT_LIMIT' }, privateDebug: 'not-public' };
  await writeFile(path, JSON.stringify(record));
  const observed = await agentDecision(env);
  assert.equal(observed.status, 'OK');
  assert.ok(!JSON.stringify(observed).includes('not-public'));
  assert.equal((await agentDecision(env, (now + 7201) * 1000) as { stale?: boolean }).stale, true);
  assert.equal((await agentDecision({ ...env, QC_VAULT_ADDRESS: '0x' + '22'.repeat(20) })).status, 'UNAVAILABLE');
  await writeFile(path, JSON.stringify({ ...record, status: 'CONFIRMED', sent: true }));
  assert.equal((await agentDecision(env)).status, 'UNAVAILABLE');
});
