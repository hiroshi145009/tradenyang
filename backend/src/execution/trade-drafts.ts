import { randomUUID } from 'node:crypto';
import { formatUnits, isAddress, type Address } from 'viem';
import { z } from 'zod';
import { getMarketSnapshot } from '../market-data/liquidity.js';
import { exactUnits, market, MarketInputError, resolveToken, swapQuote } from '../market-data/pool-analysis.js';
import { checkDraftQuote, checkDraftSize, draftPolicy, rejectDraft } from '../risk/trade-draft.js';

const capacity = 1024;
const expiredRetentionMs = 15 * 60_000;
type StoredDraft = { owner: string; key: string; expires: number; details: Record<string, unknown> };
export class TradeDraftStore {
  private readonly entries = new Map<string, StoredDraft>();
  constructor(private readonly clock = Date.now) {}

  save(owner: Address, key: string, expires: number, details: Record<string, unknown>) {
    const now = this.clock();
    if (now >= expires) throw new MarketInputError('QUOTE_EXPIRED', 'The quote expired during preparation.');
    for (const [id, draft] of this.entries) {
      if (draft.expires + expiredRetentionMs <= now) this.entries.delete(id);
      else if (draft.expires > now && draft.key === key && draft.owner === owner.toLowerCase()) return this.get(owner, id);
    }
    if (this.entries.size >= capacity) {
      const expired = [...this.entries].find(([, draft]) => draft.expires <= now);
      if (expired) this.entries.delete(expired[0]);
      else throw new MarketInputError('DRAFT_CAPACITY', 'Trade draft storage is full. Retry after existing drafts expire.');
    }
    const tradeId = randomUUID();
    this.entries.set(tradeId, { owner: owner.toLowerCase(), key, expires, details });
    return this.get(owner, tradeId);
  }

  get(owner: Address, tradeId: string): Record<string, unknown> {
    const draft = this.entries.get(tradeId);
    const now = this.clock();
    if (draft && now >= draft.expires + expiredRetentionMs) this.entries.delete(tradeId);
    if (!draft || draft.owner !== owner.toLowerCase() || now >= draft.expires + expiredRetentionMs)
      return { status: 'NOT_FOUND', message: 'No retained trade with that identifier.' };
    const quoteExpiry = new Date(draft.expires).toISOString();
    if (now >= draft.expires) return { status: 'EXPIRED', tradeId, quoteExpiry, liveExecution: false };
    return { ...draft.details, status: 'PREPARED', tradeId, quoteExpiry };
  }
}
export type TradeContext = { owner: Address; store: TradeDraftStore };
export const draftInput = z.object({
  chainId: z.number().int().positive().optional(), walletAddress: z.string().min(1).max(42).optional(),
  tokenIn: z.string().min(1).max(64).optional(), tokenOut: z.string().min(1).max(64).optional(),
  amountIn: z.string().min(1).max(116).regex(/^(0|[1-9]\d*)(\.\d+)?$/).optional(),
  slippageToleranceBps: z.number().int().min(0).max(9999).optional(),
  selectedRoute: z.union([z.string().min(1).max(64), z.array(z.string().min(1).max(42)).length(3)])
    .describe('Verified hskswap-v3 route ID, pool address, or [tokenIn, pool, tokenOut] contract addresses.').optional()
}).strict();

export async function prepareTrade(input: z.infer<typeof draftInput>, auth: TradeContext, read = getMarketSnapshot): Promise<Record<string, unknown>> {
  if (input.walletAddress && (!isAddress(input.walletAddress) || input.walletAddress.toLowerCase() !== auth.owner.toLowerCase()))
    throw new MarketInputError('WALLET_MISMATCH', 'The requested wallet must match the authenticated wallet.');
  const fields = ['chainId', 'tokenIn', 'tokenOut', 'amountIn', 'slippageToleranceBps'] as const;
  const missing = fields.filter(field => input[field] === undefined);
  if (missing.length) {
    const questions = { chainId: 'Which chain is the trade on?', tokenIn: 'Which token should be spent?',
      tokenOut: 'Which token should be received?', amountIn: 'What exact input amount should the draft use?',
      slippageToleranceBps: 'What maximum slippage in basis points do you authorize for the draft (0–100)?' };
    return { status: 'NEEDS_CLARIFICATION', missingFields: missing, nextQuestion: questions[missing[0]], suggestedOptions: [] };
  }
  if (input.chainId !== market.chainId) throw new MarketInputError('UNSUPPORTED_CHAIN', 'Only chain 177 is supported.');
  const source = resolveToken(input.tokenIn!);
  const destination = resolveToken(input.tokenOut!);
  if (source.address === destination.address) throw new MarketInputError('INVALID_PAIR', 'Choose two different token contracts.');
  const path = [source.address, market.poolAddress, destination.address].map(id => id.toLowerCase());
  if (input.selectedRoute) {
    const selected = input.selectedRoute;
    const matches = typeof selected === 'string' ? [market.dexId, market.poolAddress.toLowerCase()].includes(selected.toLowerCase()) :
      selected.length === path.length && selected.every((id, i) => id.toLowerCase() === path[i]);
    if (!matches) throw new MarketInputError('UNSUPPORTED_ROUTE', 'The selected route must match the verified HSKSwap pool and token direction.');
  }
  const bps = input.slippageToleranceBps!;
  if (!Number.isInteger(bps) || bps < 0 || bps > draftPolicy.maxSlippageToleranceBps)
    return rejectDraft('SLIPPAGE_LIMIT', 'Draft slippage tolerance must be an integer from 0 to 100 basis points.');
  const snapshot = await read();
  const { pool } = snapshot;
  const token = source.address === pool.base.address ? pool.base : pool.quote;
  const units = exactUnits(input.amountIn!, token.decimals);
  const size = checkDraftSize(pool, token, units);
  if (!size.accepted) return size.reason;
  const [balances, allowance, observed] = await Promise.all([
    snapshot.walletBalances(auth.owner), snapshot.allowance(auth.owner, token.address), swapQuote(snapshot, source.symbol, input.amountIn!, bps)
  ]);
  const held = balances.find(row => row.address === token.address);
  const review = checkDraftQuote(held?.balance, token.decimals, units, observed);
  if (!review.accepted) return review.reason;
  const quote = review.quote;
  const expiry = Math.min(Date.parse(quote.quoteTimestamp) + draftPolicy.quoteValiditySeconds * 1000,
    Date.parse(pool.blockTime) + draftPolicy.maxBlockAgeSeconds * 1000);
  const key = [market.chainId, pool.blockHash, token.address, units, bps].join('/');
  return auth.store.save(auth.owner, key, expiry, {
    chainId: market.chainId, walletAddress: auth.owner, selectedRoute: quote.route, selectedDexRouter: market.router,
    tokenIn: source.symbol, tokenOut: destination.symbol, amountIn: formatUnits(units, token.decimals),
    estimatedOutput: quote.expectedAmountOut, minimumOutput: quote.minimumAmountOut, estimatedGasUnits: quote.estimatedGasUnits,
    estimatedGasCost: null, gasEstimateScope: quote.gasEstimateScope, quote,
    riskCheck: { status: 'PASSED', policy: draftPolicy, maxInputAmount: formatUnits(size.maximum, token.decimals),
      observedInputBalance: review.walletBalance, totalImpactIncludingFeePct: quote.totalImpactIncludingFeePct },
    allowance: { token: token.address, spender: market.router, current: formatUnits(allowance, token.decimals),
      required: formatUnits(units, token.decimals), tokenApprovalRequired: allowance < units },
    approvalRequired: true, walletSignatureRequired: true, approvalUrl: null, liveExecution: false,
    nextStep: 'Review the estimated conditions. This service retains an expiring draft only; wallet signing and submission are unavailable.'
  });
}
