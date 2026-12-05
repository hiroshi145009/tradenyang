import { createServer } from 'node:http';
import { createPublicClient, getAddress, http, isAddress } from 'viem';
import { readVerifiedPoolSnapshot, type MarketSnapshot, type PoolDeployment } from '../../../backend/src/market-data/liquidity.js';
import { handleAgentPreflight } from '../../../backend/src/preflight-api.js';

// Only the Anvil E2E script starts this adapter. No live-server configuration selects it.
const rpcUrl = new URL(process.env.HSK_RPC!);
if (rpcUrl.protocol !== 'http:' || rpcUrl.hostname !== '127.0.0.1' || rpcUrl.username || rpcUrl.password || rpcUrl.search)
  throw Error('The fixture requires a loopback Anvil RPC.');
function address(name: string) {
  const value = process.env[name];
  if (!value || !isAddress(value)) throw Error('Missing fixture address: ' + name);
  return getAddress(value);
}
const rpc = createPublicClient({ transport: http(rpcUrl.href, { retryCount: 0 }) });
const WHSK = address('ASSET'), USDT = address('BASE_TOKEN');
const deployment: PoolDeployment = { chain: { id: 31337, tokens: { WHSK, USDT } }, pool: address('POOL'),
  factory: address('FACTORY'), router: address('ROUTER'), quoter: address('QUOTER'),
  base: { address: WHSK }, quote: { address: USDT }, fee: 3000, sizes: [], radius: 0, source: 'Anvil Uniswap V3 fixture' };
const starts = new WeakMap<MarketSnapshot, number>();
async function read() {
  const [chainId, block] = await Promise.all([rpc.getChainId(), rpc.getBlock({ blockTag: 'latest' })]);
  if (chainId !== 31337) throw Error('Unexpected fixture network.');
  const started = performance.now();
  const snapshot = await readVerifiedPoolSnapshot(deployment.pool, { chainId, number: block.number, hash: block.hash, timestamp: block.timestamp }, deployment, rpc);
  starts.set(snapshot, started);
  return snapshot;
}
const context = { ...deployment, clock: (snapshot: MarketSnapshot) =>
  Date.parse(snapshot.pool.blockTime) + performance.now() - starts.get(snapshot)! };
createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200).end(); return; }
  if (req.url !== '/api/agent/preflight') { res.writeHead(404).end(); return; }
  void handleAgentPreflight(req, res, read, context);
}).listen(Number(process.env.PREFLIGHT_PORT), '127.0.0.1');
