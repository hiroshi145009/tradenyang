export interface CatalogToken { address: string; symbol: string | null; name: string | null; decimals: number | null }
export interface CatalogPool {
  poolAddress: string; token0: CatalogToken; token1: CatalogToken; feeTier: number;
  activeLiquidity: string | null; tvlUsd: number | null; volume24hUsd: number | null;
  pricedReserveUsd?: number | null; pricedTokenCount?: number; volume24hToken0?: string | null;
  volume24hToken1?: string | null; blockNumber?: string;
}
export interface PoolPage {
  pools: CatalogPool[]; page: number; limit: number; total: number;
  blockNumber?: string; catalogTotal?: number; rankingAvailable?: boolean;
  coverage?: { complete: boolean; factoryIndex: string | null; subgraph: unknown };
}
export interface PoolFilters {
  search: string; feeTier: string; activity: string; sortBy: string;
}
export const defaultFilters: PoolFilters = { search: '', feeTier: '', activity: 'all', sortBy: 'liquidity' };
export function poolListUrl(filters: PoolFilters, page: number) {
  const params = new URLSearchParams({ page: String(page), limit: '10', activity: filters.activity, sortBy: filters.sortBy });
  const search = filters.search.trim();
  const pair = search.split('/').map(token => token.trim());
  if (pair.length === 2 && pair.every(Boolean)) {
    params.set('tokenA', pair[0]);
    params.set('tokenB', pair[1]);
  } else if (search) params.set('search', search);
  if (filters.feeTier) params.set('feeTier', filters.feeTier);
  return '/api/pools?' + params;
}
export function shortAddress(address: string) {
  return address.slice(0, 6) + '…' + address.slice(-4);
}
export function tokenName(token: CatalogToken) {
  return token.symbol && token.symbol.toLowerCase() !== token.address.toLowerCase() ? token.symbol : shortAddress(token.address);
}
export function amountText(value: number | string | null | undefined, digits = 6) {
  if (value == null || value === '') return '확인 불가';
  const number = Number(value);
  if (!Number.isFinite(number)) return '확인 불가';
  if (number !== 0 && Math.abs(number) < 10 ** -digits) return number.toExponential(3);
  return number.toLocaleString('ko-KR', { maximumFractionDigits: digits });
}
export async function readJson<T>(url: string, signal: AbortSignal): Promise<T> {
  let response: Response;
  try { response = await fetch(url, { signal, cache: 'no-store' }); }
  catch { throw Error('서버에 연결할 수 없습니다. 연결 상태를 확인해 주세요.'); }
  if (response.status === 429) throw Error('조회 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.');
  if (response.status === 404) throw Error('요청한 풀을 찾을 수 없습니다.');
  if (response.status === 422) throw Error('이 토큰의 단위 정보를 검증할 수 없어 풀 분석을 제공할 수 없습니다.');
  if (response.status === 400) throw Error('검색 조건, 토큰 주소 또는 입력 수량을 확인해 주세요.');
  if (!response.ok) throw Error('네트워크 데이터를 읽을 수 없습니다. 잠시 후 다시 시도해 주세요.');
  try { return await response.json() as T; }
  catch { throw Error('서버 응답을 읽을 수 없습니다. 백엔드 연결을 확인해 주세요.'); }
}
