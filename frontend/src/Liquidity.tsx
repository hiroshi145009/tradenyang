import { useEffect, useState } from 'react';
import type { Analysis } from '../../backend/src/market-data/liquidity';
import { PoolQuote } from './PoolQuote';
import { amountText as fmt, readJson, shortAddress, tokenName, type CatalogPool } from './pool-api';

const time = (timestamp: string | number) => new Date(timestamp).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
type PoolAnalysis = Analysis & { indexedMetrics?: CatalogPool | null };

function reasonText(reason: string | undefined) {
  if (/stale|invalid oracle/i.test(reason ?? '')) return '가격 피드가 오래되었거나 유효하지 않습니다.';
  if (/feed|oracle/i.test(reason ?? '')) return '유효한 가격 피드가 없습니다.';
  if (/rate limit/i.test(reason ?? '')) return 'RPC 조회 한도에 도달했습니다.';
  if (/limit|liquidity/i.test(reason ?? '')) return '현재 유동성으로 전체 수량의 체결을 확인할 수 없습니다.';
  if (/revert/i.test(reason ?? '')) return '컨트랙트가 견적 요청을 거부했습니다.';
  return '필요한 온체인 데이터를 확인할 수 없습니다.';
}

export function Snapshot({ pool, depth, distribution }: Analysis) {
  const [buy, setBuy] = useState(true);
  const { base, quote } = pool;
  const input = buy ? quote : base;
  const output = buy ? base : quote;
  const rows = depth.rows.filter(row => row.inputAddress
    ? row.inputAddress.toLowerCase() === input.address.toLowerCase() : row.input === input.symbol);
  const sizeUnit = rows[0]?.sizeUnit ?? (buy ? quote.symbol : 'USD');
  const quotes = rows.filter(row => row.status === 'Quoted');
  const maxImpact = Math.max(0.01, ...quotes.map(row => Math.abs(row.totalImpact)));
  const maxLiquidity = Math.max(1, ...distribution.bands.map(band => Number(band.liquidity)));
  const firstBand = distribution.bands[0];
  const lastBand = distribution.bands.at(-1);

  return <>
    <h3 className="pair-title">{base.symbol} / {quote.symbol}<span>거래 수수료 {pool.fee / 10000}%</span></h3>
    <p className="meta"><span>{pool.source.replace('Mainnet', '메인넷')}</span><span>블록 {pool.block} · {time(pool.blockTime)} KST</span><span>조회 {time(pool.queriedAt)} KST</span></p>
    {pool.initialized === false && <p className="feed-status">초기 가격이 설정되지 않은 풀입니다.</p>}
    {pool.initialized && pool.active === '0' && <p className="feed-status">현재 가격 구간의 활성 유동성이 0입니다. 견적과 가격 충격을 확인하세요.</p>}
    <div className="metrics">
      <article className="metric spot"><h3>{base.symbol} 현물가</h3><strong>{fmt(pool.spot, 8)}</strong><small>{quote.symbol} / {base.symbol}</small></article>
      <article className="metric"><h3>풀 보유 잔액</h3>{[base, quote].map(token =>
        <div className="balance" key={token.address}><b>{fmt(token.balance)}</b> <small>{token.symbol}</small></div>
      )}</article>
      <article className="metric"><h3>활성 유동성(L)</h3><b className="active-value">{pool.active}</b><small>현재 틱 {pool.tick} · 틱 간격 {pool.spacing}</small></article>
      <article className="metric"><h3>예치 자산(TVL) · USD</h3><strong className={pool.tvlUsd === null ? 'muted' : ''}>
        {pool.tvlUsd === null ? '확인 불가' : '$' + fmt(pool.tvlUsd, 2)}</strong><small>검증된 USD 가격 피드 기준</small></article>
    </div>
    {pool.feeds.filter(feed => !feed.available).map(feed => <p key={feed.tokenAddress || feed.feed} className="feed-status">
      {feed.tokenAddress && (feed.tokenAddress.toLowerCase() === base.address.toLowerCase() ? base.symbol : quote.symbol)} USD 가격 확인 불가 · {reasonText(feed.value)}
      {feed.updated && ' · 마지막 갱신 ' + time(Number(feed.updated) * 1000) + ' KST'} {feed.feed && <code>{feed.feed}</code>}
    </p>)}
    <div className="direction"><h3>거래 방향</h3><div className="tabs" role="group" aria-label="거래 방향">
      {[true, false].map(value => <button key={String(value)} aria-pressed={buy === value} onClick={() => setBuy(value)}>
        {value ? quote.symbol : base.symbol}{base.symbol === quote.symbol && ' ' + shortAddress(value ? quote.address : base.address)} → {value ? base.symbol : quote.symbol}</button>)}
    </div></div>
    <PoolQuote key={input.address} pool={pool.poolAddress} input={input} output={output} />
    <div className="plots">
      <article className="panel"><div className="panel-title"><h3>거래 규모별 가격 충격</h3><span className="unit">%</span></div>
        <p className="hint">수수료 포함 · 주문 규모 단위 {sizeUnit}</p>
        {quotes.length === 0 && <p>이 방향의 견적을 확인할 수 없습니다.</p>}
        {quotes.map(row => <div className="barrow" key={row.size}><span>{fmt(row.size)}</span>
          <div><i style={{ width: (Math.abs(row.totalImpact) / maxImpact * 100) + '%' }} /></div>
          <span>{fmt(row.totalImpact, 3)}%</span></div>)}
      </article>
      <article className="panel"><div className="panel-title"><h3>유동성 분포</h3><span className="legend">현재 구간</span></div>
        <p className="hint">{quote.symbol}/{base.symbol} · 가격 구간별 활성 유동성</p>
        {distribution.error ? <p role="status">확인 불가 · {reasonText(distribution.error)}</p> : firstBand && lastBand ? <>
          <div className="hist">{distribution.bands.map(band => {
            const current = pool.tick >= band.tick && pool.tick < band.tick + pool.spacing;
            const label = fmt(band.from) + ' – ' + fmt(band.to) + ' · L ' + band.liquidity + (current ? ' · 현재 구간' : '');
            return <div key={band.tick} tabIndex={0} role="img" aria-label={label}
              className={current ? 'current' : ''}
              style={{ height: (Number(band.liquidity) / maxLiquidity * 100) + '%' }}>
              <span aria-hidden="true">{label}</span>
            </div>;
          })}</div>
          <div className="axis"><span>{fmt(firstBand.from)}</span><span>{fmt(lastBand.to)}</span></div>
          <small>구간 최대 유동성 {distribution.bands.reduce((largest, band) =>
            BigInt(band.liquidity) > BigInt(largest) ? band.liquidity : largest, '0')}</small>
        </> : <p>확인 불가</p>}
      </article>
    </div>
    <section className="panel quote-table"><div className="panel-title"><h3>규모별 거래 견적</h3><span className="unit">Quoter</span></div>
      <p className="hint">평균가는 {quote.symbol}/{base.symbol} 기준입니다. 가격 충격은 같은 블록의 현물가 대비 예상 수령량 감소율입니다.</p>
      <div className="scroll" tabIndex={0} role="region" aria-label="거래 규모별 예상 수령량">
        <table><thead><tr>{['규모 (' + sizeUnit + ')', '입력 ' + input.symbol, '예상 수령 ' + output.symbol, '평균가', '수수료 포함 영향', '수수료 제외 추정', '통과한 틱 수'].map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.size}><th scope="row">{fmt(row.size)}</th><td>{'amount' in row ? fmt(row.amount) : '—'}</td>
            {row.status === 'Quoted' ? <><td>{fmt(row.received)}</td><td>{fmt(row.average, 8)}</td>
              <td>{fmt(row.totalImpact, 3)}%</td><td>{fmt(row.curveImpact, 3)}%</td><td>{row.crossed}</td></> :
              <td className="status" colSpan={5}>확인 불가 · {reasonText(row.reason)}</td>}</tr>)}</tbody>
        </table>
      </div>
    </section>
    <p className="pool-id">{base.symbol} <code>{base.address}</code> · {quote.symbol} <code>{quote.address}</code></p>
    <p className="pool-id">풀 주소 <code>{pool.poolAddress}</code></p>
  </>;
}

export async function fetchLiquiditySnapshot(refresh: boolean, signal: AbortSignal, address?: string): Promise<PoolAnalysis> {
  const suffix = refresh ? '?refresh=1' : '';
  let snapshot: PoolAnalysis;
  if (address) {
    snapshot = await readJson<PoolAnalysis>('/api/pools/' + encodeURIComponent(address) + '/analysis' + suffix, signal);
    if (snapshot.pool.poolAddress.toLowerCase() !== address.toLowerCase()) throw Error('선택한 풀과 응답의 주소가 다릅니다.');
  } else {
    const [pool, depth, distribution] = await Promise.all([
      readJson<Analysis['pool']>('/api/liquidity/pool' + suffix, signal),
      readJson<Analysis['depth']>('/api/liquidity/depth' + suffix, signal),
      readJson<Analysis['distribution']>('/api/liquidity/distribution' + suffix, signal)
    ]);
    snapshot = { pool, depth, distribution };
  }
  const { pool, depth, distribution } = snapshot;
  if (!pool.blockHash || pool.blockHash !== depth.blockHash || pool.blockHash !== distribution.blockHash)
    throw Error('가격·깊이·분포의 기준 블록이 다릅니다. 다시 조회해 주세요.');
  return snapshot;
}

export function Liquidity({ selected }: { selected?: CatalogPool }) {
  const [data, setData] = useState<PoolAnalysis>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [request, setRequest] = useState(0);
  const address = selected?.poolAddress;
  const pair = selected ? tokenName(selected.token0) + ' / ' + tokenName(selected.token1) : 'WHSK / USDT 기본 풀';
  const indexed = data?.indexedMetrics ?? selected;

  useEffect(() => {
    const controller = new AbortController();
    fetchLiquiditySnapshot(request > 0, controller.signal, address)
      .then(snapshot => { if (!controller.signal.aborted) setData(snapshot); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '분석 데이터를 가져올 수 없습니다.');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [request, address]);

  function refresh() {
    setLoading(true);
    setError('');
    setRequest(count => count + 1);
  }

  return <>
    <div className="title selected-pool"><p>{pair}{selected && ' · ' + selected.feeTier / 10000 + '%'}{address && <code>{address}</code>}</p>
      <button className="refresh" disabled={loading} onClick={refresh}><span aria-hidden="true">↻</span> {loading ? '조회 중…' : '새로고침'}</button></div>
    {error && <p role="alert">{error} {data && '마지막으로 조회한 데이터를 표시합니다.'}</p>}
    {loading && !data && <p className="load-state" role="status">선택한 풀의 토큰 잔액, 유동성 분포와 거래 견적을 조회하고 있습니다.</p>}
    {data && <Snapshot {...data} />}
    {data && <p className="pool-id">24시간 거래량(USD) {fmt(indexed?.volume24hUsd, 2)}{indexed?.blockNumber && ' · 집계 블록 ' + indexed.blockNumber}
      {' · 연 환산 수익률(APY) 확인 불가'}</p>}
  </>;
}
