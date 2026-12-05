import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { createMcpHandler, mcpConfig } from '../src/mcp/http.js';
import { fixture } from './fixtures/market.js';

async function endpoint(t: TestContext, env: NodeJS.ProcessEnv = {}, read?: Parameters<typeof createMcpHandler>[1]) {
  const server = createServer(createMcpHandler(mcpConfig(env), read));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
}

const walletA = '0x1111111111111111111111111111111111111111';
const walletB = '0x2222222222222222222222222222222222222222';
const credentialMap = JSON.stringify({ [walletA]: 'wallet-a-fixture', [walletB]: 'wallet-b-fixture' });

test('wallet credential configuration rejects ambiguous identities without including secrets in errors', () => {
  const token = 'sensitive-config-fixture';
  const invalid = [
    '{', 'null', '[]', '{"invalid":"value"}', JSON.stringify({ [walletA]: false }),
    JSON.stringify({ [walletA]: token + ' ' }), JSON.stringify({ [walletA]: token, [walletB]: token }),
    `{"${walletA}":"first","${walletA}":"second"}`,
    JSON.stringify({ '0x0000000000000000000000000000000000000000': token })
  ];
  for (const config of invalid) {
    assert.throws(() => mcpConfig({ MCP_WALLET_CREDENTIALS: config }), error =>
      error instanceof Error && !error.message.includes(token));
  }
  assert.throws(() => mcpConfig({ MCP_BEARER_TOKEN: token, MCP_WALLET_CREDENTIALS: JSON.stringify({ [walletA]: token }) }), /unique/);
});

test('the official Streamable HTTP client initializes, discovers tools and calls the read-only service', async t => {
  const url = await endpoint(t);
  const client = new Client({ name: 'integration-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(url);
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.name, 'tradenyang');
    assert.equal(transport.sessionId, undefined);
    const { tools } = await client.listTools();
    for (const name of ['get_capabilities', 'discover_pools', 'analyze_pool', 'compare_swap_quotes']) {
      assert.equal(tools.find(tool => tool.name === name)?.inputSchema.type, 'object');
    }
    assert.ok(tools.every(tool => tool.annotations?.readOnlyHint));
    assert.ok(!tools.some(tool => tool.name === 'analyze_wallet_portfolio'));
    const wallet = await client.callTool({ name: 'analyze_wallet_portfolio', arguments: {} });
    assert.equal(wallet.isError, true);
    assert.match(JSON.stringify(wallet.content), /not found/i);
    const capabilities = await client.callTool({ name: 'get_capabilities', arguments: {} });
    assert.ok(!capabilities.isError && capabilities.structuredContent);
    const incomplete = await client.callTool({ name: 'compare_swap_quotes', arguments: {} });
    assert.equal(incomplete.structuredContent?.status, 'NEEDS_CLARIFICATION');
  } finally {
    await client.close();
  }
});

test('explicit production access and an HTTPS public authority are required', () => {
  assert.throws(() => mcpConfig({ NODE_ENV: 'production' }), /MCP_ACCESS/);
  assert.throws(() => mcpConfig({ NODE_ENV: 'production', MCP_ACCESS: 'public' }), /MCP_PUBLIC_ORIGIN/);
  assert.throws(() => mcpConfig({ NODE_ENV: 'production', MCP_ACCESS: 'public', MCP_PUBLIC_ORIGIN: 'http://example.org' }), /HTTPS/);
  assert.throws(() => mcpConfig({ MCP_ACCESS: 'bearer' }), /MCP_BEARER_TOKEN/);
});

test('the production reverse proxy must preserve the public Host, including on bearer instances', async t => {
  const url = await endpoint(t, { NODE_ENV: 'production', MCP_PUBLIC_ORIGIN: 'https://mcp.example.org',
    MCP_ACCESS: 'bearer', MCP_BEARER_TOKEN: 'integration-fixture', MCP_ALLOWED_ORIGINS: 'https://dashboard.example.org' });
  function post(headers: Record<string, string>) {
    return new Promise<number | undefined>((resolve, reject) => {
      const req = request(url, { method: 'POST', headers: {
        Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', ...headers
      } }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.once('error', reject);
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    });
  }
  const host = { Host: 'mcp.example.org' };
  const credential = { Authorization: 'Bearer integration-fixture' };
  assert.equal(await post({ ...host, ...credential, Origin: 'https://dashboard.example.org' }), 200);
  assert.equal(await post({ Host: 'mcp.example.org:443', ...credential }), 200);
  assert.equal(await post({ ...host, Origin: 'https://mcp.example.org' }), 401);
  assert.equal(await post({ ...host, ...credential, Origin: 'https://mcp.example.org.test' }), 403);
  assert.equal(await post({ ...credential, 'X-Forwarded-Host': 'mcp.example.org' }), 403);
});

test('the HTTP boundary checks browser Origin and bearer credentials on every request', async t => {
  const url = await endpoint(t, { MCP_ACCESS: 'bearer', MCP_BEARER_TOKEN: 'integration-fixture', MCP_ALLOWED_ORIGINS: 'https://dashboard.example.org' });
  const options = { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } };
  assert.equal((await fetch(url, options)).status, 401);
  assert.equal((await fetch(url, { ...options, headers: { ...options.headers, Origin: 'https://unknown.example.org' } })).status, 403);
  const preflight = await fetch(url, { method: 'OPTIONS', headers: { Origin: 'https://dashboard.example.org' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://dashboard.example.org');
  const client = new Client({ name: 'authorized-test-client', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: 'Bearer integration-fixture' } } }));
    const { tools } = await client.listTools();
    assert.ok(tools.find(tool => tool.name === 'analyze_wallet_portfolio')?.annotations?.readOnlyHint);
    assert.ok(!tools.some(tool => ['prepare_trade', 'get_trade_status'].includes(tool.name)));
    const forbidden = await client.callTool({ name: 'prepare_trade', arguments: {} });
    assert.equal(forbidden.isError, true);
  } finally {
    await client.close();
  }
});

test('wallet bearer credentials isolate trade drafts across HTTP requests on a public instance', async t => {
  const { snapshot } = fixture();
  const url = await endpoint(t, { MCP_ACCESS: 'public', MCP_WALLET_CREDENTIALS: credentialMap }, async () => snapshot);
  const wrong = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer unknown' } });
  assert.equal(wrong.status, 401);
  const clients: Client[] = [];
  const connect = async (token?: string) => {
    const client = new Client({ name: 'wallet-scope-test', version: '1' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {} } }));
    return client;
  };
  try {
    const [guest, first, second] = await Promise.all([connect(), connect('wallet-a-fixture'), connect('wallet-b-fixture')]);
    const guestTools = (await guest.listTools()).tools;
    assert.ok(!guestTools.some(tool => ['get_trade_status', 'prepare_trade', 'analyze_wallet_portfolio'].includes(tool.name)));
    for (const name of ['prepare_trade', 'get_trade_status']) {
      const denied = await guest.callTool({ name, arguments: {} });
      assert.equal(denied.isError, true);
    }
    const firstTools = (await first.listTools()).tools.map(tool => tool.name);
    for (const name of ['get_trade_status', 'prepare_trade', 'analyze_wallet_portfolio']) assert.ok(firstTools.includes(name));
    const args = { chainId: 177, tokenIn: 'USDT', tokenOut: 'WHSK', amountIn: '100', slippageToleranceBps: 50 };
    const intent = (await first.callTool({ name: 'analyze_trade_intent', arguments: { intent: 'direct_order', tokenIn: 'USDT',
      tokenOut: 'WHSK', amountIn: '100', slippageToleranceBps: 50 } }, CallToolResultSchema)).structuredContent!;
    assert.equal(intent.status, 'QUOTED');
    assert.equal(intent.nextTool, 'prepare_trade');
    assert.deepEqual(intent.arguments, args);
    const prepared = (await first.callTool({ name: 'prepare_trade', arguments: intent.arguments as typeof args }, CallToolResultSchema)).structuredContent!;
    assert.equal(prepared.status, 'PREPARED');
    assert.equal(prepared.liveExecution, false);
    assert.equal(typeof prepared.tradeId, 'string');
    const statusCall = { name: 'get_trade_status', arguments: { tradeId: prepared.tradeId } };
    const own = (await first.callTool(statusCall, CallToolResultSchema)).structuredContent!;
    assert.equal(own.status, 'PREPARED');
    const other = (await second.callTool(statusCall, CallToolResultSchema)).structuredContent!;
    assert.equal(other.status, 'NOT_FOUND');
    assert.ok(!JSON.stringify(other).includes(walletA));
  } finally {
    await Promise.all(clients.map(client => client.close()));
  }
});

test('a stateless endpoint bounds request size, method and frequency', async t => {
  const url = await endpoint(t);
  for (const method of ['GET', 'DELETE']) assert.equal((await fetch(url, { method })).status, 405);
  const post = (body: string) => fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
  assert.equal((await post(' '.repeat(40_000))).status, 413);
  assert.equal((await post('[]')).status, 400);
  for (let i = 0; i < 58; i++) assert.equal((await post('{')).status, 400);
  const limited = await post('{');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) >= 1);
});
