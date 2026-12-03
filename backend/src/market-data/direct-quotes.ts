import { getAddress, parseUnits, type Address } from 'viem';
import { loadCatalog, matchesCatalogToken, type CatalogSnapshot } from './hsk-catalog.js';
import { assertMarketBlock, failure, getPoolSnapshot, pinMarketBlock, type MarketBlock, type MarketSnapshot } from './liquidity.js';
import { describePool, market, MarketInputError, swapQuote } from './pool-analysis.js';

export const poolAccess = { loadCatalog, readPool: getPoolSnapshot, pin: pinMarketBlock, assertBlock: assertMarketBlock };
export type PoolAccess = typeof poolAccess;
type Quote = Awaited<ReturnType<typeof swapQuote>>;
export type AvailableQuote = Extract<Quote, { availability: 'QUOTED' }>;
type TokenIdentity = { address: string; symbol: string; name?: string | null };

export class TokenChoiceRequired extends MarketInputError {
  constructor(readonly field: string, readonly addresses: string[]) {
    super('AMBIGUOUS_TOKEN', '같은 이름 또는 심볼을 쓰는 토큰이 여러 개입니다. 토큰 컨트랙트 주소를 선택해 주세요.');
  }
}

function resolveIdentity(entries: { token0: TokenIdentity; token1: TokenIdentity }[], value: string, field: string): Address {
  const matches = new Map<string, Address>();
  for (const pool of entries) {
    for (const token of [pool.token0, pool.token1]) {
      if (matchesCatalogToken(token, value))
        matches.set(token.address.toLowerCase(), getAddress(token.address));
    }
  }
  if (matches.size > 1) throw new TokenChoiceRequired(field, [...matches.values()]);
  const [address] = matches.values();
  if (!address) throw new MarketInputError('UNSUPPORTED_TOKEN', '확인한 HSKSwap 풀 목록에 해당 토큰이 없습니다.');
  return address;
}

export interface DirectRequest { tokenIn: string; tokenOut: string; amountIn: string; slippageToleranceBps?: number; feeTier?: number }
export async function compareDirect(request: DirectRequest, access: PoolAccess = poolAccess) {
  let catalog: CatalogSnapshot | undefined;
  try { catalog = await access.loadCatalog(); }
  catch {
    // This previously verified pair remains usable when the index is down.
    // A known-only comparison must never claim a complete ranking.
    const accepts = (v: string) => market.tokens.some(t => [t.symbol, t.address].some(k => k.toLowerCase() === v.toLowerCase()));
    if (!accepts(request.tokenIn) || !accepts(request.tokenOut)) throw new Error('Catalog unavailable');
  }
  const fallbackTokens = market.tokens.map(t => ({ ...t, name: t.symbol }));
  const identityRows = catalog?.pools ?? [{ token0: fallbackTokens[0], token1: fallbackTokens[1] }];
  const resolve = (value: string, field: string) => resolveIdentity(identityRows, value, field);
  const tokenIn = resolve(request.tokenIn, 'tokenIn');
  const tokenOut = resolve(request.tokenOut, 'tokenOut');
  if (tokenIn === tokenOut) throw new MarketInputError('INVALID_PAIR', '서로 다른 두 토큰의 주소가 필요합니다.');
  const candidates = catalog?.pools.filter(row =>
    [row.token0.address, row.token1.address].every(a => [tokenIn.toLowerCase(), tokenOut.toLowerCase()].includes(a.toLowerCase())))
    ?? [{ poolAddress: market.poolAddress, feeTier: market.feeTier }];
  const matches = candidates.filter(row => request.feeTier === undefined || row.feeTier === request.feeTier);
  const excludedRoutes: { poolAddress: string; feeTier: number; reason: string; retryable: boolean }[] = [];
  function exclude(poolAddress: string, feeTier: number, reason: string, stale = false) {
    const retryable = stale || reason === 'RPC rate limit' || reason === 'RPC or invalid response';
    excludedRoutes.push({ poolAddress, feeTier, reason, retryable });
  }
  const ranked: { route: AvailableQuote; units: bigint; snapshot: MarketSnapshot }[] = [];
  const block: MarketBlock | undefined = matches.length ? await access.pin() : undefined;
  for (const row of matches) {
    try {
      const snapshot = await access.readPool(getAddress(row.poolAddress), block);
      const pool = snapshot.pool;
      const output = [pool.base, pool.quote].find(t => t.address.toLowerCase() === tokenOut.toLowerCase());
      if (!output || ![pool.base, pool.quote].some(t => t.address.toLowerCase() === tokenIn.toLowerCase()) ||
          pool.fee !== row.feeTier || pool.blockHash !== block?.hash)
        throw new Error('Catalog and RPC disagree');
      const quote = await swapQuote(snapshot, tokenIn, request.amountIn, request.slippageToleranceBps);
      if (quote.availability === 'QUOTED')
        ranked.push({ route: quote, units: parseUnits(quote.expectedAmountOut, output.decimals), snapshot });
      else exclude(row.poolAddress, row.feeTier, quote.reason, quote.availability === 'STALE_BLOCK');
    } catch (err) {
      if (err instanceof MarketInputError && err.code === 'INVALID_AMOUNT') throw err;
      exclude(row.poolAddress, row.feeTier, failure(err));
    }
  }
  if (block && ranked.length) await access.assertBlock(block);
  ranked.sort((a, b) => a.units > b.units ? -1 : a.units < b.units ? 1 : a.route.feeTier - b.route.feeTier);
  const routes = ranked.map(r => r.route);
  const best = ranked[0];
  return {
    quotedPools: ranked.map(({ route, snapshot }) => ({ route, snapshot })),
    result: { status: best ? 'OK' : 'UNAVAILABLE', chainId: market.chainId, routes, excludedRoutes,
      comparedPoolCount: matches.length, comparisonAvailable: routes.length > 1, multiHop: false,
      blockNumber: block?.number.toString() ?? null, blockHash: block?.hash ?? null,
      catalogCoverage: catalog?.coverage ?? { complete: false, source: '검증된 WHSK/USDT 기본 풀' },
      dataQuality: best ? describePool(best.snapshot.pool).dataQuality : null,
      recommendationReason: best ? '같은 블록에서 입력 전량을 시뮬레이션한 직접 풀을 예상 수령량 순으로 정렬했습니다. 네트워크 가스비는 제외합니다.' :
        matches.length ? '입력 전량에 대한 유효 견적을 얻지 못했습니다.' : '조회한 범위에 이 토큰 쌍과 조건을 만족하는 직접 풀이 없습니다.' }
  };
}
