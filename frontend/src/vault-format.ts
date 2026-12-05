export const stageLabel = (stage: string | null) => ({
  Unqualified: '심사 전', Tier1: '1단계', Tier2: '2단계', Halted: '위험 증가 거래 정지'
}[stage ?? ''] ?? '확인 불가');

export function humanAmount(raw: string | undefined | null, decimals: number) {
  if (!raw || !/^\d+$/.test(raw)) return '확인 불가';
  const digits = raw.padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return digits.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}

export const reasonLabels: Record<string, string> = {
  TRADING_DISABLED: '에이전트 자동거래가 꺼져 있습니다.', NO_SIGNAL: '매매 신호 조건을 충족하지 않았습니다.',
  HOLD_POSITION: '현재 보유 상태를 유지하는 신호입니다.', REFERENCE_UNAVAILABLE: '참조 가격을 확인할 수 없습니다.',
  STALE_REFERENCE: '참조 가격이 유효 시간을 지났습니다.', STALE_FORECAST: '예측의 기준 시각이 너무 오래되었습니다.',
  DATA_UNAVAILABLE: '판단에 필요한 데이터를 확인할 수 없습니다.', UNSUPPORTED_ORIENTATION: '풀의 토큰 순서를 지원하지 않습니다.',
  UNSUPPORTED_CHAIN: '지원하는 체인이 아닙니다.', UNVERIFIED_MARKET: '견적의 블록과 풀 식별 정보를 확인할 수 없습니다.',
  ROUTE_MISMATCH: '풀 또는 교환 경로가 금고 설정과 다릅니다.', INVALID_AMOUNT: '주문 수량이 유효 범위를 벗어났습니다.',
  INVALID_TWAP: '금고의 시간가중평균가격을 확인할 수 없습니다.', INVALID_MINIMUM: '최소 수령량을 검증할 수 없습니다.',
  INVALID_QUOTE: '견적 수치가 유효하지 않습니다.', QUOTE_MISMATCH: '응답한 견적이 요청한 거래와 일치하지 않습니다.',
  INVALID_QUOTE_BLOCK: '견적의 기준 블록을 확인할 수 없습니다.', INVALID_QUOTE_TIME: '견적의 기준 시각을 확인할 수 없습니다.',
  QUOTE_CHAIN_MISMATCH: '견적 블록이 에이전트가 조회한 체인 기록과 다릅니다.',
  INVALID_PREFLIGHT_ENDPOINT: '시장 검사 서버 주소를 확인할 수 없습니다.', PREFLIGHT_REJECTED: '시장 사전 검사가 거절됐습니다.',
  SIGNER_UNAVAILABLE: '서명에 필요한 설정을 확인할 수 없습니다.', GAS_UNAVAILABLE: '거래 전송에 필요한 가스를 확인할 수 없습니다.',
  UNKNOWN_REASON: '기록된 사유를 확인할 수 없습니다.',
  ROUND_OPEN: '예측 라운드가 열려 있습니다.', VAULT_PAUSED: '소유자가 금고를 일시정지했습니다.',
  ZERO_CAP: '이번 거래에 허용된 금고 한도가 0입니다.', NO_BALANCE: '금고의 사용 가능한 잔액이 없습니다.',
  ZERO_AMOUNT: '계산된 거래 수량이 0입니다.', PRICE_IMPACT_LIMIT: '수수료를 포함한 가격 충격이 1%를 초과합니다.',
  SLIPPAGE_LIMIT: '슬리피지 허용치가 1%를 초과합니다.', TRADE_SIZE_LIMIT: '입력 수량이 풀의 해당 토큰 잔액의 1%를 초과합니다.',
  QUOTE_UNAVAILABLE: '전체 입력 수량에 대한 견적을 검증할 수 없습니다.', NO_ACTIVE_LIQUIDITY: '현재 구간에 활성 유동성이 없습니다.',
  STALE_BLOCK: '기준 블록이 오래되었습니다.', QUOTE_EXPIRED: '거래 견적이 만료되었습니다.',
  PREFLIGHT_UNAVAILABLE: '시장 사전 검사 서버에 연결할 수 없습니다.', MARKET_DATA_UNAVAILABLE: '시장 데이터를 확인할 수 없습니다.',
  VAULT_SIMULATION_FAILED: '금고 모의 호출이 최종 조건을 통과하지 못했습니다.', TWAP_MINIMUM_UNMET: '견적이 금고의 TWAP 최소 수령량에 미달합니다.',
  VAULT_REVERTED: '온체인 금고 호출이 되돌려졌습니다.', TRADE_CONFIRMED: '거래 영수증이 확인되었습니다.',
  SUBMISSION_IN_PROGRESS: '제출 절차가 시작되었으며 결과가 아직 기록되지 않았습니다.', SUBMISSION_UNKNOWN: '거래 제출 결과를 확인할 수 없습니다.'
};
