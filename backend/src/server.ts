import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 3001);
createServer((req, res) => {
  const healthy = req.method === 'GET' && req.url === '/health';
  res.writeHead(healthy ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(healthy ? { status: 'ok', mode: 'mock' } : { error: 'Not found' }));
}).listen(port, '127.0.0.1', () => console.log('AgentVault API listening on port', port));
