import { createPublicClient, decodeEventLog, getAddress, http, isAddressEqual, parseAbiItem, toEventSelector, type Address, type Hash, type Hex } from 'viem';
import { analysisConfig as cfg } from '../blockchain/hskSwap.js';
import type { MarketBlock } from './liquidity.js';

export const catalogRpc = createPublicClient({ cacheTime: 0,
  transport: http(cfg.chain.rpcUrl, { timeout: 10000, retryCount: 1, batch: { batchSize: 4, wait: 5 } }) });
export const graphUrl = 'https://graphnode.hashkeychain.net/subgraphs/name/hskswap';
const explorer = 'https://hsk.blockscout.com/api/v2';
const maxIndexPages = 200;
export const maxCatalogPools = 5000;
const created = parseAbiItem('event PoolCreated(address indexed token0,address indexed token1,uint24 indexed fee,int24 tickSpacing,address pool)');
export type Candidate = { address: Address; token0: Address; token1: Address; fee: number; created: bigint };
export type GraphPool = { id: string; token0: { id: string }; token1: { id: string }; feeTier: string;
  createdAtBlockNumber: string; volumeToken0: string; volumeToken1: string };
type GraphMeta = { deployment: string; hasIndexingErrors: boolean; block: { number: number; hash: Hash } };

async function json<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(10000), redirect: 'error' });
  if (!res.ok) throw new Error('Pool index service unavailable');
  return res.json() as Promise<T>;
}
async function graph<T>(query: string, variables: Record<string, unknown> = {}) {
  const result = await json<{ data?: T; errors?: unknown[] }>(graphUrl, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  if (result.errors?.length || !result.data) throw new Error('Subgraph query unavailable');
  return result.data;
}
const metaFields = 'deployment hasIndexingErrors block { number hash }';
export async function graphAnchor(head: MarketBlock) {
  const { _meta: meta } = await graph<{ _meta: GraphMeta }>(`{ _meta { ${metaFields} } }`);
  const number = BigInt(meta.block.number);
  if (meta.hasIndexingErrors || number > head.number + 20n) throw new Error('Invalid graph head');
  const anchor = await catalogRpc.getBlock({ blockNumber: number });
  if (anchor.hash !== meta.block.hash || head.timestamp - anchor.timestamp > 120n ||
      Math.abs(Date.now() / 1000 - Number(anchor.timestamp)) > 120) throw new Error('Stale or noncanonical graph head');
  return { block: { number, timestamp: anchor.timestamp, hash: anchor.hash, chainId: cfg.chain.id }, deployment: meta.deployment };
}
export async function readGraphPools(block: { number: bigint; hash: Hash }, deployment: string) {
  const records = new Map<string, GraphPool>();
  let cursor = '0x';
  for (let page = 0; page < maxIndexPages; page++) {
    const data = await graph<{ _meta: GraphMeta; pools: GraphPool[] }>(
      `query Page($hash:Bytes!, $after:Bytes!){ _meta(block:{hash:$hash}) { ${metaFields} }
       pools(first:100, where:{id_gt:$after}, orderBy:id,orderDirection:asc,block:{hash:$hash}){
         id token0{id} token1{id} feeTier createdAtBlockNumber volumeToken0 volumeToken1 } }`,
      { hash: block.hash, after: cursor });
    if (data._meta.hasIndexingErrors || data._meta.deployment !== deployment || data._meta.block.hash !== block.hash || BigInt(data._meta.block.number) !== block.number)
      throw new Error('Graph block identity changed');
    if (data.pools.length > 100 || records.size + data.pools.length > maxCatalogPools) throw new Error('Subgraph catalog exceeds capacity');
    for (const row of data.pools) {
      if (row.id <= cursor) throw new Error('Invalid graph pagination');
      candidateFromGraph(row);
      records.set(row.id.toLowerCase(), row);
      cursor = row.id;
    }
    if (data.pools.length < 100) return records;
  }
  throw new Error('Subgraph pagination exceeds capacity');
}
export function candidateFromGraph(row: GraphPool): Candidate {
  const fee = Number(row.feeTier);
  const address = getAddress(row.id), token0 = getAddress(row.token0.id), token1 = getAddress(row.token1.id);
  if (!Number.isInteger(fee) || fee < 0 || fee >= 1e6 || !BigInt(address) || !BigInt(token0) || BigInt(token0) >= BigInt(token1))
    throw new Error('Invalid graph pool identity');
  return { address, token0, token1,
    fee, created: BigInt(row.createdAtBlockNumber) };
}

// Locate the last block at or before the time boundary. The two-second estimate
// only selects the first probe; both neighbouring timestamps verify the result.
export async function windowStart(block: MarketBlock) {
  const cutoff = block.timestamp - 86400n;
  let low = 0n, high = block.number;
  let probe = block.number > 43200n ? block.number - 43200n : 0n;
  while (low <= high) {
    const [left, right] = await Promise.all([catalogRpc.getBlock({ blockNumber: probe }), catalogRpc.getBlock({ blockNumber: probe + 1n })]);
    if (left.timestamp <= cutoff && right.timestamp > cutoff) return left;
    if (left.timestamp > cutoff) high = probe - 1n;
    else low = probe + 1n;
    probe = (low + high) / 2n;
  }
  throw new Error('24h window unavailable');
}

type LogPage = { items: { address: { hash: Address }; topics: Hex[]; data: Hex; block_number: number }[];
  next_page_params: Record<string, string | number> | null };
async function explorerHistory(cutoff: bigint) {
  const records = new Map<string, Candidate>();
  const base = `${explorer}/addresses/${cfg.factory}/logs`;
  const visited = new Set<string>();
  let url = base;
  for (;;) {
    if (visited.has(url) || visited.size >= maxIndexPages) throw new Error('Invalid or excessive explorer pagination');
    visited.add(url);
    const page = await json<LogPage>(url);
    for (const log of page.items) {
      if (!isAddressEqual(log.address.hash, cfg.factory) || log.topics[0] !== toEventSelector(created) || BigInt(log.block_number) > cutoff) continue;
      const { args } = decodeEventLog({ abi: [created], data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      records.set(args.pool.toLowerCase(), { address: args.pool, token0: args.token0, token1: args.token1,
        fee: args.fee, created: BigInt(log.block_number) });
    }
    if (records.size > maxCatalogPools) throw new Error('Factory history exceeds catalog capacity');
    if (page.next_page_params === null) return records;
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(page.next_page_params)) query.set(key, String(value));
    url = base + '?' + query.toString();
  }
}
type FactoryIndex = { number: bigint; hash: Hash; records: Map<string, Candidate> };
let baseline: FactoryIndex | undefined;
export async function indexFactory(block: MarketBlock) {
  let records: Map<string, Candidate>;
  let start: bigint;
  if (baseline && baseline.number <= block.number && block.number - baseline.number <= 5000n &&
      (await catalogRpc.getBlock({ blockNumber: baseline.number })).hash === baseline.hash) {
    records = new Map(baseline.records);
    start = baseline.number + 1n;
  } else {
    // The public RPC caps log ranges. Bootstrap with every explorer page, then
    // cover the recent overlap and any indexer lag directly from the Factory.
    const indexed = (await json<{ items: { height: number; hash: Hash }[] }>(explorer + '/blocks?type=block')).items[0];
    const number = BigInt(indexed.height);
    if ((await catalogRpc.getBlock({ blockNumber: number })).hash !== indexed.hash || block.number - number > 5000n)
      throw new Error('Explorer index is stale or noncanonical');
    const end = number < block.number ? number : block.number;
    start = end > 64n ? end - 64n : 0n;
    records = await explorerHistory(start > 0n ? start - 1n : 0n);
  }
  for (let fromBlock = start; fromBlock <= block.number; fromBlock += 500n) {
    const toBlock = fromBlock + 499n < block.number ? fromBlock + 499n : block.number;
    const logs = await catalogRpc.getLogs({ address: cfg.factory, event: created, fromBlock, toBlock, strict: true });
    for (const { args, blockNumber } of logs) records.set(args.pool.toLowerCase(), { address: args.pool,
      token0: args.token0, token1: args.token1, fee: args.fee, created: blockNumber });
  }
  if ((await catalogRpc.getBlock({ blockNumber: block.number })).hash !== block.hash) throw new Error('Factory index reorganized');
  baseline = { number: block.number, hash: block.hash, records };
  return records;
}
