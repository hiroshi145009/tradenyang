import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { getAddress } from 'viem';
import { z } from 'zod';
import { configuredVault, readVaultRounds, readVaultStatus, vaultClient, type VaultClient } from '../vault/qc-vault.js';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const vaultAddress = z.string().regex(/^0x[\da-fA-F]{40}$/).describe('Gongjeong QCVault address on HashKey Mainnet. Omit to use the configured vault.').optional();

function result(value: Record<string, unknown>, isError = false): CallToolResult {
  return { ...(isError && { isError }), structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
}

/** Read-only tools for the Gongjeong vault: the on-chain execution and risk layer that pairs with this service. */
export function registerVaultTools(server: McpServer, client: VaultClient = vaultClient, env: NodeJS.ProcessEnv = process.env) {
  const resolve = (value: string | undefined) => value ? getAddress(value) : configuredVault(env);
  const guard = async (address: string | undefined, action: (vault: `0x${string}`) => Promise<Record<string, unknown>>) => {
    const vault = resolve(address);
    if (!vault) return result({ status: 'NEEDS_CLARIFICATION', missingFields: ['vaultAddress'],
      nextQuestion: '조회할 Gongjeong 금고 주소를 알려주세요.', suggestedOptions: [] });
    try { return result(await action(vault)); }
    catch (error) {
      return result({ status: 'UNAVAILABLE', code: 'VAULT_READ_FAILED', vault,
        reason: error instanceof Error ? error.message.split('\n')[0] : 'unknown error', queriedAt: new Date().toISOString() }, true);
    }
  };

  server.registerTool('get_agent_vault_status', {
    description: 'Gongjeong 금고의 온체인 상태를 조회합니다. 에이전트의 자격 단계, 예측 성적(t 통계량), 현재 거래 한도, 금고 가치와 지금 거래할 수 없는 이유를 반환합니다. 읽기 전용입니다.',
    annotations: readOnly, inputSchema: z.object({ vaultAddress }).strict()
  }, args => guard(args.vaultAddress, vault => readVaultStatus(vault, client)));

  server.registerTool('get_agent_vault_rounds', {
    description: 'Gongjeong 금고에 기록된 최근 예측 라운드를 조회합니다. 라운드별 예측 확률, 기준선, 결과와 점수 차를 최신순으로 반환합니다. 읽기 전용입니다.',
    annotations: readOnly, inputSchema: z.object({ vaultAddress, limit: z.number().int().min(1).max(50).default(10) }).strict()
  }, args => guard(args.vaultAddress, vault => readVaultRounds(vault, args.limit, client)));
}
