import { formatUnits, getAddress, isAddress, isAddressEqual, maxInt256, maxUint256, parseUnits } from 'viem';
import { z } from 'zod';
import { analysisConfig } from '../blockchain/hskSwap.js';
import { getMarketSnapshot, type MarketSnapshot, type PoolDeployment } from '../market-data/liquidity.js';
import { swapQuote } from '../market-data/pool-analysis.js';
import { checkDraftSize, checkMarketQuote, draftPolicy } from './trade-draft.js';

const address = z.string().length(42).refine(value => isAddress(value), 'Invalid EVM address or checksum').transform(value => getAddress(value));
const rawUnits = z.string().regex(/^[1-9]\d{0,77}$/).pipe(z.string().refine(value => BigInt(value) <= maxUint256, 'uint256 overflow'));
export const preflightInput = z.object({
  chainId: z.number().int().positive(), poolAddress: address, feeTier: z.number().int().nonnegative(),
  direction: z.enum(['buy', 'sell']), tokenIn: address, tokenOut: address,
  amountInRaw: rawUnits, slippageToleranceBps: z.number().int().nonnegative(),
  twapMinimumOutRaw: rawUnits.optional()
}).strict();

/** A quote review binds amounts to the pinned market. Vault authority, balances and TWAP are checked by the Vault path. */
export type PreflightDeployment = Pick<PoolDeployment, 'base' | 'quote' | 'fee' | 'chain' | 'pool' | 'router' | 'quoter'> & {
  clock?: (snapshot: MarketSnapshot) => number;
};
export async function agentPreflight(raw: unknown, read = getMarketSnapshot, cfg: PreflightDeployment = analysisConfig) {
  const input = preflightInput.parse(raw);
  const { direction, amountInRaw, slippageToleranceBps } = input;
  const policy = draftPolicy;
  const context = { ...input, twapMinimumOutRaw: input.twapMinimumOutRaw ?? null, policy, liveExecution: false };
  function reject(code: string, reason: string, observed: Record<string, unknown> = {}) {
    return { ...context, ...observed, status: 'REJECTED', approved: false, code, reason } as const;
  }
  const [spend, receive] = direction === 'buy' ? [cfg.quote.address, cfg.base.address] : [cfg.base.address, cfg.quote.address];
  if (input.chainId !== cfg.chain.id || input.feeTier !== cfg.fee || !isAddressEqual(input.poolAddress, cfg.pool) ||
      !isAddressEqual(input.tokenIn, spend) || !isAddressEqual(input.tokenOut, receive))
    return reject('ROUTE_MISMATCH', '체인·풀·수수료·토큰 방향이 Gongjeong의 검증된 WHSK/USDT 경로와 다릅니다.');
  if (slippageToleranceBps > policy.maxSlippageToleranceBps)
    return reject('SLIPPAGE_LIMIT', '허용 슬리피지가 100 bps를 초과합니다.');
  const units = BigInt(amountInRaw);
  if (units > maxInt256) return reject('INVALID_AMOUNT', '거래 수량이 V3 exact-input 범위를 초과합니다.');
  const snapshot = await read(true);
  const clock = cfg.clock ? () => cfg.clock!(snapshot) : Date.now;
  const { pool } = snapshot;
  const [source, destination] = direction === 'buy' ? [pool.quote, pool.base] : [pool.base, pool.quote];
  if (pool.chainId !== cfg.chain.id || !isAddressEqual(pool.poolAddress, cfg.pool) || pool.fee !== cfg.fee ||
      !isAddressEqual(source.address, spend) || !isAddressEqual(destination.address, receive) ||
      !isAddressEqual(pool.token0, cfg.base.address) || !isAddressEqual(pool.token1, cfg.quote.address) ||
      pool.base.decimals !== 18 || pool.quote.decimals !== 6 ||
      !/^[1-9]\d*$/.test(pool.block) || !/^0x[\da-f]{64}$/i.test(pool.blockHash))
    return reject('UNVERIFIED_MARKET', 'RPC 스냅샷의 토큰·블록·풀 식별 정보를 확인할 수 없습니다.');
  const blockTimestamp = Math.floor(Date.parse(pool.blockTime) / 1000);
  const market = { blockNumber: pool.block, blockHash: pool.blockHash, blockTimestamp, routerAddress: cfg.router, quoterAddress: cfg.quoter,
    dataSource: pool.source, activeLiquidity: pool.active, feePct: pool.fee / 10000,
    poolInputBalanceRaw: parseUnits(source.balance, source.decimals).toString() };
  if (!pool.initialized || BigInt(pool.active) <= 0n)
    return reject('NO_ACTIVE_LIQUIDITY', '현재 가격 구간에 활성 유동성이 없습니다.', market);
  const size = checkDraftSize(pool, source, units, clock());
  if (!size.accepted) return reject(size.reason.code, size.reason.reason, market);
  const amount = formatUnits(units, source.decimals);
  const observed = await swapQuote(snapshot, source.address, amount, slippageToleranceBps, { now: clock, quoter: cfg.quoter });
  const review = checkMarketQuote(observed);
  if (!review.accepted) {
    return reject(review.reason.code, observed.availability === 'QUOTED' ? review.reason.reason : observed.reason, {
      ...market, totalImpactPct: observed.availability === 'QUOTED' ? observed.totalImpactIncludingFeePct : null,
      curveImpactPct: observed.priceImpactPct
    });
  }
  const quote = review.quote;
  const expected = parseUnits(quote.expectedAmountOut, destination.decimals);
  const quoterFloor = expected * BigInt(10000 - slippageToleranceBps) / 10000n;
  const twapFloor = input.twapMinimumOutRaw ? BigInt(input.twapMinimumOutRaw) : 0n;
  const floor = quoterFloor > twapFloor ? quoterFloor : twapFloor;
  const quotedAt = Math.floor(Date.parse(quote.quoteTimestamp) / 1000);
  const expiresAt = Math.min(blockTimestamp + policy.maxBlockAgeSeconds, quotedAt + policy.quoteValiditySeconds);
  const evidence = { ...market, quotedAt, expiresAt, expectedOutRaw: String(expected), quoterMinimumOutRaw: String(quoterFloor),
    minimumOutRaw: String(floor), totalImpactPct: quote.totalImpactIncludingFeePct, curveImpactPct: quote.priceImpactPct,
    twapChecked: input.twapMinimumOutRaw !== undefined };
  const now = Math.floor(clock() / 1000);
  if (blockTimestamp > now + 5 || quotedAt > now || !Number.isSafeInteger(expiresAt) || now >= expiresAt)
    return reject('QUOTE_EXPIRED', '견적 또는 기준 블록이 유효 시간 범위를 벗어났습니다.', evidence);
  if (!quote.minimumAmountOut || expected <= 0n || quoterFloor <= 0n ||
      parseUnits(quote.minimumAmountOut, destination.decimals) !== quoterFloor)
    return reject('INVALID_MINIMUM', 'Quoter 최소 수령량을 확인할 수 없습니다.', evidence);
  if (floor > expected)
    return reject('TWAP_MINIMUM_UNMET', 'Quoter 예상 수령량이 전달된 Vault TWAP 최소 수령량보다 적습니다.', evidence);
  return { ...context, ...evidence, status: 'PASSED', approved: true, scope: 'MARKET_PREFLIGHT_ONLY' } as const;
}
