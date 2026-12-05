import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { agentDecision, vaultObservation } from '../vault/agent-observations.js';
import type { VaultRpc } from '../vault/qc-vault.js';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const vaultAddress = z.string().regex(/^0x[\da-fA-F]{40}$/).describe('Gongjeong QCVault address on HashKey Mainnet. Omit to use the configured vault.').optional();

function result(value: Record<string, unknown>, isError = false): CallToolResult {
  return { ...(isError && { isError }), structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
}

/** Read-only tools for the Gongjeong vault: the on-chain execution and risk layer that pairs with this service. */
export function registerVaultTools(server: McpServer, rpc?: VaultRpc, env: NodeJS.ProcessEnv = process.env) {
  async function observe(address?: string, limit?: number) {
    const value = await vaultObservation(address, limit, env, rpc);
    return result(value, value.status === 'UNAVAILABLE');
  }

  server.registerTool('get_agent_vault_status', {
    description: 'Gongjeong 금고의 온체인 상태를 조회합니다. 에이전트의 자격 단계, 예측 성적(t 통계량), 현재 거래 한도, 금고 가치와 지금 거래할 수 없는 이유를 반환합니다. 읽기 전용입니다.',
    annotations: readOnly, inputSchema: z.object({ vaultAddress }).strict()
  }, args => observe(args.vaultAddress));

  server.registerTool('get_agent_vault_rounds', {
    description: 'Gongjeong 금고에 기록된 최근 예측 라운드를 조회합니다. 라운드별 예측 확률, 기준선, 결과와 점수 차를 최신순으로 반환합니다. 읽기 전용입니다.',
    annotations: readOnly, inputSchema: z.object({ vaultAddress, limit: z.number().int().min(1).max(50).default(10) }).strict()
  }, args => observe(args.vaultAddress, args.limit));

  server.registerTool('get_agent_decision', {
    description: '왜 매수하거나 보류했는지 설정된 Gongjeong 금고의 최근 판단 기록을 읽습니다. 당시 확률·시장 시각·가격 괴리·권한·사전검사·전송 증거를 설명하고 오래되거나 없는 기록은 명시하세요.',
    annotations: readOnly, inputSchema: z.object({}).strict()
  }, async () => result(await agentDecision(env)));
}
