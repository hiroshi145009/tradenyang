import { open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getAddress, isAddressEqual, zeroAddress, type Address } from 'viem';
import { z } from 'zod';
import { configuredVault, observeVault, type VaultRpc } from './qc-vault.js';

const missingVault = { status: 'UNCONFIGURED', deployment: 'UNCONFIGURED', chainId: 177,
  reason: '공개된 메인넷 배포 주소가 설정되지 않았습니다. 실시간 자격과 거래 한도는 조회할 수 없습니다.' } as const;
const invalidVault = { status: 'UNAVAILABLE', code: 'INVALID_VAULT_CONFIGURATION', reason: '설정된 금고 주소를 확인해 주세요.' } as const;

export async function vaultObservation(address?: string, limit?: number, env = process.env, rpc?: VaultRpc) {
  try {
    const vault = address ? getAddress(address) : configuredVault(env);
    if (!vault) return env.QC_VAULT_ADDRESS ? invalidVault : missingVault;
    if (isAddressEqual(vault, zeroAddress)) return invalidVault;
    return await observeVault(vault, limit, rpc);
  } catch {
    return { status: 'UNAVAILABLE', code: 'VAULT_READ_FAILED', chainId: 177,
      reason: '금고의 체인·풀·상태를 최신 블록에서 확인할 수 없습니다.' } as const;
  }
}

const timestamp = z.number().int().positive().max(20_000_000_000);
const units = z.string().regex(/^\d{1,78}$/);
const hash = z.string().regex(/^0x[\da-fA-F]{64}$/);
const publicCodes = new Set([
  'TRADE_CONFIRMED', 'VAULT_REVERTED', 'SUBMISSION_UNKNOWN', 'SUBMISSION_IN_PROGRESS', 'TRADING_DISABLED', 'VAULT_PAUSED',
  'ROUND_OPEN', 'UNSUPPORTED_ORIENTATION', 'REFERENCE_UNAVAILABLE', 'STALE_REFERENCE', 'STALE_FORECAST', 'HOLD_POSITION', 'NO_SIGNAL',
  'ZERO_CAP', 'NO_BALANCE', 'ZERO_AMOUNT', 'UNSUPPORTED_CHAIN', 'INVALID_TWAP', 'INVALID_PREFLIGHT_ENDPOINT',
  'PREFLIGHT_UNAVAILABLE', 'PREFLIGHT_REJECTED', 'QUOTE_MISMATCH', 'INVALID_MINIMUM', 'INVALID_QUOTE_BLOCK', 'INVALID_QUOTE_TIME',
  'QUOTE_CHAIN_MISMATCH', 'QUOTE_EXPIRED', 'INVALID_QUOTE', 'VAULT_SIMULATION_FAILED', 'SIGNER_UNAVAILABLE', 'GAS_UNAVAILABLE',
  'DATA_UNAVAILABLE', 'PRICE_IMPACT_LIMIT', 'TRADE_SIZE_LIMIT', 'SLIPPAGE_LIMIT', 'STALE_BLOCK', 'QUOTE_UNAVAILABLE',
  'TWAP_MINIMUM_UNMET', 'ROUTE_MISMATCH', 'INVALID_AMOUNT', 'UNVERIFIED_MARKET', 'NO_ACTIVE_LIQUIDITY', 'MARKET_DATA_UNAVAILABLE'
]);
const code = z.string().transform(value => publicCodes.has(value) ? value : 'UNKNOWN_REASON');
const bps = z.number().int().min(0).max(10000);
const number = z.number().finite();
const score = z.object({ down: bps, flat: bps, up: bps }).refine(p => p.down + p.flat + p.up === 10000);
const preflight = z.object({ status: z.enum(['PASSED', 'REJECTED']), code: code.optional(), blockNumber: units.optional(),
  blockHash: hash.optional(), quotedAt: timestamp.optional(), expiresAt: timestamp.optional(), expectedOutRaw: units.optional(),
  minimumOutRaw: units.optional(), quoterMinimumOutRaw: units.optional(), twapMinimumOutRaw: units.optional(),
  totalImpactPct: number.nullish(), feePct: number.optional(), slippageToleranceBps: bps.optional() });
// Project only defined public fields. Never pass through node errors, URLs, raw receipts or credentials.
const decisionRecord = z.object({ schemaVersion: z.literal(1), chainId: z.literal(177),
  vaultAddress: z.string().regex(/^0x[\da-fA-F]{40}$/), roundId: z.number().int().nonnegative().nullable(),
  recordedAt: timestamp, marketTimestamp: timestamp.nullable(), marketBlock: units.nullable(), forecastBps: score.nullable(),
  referenceSource: z.enum(['kucoin', 'override', 'unavailable']).nullable(), referenceTimestamp: timestamp.nullish(), gapTicks: number.nullable(),
  stage: z.enum(['Unqualified', 'Tier1', 'Tier2', 'Halted']).nullable(), paused: z.boolean().nullable(), tradeCapBaseRaw: units.nullable(),
  tradingEnabled: z.boolean(), signal: z.enum(['buy', 'sell', 'hold']).nullable(), amountInRaw: units.nullable(),
  status: z.enum(['HELD', 'BLOCKED', 'CONFIRMED', 'FAILED', 'SUBMISSION_UNKNOWN']),
  reasonCode: code, preflight: preflight.nullable(), sent: z.boolean().nullable(), transactionHash: hash.nullable(),
  rationaleHash: hash.optional()
});
const defaultRecord = fileURLToPath(new URL('../../../vault/data/decision.json', import.meta.url));

export async function agentDecision(env = process.env, now = Date.now()) {
  let vault: Address | null;
  try { vault = configuredVault(env); } catch { return invalidVault; }
  if (!vault || isAddressEqual(vault, zeroAddress)) return env.QC_VAULT_ADDRESS ? invalidVault : missingVault;
  let file;
  try {
    file = await open(env.VAULT_DECISION_FILE || defaultRecord, 'r');
    const buffer = Buffer.alloc(16385);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (!bytesRead || bytesRead === buffer.length) throw Error('Invalid record size');
    const d = decisionRecord.parse(JSON.parse(buffer.toString('utf8', 0, bytesRead)));
    if (!isAddressEqual(getAddress(d.vaultAddress), vault) || d.recordedAt > now / 1000 + 5 ||
      (d.marketTimestamp != null && d.marketTimestamp > d.recordedAt + 5) ||
      (d.status === 'CONFIRMED' && (!d.sent || !d.transactionHash || d.preflight?.status !== 'PASSED')) ||
      ((d.status === 'HELD' || d.status === 'BLOCKED') && (d.sent !== false || d.transactionHash))) throw Error('Inconsistent record');
    return { status: 'OK', source: 'Gongjeong agent decision record', decision: d,
      stale: now / 1000 - d.recordedAt > 7200, queriedAt: new Date(now).toISOString() } as const;
  } catch {
    return { status: 'UNAVAILABLE', code: 'DECISION_UNAVAILABLE', reason: '해당 금고에 대해 확인할 수 있는 에이전트 판단 기록이 없습니다.' } as const;
  } finally { await file?.close(); }
}
