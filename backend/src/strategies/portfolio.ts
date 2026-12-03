import { formatUnits } from 'viem';
import { z } from 'zod';
import { getMarketSnapshot } from '../market-data/liquidity.js';
import { describePool, exactUnits, market, resolveToken } from '../market-data/pool-analysis.js';
import { compareDirect } from '../market-data/direct-quotes.js';
import { checkDraftSize, draftPolicy } from '../risk/trade-draft.js';

const objectives = ['low_risk', 'yield', 'growth', 'balanced'] as const;
const riskLevels = ['low', 'medium', 'high'] as const;
const horizons = ['short', 'medium', 'long'] as const;
export const portfolioInput = z.object({
  objective: z.enum(objectives).optional(), budget: z.string().min(1).max(116).optional(),
  budgetToken: z.string().min(1).max(64).optional(), chainId: z.number().int().positive().optional(),
  riskTolerance: z.enum(riskLevels).optional(),
  investmentHorizon: z.enum(horizons).describe('Short is under 1 year, medium is 1–3 years, long is over 3 years.').optional(),
  maxDrawdownTargetPct: z.number().finite().min(0).max(100).optional(),
  assetPreferences: z.array(z.string().min(1).max(64)).min(1).max(8).describe('Allowed final holding symbols or chain 177 token addresses.').optional(),
  liquidityPreference: z.enum(['standard', 'high']).describe('High prioritizes the USDT reserve and limits WHSK exposure.').optional()
}).strict();
type Inputs = z.infer<typeof portfolioInput>;

function missingInputs(input: Inputs) {
  const fields: [keyof Inputs, string, readonly (string | number)[]][] = [
    ['objective', '낮은 위험, 유동성 공급 수익, 가격 상승, 균형 배분 중 어느 목표를 우선할까요?', objectives],
    ['budget', '얼마를 배분할까요?', []],
    ['budgetToken', '예산의 토큰 단위는 무엇인가요?', ['USDT', 'WHSK']],
  ];
  if (input.objective !== 'low_risk') fields.push(['riskTolerance', '어느 정도의 시장 위험을 감수할 수 있나요?', riskLevels],
    ['investmentHorizon', '예상 투자 기간은 얼마인가요?', horizons]);
  fields.push(['chainId', '자산을 보유한 체인을 알려주세요.', [market.chainId]]);
  return fields.filter(([name]) => input[name] === undefined);
}

export async function planPortfolio(input: Inputs, read = getMarketSnapshot, compare = compareDirect): Promise<Record<string, unknown>> {
  const missing = missingInputs(input);
  if (missing.length) return { status: 'NEEDS_CLARIFICATION', missingFields: missing.map(([name]) => name),
    nextQuestion: missing[0][1], suggestedOptions: missing[0][2] };
  if (input.chainId !== market.chainId) return { status: 'ERROR', code: 'UNSUPPORTED_CHAIN', message: 'Only HashKey Mainnet (177) is supported.' };
  const requestedAssets = [input.budgetToken!, ...(input.assetPreferences ?? [])];
  const unreviewed = requestedAssets.filter(value => !market.tokens.some(t =>
    [t.symbol, t.address].some(id => id.toLowerCase() === value.toLowerCase())));
  if (unreviewed.length) return { status: 'NO_ELIGIBLE_CANDIDATE', unreviewedAssets: unreviewed, assetAllocation: [],
    selectionRationale: '풀 발견만으로 토큰의 발행·전송 제한과 유동성 위험이 검증되지는 않습니다. 현재 포트폴리오 심사 범위는 등록된 WHSK·USDT 주소입니다.',
    reviewedAssets: market.tokens, liveExecution: false };
  const budgetToken = resolveToken(input.budgetToken!);
  const eligible = new Set(input.assetPreferences?.map(a => resolveToken(a).symbol) ?? market.tokens.map(t => t.symbol));
  const snapshot = await read();
  const { pool } = snapshot;
  const buyWhsk = budgetToken.symbol === pool.quote.symbol;
  const [source, destination] = buyWhsk ? [pool.quote, pool.base] : [pool.base, pool.quote];
  const budget = exactUnits(input.budget!, source.decimals);
  const scope = { objective: input.objective, budget: input.budget, budgetToken: source.symbol,
    market: describePool(pool), poolAllocation: [], expectedReturnPct: null,
    executionFeasibility: 'ANALYSIS_ONLY', liveExecution: false,
    drawdown: { targetPct: input.maxDrawdownTargetPct ?? null, verifiedMaximumLossPct: null,
      limitation: 'A single snapshot cannot establish a maximum loss. WHSK prices and the USDT peg can change.' },
    risks: { liquidity: 'Verified direct pools on chain 177 can have different fee tiers. Depth can change after the quoted block.',
      volatility: 'WHSK is market-sensitive. USDT has issuer and depeg exposure. Historical volatility is unavailable.',
      smartContract: 'Token, DEX and chain contracts carry operational and contract risk.',
      concentration: 'At most two assets on one chain are available. A USDT reserve has single-issuer concentration.' },
    missingInformation: ['Historical returns and volatility', 'Verified LP fee history', 'Future gas costs and fill prices'] };
  const noCandidate = (reason: string) => ({ ...scope, status: 'NO_ELIGIBLE_CANDIDATE', assetAllocation: [],
    selectionRationale: reason, expectedTransactionCosts: null });
  if (input.objective === 'yield')
    return noCandidate('The WHSK/USDT pool has no verified fee revenue, APY or incentive history for ranking an LP investment.');

  const riskCap = { low: 10, medium: 35, high: 60 }[input.riskTolerance ?? 'low'];
  const horizonCap = input.investmentHorizon === 'short' ? 10 : 60;
  const liquidityCap = input.liquidityPreference === 'high' ? 15 : 60;
  const objectiveWeight = input.objective === 'growth' ? 60 : input.objective === 'balanced' ? 30 : 0;
  const whskWeight = Math.min(objectiveWeight, riskCap, horizonCap, liquidityCap, input.maxDrawdownTargetPct ?? 100);
  // Floor exposure to a whole basis point so the candidate cannot exceed an explicit fractional cap.
  const whskBps = Math.floor(whskWeight * 100);
  if (!eligible.has('USDT') || (whskBps > 0 && !eligible.has('WHSK')))
    return noCandidate('The requested asset allowlist excludes a holding required by the allocation policy.');
  const usdtBps = 10000 - whskBps;
  const swapBps = buyWhsk ? whskBps : usdtBps;
  const whskBudgetUnits = budget * BigInt(whskBps) / 10000n;
  const toSwap = buyWhsk ? whskBudgetUnits : budget - whskBudgetUnits;
  if (whskBps > 0 && whskBudgetUnits === 0n)
    return noCandidate('The proposed trade rounds below one base unit of the budget token.');
  const swapAmount = formatUnits(toSwap, source.decimals);
  const candidates = toSwap > 0n ? await compare({ tokenIn: source.address, tokenOut: destination.address, amountIn: swapAmount }) : null;
  if (candidates && !candidates.result.routes.length && candidates.result.excludedRoutes.some(r => r.retryable))
    return { ...scope, status: 'UNAVAILABLE', code: 'MARKET_DATA_UNAVAILABLE', assetAllocation: [], routeComparison: candidates.result,
      selectionRationale: '최신 블록에서 교환 비용을 확인하지 못했습니다. 잠시 후 다시 조회해 주세요.' };
  if (candidates && !candidates.result.routes.length)
    return { ...noCandidate('심사 범위의 토큰 쌍에서 요청 수량을 전부 교환할 수 있는 직접 풀을 확인하지 못했습니다.'), routeComparison: candidates.result };
  const maxTotalImpactPct = draftPolicy.maxTotalImpactIncludingFeePct;
  const selected = candidates?.quotedPools.find(({ route, snapshot: observed }) => {
    const side = [observed.pool.base, observed.pool.quote].find(t => t.address.toLowerCase() === source.address.toLowerCase());
    return side && route.totalImpactIncludingFeePct <= maxTotalImpactPct && checkDraftSize(observed.pool, side, toSwap).accepted;
  });
  if (candidates && !selected)
    return { ...noCandidate('모든 직접 풀에서 수량·유동성 또는 수수료 포함 가격 충격이 위험 한도를 넘었습니다.'), routeComparison: candidates.result };
  const quote = selected?.route ?? null;
  const retained = budget - toSwap;
  const assetAllocation = [];
  if (retained > 0n) assetAllocation.push({ symbol: source.symbol, address: source.address, expectedTokenAmount: formatUnits(retained, source.decimals),
    budgetShareBps: 10000 - swapBps });
  if (quote) assetAllocation.push({ symbol: destination.symbol, address: destination.address,
    expectedTokenAmount: quote.expectedAmountOut, budgetShareBps: swapBps });
  return { ...scope, status: 'OK', assetAllocation, quote,
    market: describePool((selected?.snapshot ?? snapshot).pool),
    routeComparison: candidates ? { matchedPools: candidates.result.comparedPoolCount, quotedPools: candidates.result.routes.length,
      catalogCoverage: candidates.result.catalogCoverage, excludedRoutes: candidates.result.excludedRoutes } : null,
    allocationPolicy: { objectiveWhskPct: objectiveWeight, riskCapPct: riskCap, horizonCapPct: horizonCap,
      liquidityCapPct: liquidityCap, maxTotalImpactPct, whskBudgetShareBps: whskBps, usdtBudgetShareBps: usdtBps,
      basis: 'Illustrative shares of input budget before fees, rounded in token base units. A drawdown target additionally caps WHSK spend as a conservative scenario assumption.' },
    expectedTransactionCosts: quote ? { swapFeePct: quote.swapFeePct, estimatedGasUnits: quote.estimatedGasUnits,
      totalImpactIncludingFeePct: quote.totalImpactIncludingFeePct, networkFee: null } : { swapFeePct: 0, networkFee: '0' },
    selectionRationale: whskBps === 0 ? 'Retain or convert to a USDT reserve to minimize WHSK market exposure in this two-asset catalog.' :
      'WHSK에는 위험 한도 안에서 배분하고 나머지는 USDT로 보유합니다. 교환에는 위험 검토를 통과한 직접 풀 중 예상 수령량이 가장 큰 풀을 사용합니다.',
    excludedCandidates: ['LP exposure lacks verified fee history.', 'Discovered tokens outside the reviewed address list are excluded.'] };
}
