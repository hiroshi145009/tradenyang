import { createServer } from 'node:http';
import { failure, getAnalysis } from './market-data/liquidity.js';
import { createMcpHandler, mcpConfig } from './mcp/http.js';
import { handlePoolApi } from './pool-api.js';
import { agentDecision, vaultObservation } from './vault/agent-observations.js';
import { handleAgentPreflight } from './preflight-api.js';

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST || '127.0.0.1';
const handleMcp = createMcpHandler(mcpConfig(process.env));
createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, async (req, res) => {
  if (req.url === '/mcp') return handleMcp(req, res);
  if (req.url === '/api/agent/preflight') return handleAgentPreflight(req, res);
  if (req.url === '/api/agent/status' || req.url === '/api/agent/decision') {
    if (req.method !== 'GET') { res.writeHead(405, { Allow: 'GET' }).end(); return; }
    const data = req.url.endsWith('/status') ? await vaultObservation() : await agentDecision();
    res.writeHead(data.status === 'UNAVAILABLE' ? 503 : 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
    return;
  }
  if (/^\/api\/pools(?:$|[/?])/.test(req.url ?? '')) return handlePoolApi(req, res);
  const route = req.url?.match(/^\/api\/liquidity\/(pool|depth|distribution)(\?refresh=1)?$/);
  const section = route?.[1];
  if (req.method === 'GET' && (section === 'pool' || section === 'depth' || section === 'distribution')) {
    try {
      const data = (await getAnalysis(Boolean(route?.[2])))[section];
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    } catch (error) {
      const reason = failure(error);
      res.writeHead(reason === 'RPC rate limit' ? 429 : 503, { 'Content-Type': 'application/json', 'Retry-After': '15' });
      res.end(JSON.stringify({ error: reason, source: 'HSKSwap · HashKey Mainnet', queriedAt: new Date().toISOString(), block: null }));
    }
    return;
  }
  const healthy = req.method === 'GET' && req.url === '/health';
  res.writeHead(healthy ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(healthy ? { status: 'ok', mode: 'mock', executionMode: 'mock', marketData: 'mainnet-read-only', mcp: '/mcp' } : { error: 'Not found' }));
}).listen(port, host, () => console.log('TradeNyang API and MCP listening on port', port));
