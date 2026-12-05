import { useEffect, useState, type FormEvent } from 'react';
import { Liquidity } from './Liquidity';
import { amountText, defaultFilters, poolListUrl, readJson, shortAddress, tokenName, type CatalogPool, type PoolPage } from './pool-api';
import './pools.css';

export function PoolExplorer() {
  const [filters, setFilters] = useState(defaultFilters);
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState<CatalogPool>();
  const [result, setResult] = useState<{ key: string; data?: PoolPage; error?: string }>();
  const url = poolListUrl(filters, page);
  const key = url + '#' + version;
  const current = result?.key === key ? result : undefined;

  useEffect(() => {
    const controller = new AbortController();
    readJson<PoolPage>(url, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult({ key, data }); })
      .catch((error: Error) => { if (!controller.signal.aborted) setResult({ key, error: error.message }); });
    return () => controller.abort();
  }, [key, url]);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setFilters({ search: String(form.get('search') ?? ''), sortBy: String(form.get('sortBy')),
      feeTier: String(form.get('feeTier') ?? '').trim(), activity: String(form.get('activity')) });
    setPage(1);
    setVersion(v => v + 1);
  }
  function select(pool?: CatalogPool) {
    setSelected(pool);
    document.getElementById('pool-analysis')?.focus();
  }
  const data = current?.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  return <div className="pool-workspace">
    <div className="section-heading"><p className="section-label">HSKSwap V3 · HashKey 메인넷</p>
      <h2 id="explorer-heading">유동성 풀 탐색</h2><p>토큰명·심볼·주소·토큰 쌍으로 풀을 찾으세요. 풀을 선택하면 같은 블록에서 조회한 가격 구간별 유동성, 교환 수량별 가격 충격과 예상 수령량을 확인할 수 있습니다.</p></div>
    <form className="catalog-form" onSubmit={search} role="search" aria-label="유동성 풀 검색">
      <label className="catalog-search">검색어<input type="search" name="search" maxLength={120} placeholder="예: USDT, WHSK/USDT, 0x…" /></label>
      <label>정렬<select name="sortBy" defaultValue="liquidity"><option value="liquidity">유동성(TVL) 순</option>
        <option value="volume24h">24시간 거래량 순</option><option value="fee">낮은 수수료 순</option><option value="newest">최근 생성 순</option></select></label>
      <label>유동성 상태<select name="activity" defaultValue="all"><option value="all">전체</option>
        <option value="active">활성</option><option value="inactive">비활성</option></select></label>
      <label>수수료 티어<input name="feeTier" type="number" min="0" max="999999" step="1" placeholder="전체 · 예: 3000" /></label>
      <button className="refresh" type="submit">검색</button>
    </form>
    {!current && <p className="load-state" role="status">HSKSwap 풀 목록을 불러오는 중입니다.</p>}
    {current?.error && <div role="alert">{current.error} <button className="pool-control" onClick={() => setVersion(v => v + 1)}>목록 다시 조회</button></div>}
    {data && <>
      <div className="catalog-summary"><p role="status">검색 결과 <b>{data.total}</b>개</p><small>수수료 티어 3000 = 0.30%</small></div>
      {data.coverage && <p className="catalog-note">{data.coverage.complete ? '전체 팩토리 기록 확인' : '현재 확인한 범위'} · {data.catalogTotal}개 풀 · 블록 {data.blockNumber}
        {data.coverage.factoryIndex && ' · Factory 이벤트'}{Boolean(data.coverage.subgraph) && ' · Subgraph'}</p>}
      {data.total > 0 && data.rankingAvailable === false && (filters.sortBy === 'liquidity' || filters.sortBy === 'volume24h') &&
        <p className="catalog-note">{filters.sortBy === 'liquidity' ? '달러 TVL이 확인된 풀을 먼저 표시합니다. 나머지는 가격이 있는 자산의 평가액 순입니다.' :
          '양수로 확인된 달러 거래량, 토큰 단위 거래만 확인된 풀, 거래량이 0인 풀, 자료가 없는 풀 순서입니다.'}</p>}
      {data.pools.length ? <PoolList data={data} selectedAddress={selected?.poolAddress} onSelect={select} /> :
        <p className="load-state">검색 조건에 맞는 풀이 없습니다. 검색어나 필터를 변경해 보세요.</p>}
      <div className="pagination" role="group" aria-label="풀 목록 페이지 이동">
        <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>이전</button>
        <span>{data.page} / {pages} 페이지</span>
        <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>다음</button>
      </div>
    </>}
    <section id="pool-analysis" className="analysis-section" tabIndex={-1} aria-labelledby="analysis-heading">
      <div className="title"><h2 id="analysis-heading">유동성 풀 분석</h2>{selected &&
        <button className="pool-control" onClick={() => select()}>기본 풀 보기</button>}</div>
      {selected && <p className="catalog-note">팩토리에서 확인한 풀입니다. 거래 전 토큰 주소와 컨트랙트 위험을 별도로 확인하세요.</p>}
      <Liquidity key={selected?.poolAddress ?? 'default'} selected={selected} />
    </section>
  </div>;
}

export function PoolList({ data, selectedAddress, onSelect }: { data: PoolPage; selectedAddress?: string; onSelect: (pool: CatalogPool) => void }) {
  return <div className="scroll catalog-table" tabIndex={0} role="region" aria-label="검색된 유동성 풀">
    <table><thead><tr>{['토큰 쌍 / 풀 주소', '수수료', '현재 상태', '예치 자산(TVL)', '24시간 거래량', ''].map((col, i) =>
      <th key={i} scope="col">{col || <span className="sr-only">풀 선택</span>}</th>)}</tr></thead>
      <tbody>{data.pools.map(pool => {
        const pair = tokenName(pool.token0) + ' / ' + tokenName(pool.token1);
        const active = pool.activeLiquidity == null ? '상태 미확인' : BigInt(pool.activeLiquidity) > 0n ? '활성' : '비활성';
        const selected = selectedAddress?.toLowerCase() === pool.poolAddress.toLowerCase();
        return <tr key={pool.poolAddress} className={selected ? 'selected' : undefined}>
          <th scope="row"><button type="button" className="pair-link" onClick={() => onSelect(pool)}>{pair}</button>
            <code title={pool.poolAddress}>{shortAddress(pool.poolAddress)}</code></th>
          <td>{amountText(pool.feeTier / 10000)}%</td><td><span className={active === '활성' ? 'pool-state is-active' : 'pool-state'}>{active}</span></td>
          <td>{pool.tvlUsd == null ? '확인 불가' : '$' + amountText(pool.tvlUsd, 2)}{pool.tvlUsd == null && pool.pricedReserveUsd != null &&
            <small>확인된 자산만 ${amountText(pool.pricedReserveUsd, 2)}</small>}</td>
          <td>{pool.volume24hUsd == null ? '확인 불가' : '$' + amountText(pool.volume24hUsd, 2)}
            {pool.volume24hUsd == null && pool.volume24hToken0 != null && <small>{amountText(pool.volume24hToken0)} {tokenName(pool.token0)}</small>}
            {pool.volume24hUsd == null && pool.volume24hToken1 != null && <small>{amountText(pool.volume24hToken1)} {tokenName(pool.token1)}</small>}</td>
          <td><button type="button" aria-label={pair + ' ' + pool.feeTier / 10000 + '% 풀 분석'} className="pool-control" onClick={() => onSelect(pool)}>{selected ? '선택됨' : '분석'}</button></td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}
