import { z } from 'zod';
import { parseUnits } from 'viem';
import { exactUnits, market, resolveToken, swapQuote } from '../market-data/pool-analysis.js';
import { getMarketSnapshot } from '../market-data/liquidity.js';
import { checkDraftSize, draftPolicy } from '../risk/trade-draft.js';
import { vaultObservation } from '../vault/agent-observations.js';

const token = z.string().trim().min(1).max(64);
const amount = z.string().max(80).regex(/^(0|[1-9]\d*)(\.\d+)?$/).refine(s => /[1-9]/.test(s));
const usdt = amount.refine(s => (s.split('.')[1]?.length ?? 0) <= 6, 'USDT supports 6 decimals');
export const intentInput = z.object({
  intent: z.enum(['direct_order', 'vault_strategy', 'agent_status', 'agent_decision']).optional(),
  tokenIn: token.optional(), tokenOut: token.optional(), amountIn: amount.optional(),
  slippageToleranceBps: z.number().int().min(0).max(10000).optional(),
  strategy: z.enum(['gongjeong_gap', 'rebound_dca', 'custom']).describe('기존 WHSK/USDT 가격 괴리 전략, 반등 분할매수, 기타 또는 수정된 전략').optional(),
  operatingBudgetUsdt: usdt.describe('운용 전체에 배정하고 싶은 예산. USDT 단위 십진 문자열').optional(),
  maxTradeUsdt: usdt.describe('한 번의 거래에 허용할 최대 USDT. 운용 예산에서 추정하지 마세요.').optional(),
  wantsAutomation: z.boolean().describe('사용자가 자동 운용을 명시했는지 여부. 운용 승인은 별도입니다.').optional(),
  riskConditions: z.string().trim().min(1).max(500).optional()
}).strict();
type Inputs = z.infer<typeof intentInput>;
const clarify = (missingFields: string[], nextQuestion: string) =>
  ({ status: 'NEEDS_CLARIFICATION', missingFields, nextQuestion, liveExecution: false } as const);

export async function analyzeTradeIntent(input: Inputs, read = getMarketSnapshot, walletDraftAccess = false,
  readVault = () => vaultObservation()) : Promise<Record<string, unknown>> {
  if (!input.intent) return clarify(['intent'], '한 번 교환할 견적인가요, 에이전트에 맡길 운용 전략인가요?');
  const scope = { intent: input.intent, chainId: market.chainId, liveExecution: false };
  if (input.intent === 'agent_status') return { ...scope, ...await readVault(),
    assessment: 'WHSK/USDT의 2시간 방향 확률 예측을 기준선과 비교합니다. 성적은 전략 수익률과 별개의 지표입니다.' };
  if (input.intent === 'agent_decision') return { ...scope, status: 'READ_DECISION', nextTool: 'get_agent_decision', arguments: {} };
  if (input.intent === 'direct_order') {
    if (input.strategy || input.wantsAutomation || input.operatingBudgetUsdt || input.maxTradeUsdt)
      return clarify(['intent'], '즉시 교환과 조건부 운용 중 먼저 분석할 요청을 골라 주세요.');
    const missing = (['tokenIn', 'tokenOut', 'amountIn'] as const).filter(k => !input[k]);
    if (missing.length) return { ...scope, ...clarify(missing, '어떤 토큰을 몇 개 써서 어떤 토큰으로 바꿀까요?') };
    const request = { chainId: market.chainId, tokenIn: input.tokenIn!, tokenOut: input.tokenOut!, amountIn: input.amountIn!,
      ...(input.slippageToleranceBps !== undefined && { slippageToleranceBps: input.slippageToleranceBps }) };
    const known = (id: string) => market.tokens.some(t => [t.address, t.symbol].some(s => s.toLowerCase() === id.toLowerCase()));
    if (![request.tokenIn, request.tokenOut].every(known))
      return { ...scope, status: 'QUOTE_ONLY', nextTool: 'compare_swap_quotes', arguments: request, draftAvailable: false };
    const source = resolveToken(request.tokenIn), destination = resolveToken(request.tokenOut);
    if (source.address === destination.address) return clarify(['tokenOut'], '받으려는 다른 토큰을 알려주세요.');
    const rejected = (code: string, reason: string) => ({ ...scope, status: 'RISK_REJECTED', code, reason, draftAvailable: false });
    if (input.slippageToleranceBps !== undefined && input.slippageToleranceBps > draftPolicy.maxSlippageToleranceBps)
      return rejected('SLIPPAGE_LIMIT', '거래 초안의 허용 슬리피지는 최대 1%입니다.');
    const snapshot = await read();
    const spend = [snapshot.pool.base, snapshot.pool.quote].find(t => t.address.toLowerCase() === source.address.toLowerCase())!;
    const units = exactUnits(request.amountIn, spend.decimals);
    const size = checkDraftSize(snapshot.pool, spend, units);
    if (!size.accepted) return { ...scope, ...size.reason };
    const quote = await swapQuote(snapshot, source.address, request.amountIn, request.slippageToleranceBps);
    if (quote.availability !== 'QUOTED') return { ...scope, status: 'UNAVAILABLE', quote, draftAvailable: false };
    if (!Number.isFinite(quote.totalImpactIncludingFeePct) || quote.totalImpactIncludingFeePct > draftPolicy.maxTotalImpactIncludingFeePct)
      return { ...rejected('PRICE_IMPACT_LIMIT', '수수료 포함 거래 비용이 가격 충격 한도를 초과합니다.'), quote };
    if (input.riskConditions) return { ...scope, status: 'CONDITIONS_FOR_REVIEW', quote, riskConditions: input.riskConditions,
      nextStep: '별도로 요청한 조건과 관측된 견적을 비교해 확인해 주세요. 이 도구가 자동으로 검증한 범위는 기본 유동성·가격 충격 정책입니다.' };
    if (input.slippageToleranceBps === undefined) return { ...scope, quote, ...clarify(['slippageToleranceBps'], '견적을 확인했습니다. 거래 초안에 허용할 슬리피지를 몇 bps로 정할까요? (최대 100 bps)') };
    return { ...scope, status: 'QUOTED', quote, walletDraftAccess, nextTool: walletDraftAccess ? 'prepare_trade' : null,
      arguments: walletDraftAccess ? request : null, walletBalanceChecked: false,
      nextStep: walletDraftAccess ? 'prepare_trade에서 해당 지갑의 잔액·승인 한도와 최신 견적을 검증합니다.' : '거래 초안은 지갑별 인증 연결에서 준비할 수 있습니다.' };
  }
  const vault = await readVault();
  const supportedPair = (id: string | undefined, symbol: string) => !id ||
    market.tokens.some(t => t.symbol === symbol && [t.symbol, t.address].some(s => s.toLowerCase() === id.toLowerCase()));
  const hasMatchingPair = (supportedPair(input.tokenIn, 'USDT') && supportedPair(input.tokenOut, 'WHSK')) ||
    (supportedPair(input.tokenIn, 'WHSK') && supportedPair(input.tokenOut, 'USDT'));
  const fields = { ...scope, vault, strategy: input.strategy ?? null, operatingBudgetUsdt: input.operatingBudgetUsdt ?? null,
    maxTradeUsdt: input.maxTradeUsdt ?? null, wantsAutomation: input.wantsAutomation ?? null, riskConditions: input.riskConditions ?? null,
    fundsDeposited: false, policyChanged: false, executionAuthorized: false };
  if ((input.strategy && input.strategy !== 'gongjeong_gap') || !hasMatchingPair)
    return { ...fields, status: 'DESIGN_ONLY', engineSupportsStrategy: false,
      questions: input.strategy === 'rebound_dca' ? ['반등을 판정할 지표와 기간은 무엇인가요?', '몇 회에 걸쳐 얼마씩 매수할까요?', '손실·유동성 기준과 중단 조건은 무엇인가요?'] :
        ['대상 시장, 진입·청산 신호와 손실 한도를 알려주세요.'],
      nextStep: '새 전략은 별도 구현과 예측·거래 성과 검증이 필요합니다.' };
  const questions = { strategy: '기존 KuCoin–HSKSwap 가격 괴리 전략을 검토할까요?', tokenIn: '어떤 토큰을 사용할까요?',
    tokenOut: '어떤 토큰을 받을까요?', operatingBudgetUsdt: '총 운용 예산은 몇 USDT인가요?', maxTradeUsdt: '한 거래의 최대 금액은 몇 USDT인가요?',
    riskConditions: '허용할 손실이나 유동성·가격 충격의 중단 조건은 무엇인가요?', wantsAutomation: '전략 분석만 원하는지 자동 운용을 검토하는지 알려주세요.' };
  const missing = (Object.keys(questions) as (keyof typeof questions)[]).filter(k => input[k] === undefined);
  if (missing.length) return { ...fields, ...clarify(missing, questions[missing[0]]) };
  const perTrade = parseUnits(input.maxTradeUsdt!, 6);
  if (perTrade > parseUnits(input.operatingBudgetUsdt!, 6))
    return { ...fields, ...clarify(['maxTradeUsdt'], '거래당 최대 금액을 총 운용 예산 이내로 정해 주세요.') };
  return { ...fields, status: 'POLICY_DRAFT', engineSupportsStrategy: true,
    engineScope: 'WHSK/USDT의 2시간 예측과 KuCoin 가격 괴리 신호. 제시한 추가 조건은 검토용 초안입니다.',
    exceedsCurrentVaultCap: 'tradeCapRaw' in vault ? perTrade > BigInt(vault.tradeCapRaw) : null,
    ownerSignatureRequired: true, nextStep: '공유된 금고의 실제 권한과 사용자가 제시한 운용 조건은 별도로 확인해야 합니다. 이 초안은 자금 예치나 정책 변경을 수행하지 않습니다.' };
}
