import { useEffect, useState } from 'react';
import type { Analysis } from '../../backend/src/market-data/liquidity';

const fmt = (value: number | string, digits = 6) =>
  Number(value).toLocaleString('ko-KR', { maximumFractionDigits: digits });
const time = (iso: string) => new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

export function Snapshot({ pool, depth, distribution }: Analysis) {
  const [buy, setBuy] = useState(true);
  const { base, quote } = pool;
  const input = buy ? quote : base;
  const output = buy ? base : quote;
  const sizeUnit = buy ? quote.symbol : 'USD';
  const rows = depth.rows.filter(row => row.input === input.symbol);
  const quotes = rows.filter(row => row.status === 'Quoted');
  const maxImpact = Math.max(0.01, ...quotes.map(row => Math.abs(row.totalImpact)));
  const maxLiquidity = Math.max(1, ...distribution.bands.map(band => Number(band.liquidity)));
  const firstBand = distribution.bands[0];
  const lastBand = distribution.bands.at(-1);

  return <>
    <p className="meta"><span>{pool.source}</span><span>블록 {pool.block}</span><span>조회 {time(pool.queriedAt)} KST</span></p>
    <div className="metrics">
      <article className="metric spot"><h3>{base.symbol} 현물가</h3><strong>{fmt(pool.spot, 8)}</strong><small>{quote.symbol} / {base.symbol}</small></article>
      <article className="metric"><h3>풀 보유 잔액</h3>{[base, quote].map(token =>
        <div className="balance" key={token.symbol}><b>{fmt(token.balance)}</b> <small>{token.symbol}</small></div>
      )}</article>
      <article className="metric"><h3>활성 유동성 L</h3><b className="active-value">{pool.active}</b><small>Tick {pool.tick} · 간격 {pool.spacing}</small></article>
      <article className="metric"><h3>풀 TVL · USD</h3><strong className={pool.tvlUsd === null ? 'muted' : ''}>
        {pool.tvlUsd === null ? 'Unavailable' : '$' + fmt(pool.tvlUsd, 2)}</strong><small>APRO USD 피드 기준</small></article>
    </div>
    <div className="direction"><h3>견적 방향</h3><div className="tabs" role="group" aria-label="견적 방향">
      {[true, false].map(value => <button key={String(value)} aria-pressed={buy === value} onClick={() => setBuy(value)}>
        {value ? quote.symbol : base.symbol} → {value ? base.symbol : quote.symbol}</button>)}
    </div></div>
    <div className="plots">
      <article className="panel"><div className="panel-title"><h3>규모별 가격 충격</h3><span className="unit">%</span></div>
        <p className="hint">수수료 포함 · 주문 규모 {sizeUnit}</p>
        {quotes.length === 0 && <p>표시할 견적이 없습니다.</p>}
        {quotes.map(row => <div className="barrow" key={row.size}><span>{fmt(row.size)}</span>
          <div><i style={{ width: (Math.abs(row.totalImpact) / maxImpact * 100) + '%' }} /></div>
          <span>{fmt(row.totalImpact, 3)}%</span></div>)}
      </article>
      <article className="panel"><div className="panel-title"><h3>가격 구간별 활성 유동성</h3><span className="legend">현재 구간</span></div>
        <p className="hint">가격 {quote.symbol}/{base.symbol} · 활성 L</p>
        {distribution.error ? <p role="status">{distribution.error}</p> : firstBand && lastBand ? <>
          <div className="hist">{distribution.bands.map(band => {
            const label = fmt(band.from) + ' – ' + fmt(band.to) + ' · L ' + band.liquidity;
            return <div key={band.tick} tabIndex={0} role="img" aria-label={label}
              className={pool.tick >= band.tick && pool.tick < band.tick + pool.spacing ? 'current' : ''}
              style={{ height: (Number(band.liquidity) / maxLiquidity * 100) + '%' }}>
              <span aria-hidden="true">{label}</span>
            </div>;
          })}</div>
          <div className="axis"><span>{fmt(firstBand.from)}</span><span>{fmt(lastBand.to)}</span></div>
          <small>구간 최대 L {distribution.bands.reduce((largest, band) =>
            BigInt(band.liquidity) > BigInt(largest) ? band.liquidity : largest, '0')}</small>
        </> : <p>표시할 구간이 없습니다.</p>}
      </article>
    </div>
    <section className="panel quote-table"><div className="panel-title"><h3>거래 규모별 견적</h3><span className="unit">Quoter</span></div>
      <p className="hint">평균가는 {quote.symbol}/{base.symbol} 단위입니다. 가격 충격은 같은 블록의 현물가 대비 수령량 감소율입니다.</p>
      <div className="scroll" tabIndex={0} role="region" aria-label="거래 규모별 견적표">
        <table><thead><tr>{['규모 (' + sizeUnit + ')', '입력 ' + input.symbol, '예상 수령 ' + output.symbol, '평균가', '수수료 포함', '수수료 제외 추정', '통과한 초기화 틱'].map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.size}><th scope="row">{fmt(row.size)}</th><td>{'amount' in row ? fmt(row.amount) : '—'}</td>
            {row.status === 'Quoted' ? <><td>{fmt(row.received)}</td><td>{fmt(row.average, 8)}</td>
              <td>{fmt(row.totalImpact, 3)}%</td><td>{fmt(row.curveImpact, 3)}%</td><td>{row.crossed}</td></> :
              <td className="status" colSpan={5}>{row.status} · {row.reason}</td>}</tr>)}</tbody>
        </table>
      </div>
    </section>
    <p className="pool-id">풀 <code>{pool.poolAddress}</code> · 수수료 {pool.fee / 10000}%</p>
  </>;
}

export function Liquidity() {
  const [data, setData] = useState<Analysis>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [request, setRequest] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const sections = ['pool', 'depth', 'distribution'] as const;
      const [pool, depth, distribution] = await Promise.all(sections.map(async key => {
        const response = await fetch('/api/liquidity/' + key + (request ? '?refresh=1' : ''), { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw Error('API ' + response.status);
        return response.json();
      }));
      if (!pool.blockHash || pool.blockHash !== depth.blockHash || pool.blockHash !== distribution.blockHash) throw Error('블록 불일치');
      if (!controller.signal.aborted) setData({ pool, depth, distribution });
    }
    load().catch(() => { if (!controller.signal.aborted) setError('조회 실패 · 백엔드와 RPC 연결을 확인해 주세요.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [request]);

  function refresh() {
    setLoading(true);
    setError('');
    setRequest(count => count + 1);
  }

  return <>
    <div className="title"><div><p className="section-label">Liquidity Explorer</p><h2 id="explorer-heading">HSKSwap 유동성 분석</h2></div>
      <button className="refresh" disabled={loading} onClick={refresh}><span aria-hidden="true">↻</span> {loading ? '조회 중…' : 'Refresh'}</button></div>
    {error && <p role="alert">{error} {data && '마지막 성공 스냅샷을 표시합니다.'}</p>}
    {loading && !data && <p className="load-state" role="status">풀 잔액과 Quoter 견적을 조회하고 있습니다.</p>}
    {data && <Snapshot {...data} />}
  </>;
}
