import { useEffect, useState, type FormEvent } from 'react';
import { humanAmount, reasonLabels } from './vault-format';

declare const __VAULT_MARKET__: { chainId: number; poolAddress: string; feeTier: number; WHSK: string; USDT: string };
type Direction = 'buy' | 'sell';
type Preflight = {
  status: string; approved?: boolean; code?: string; reason?: string; blockNumber?: string; expiresAt?: number;
  expectedOutRaw?: string; minimumOutRaw?: string; totalImpactPct?: number; feePct?: number;
};
export function preflightRequest(direction: Direction, amount: string, tolerance: string) {
  const input = direction === 'buy' ? 'USDT' : 'WHSK';
  const output = direction === 'buy' ? 'WHSK' : 'USDT';
  const [whole, fraction = ''] = amount.split('.');
  const decimals = input === 'USDT' ? 6 : 18;
  if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(amount) || amount.length > 96 || !/[1-9]/.test(amount) || fraction.length > decimals)
    throw Error('수량은 0보다 큰 숫자로 입력하세요. ' + input + '는 소수점 아래 ' + decimals + '자리까지 지원합니다.');
  if (!/^\d{1,3}$/.test(tolerance) || Number(tolerance) > 100) throw Error('슬리피지 허용치는 0~100 bps 사이의 정수로 입력하세요.');
  return { chainId: __VAULT_MARKET__.chainId, poolAddress: __VAULT_MARKET__.poolAddress, feeTier: __VAULT_MARKET__.feeTier,
    direction, tokenIn: __VAULT_MARKET__[input], tokenOut: __VAULT_MARKET__[output],
    amountInRaw: BigInt(whole + fraction.padEnd(decimals, '0')).toString(), slippageToleranceBps: Number(tolerance) };
}
export function PreflightFacts({ data, direction }: { data: Preflight; direction: Direction }) {
  const passed = data.status === 'PASSED' && data.approved === true;
  const token = direction === 'buy' ? 'WHSK' : 'USDT';
  const decimals = direction === 'buy' ? 18 : 6;
  return <div className="vault-preview-result" role="status">
    <strong>{passed ? '조회 시점의 시장 검사 통과' : data.status === 'REJECTED' ? '시장 검사 거부' : '시장 검사 결과 확인 불가'}</strong>
    {data.reason && <p>{(data.code && reasonLabels[data.code]) || data.reason}</p>}{data.code && <code>{data.code}</code>}
    <dl className="vault-stats">
      <div><dt>예상 수령량</dt><dd>{humanAmount(data.expectedOutRaw, decimals)} {token}</dd></div>
      <div><dt>Quoter 최소 수령량</dt><dd>{humanAmount(data.minimumOutRaw, decimals)} {token}</dd></div>
      <div><dt>수수료 포함 가격 충격</dt><dd>{data.totalImpactPct == null ? '확인 불가' : data.totalImpactPct.toFixed(4) + '%'}</dd></div>
      <div><dt>풀 수수료</dt><dd>{data.feePct == null ? '확인 불가' : data.feePct + '%'}</dd></div>
    </dl>
    {data.blockNumber && <p className="vault-detail">견적 블록 {data.blockNumber}{data.expiresAt ? ' · 만료 ' + new Date(data.expiresAt * 1000).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) + ' KST' : ''}</p>}
  </div>;
}
export function VaultPreflight() {
  const [direction, setDirection] = useState<Direction>('buy');
  const [amount, setAmount] = useState('1');
  const [tolerance, setTolerance] = useState('50');
  const [request, setRequest] = useState<ReturnType<typeof preflightRequest>>();
  const [data, setData] = useState<Preflight>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const clear = () => { setRequest(undefined); setData(undefined); setError(''); setLoading(false); };
  function submit(event: FormEvent) {
    event.preventDefault();
    clear();
    try { setRequest(preflightRequest(direction, amount, tolerance)); setLoading(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '입력값을 확인해 주세요.'); }
  }
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    async function read() {
      try {
        const res = await fetch('/api/agent/preflight', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request), signal: controller.signal, cache: 'no-store' });
        const value = await res.json();
        if (res.ok) { if (!controller.signal.aborted) setData(value); }
        else throw Error('시장 검사를 완료할 수 없습니다.' + (typeof value.code === 'string' ? ' (' + value.code + ')' : ''));
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error && cause.message.startsWith('시장 검사') ? cause.message : '시장 검사 서버에 연결할 수 없습니다.');
      } finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void read();
    return () => controller.abort();
  }, [request]);

  return <article className="vault-preflight">
    <div className="capability-heading"><h2>거래 전 시장 검사</h2><span>WHSK/USDT · 읽기 전용</span></div>
    <p>공정 에이전트가 사용하는 Quoter로 수수료 포함 가격 충격과 풀 대비 거래 규모를 확인하세요. 실제 금고 주문에는 자격 한도, TWAP 검사와 실행 권한이 추가로 필요합니다.</p>
    <form onSubmit={submit}>
      <label>거래 방향<select value={direction} onChange={e => { clear(); setDirection(e.target.value as Direction); }}>
        <option value="buy">USDT → WHSK</option><option value="sell">WHSK → USDT</option></select></label>
      <label>입력 수량 · {direction === 'buy' ? 'USDT' : 'WHSK'}<input inputMode="decimal" maxLength={96} value={amount} onChange={e => { clear(); setAmount(e.target.value); }} /></label>
      <label>슬리피지 허용치(bps)<input inputMode="numeric" maxLength={3} value={tolerance} onChange={e => { clear(); setTolerance(e.target.value); }} /></label>
      <button type="submit" disabled={loading}>{loading ? '검사 중…' : '시장 검사 조회'}</button>
    </form>
    {error && <p role="alert">{error}</p>}{data && <PreflightFacts data={data} direction={direction} />}
  </article>;
}
