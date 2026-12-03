import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { analysisConfig } from '../blockchain/hskSwap.js';

async function main() {
  const url = new URL(process.env.MCP_URL || 'http://127.0.0.1:3001/mcp');
  const token = process.env.MCP_BEARER_TOKEN;
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use a clean HTTPS MCP URL or a loopback HTTP URL.');
  }
  const client = new Client({ name: 'tradenyang-demo', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { redirect: 'error', headers: token ? { Authorization: `Bearer ${token}` } : {} }
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    console.log('Discovered tools', tools.map(tool => tool.name).join(', '));
    const chainId = analysisConfig.chain.id;
    const calls = [
      { name: 'get_capabilities', arguments: {} },
      { name: 'discover_pools', arguments: { chainId, sortBy: 'liquidity', limit: 5 } },
      { name: 'analyze_pool', arguments: { chainId, poolAddress: analysisConfig.pool, analysisMode: 'swap' } },
      { name: 'compare_swap_quotes', arguments: { chainId, tokenIn: 'USDT', tokenOut: 'WHSK', amountIn: '1000', slippageToleranceBps: 50 } },
      { name: 'plan_portfolio', arguments: { chainId, objective: 'low_risk', budget: '1000', budgetToken: 'USDT' } }
    ];
    for (const call of calls) {
      const result = await client.callTool(call, undefined, { timeout: 180_000 });
      const payload = result.structuredContent;
      console.log(call.name, JSON.stringify(payload ?? result.content, null, 2));
      if (result.isError || !payload || typeof payload !== 'object' || !('status' in payload) || payload.status !== 'OK') {
        process.exitCode = 1;
      }
    }
  } finally {
    await client.close();
  }
}

main().catch(() => {
  console.error('MCP demo could not finish. Check the endpoint, access settings and server availability.');
  process.exitCode = 1;
});
