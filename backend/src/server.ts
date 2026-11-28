import { createServer } from 'node:http';
import { failure, getAnalysis } from './market-data/liquidity.js';

const port = Number(process.env.PORT ?? 3001);
createServer(async (req, res) => {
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
  res.end(JSON.stringify(healthy ? { status: 'ok', mode: 'mock' } : { error: 'Not found' }));
}).listen(port, '127.0.0.1', () => console.log('AgentVault API listening on port', port));
