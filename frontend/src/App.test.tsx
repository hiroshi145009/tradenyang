import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { App } from './App';
import { ClientGuide } from './Connect';
import { fetchLiquiditySnapshot } from './Liquidity';
import { PoolList } from './PoolExplorer';
import { PoolQuote, quoteUrl } from './PoolQuote';
import { defaultFilters, poolListUrl, type PoolPage } from './pool-api';

afterEach(() => vi.unstubAllGlobals());

test('identifies current liquidity tools and planned execution on the landing page', () => {
  const page = renderToStaticMarkup(<App />);
  for (const text of ['Your Purr-fect AI Trading Agent.', '유동성 풀 탐색', '모의 실행', '최종 승인 화면', '지갑별 인증 정보로 만료 기한이 있는 거래 초안',
    '거래 견적 비교 질문 복사', '거래 초안 준비 질문 복사', 'HSKSwap 풀 목록을 불러오는 중', '선택한 풀의 토큰 잔액']) {
    expect(page).toContain(text);
  }
});

test.each(['Claude', 'ChatGPT'] as const)('%s requires a deployed endpoint', client => {
  const page = renderToStaticMarkup(<ClientGuide client={client} localUrl="http://127.0.0.1:3001/mcp" publicUrl="" />);
  expect(page).toContain('HTTPS 배포 주소 예시');
  expect(page).not.toContain('127.0.0.1');
  expect(page).not.toContain('MCP 주소 복사');
});

test('uses the configured port for a local CLI and the configured HTTPS URL for hosted clients', () => {
  const local = 'http://127.0.0.1:3012/mcp';
  const hosted = 'https://test.example/mcp';
  expect(renderToStaticMarkup(<ClientGuide client="Codex" localUrl={local} publicUrl="" />)).toContain('codex mcp add tradenyang --url ' + local);
  const page = renderToStaticMarkup(<ClientGuide client="ChatGPT" localUrl={local} publicUrl={hosted} />);
  expect(page).toContain(hosted);
  expect(page).toContain('MCP 주소 복사');
  expect(page).not.toContain('HTTPS 배포 주소 예시');
});

test('rejects mismatched block hashes before displaying a snapshot', async () => {
  vi.stubGlobal('fetch', vi.fn((path: string) => Promise.resolve(Response.json({
    blockHash: path.includes('/depth') ? 'second' : 'first'
  }))));
  await expect(fetchLiquiditySnapshot(true, new AbortController().signal)).rejects.toThrow('기준 블록이 다릅니다');
});

test('reports RPC throttling without substituting pool data', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 429 }))));
  await expect(fetchLiquiditySnapshot(false, new AbortController().signal)).rejects.toThrow('조회 한도');
});

test('sends pair, fee, pagination and activity to discovery without treating two addresses as symbols', () => {
  const query = new URL(poolListUrl({ ...defaultFilters, search: ' USDT / USDC ', feeTier: '100', activity: 'active' }, 2), 'http://localhost').searchParams;
  expect(Object.fromEntries(query)).toEqual({ tokenA: 'USDT', tokenB: 'USDC', activity: 'active', feeTier: '100', page: '2', limit: '10', sortBy: 'liquidity' });
  expect(poolListUrl({ ...defaultFilters, search: 'USD Coin' }, 1)).toContain('search=USD+Coin');
});

test('fetches one analysis for the selected address and rejects a response for another pool', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ pool: { poolAddress: 'pool-b' } }));
  vi.stubGlobal('fetch', fetch);
  await expect(fetchLiquiditySnapshot(false, new AbortController().signal, 'pool-a')).rejects.toThrow('주소가 다릅니다');
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toBe('/api/pools/pool-a/analysis');
});

test('renders distinct fee tiers and unknown USD metrics in Korean', () => {
  const token0 = { address: '0x111', symbol: 'TEST1', decimals: 6, name: 'fixture A' };
  const token1 = { address: '0x222', symbol: 'TEST2', decimals: 18, name: 'fixture B' };
  const pools = [100, 3000].map((feeTier, i) => ({ token0, token1, feeTier, poolAddress: 'fixture' + i,
    activeLiquidity: i ? '15' : '0', tvlUsd: null, volume24hUsd: null }));
  const data: PoolPage = { pools, total: 2, page: 1, limit: 10 };
  const html = renderToStaticMarkup(<PoolList data={data} onSelect={() => {}} />);
  for (const label of ['0.01% 풀 분석', '0.3% 풀 분석', '비활성', '확인 불가']) expect(html).toContain(label);
  expect(renderToStaticMarkup(<PoolQuote pool="fixture0" input={token1} output={token0} />)).toContain('교환할 수량 · TEST2');
  const url = quoteUrl('fixture0', token1.address, '0.000000000000000001', '50');
  expect(url).toBe('/api/pools/fixture0/quote?tokenIn=0x222&amountIn=0.000000000000000001&slippageToleranceBps=50');
});
