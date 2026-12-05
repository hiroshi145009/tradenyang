import { useEffect, useState } from 'react';
import type { readVaultStatus } from '../../backend/src/vault/qc-vault';
import { humanAmount, reasonLabels, stageLabel } from './vault-format';

type VaultStatus = (Awaited<ReturnType<typeof readVaultStatus>> & { blockNumber?: string; permissionScope?: string }) | { status: 'UNAVAILABLE' | 'UNCONFIGURED' };
type Decision = {
  recordedAt: number; marketTimestamp: number | null; marketBlock: string | null; roundId: string | number;
  forecastBps: { down: number; flat: number; up: number } | null; referenceSource: string | null; referenceTimestamp?: number | null; gapTicks: number | null;
  stage: string | null; paused: boolean | null; tradeCapBaseRaw: string | null; tradingEnabled: boolean;
  signal: string | null; status: string; reasonCode: string; sent: boolean | null; transactionHash: string | null;
  preflight: null | { status: string; code?: string; totalImpactPct?: number; slippageToleranceBps?: number };
};
type DecisionResult = { status: 'OK'; decision: Decision; stale: boolean } | { status: 'UNAVAILABLE' | 'UNCONFIGURED' };
const number = (n: number | null | undefined, digits = 4) => n == null ? '확인 불가' : n.toLocaleString('ko-KR', { maximumFractionDigits: digits });
const localTime = (seconds: number) => new Date(seconds * 1000).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) + ' KST';
const signalNames: Record<string, string> = { buy: '매수', sell: '매도', hold: '관망' };
const decisionNames: Record<string, string> = { HELD: '거래 보류', BLOCKED: '거래 제한', CONFIRMED: '온체인 확인', FAILED: '실패', SUBMISSION_UNKNOWN: '전송 결과 미확인' };
function useAgentRead<T>(route: string, refresh: number) {
  const [state, setState] = useState<{ revision: number; data?: T }>();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' });
        const data = response.ok ? await response.json() as T : undefined;
        if (!controller.signal.aborted) setState({ revision: refresh, data });
      } catch { if (!controller.signal.aborted) setState({ revision: refresh }); }
    }
    void load();
    return () => controller.abort();
  }, [route, refresh]);
  return state?.revision === refresh ? state : undefined;
}

export function VaultFacts({ data }: { data?: VaultStatus }) {
  if (data?.status === 'UNCONFIGURED') return <p role="status">미배포 · 연결된 금고 주소가 없습니다. 현재 자격 단계와 거래 한도는 조회할 수 없습니다.</p>;
  if (data?.status !== 'OK') return <p role="status">실시간 금고 상태를 확인할 수 없습니다. RPC 연결과 설정을 확인해 주세요.</p>;
  return <>
    <dl className="vault-stats">
      <div><dt>현재 자격 단계</dt><dd>{stageLabel(data.stage)}</dd></div>
      <div><dt>거래당 한도</dt><dd>{number(data.tradeCapUsdt, 6)} USDT</dd></div>
      <div><dt>채점된 라운드</dt><dd>{data.record.scoredRounds} / {data.roundCount}</dd></div>
      <div><dt>기준선 대비 평균 점수 차이</dt><dd>{number(data.record.meanScoreDiff)}</dd></div>
      <div><dt>금고 상태</dt><dd>{data.paused ? '일시정지' : '운영 중'} · {data.hasOpenRound ? '라운드 진행 중' : '열린 라운드 없음'}</dd></div>
      <div><dt>금고의 위험 증가 거래 권한</dt><dd>{data.canAddRiskNow ? '허용' : '제한'}</dd></div>
    </dl>
    {data.blockers.length > 0 && <ul>{data.blockers.map(text => <li key={text}>{text}</li>)}</ul>}
    {data.permissionScope && <p className="vault-detail">{data.permissionScope}</p>}
    <p className="vault-detail">{data.vault}{data.blockNumber && ' · 블록 ' + data.blockNumber} · 조회 {new Date(data.queriedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} KST</p>
  </>;
}

export function DecisionFacts({ data }: { data?: DecisionResult }) {
  if (data?.status !== 'OK') return <p>조회 가능한 에이전트 판단 기록이 없습니다.</p>;
  const d = data.decision;
  const src = d.referenceSource === 'kucoin' ? 'KuCoin' : d.referenceSource === 'override' ? '별도 참조값' : '확인 불가';
  return <>
    <p><strong>{decisionNames[d.status] ?? d.status}</strong> · {localTime(d.recordedAt)}{data.stale && ' · 오래된 기록'}</p>
    <dl className="vault-stats">
      <div><dt>하락 / 보합 / 상승 예측</dt><dd>{d.forecastBps ? [d.forecastBps.down, d.forecastBps.flat, d.forecastBps.up].map(p => number(p / 100, 2) + '%').join(' / ') : '확인 불가'}</dd></div>
      <div><dt>참조 가격과 풀 TWAP 차이</dt><dd>{src} · {d.gapTicks == null ? '확인 불가' : d.gapTicks + '틱'}</dd></div>
      <div><dt>당시 단계 · 매매 신호</dt><dd>{stageLabel(d.stage)} · {signalNames[d.signal ?? ''] ?? '확인 불가'}</dd></div>
      <div><dt>당시 거래당 한도</dt><dd>{humanAmount(d.tradeCapBaseRaw, 6)} USDT</dd></div>
      <div><dt>당시 자동거래 설정</dt><dd>{d.tradingEnabled ? '켜짐' : '꺼짐'}</dd></div>
      <div><dt>시장 사전 검사</dt><dd>{!d.preflight ? '결과 없음' : d.preflight.status === 'PASSED' ? '통과' : '거부'}</dd></div>
      <div><dt>온체인 전송</dt><dd>{d.sent === true ? '전송됨' : d.sent === false ? '미전송' : '확인 불가'}</dd></div>
    </dl>
    <p className="vault-detail">판단 사유 {reasonLabels[d.reasonCode]} <code>{d.reasonCode}</code>{d.preflight?.code && d.preflight.code !== d.reasonCode && ' · 검사 사유 ' + d.preflight.code}</p>
    {d.preflight && <p className="vault-detail">수수료 포함 영향 {d.preflight.totalImpactPct == null ? '확인 불가' : number(d.preflight.totalImpactPct) + '%'} · 슬리피지 허용치 {d.preflight.slippageToleranceBps == null ? '확인 불가' : number(d.preflight.slippageToleranceBps) + ' bps'}</p>}
    <p className="vault-detail">시장 블록 {d.marketBlock ?? '확인 불가'} · 기준 시각 {d.marketTimestamp == null ? '확인 불가' : localTime(d.marketTimestamp)}{d.referenceTimestamp != null && ' · 참조 가격 시각 ' + localTime(d.referenceTimestamp)}</p>
    {d.transactionHash && <p className="vault-detail">트랜잭션 <code>{d.transactionHash}</code></p>}
  </>;
}

export function VaultMonitor() {
  const [refresh, setRefresh] = useState(0);
  const status = useAgentRead<VaultStatus>('/api/agent/status', refresh);
  const decision = useAgentRead<DecisionResult>('/api/agent/decision', refresh);
  return <div className="vault-monitor">
    <div className="vault-row"><h3>실시간 금고 상태</h3><button type="button" onClick={() => setRefresh(r => r + 1)}>다시 조회</button></div>
    {status ? <VaultFacts data={status.data} /> : <p role="status">메인넷 상태 조회 중…</p>}
    <h3>최근 에이전트 판단</h3>
    {decision ? <DecisionFacts data={decision.data} /> : <p role="status">판단 기록 조회 중…</p>}
  </div>;
}
