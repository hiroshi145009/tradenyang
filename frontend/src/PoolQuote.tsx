import { useEffect, useState, type FormEvent } from 'react';
import { amountText, readJson, shortAddress } from './pool-api';

type QuoteToken = { address: string; symbol: string; decimals: number };
interface QuoteResult {
  status: string;
  route: {
    availability: string; expectedAmountOut: string | null; minimumAmountOut: string | null;
    priceImpactPct: number | null; totalImpactIncludingFeePct?: number; blockNumber: string;
    feeTier: number; blockTime: string; dataSource: string;
  };
}
export function quoteUrl(pool: string, tokenIn: string, amount: string, tolerance: string) {
  return '/api/pools/' + encodeURIComponent(pool) + '/quote?' + new URLSearchParams({
    tokenIn, amountIn: amount, slippageToleranceBps: tolerance
  });
}
export function PoolQuote({ pool, input, output }: { pool: string; input: QuoteToken; output: QuoteToken }) {
  const [amount, setAmount] = useState('1');
  const [tolerance, setTolerance] = useState('50');
  const [request, setRequest] = useState<{ url: string }>();
  const [result, setResult] = useState<QuoteResult>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  function reset() {
    setRequest(undefined);
    setResult(undefined);
    setError('');
    setLoading(false);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    reset();
    if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(amount) || !/[1-9]/.test(amount) || (amount.split('.')[1]?.length ?? 0) > input.decimals) {
      setError('0보다 큰 수량을 입력해 주세요. 이 토큰은 소수점 아래 ' + input.decimals + '자리까지 지원합니다.');
      return;
    }
    if (!/^\d+$/.test(tolerance) || Number(tolerance) > 9999) {
      setError('슬리피지 허용치는 0~9999 bps 사이의 정수로 입력해 주세요.');
      return;
    }
    setLoading(true);
    setRequest({ url: quoteUrl(pool, input.address, amount, tolerance) });
  }
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    readJson<QuoteResult>(request.url, controller.signal)
      .then(quote => { if (!controller.signal.aborted) setResult(quote); })
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [request]);
  const route = result?.route;
  const sameSymbol = input.symbol === output.symbol;
  return <section className="panel amount-quote" aria-labelledby="quote-heading">
    <h3 id="quote-heading">거래 예상 견적</h3>
    <form className="quote-form" onSubmit={submit} noValidate>
      <label>교환할 수량 · {input.symbol}{sameSymbol ? ' ' + shortAddress(input.address) : ''}
        <input inputMode="decimal" maxLength={116} value={amount} onChange={e => { reset(); setAmount(e.target.value); }} /></label>
      <label>슬리피지 허용치(bps)<input inputMode="numeric" maxLength={4} value={tolerance} onChange={e => { reset(); setTolerance(e.target.value); }} /></label>
      <button className="refresh" disabled={loading}>{loading ? '조회 중…' : '견적 조회'}</button>
    </form>
    <p className="hint">50 bps = 0.50%. 지정한 수량을 QuoterV2로 모의 조회합니다.</p>
    {error && <p role="alert">{error}</p>}
    {result && (route?.availability === 'QUOTED' && result.status === 'OK' ? <div role="status">
      <dl className="quote-results">{[
        ['예상 수령량', route.expectedAmountOut + ' ' + output.symbol],
        ['최소 수령량', route.minimumAmountOut == null ? '확인 불가' : route.minimumAmountOut + ' ' + output.symbol],
        ['가격 충격(수수료 제외 추정)', route.priceImpactPct == null ? '확인 불가' : amountText(route.priceImpactPct, 4) + '%'],
        ['수수료 포함 영향', route.totalImpactIncludingFeePct == null ? '확인 불가' : amountText(route.totalImpactIncludingFeePct, 4) + '%'],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <p className="meta"><span>{route.dataSource.replace('Mainnet', '메인넷')}</span><span>견적 블록 {route.blockNumber}</span></p>
    </div> : <p role="status" className="status">{route?.availability === 'STALE_BLOCK' ? '블록 정보가 오래되어 유효한 견적을 확인할 수 없습니다.' :
      '이 풀에서 입력한 수량 전부를 교환할 수 있는 견적이 확인되지 않았습니다.'}</p>)}
  </section>;
}
