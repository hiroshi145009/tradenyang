import { createPublicClient, getAddress, http, parseAbi, type Address, type Hash } from 'viem';
import { mainnet } from '../blockchain/mainnet.js';
import { analysisConfig as cfg } from '../blockchain/hskSwap.js';
import { blockFreshness } from '../market-data/liquidity-math.js';

// Gongjeong QCVault (https://github.com/hajinmo0725-max/gongjeong-hsk): a vault whose agent must
// earn its trading tier through scored forecasts. This module only reads it.
export const qcVaultAbi = parseAbi([
  'function pool() view returns (address)', 'function router() view returns (address)', 'function base() view returns (address)',
  'function asset() view returns (address)', 'function poolFee() view returns (uint24)',
  'function limits() view returns (uint256,uint32,uint24,uint16,uint16,uint16)', 'function lastTradeTime() view returns (uint256)',
  'function dayIndex() view returns (uint256)', 'function dayStartNav() view returns (uint256)',
  'struct Policy { uint32 horizon; uint32 twapWindow; uint32 resolveGrace; int24 deadbandTicks; uint32 tier1Rounds; uint32 tier1MinEvents; uint32 tier1ZX1000; uint16 tier1CapBps; uint32 tier2Rounds; uint32 tier2MinEvents; uint32 tier2ZX1000; uint32 cusumKX1000; uint32 cusumHX1000; uint16 probationCapBps; }',
  'struct Round { uint40 startTime; int24 startTick; int24 endTick; uint8 status; uint8 outcome; bool traded; int64 scoreDiff; uint16[3] forecast; uint16[3] baseline; bytes32 rationaleHash; }',
  'function getPolicy() view returns (Policy)',
  'function getRound(uint256 roundId) view returns (Round)',
  'function stage() view returns (uint8)',
  'function paused() view returns (bool)',
  'function owner() view returns (address)',
  'function agent() view returns (address)',
  'function scoredRounds() view returns (uint256)',
  'function eventRounds() view returns (uint256)',
  'function looksTaken() view returns (uint8)',
  'function sumDiff() view returns (int256)',
  'function sumDiffSquared() view returns (uint256)',
  'function cusum() view returns (uint256)',
  'function cusumLimit() view returns (uint256)',
  'function tradeCapBase() view returns (uint256)',
  'function nav() view returns (uint256)',
  'function roundCount() view returns (uint256)',
  'function hasOpenRound() view returns (bool)',
  'function currentBaseline() view returns (uint16[3])'
]);

const STAGES = ['Unqualified', 'Tier1', 'Tier2', 'Halted'] as const;
const ROUND_STATUS = ['None', 'Open', 'Scored', 'Voided', 'Forfeited'] as const;
const OUTCOMES = ['down', 'flat', 'up'] as const;
const SCORE_SCALE = 1e8;
const BASE_DECIMALS = 1e6; // the vault's base token is USDT

/** The single call the reader needs; viem's PublicClient satisfies it and tests can fake it. */
export type VaultClient = { readContract(args: { address: Address; abi: typeof qcVaultAbi; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown> };
export interface VaultRpc extends VaultClient {
  getChainId(): Promise<number>;
  getBlock(args: { blockNumber?: bigint; blockTag?: 'latest' }): Promise<{ number: bigint; timestamp: bigint; hash: Hash }>;
}

export const vaultClient: VaultRpc = createPublicClient({
  cacheTime: 0, transport: http(process.env.QC_VAULT_RPC_URL ?? mainnet.rpcUrl, { timeout: 10000, retryCount: 1, batch: { batchSize: 6 } })
}) as unknown as VaultRpc;

export function configuredVault(env: NodeJS.ProcessEnv = process.env): Address | null {
  const value = env.QC_VAULT_ADDRESS;
  return value && /^0x[\da-fA-F]{40}$/.test(value) ? getAddress(value) : null;
}

/** Keep authority, record and market identity at one canonical block. */
export async function observeVault(vault: Address, limit?: number, rpc: VaultRpc = vaultClient) {
  const [chainId, block] = await Promise.all([rpc.getChainId(), rpc.getBlock({ blockTag: 'latest' })]);
  const blockTime = new Date(Number(block.timestamp) * 1000).toISOString();
  if (chainId !== mainnet.id || blockFreshness(blockTime).staleBlock) throw Error('Vault RPC identity or time mismatch');
  const pinned: VaultClient = { readContract: args => rpc.readContract({ ...args, blockNumber: block.number }) };
  const read = (functionName: string) => pinned.readContract({ address: vault, abi: qcVaultAbi, functionName });
  const [pool, base, asset, router, fee] = await Promise.all(['pool', 'base', 'asset', 'router', 'poolFee'].map(read));
  if (![pool, base, asset, router].every((v, i) => typeof v === 'string' && v.toLowerCase() ===
    [cfg.pool, cfg.quote.address, cfg.base.address, cfg.router][i].toLowerCase()) || fee !== cfg.fee) throw Error('Unexpected Vault market');
  let data;
  if (limit !== undefined) data = await readVaultRounds(vault, limit, pinned);
  else {
    const [status, rawLimits, last, day, dayStart] = await Promise.all([
      readVaultStatus(vault, pinned), read('limits'), read('lastTradeTime'), read('dayIndex'), read('dayStartNav')
    ]);
    const [, interval,, maxSlippageBps, maxDailyLossBps] = rawLimits as [bigint, number, number, number, number, number];
    const blockUntil = Number(last) + interval;
    if (Number(block.timestamp) < blockUntil) status.blockers.push('거래 간 최소 대기 시간이 지나지 않았습니다.');
    if (day === block.timestamp / 86400n && BigInt(status.vaultValueRaw) * 10000n < (dayStart as bigint) * BigInt(10000 - maxDailyLossBps))
      status.blockers.push('금고의 일일 손실 한도에 도달했습니다.');
    data = { ...status, canAddRiskNow: status.canAddRiskNow && status.blockers.length === 0,
      permissionScope: '단계·중지·라운드·시간·일일 손실 기준. 실제 주문에는 금고 잔액, TWAP, Quoter와 컨트랙트의 최종 검사가 필요합니다.',
      limits: { maxSlippageBps, maxDailyLossBps, minTradeInterval: interval } };
  }
  if ((await rpc.getBlock({ blockNumber: block.number })).hash !== block.hash) throw Error('Vault block changed');
  return { ...data, deployment: 'CONFIGURED', blockNumber: String(block.number), blockHash: block.hash, blockTime };
}

const usdt = (raw: bigint) => Number(raw) / BASE_DECIMALS;
const percent = (bps: number) => bps / 100;

export async function readVaultStatus(vault: Address, client: VaultClient = vaultClient) {
  const read = <T>(functionName: string) => client.readContract({ address: vault, abi: qcVaultAbi, functionName }) as Promise<T>;
  const [policy, stageId, paused, owner, agent, scored, events, looks, sumDiff, sumDiffSquared, cusum, cusumLimit, cap, nav, rounds, open, baseline] =
    await Promise.all([
      read<Record<string, number>>('getPolicy'), read<number>('stage'), read<boolean>('paused'), read<Address>('owner'), read<Address>('agent'),
      read<bigint>('scoredRounds'), read<bigint>('eventRounds'), read<number>('looksTaken'), read<bigint>('sumDiff'), read<bigint>('sumDiffSquared'),
      read<bigint>('cusum'), read<bigint>('cusumLimit'), read<bigint>('tradeCapBase'), read<bigint>('nav'), read<bigint>('roundCount'),
      read<boolean>('hasOpenRound'), read<readonly number[]>('currentBaseline')
    ]);

  const n = Number(scored);
  const s = Number(sumDiff) / SCORE_SCALE;
  const q = Number(sumDiffSquared) / (SCORE_SCALE * SCORE_SCALE);
  const variance = n > 1 ? (q - (s * s) / n) / (n - 1) : 0;
  const tStatistic = n > 1 && variance > 0 ? (s / n) / Math.sqrt(variance / n) : null;
  if (!Number.isInteger(stageId) || stageId < 0 || stageId >= STAGES.length) throw Error('Unknown Vault stage');
  const stage = STAGES[stageId];
  const looksTaken = Number(looks);
  const nextLook = looksTaken >= 2 ? null : looksTaken === 0
    ? { look: 1, roundsRequired: policy.tier1Rounds, eventRoundsRequired: policy.tier1MinEvents, tThreshold: policy.tier1ZX1000 / 1000, capIfPassedPct: percent(policy.tier1CapBps) }
    : { look: 2, roundsRequired: policy.tier2Rounds, eventRoundsRequired: policy.tier2MinEvents, tThreshold: policy.tier2ZX1000 / 1000, capIfPassedPct: 100 };

  // Why the agent can or cannot add risk right now, in the order the contract checks.
  const blockers: string[] = [];
  if (paused) blockers.push('금고가 일시정지 상태입니다. 소유자가 정지를 풀어야 합니다.');
  if (stage === 'Halted') blockers.push('예측 성적이 관리 한계를 넘어 에이전트가 정지되었습니다. 보유 자산을 줄이는 거래만 가능하며 소유자가 재심사를 시작해야 합니다.');
  if (open) blockers.push('라운드가 열려 있습니다. 에이전트는 라운드를 확정한 뒤 다음 예측을 내기 전에만 거래할 수 있습니다.');
  if (stage === 'Unqualified' && cap === 0n) blockers.push('자격 심사를 통과하지 못했고 수습 한도가 0입니다.');
  const notes: string[] = [];
  if (stage === 'Unqualified' && cap > 0n) notes.push(`자격 심사 전이므로 수습 한도(${usdt(cap)} USDT)까지만 거래할 수 있습니다.`);
  if (nextLook) notes.push(`다음 심사는 채점된 라운드 ${nextLook.roundsRequired}개와 가격이 움직인 라운드 ${nextLook.eventRoundsRequired}개가 쌓인 뒤 t 통계량이 ${nextLook.tThreshold} 이상이어야 통과합니다.`);

  return {
    status: 'OK' as const, chainId: mainnet.id, vault, owner, agent, stage, paused: Boolean(paused),
    canAddRiskNow: blockers.length === 0 && cap > 0n, blockers, notes,
    record: { scoredRounds: n, roundsWithPriceMove: Number(events), looksTaken, meanScoreDiff: n ? s / n : null, tStatistic,
      scoreDefinition: '기준선의 Brier 점수에서 에이전트의 Brier 점수를 뺀 값입니다. 양수이면 에이전트가 기준선보다 낫습니다.' },
    nextLook,
    controlChart: cusumLimit > 0n ? { cusum: Number(cusum) / SCORE_SCALE, limit: Number(cusumLimit) / SCORE_SCALE } : null,
    tradeCapUsdt: usdt(cap), tradeCapRaw: String(cap), vaultValueUsdt: usdt(nav), vaultValueRaw: String(nav), roundCount: Number(rounds), hasOpenRound: Boolean(open),
    baselineForecastPct: { down: percent(baseline[0]), flat: percent(baseline[1]), up: percent(baseline[2]) },
    policy: { roundHours: policy.horizon / 3600, twapMinutes: policy.twapWindow / 60, deadbandTicks: policy.deadbandTicks,
      probationCapPct: percent(policy.probationCapBps), tier1CapPct: percent(policy.tier1CapBps) },
    source: 'Gongjeong QCVault · HashKey Mainnet', queriedAt: new Date().toISOString()
  };
}

export async function readVaultRounds(vault: Address, limit: number, client: VaultClient = vaultClient) {
  const count = Number(await client.readContract({ address: vault, abi: qcVaultAbi, functionName: 'roundCount' }) as bigint);
  const first = Math.max(0, count - limit);
  const raw = await Promise.all(Array.from({ length: count - first }, (_, i) =>
    client.readContract({ address: vault, abi: qcVaultAbi, functionName: 'getRound', args: [BigInt(first + i)] }) as Promise<{
      startTime: number; startTick: number; endTick: number; status: number; outcome: number; traded: boolean; scoreDiff: bigint;
      forecast: readonly number[]; baseline: readonly number[]; rationaleHash: string }>));
  const pct = (v: readonly number[]) => ({ down: percent(v[0]), flat: percent(v[1]), up: percent(v[2]) });
  return {
    status: 'OK' as const, chainId: mainnet.id, vault, roundCount: count,
    rounds: raw.map((r, i) => {
      const state = ROUND_STATUS[Number(r.status)] ?? 'Unknown';
      const settled = state === 'Scored';
      return { id: first + i, startedAt: new Date(Number(r.startTime) * 1000).toISOString(), state,
        outcome: settled ? OUTCOMES[Number(r.outcome)] : null, forecastPct: pct(r.forecast), baselinePct: pct(r.baseline),
        scoreDiff: settled || state === 'Forfeited' ? Number(r.scoreDiff) / SCORE_SCALE : null,
        tickChange: settled ? Number(r.endTick) - Number(r.startTick) : null, rationaleHash: r.rationaleHash };
    }).reverse(),
    source: 'Gongjeong QCVault · HashKey Mainnet', queriedAt: new Date().toISOString()
  };
}
