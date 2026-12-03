import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTrade, TradeDraftStore } from '../src/execution/trade-drafts.js';
import { market } from '../src/market-data/pool-analysis.js';
import { fixture } from './fixtures/market.js';

const owner = '0x0000000000000000000000000000000000000001';
const otherOwner = '0x0000000000000000000000000000000000000002';
const input = { chainId: 177, tokenIn: 'USDT', tokenOut: 'WHSK', amountIn: '100', slippageToleranceBps: 50 };

test('capacity preserves live drafts and releases space after expiry', () => {
  let now = Date.now();
  const store = new TradeDraftStore(() => now);
  const expiry = now + 1000;
  for (let i = 0; i < 1024; i++) store.save(owner, String(i), expiry, {});
  assert.throws(() => store.save(owner, 'overflow', expiry, {}), /full/);
  now = expiry;
  assert.equal(store.save(owner, 'next', now + 1000, {}).status, 'PREPARED');
});

test('preparation checks pinned allowance and balance, deduplicates an identical active draft and isolates status', async () => {
  let now = Date.now();
  const { snapshot } = fixture(new Date(now - 90000));
  const read = async () => snapshot;
  const store = new TradeDraftStore(() => now);
  const context = { owner, store } as const;
  snapshot.allowance = async (address, token) => {
    assert.equal(address, owner);
    assert.equal(token, snapshot.pool.quote.address);
    return 50000000n;
  };
  const draft = await prepareTrade(input, context, read);
  assert.equal(draft.status, 'PREPARED');
  assert.equal(draft.approvalUrl, null);
  assert.equal(draft.approvalRequired, true);
  assert.equal(draft.liveExecution, false);
  assert.equal('transactionHash' in draft, false);
  assert.equal(draft.minimumOutput, '0.995000000000000002');
  assert.deepEqual(draft.allowance, { token: snapshot.pool.quote.address, spender: market.router,
    current: '50', required: '100', tokenApprovalRequired: true });
  assert.equal((await prepareTrade({ ...input, amountIn: '100.000' }, context, read)).tradeId, draft.tradeId);
  const id = String(draft.tradeId);
  assert.equal(store.get(otherOwner, id).status, 'NOT_FOUND');
  const expires = Date.parse(String(draft.quoteExpiry));
  assert.equal(expires, Date.parse(snapshot.pool.blockTime) + 120000);
  now = expires;
  assert.equal(store.get(owner, id).status, 'EXPIRED');
  assert.equal(store.get(otherOwner, id).status, 'NOT_FOUND');
  now += 15 * 60_000;
  assert.equal(store.get(owner, id).status, 'NOT_FOUND');
});

test('invalid wallet, chain, route and tolerance cannot prepare a draft, missing tolerance elicits a question', async () => {
  const context = { owner, store: new TradeDraftStore() } as const;
  const read = async () => { throw Error('Unexpected RPC read'); };
  for (const invalid of [{ chainId: 1 }, { walletAddress: otherOwner }, { selectedRoute: 'DODO' },
    { selectedRoute: [market.tokens[0].address, market.poolAddress, market.tokens[1].address] }])
    await assert.rejects(prepareTrade({ ...input, ...invalid }, context, read));
  assert.equal((await prepareTrade({ ...input, slippageToleranceBps: 101 }, context, read)).code, 'SLIPPAGE_LIMIT');
  const incomplete = await prepareTrade({ ...input, slippageToleranceBps: undefined }, context, read);
  assert.equal(incomplete.status, 'NEEDS_CLARIFICATION');
  assert.deepEqual(incomplete.missingFields, ['slippageToleranceBps']);
});

test('insufficient balance, stale block, oversized input, zero minimum and high impact produce no draft ID', async () => {
  const context = { owner, store: new TradeDraftStore() } as const;
  const { snapshot } = fixture();
  const read = async () => snapshot;
  const tooLarge = await prepareTrade({ ...input, amountIn: '101' }, context, read);
  assert.equal(tooLarge.code, 'TRADE_SIZE_LIMIT');
  const stale = fixture(new Date(Date.now() - 300_000));
  assert.equal((await prepareTrade(input, context, async () => stale.snapshot)).code, 'STALE_BLOCK');
  const getBalances = snapshot.walletBalances;
  snapshot.walletBalances = async () => [];
  const empty = await prepareTrade(input, context, read);
  assert.equal(empty.code, 'INSUFFICIENT_BALANCE');
  assert.equal(empty.tradeId, undefined);
  snapshot.walletBalances = getBalances;
  const getQuote = snapshot.quote;
  snapshot.quote = async (units, buy) => {
    const quote = await getQuote(units, buy);
    return quote.status === 'Quoted' ? { ...quote, totalImpact: 1.01 } : quote;
  };
  assert.equal((await prepareTrade(input, context, read)).code, 'PRICE_IMPACT_LIMIT');
  snapshot.quote = async (units, buy) => {
    const quote = await getQuote(units, buy);
    return quote.status === 'Quoted' ? { ...quote, received: '0.000000000000000001' } : quote;
  };
  assert.equal((await prepareTrade(input, context, read)).code, 'QUOTE_UNAVAILABLE');
});
