import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { DecisionFacts, VaultFacts } from './VaultMonitor';
import { PreflightFacts, preflightRequest } from './VaultPreflight';
import VaultReplay from './VaultReplay';

test('distinguishes missing deployment from a live read failure and missing decision', () => {
  expect(renderToStaticMarkup(<VaultFacts data={{ status: 'UNCONFIGURED' }} />)).toContain('미배포');
  const unavailable = renderToStaticMarkup(<VaultFacts data={{ status: 'UNAVAILABLE' }} />);
  expect(unavailable).toContain('확인할 수 없습니다');
  expect(unavailable).not.toContain('미배포');
  expect(renderToStaticMarkup(<DecisionFacts />)).toContain('판단 기록이 없습니다');
});

test('renders real replay data and labels qualification and halt as historical', () => {
  const html = renderToStaticMarkup(<VaultReplay />);
  for (const label of ['과거 시뮬레이션', '과거 빈도 예측', '항상 보합 예측', '67회 · 2단계', '192회 · 위험 증가 거래 정지', '204 / 204']) expect(html).toContain(label);
});

test('keeps missing observations and unknown submissions distinct from zero or a successful trade', () => {
  const html = renderToStaticMarkup(<DecisionFacts data={{ status: 'OK', stale: true, decision: {
    recordedAt: 1800000000, roundId: 2, marketTimestamp: null, marketBlock: null, referenceSource: null,
    gapTicks: null, forecastBps: null, stage: null, paused: null, tradeCapBaseRaw: null, tradingEnabled: false,
    status: 'SUBMISSION_UNKNOWN', reasonCode: 'SUBMISSION_UNKNOWN', signal: null, preflight: null, sent: null, transactionHash: null
  } }} />);
  expect(html).toContain('전송 결과 미확인');
  expect(html).toContain('오래된 기록');
  expect(html).toContain('시장 블록 확인 불가');
  expect(html).not.toContain('1970');
  expect(html).not.toContain('트랜잭션');
});

test('keeps amount precision and token identity when changing preflight direction', () => {
  const buy = preflightRequest('buy', '100.000001', '50');
  const sell = preflightRequest('sell', '0.000000000000000001', '100');
  expect(buy.amountInRaw).toBe('100000001');
  expect(sell.amountInRaw).toBe('1');
  expect(buy.tokenIn).toBe(sell.tokenOut);
  expect(buy.tokenOut).toBe(sell.tokenIn);
  expect(buy.poolAddress).toBe(sell.poolAddress);
  for (const bad of ['0', '-4', '1e3', '1.0000001']) expect(() => preflightRequest('buy', bad, '50')).toThrow();
  expect(() => preflightRequest('sell', '1', '101')).toThrow();
});

test('reports risk rejection separately from a passing market preview', () => {
  const denied = renderToStaticMarkup(<PreflightFacts direction="sell" data={{ status: 'REJECTED', approved: false, code: 'AMOUNT_LIMIT', reason: '풀 잔액 한도 초과' }} />);
  expect(denied).toContain('시장 검사 거부');
  expect(denied).toContain('풀 잔액 한도 초과');
  const passed = renderToStaticMarkup(<PreflightFacts direction="buy" data={{ status: 'PASSED', approved: true,
    expectedOutRaw: '12500000000000000000', minimumOutRaw: '12437500000000000000' }} />);
  expect(passed).toContain('조회 시점의 시장 검사 통과');
  expect(passed).toContain('12.4375 WHSK');
});
