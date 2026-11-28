import { useEffect, useState } from 'react';
import type { Analysis } from '../../backend/src/market-data/liquidity';

const fmt = (value: number | string, digits = 6) => Number(value).toLocaleString('ko-KR', { maximumFractionDigits: digits });
const time = (iso: string) => new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

export function Snapshot({ pool, depth, distribution }: Analysis) {
  const [direction, setDirection] = useState(true);
  const { base, quote } = pool;
  const rows = depth.rows.filter(r => r.input === (direction ? quote.symbol : base.symbol));
  const quotes = rows.filter(r => r.status === 'Quoted');
  const maxImpact = Math.max(0.01, ...quotes.map(r => Math.abs(r.totalImpact)));
  const maxL = Math.max(1, ...distribution.bands.map(b => Number(b.liquidity)));
  return <>
    <p className="meta">{pool.source} · 블록 {pool.block} · 조회 {time(pool.queriedAt)} KST</p>
    <section className="metrics">
      <article><h2>{base.symbol} 현물가</h2><strong>{fmt(pool.spot, 8)}</strong> {quote.symbol}</article>
      <article><h2>풀 보유 잔액</h2>{[base,quote].map(t => <div key={t.symbol}>{fmt(t.balance)} {t.symbol}</div>)}</article>
      <article><h2>활성 유동성 L</h2><b>{pool.active}</b><small>Tick {pool.tick} · 간격 {pool.spacing}</small></article>
      <article><h2>풀 TVL · USD</h2><strong>{pool.tvlUsd === null ? 'Unavailable' : '$' + fmt(pool.tvlUsd, 2)}</strong><small>APRO USD 피드 기준</small></article>
    </section>
    <section><h2>거래 규모별 견적</h2><div className="tabs">{[true,false].map(buy => <button key={String(buy)} aria-pressed={direction === buy} onClick={() => setDirection(buy)}>
      {buy ? quote.symbol : base.symbol} → {buy ? base.symbol : quote.symbol}</button>)}</div>
    <p>평균가는 {quote.symbol}/{base.symbol} 단위입니다. 충격은 같은 블록의 현물가 대비 수령량 감소율입니다.</p>
    <div className="scroll"><table><thead><tr>{['규모 ('+(direction ? quote.symbol : 'USD')+')','입력','예상 수령','평균가','수수료 포함','수수료 제외 추정','통과한 초기화 틱'].map(h=><th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(r=><tr key={r.size}><th>{fmt(r.size)}</th><td>{'amount' in r && r.amount ? fmt(r.amount) : '—'}</td>
    {r.status === 'Quoted' ? <><td>{fmt(r.received)}</td><td>{fmt(r.average,8)}</td><td>{fmt(r.totalImpact,3)}%</td><td>{fmt(r.curveImpact,3)}%</td><td>{r.crossed}</td></> :
      <td colSpan={5}>{r.status} · {r.reason}</td>}</tr>)}</tbody></table></div></section>
    <section className="plots"><article><h2>규모별 가격 충격</h2><p>수수료 포함 · 입력 규모 대비 %</p>
      {quotes.length === 0 && <p>표시할 견적이 없습니다.</p>}
      {quotes.map(r => <div className="barrow" key={r.size}><span>{fmt(r.size)}</span><div><i style={{width: (Math.abs(r.totalImpact)/maxImpact*100)+'%'}} /></div><span>{fmt(r.totalImpact,3)}%</span></div>)}</article>
    <article><h2>가격 구간별 활성 유동성</h2><p>현재 구간은 노란색 · 가로축 {quote.symbol}/{base.symbol}</p>
      {distribution.error ? <p>{distribution.error}</p> : <><div className="hist">{distribution.bands.map(b => <div tabIndex={0} key={b.tick}
        className={pool.tick >= b.tick && pool.tick < b.tick + pool.spacing ? 'current' : ''}
        style={{height: Number(b.liquidity)/maxL*100+'%'}} title={fmt(b.from)+' – '+fmt(b.to)+' · L '+b.liquidity}>
        <span>{fmt(b.from)} – {fmt(b.to)} · L {b.liquidity}</span></div>)}</div>
        <div className="axis"><span>{fmt(distribution.bands[0]?.from)}</span><span>{fmt(distribution.bands.at(-1)?.to ?? 0)}</span></div>
        <small>구간 최댓값 L {fmt(maxL,0)} · 막대에 포인터를 올리면 구간값을 확인할 수 있습니다.</small></>}</article></section>
    <footer>풀 {pool.poolAddress} · 수수료 {pool.fee / 10000}%</footer>
  </>;
}

export function Liquidity() {
  const [data,setData] = useState<Analysis>();
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(true);
  const [request,setRequest] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const sections = ['pool','depth','distribution'] as const;
      const [pool,depth,distribution] = await Promise.all(sections.map(async key => {
        const response = await fetch('/api/liquidity/'+key+(request ? '?refresh=1' : ''), {signal: controller.signal, cache:'no-store'});
        if (!response.ok) throw Error('API '+response.status);
        return response.json();
      }));
      if (!pool.blockHash || pool.blockHash !== depth.blockHash || pool.blockHash !== distribution.blockHash) throw Error('블록 불일치');
      if (!controller.signal.aborted) setData({pool,depth,distribution});
    }
    load().catch(() => { if (!controller.signal.aborted) setError('조회 실패 · 백엔드와 RPC 연결을 확인해 주세요.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [request]);
  return <><div className="title"><h1>HSKSwap 유동성 분석</h1><button disabled={loading} onClick={() => {setLoading(true);setError('');setRequest(n=>n+1);}}>
    {loading ? '조회 중…' : 'Refresh'}</button></div>
    {error && <p role="alert">{error} {data && '마지막 성공 스냅샷을 표시합니다.'}</p>}
    {data && <Snapshot {...data}/>}</>;
}
