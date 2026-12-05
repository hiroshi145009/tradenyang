import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { registerTools } from './tools.js';
import { configureAccess } from './access.js';
import { TradeDraftStore } from '../execution/trade-drafts.js';

function originValue(value: string, requireHttps: boolean) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || (requireHttps && url.protocol !== 'https:') ||
      url.username || url.password || url.host.includes('*') || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Set MCP origin values to exact web origins. Production requires HTTPS.');
  }
  return url.origin;
}

export function mcpConfig(env: NodeJS.ProcessEnv) {
  const production = env.NODE_ENV === 'production';
  const authenticate = configureAccess(env);
  if (production && !env.MCP_PUBLIC_ORIGIN) throw new Error('Set MCP_PUBLIC_ORIGIN to the HTTPS service origin.');
  const origin = env.MCP_PUBLIC_ORIGIN ? originValue(env.MCP_PUBLIC_ORIGIN, production) : undefined;
  const browserOrigins = new Set((env.MCP_ALLOWED_ORIGINS || '').split(',').map(s => s.trim())
    .filter(Boolean).map(value => originValue(value, production)));
  return { origin, browserOrigins, authenticate };
}

function errorResponse(res: ServerResponse, status: number, message: string, code = -32000) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }));
}

const maxBytes = 32 * 1024;

// A single message per POST keeps the HTTP request quota aligned with tool calls.
async function readMessage(req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.from(part);
    size += chunk.length;
    if (size > maxBytes) {
      res.setHeader('Connection', 'close');
      errorResponse(res, 413, 'MCP request exceeds 32 KiB.');
      return;
    }
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    errorResponse(res, 400, 'Expected one JSON-RPC message per POST.', -32600);
  } catch {
    errorResponse(res, 400, 'Invalid JSON.', -32700);
  }
}

export function createMcpHandler(config: ReturnType<typeof mcpConfig>, read?: Parameters<typeof registerTools>[1]) {
  const store = new TradeDraftStore();
  const peerCounts = new Map<string, number>();
  let windowEnd = 0;
  let requests = 0;
  let active = 0;
  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Cache-Control', 'no-store');
    const localPort = req.socket.localPort;
    const serviceOrigins = config.origin ? [config.origin] :
      ['127.0.0.1', 'localhost', '[::1]'].map(host => new URL(`http://${host}:${localPort}`).origin);
    const authority = req.headers.host?.toLowerCase();
    const knownHost = serviceOrigins.some(origin => {
      const url = new URL(origin);
      const defaultPort = url.protocol === 'https:' ? 443 : 80;
      return authority === url.host || (!url.port && authority === `${url.host}:${defaultPort}`);
    });
    if (!knownHost) {
      return errorResponse(res, 403, 'Unrecognized MCP host.');
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!serviceOrigins.includes(origin) && !config.browserOrigins.has(origin)) return errorResponse(res, 403, 'Unrecognized browser origin.');
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version, Accept' }).end();
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      return errorResponse(res, 405, 'Use POST for this stateless MCP service.');
    }
    const now = Date.now();
    if (now >= windowEnd) {
      windowEnd = now + 60_000;
      requests = 0;
      peerCounts.clear();
    }
    const peer = req.socket.remoteAddress ?? 'unknown';
    const count = peerCounts.get(peer) ?? 0;
    if (count >= 60 || requests >= 240 || active >= 12) {
      res.setHeader('Retry-After', active >= 12 ? '1' : Math.ceil((windowEnd - now) / 1000));
      return errorResponse(res, 429, 'MCP request limit reached.');
    }
    requests++;
    peerCounts.set(peer, count + 1);
    const principal = config.authenticate(req.headers.authorization);
    if (!principal || (req.headersDistinct.authorization?.length ?? 0) > 1) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="TradeNyang MCP"');
      return errorResponse(res, 401, 'Bearer authentication required.');
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return errorResponse(res, 415, 'Use application/json.');
    }
    active++;
    try {
      const message = await readMessage(req, res);
      if (!message || res.destroyed) return;
      // Each POST has a fresh SDK server. There are no user sessions or resumable streams.
      const server = new McpServer({ name: 'tradenyang', version: '1.0.0' }, {
        instructions: '사용자의 거래 요청은 analyze_trade_intent로 일회성 교환과 금고 운용 전략을 구분하고, 빠진 조건을 물어보세요. prepare_trade는 인증 지갑의 만료되는 초안을 만듭니다. 금고의 현재 자격은 get_agent_vault_status, 실제 판단 사유는 get_agent_decision으로 확인하세요. 과거 리플레이와 실시간 기록을 구분하고 출처와 블록 또는 관측 시각을 알려주세요. MCP로 자금을 이동하거나 Gongjeong 에이전트의 자동 실행을 켤 수 없습니다.'
      });
      const tradeContext = principal.scope === 'wallet' ? { owner: principal.owner, store } : undefined;
      registerTools(server, read, principal.scope !== 'public', tradeContext);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.once('close', () => { void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, message);
    } catch {
      if (!res.headersSent && !res.destroyed) errorResponse(res, 500, 'MCP request could not be completed.', -32603);
    } finally {
      active--;
    }
  };
}
