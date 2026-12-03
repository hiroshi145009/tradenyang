import type { IncomingMessage, ServerResponse } from 'node:http';
import { getAddress } from 'viem';
import { z } from 'zod';
import { failure, getPoolSnapshot } from './market-data/liquidity.js';
import { indexedPoolMetrics, loadCatalog, searchCatalog } from './market-data/hsk-catalog.js';
import { MarketInputError, swapQuote } from './market-data/pool-analysis.js';

const catalogQuery = z.object({
  search: z.string().trim().max(120).optional(), tokenA: z.string().max(64).optional(), tokenB: z.string().max(64).optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1), limit: z.coerce.number().int().min(1).max(100).default(10),
  feeTier: z.coerce.number().int().min(0).max(999999).optional(), minLiquidityUsd: z.coerce.number().finite().nonnegative().optional(),
  sortBy: z.enum(['liquidity', 'pricedReserves', 'volume24h', 'fee', 'newest', 'estimatedYield']).default('liquidity'),
  activity: z.enum(['all', 'active', 'inactive']).default('all'),
  chainId: z.literal('177').optional(), dexId: z.literal('hskswap-v3').optional()
}).strict();
const quoteQuery = z.object({ tokenIn: z.string().min(1).max(64),
  amountIn: z.string().min(1).max(116).regex(/^(0|[1-9]\d*)(\.\d+)?$/),
  slippageToleranceBps: z.coerce.number().int().min(0).max(9999).optional() }).strict();

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
let active = 0;
export async function handlePoolApi(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return json(res, 405, { error: 'GET 요청을 사용하세요.' });
  }
  if (active >= 12) {
    res.setHeader('Retry-After', '2');
    return json(res, 429, { error: '동시에 처리할 수 있는 조회 수를 초과했습니다.' });
  }
  active++;
  try {
    const url = new URL(req.url!, 'http://localhost');
    const params = Object.fromEntries(url.searchParams);
    if (url.pathname === '/api/pools') {
      const options = catalogQuery.parse(params);
      const result = searchCatalog(await loadCatalog(), { ...options, query: options.search });
      return json(res, 200, result);
    }
    const match = /^\/api\/pools\/(0x[\da-fA-F]{40})\/(analysis|quote)$/.exec(url.pathname);
    if (!match) return json(res, 404, { error: '풀 조회 경로를 확인해 주세요.' });
    const address = getAddress(match[1]);
    if (match[2] === 'quote') {
      const args = quoteQuery.parse(params);
      const snapshot = await getPoolSnapshot(address);
      const route = await swapQuote(snapshot, args.tokenIn, args.amountIn, args.slippageToleranceBps);
      return json(res, 200, { status: route.availability === 'QUOTED' ? 'OK' : 'UNAVAILABLE', route });
    }
    const { refresh } = z.object({ refresh: z.literal('1').optional() }).strict().parse(params);
    const snapshot = await getPoolSnapshot(address, undefined, { refresh: refresh === '1' });
    const [analysis, indexedMetrics] = await Promise.all([snapshot.analysis(), indexedPoolMetrics(address)]);
    return json(res, 200, { ...analysis, indexedMetrics,
      pool: { ...analysis.pool, estimatedApyPct: null, estimatedSlippagePct: null,
        volume24hUsd: indexedMetrics?.volume24hUsd ?? null, volumeWindow: indexedMetrics?.volumeSource ?? null } });
  } catch (error) {
    if (error instanceof z.ZodError) return json(res, 400, { error: '검색 조건 또는 견적 입력이 올바르지 않습니다.', code: 'INVALID_INPUT' });
    if (error instanceof MarketInputError) {
      const status = error.code === 'UNSUPPORTED_POOL' ? 404 : error.code === 'UNAVAILABLE_TOKEN_DATA' ? 422 : 400;
      return json(res, status, { error: error.message, code: error.code });
    }
    const reason = failure(error);
    res.setHeader('Retry-After', '15');
    return json(res, reason === 'RPC rate limit' ? 429 : 503, { error: '풀 데이터를 조회할 수 없습니다.', reason, block: null });
  } finally { active--; }
}
