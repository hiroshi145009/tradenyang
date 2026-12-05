import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { getAddress, isAddress } from 'viem';
import { z } from 'zod';
import { failure, getMarketSnapshot } from '../market-data/liquidity.js';
import { indexedPoolMetrics, searchCatalog } from '../market-data/hsk-catalog.js';
import { compareDirect, poolAccess, TokenChoiceRequired, type PoolAccess } from '../market-data/direct-quotes.js';
import { describePool, market, MarketInputError, resolvePoolToken, swapQuote } from '../market-data/pool-analysis.js';
import { planPortfolio, portfolioInput } from '../strategies/portfolio.js';
import { analyzeWallet } from '../market-data/wallet-portfolio.js';
import { draftInput, prepareTrade, type TradeContext } from '../execution/trade-drafts.js';
import { registerVaultTools } from './vault-tools.js';
import { analyzeTradeIntent, intentInput } from './trade-intent.js';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const chainId = z.number().int().positive().describe('HashKey Mainnet is chain 177.').optional();
const token = z.string().min(1).max(64).describe('Chain-specific token symbol or listed contract address.').optional();
const amount = z.string().min(1).max(116).regex(/^(0|[1-9]\d*)(\.\d+)?$/)
  .describe('Exact token amount as a decimal string, for example "1000".').optional();
const dexes = z.array(z.string().min(1).max(64)).min(1).max(8)
  .describe('Optional requested DEX names. Unverified DEXes are reported explicitly.').optional();

const address = z.string().regex(/^0x[\da-fA-F]{40}$/).optional();
const feeTier = z.number().int().min(0).max(999999).optional();

function result(value: Record<string, unknown>, isError = false): CallToolResult {
  return { ...(isError && { isError }), structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
}
function clarify(missingFields: string[], nextQuestion: string, suggestedOptions: (string | number)[] = []) {
  return result({ status: 'NEEDS_CLARIFICATION', missingFields, nextQuestion, suggestedOptions });
}
function checkChain(id: number | undefined) {
  if (id === undefined) return clarify(['chainId'], '어느 체인에서 조회할까요?', [177]);
  if (id !== market.chainId) throw new MarketInputError('UNSUPPORTED_CHAIN', 'The verified market is on HashKey Mainnet (177).');
}
function supportedDexes(names: string[] | undefined) {
  const unavailable = (names ?? []).filter(name => !['hskswap', market.dexId, market.dexName.toLowerCase()].includes(name.toLowerCase()));
  if (names && names.length === unavailable.length)
    throw new MarketInputError('UNSUPPORTED_DEX', 'Only HSKSwap V3 has a verified pool and Quoter.');
  return unavailable;
}
async function run(action: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try { return await action(); }
  catch (error) {
    if (error instanceof TokenChoiceRequired) return clarify([error.field], error.message, error.addresses);
    if (error instanceof MarketInputError) return result({ status: 'ERROR', code: error.code, message: error.message }, true);
    return result({ status: 'UNAVAILABLE', code: 'MARKET_DATA_UNAVAILABLE', reason: failure(error),
      chainId: market.chainId, dataSource: 'HSKSwap · HashKey Mainnet', queriedAt: new Date().toISOString(), blockNumber: null }, true);
  }
}

export function registerTools(server: McpServer, read = getMarketSnapshot, walletAccess = false, tradeContext?: TradeContext, access: PoolAccess = poolAccess) {
  registerVaultTools(server);
  server.registerTool('analyze_trade_intent', {
    description: '자연어 요청을 일회성 거래, 금고 자율운용, 상태·판단 조회로 분류해 전달하세요. 사용자가 밝힌 조건만 채우고 모호한 값은 생략하세요. rebound_dca와 변경된 진입·청산 전략은 설계 전용이며, gongjeong_gap은 기존 고정 전략에만 사용합니다. 직접 주문은 확인 후 지갑 인증 prepare_trade로 이어집니다.',
    annotations: readOnly, inputSchema: intentInput
  }, args => run(async () => result(await analyzeTradeIntent(args, read, Boolean(tradeContext)))));
  if (tradeContext) {
    server.registerTool('prepare_trade', {
      description: 'Create a short-lived HSKSwap draft for the authenticated wallet. Checks its balance, allowance, exact quote and risk limits. Approval and wallet signing are required for any future execution.',
      annotations: { ...readOnly, readOnlyHint: false, idempotentHint: false }, inputSchema: draftInput
    }, args => run(async () => result(await prepareTrade(args, tradeContext, read))));
    server.registerTool('get_trade_status', {
      description: 'Read a retained draft by tradeId for the authenticated wallet. This service has no submitted transactions.',
      annotations: readOnly, inputSchema: z.object({ tradeId: z.string().uuid().optional(),
        transactionHash: z.string().regex(/^0x[\da-fA-F]{64}$/).optional() }).strict()
    }, args => {
      if (!args.tradeId && !args.transactionHash) return clarify(['tradeId'], '조회할 거래 초안의 ID를 알려주세요.');
      if (args.tradeId && args.transactionHash) return result({ status: 'ERROR', code: 'AMBIGUOUS_IDENTIFIER',
        message: 'Supply one identifier per lookup.' }, true);
      if (args.transactionHash) return result({ status: 'NOT_FOUND', message: 'No observed transaction with that identifier.' });
      return result(tradeContext.store.get(tradeContext.owner, args.tradeId!));
    });
  }
  if (walletAccess) {
    server.registerTool('analyze_wallet_portfolio', {
      description: 'Read WHSK and USDT balances for a supplied public address on chain 177. Provides scoped USD valuation when fresh feeds cover every held token. No signatures or account linking.',
      annotations: readOnly, inputSchema: z.object({ chainId, walletAddress: z.string().max(42).optional() }).strict()
    }, args => run(async () => {
      const question = checkChain(args.chainId);
      if (question) return question;
      if (!args.walletAddress) return clarify(['walletAddress'], '분석할 지갑의 공개 주소를 알려주세요.');
      if (!isAddress(args.walletAddress)) throw new MarketInputError('INVALID_WALLET', 'Enter a valid EVM public address for HashKey Mainnet.');
      return result(await analyzeWallet(await read(), getAddress(args.walletAddress)));
    }));
  }
  server.registerTool('get_capabilities', {
    description: '현재 체인·DEX·분석 범위와 이 연결의 권한을 조회합니다. 실제 풀 목록은 discover_pools를 호출하세요.',
    annotations: readOnly, inputSchema: z.object({}).strict()
  }, () => result({ status: 'OK', serviceStatus: 'READ_ONLY', chains: [{ chainId: 177, name: 'HashKey Mainnet' }],
    dexes: [market.dexName], tokens: market.tokens, defaultPool: market, portfolioReviewedTokens: market.tokens,
    pools: [market], poolListScope: '기본 풀 예시. 전체 Factory 목록은 discover_pools로 페이지별 조회합니다.',
    features: { poolDiscovery: true, poolAnalysis: true, swapQuotes: true, directFeeTierComparison: true, multiHop: false, multiDexComparison: false,
      portfolioAnalysis: true, portfolioPlanning: true, walletAnalysis: walletAccess, tradePreparation: Boolean(tradeContext),
      tradeStatus: Boolean(tradeContext), tradeIntent: true, agentDecision: true, vaultStatus: true, agentMarketPreflight: true,
      liveExecution: false, crossChain: false },
    coverage: 'HashKey 메인넷 HSKSwap V3 Factory의 등록 풀을 분석합니다. 포트폴리오와 지갑 분석은 심사된 토큰, 거래 초안은 WHSK/USDT 3000 경로에 한정됩니다.' }));

  server.registerTool('plan_portfolio', {
    description: '심사된 WHSK와 USDT로 예산 시나리오를 구성하고 교환이 필요하면 발견된 직접 풀의 실측 견적을 비교합니다. 부족한 조건은 사용자에게 질문합니다.',
    annotations: readOnly, inputSchema: portfolioInput
  }, args => run(async () => {
    const plan = await planPortfolio(args, read, request => compareDirect(request, access));
    return result(plan, plan.status === 'ERROR');
  }));

  server.registerTool('discover_pools', {
    description: 'HSKSwap V3 풀을 토큰명·심볼·주소·페어로 검색하고 수수료·활동 상태로 필터링합니다. 결과는 페이지 단위입니다. USD 순위를 설명할 때 지표와 검증 범위를 함께 표시하세요.',
    annotations: readOnly, inputSchema: z.object({ chainId, tokenA: token, tokenB: token, dexes, feeTier,
      query: z.string().trim().max(120).optional(), activity: z.enum(['all', 'active', 'inactive']).default('all'),
      page: z.number().int().min(1).max(1000000).default(1),
      sortBy: z.enum(['liquidity', 'pricedReserves', 'volume24h', 'fee', 'newest', 'estimatedYield']).default('liquidity'),
      minLiquidityUsd: z.number().finite().nonnegative().optional(), limit: z.number().int().min(1).max(100).default(10) }).strict()
  }, args => run(async () => {
    const question = checkChain(args.chainId);
    if (question) return question;
    const unsupportedDexes = supportedDexes(args.dexes);
    return result({ ...searchCatalog(await access.loadCatalog(), args), unsupportedDexes });
  }));

  server.registerTool('analyze_pool', {
    description: 'HSKSwap V3 풀 주소로 고정 블록의 가격·잔액·틱 분포·깊이를 분석합니다. 정확한 수량의 견적은 tradeAmount와 tokenIn 또는 tradeDirection을 지정하세요.',
    annotations: readOnly, inputSchema: z.object({ chainId, dexId: z.literal('hskswap-v3').optional(),
      poolAddress: address, token0: address, token1: address, feeTier,
      tradeDirection: z.enum(['token0ToToken1','token1ToToken0']).optional(),
      analysisMode: z.enum(['swap', 'lp']).default('swap'), tradeAmount: amount, tokenIn: token }).strict()
  }, args => run(async () => {
    const question = checkChain(args.chainId);
    if (question) return question;
    if (!args.poolAddress) return clarify(['poolAddress'], '분석할 풀 주소를 지정해 주세요.', [market.poolAddress]);
    if (args.analysisMode === 'lp' && (args.tradeAmount !== undefined || args.tokenIn !== undefined || args.tradeDirection !== undefined))
      throw new MarketInputError('INVALID_MODE', '입력 수량에 대한 견적은 swap 모드에서 조회합니다.');
    if (args.tradeAmount && !args.tokenIn && !args.tradeDirection) return clarify(['tokenIn'], '어느 토큰을 입력으로 사용하시겠어요?');
    if ((args.tokenIn || args.tradeDirection) && !args.tradeAmount) return clarify(['tradeAmount'], '입력 토큰을 몇 개 교환하시겠어요?');
    const snapshot = await access.readPool(getAddress(args.poolAddress));
    const pool = snapshot.pool;
    if ((args.token0 && pool.token0.toLowerCase() !== args.token0.toLowerCase()) ||
        (args.token1 && pool.token1.toLowerCase() !== args.token1.toLowerCase()) ||
        (args.feeTier !== undefined && args.feeTier !== pool.fee))
      throw new MarketInputError('POOL_IDENTITY_MISMATCH', '요청한 토큰 또는 수수료 티어가 온체인 풀과 일치하지 않습니다.');
    const directionIn = args.tradeDirection && (args.tradeDirection === 'token0ToToken1' ? pool.token0 : pool.token1);
    const input = args.tokenIn ? resolvePoolToken(pool, args.tokenIn).address : directionIn;
    if (directionIn && input?.toLowerCase() !== directionIn.toLowerCase())
      throw new MarketInputError('INVALID_DIRECTION', '입력 토큰과 거래 방향이 일치하지 않습니다.');
    const [{ depth, distribution }, indexed] = await Promise.all([
      snapshot.analysis(), indexedPoolMetrics(pool.poolAddress, access.loadCatalog)
    ]);
    const shared = { status: 'OK', analysisMode: args.analysisMode, pool: { ...describePool(pool),
      volume24hUsd: indexed?.volume24hUsd ?? null, volumeWindow: indexed?.volumeSource ?? null }, indexedMetrics: indexed, distribution };
    if (args.analysisMode === 'lp') return result({ ...shared, lp: { tvlUsd: shared.pool.tvlUsd, volume24hUsd: shared.pool.volume24hUsd,
      feeRevenue24hUsd: null, estimatedApyPct: null, impermanentLossPct: null, tokenVolatility: null,
      rangeRisk: '가격이 지정 범위를 벗어나면 수수료 적립이 멈추고 포지션이 한 토큰에 집중될 수 있습니다.',
      liquidityRisk: '활성 유동성과 인접 틱 분포는 현재 가격 범위의 관측값입니다.',
      missingInformation: ['검증된 수수료·인센티브 이력', 'LP 진입 가격과 선택 구간'] } });
    const quote = args.tradeAmount && input ? await swapQuote(snapshot, input, args.tradeAmount) : null;
    return result({ ...shared, marketDepth: depth, quote, estimatedSlippagePct: null,
      marketDepthUnits: '각 행의 sizeUnit과 입력 주소를 확인하세요. USD 규모 행은 유효한 가격 피드가 필요합니다.',
      slippageNote: '가격 충격은 같은 블록의 현물가 대비 값입니다. 체결 시점의 추가 슬리피지는 알 수 없습니다.' });
  }));

  server.registerTool('compare_swap_quotes', {
    description: '동일한 토큰 쌍의 HSKSwap V3 직접 풀들을 한 블록에서 Quoter로 비교합니다. 수수료 티어별 예상 수령량과 수령 가능 여부를 반환합니다. 가스비 차감과 멀티홉은 미지원입니다.',
    annotations: readOnly, inputSchema: z.object({ chainId, tokenIn: token, tokenOut: token, amountIn: amount, dexes, feeTier,
      slippageToleranceBps: z.number().int().min(0).max(9999).optional() }).strict()
  }, args => run(async () => {
    const question = checkChain(args.chainId);
    if (question) return question;
    const unsupportedDexes = supportedDexes(args.dexes);
    if (!args.tokenIn || !args.tokenOut || !args.amountIn) {
      const missing = (['tokenIn', 'tokenOut', 'amountIn'] as const).filter(field => args[field] === undefined);
      return clarify(missing, !args.tokenIn ? '어느 토큰을 교환하시겠어요?' : !args.tokenOut ? '어느 토큰을 받으시겠어요?' : '입력 수량은 얼마인가요?');
    }
    const compared = await compareDirect({ tokenIn: args.tokenIn, tokenOut: args.tokenOut, amountIn: args.amountIn,
      feeTier: args.feeTier, slippageToleranceBps: args.slippageToleranceBps }, access);
    return result({ ...compared.result, unsupportedDexes });
  }));
}
