import { formatUnits, isAddressEqual, parseUnits, type Address } from 'viem';
import { abi, analysisConfig as cfg } from '../blockchain/hskSwap.js';
import { validRound } from './liquidity-math.js';
import { assertMarketBlock, pinMarketBlock, type MarketBlock } from './liquidity.js';
import { candidateFromGraph, catalogRpc as rpc, graphAnchor, graphUrl, indexFactory, maxCatalogPools, readGraphPools, windowStart,
  type Candidate, type GraphPool } from './hsk-index.js';

export type CatalogToken = { address: Address; name: string | null; symbol: string; decimals: number | null; balance?: string | null };
export type CatalogPool = {
  chainId: number; dexId: string; dexName: string; poolAddress: Address; token0: CatalogToken; token1: CatalogToken;
  feeTier: number; createdAtBlockNumber: string; activeLiquidity: string | null; activity: 'active' | 'inactive' | 'unknown';
  tvlUsd: number | null; pricedReserveUsd: number | null; pricedTokenCount: number; volume24hUsd: number | null;
  volume24hToken0: string | null; volume24hToken1: string | null; estimatedApyPct: null; blockNumber: string; dataSource: string;
  reserveSource: string | null; volumeSource: { fromBlockExclusive: string; toBlockInclusive: string; url: string } | null;
  tick?: number | null; tickSpacing?: number | null; spotPrice?: { value: number | null; unit: string }; initialized?: boolean | null;
};
export type CatalogQuery = { query?: string; tokenA?: string; tokenB?: string; feeTier?: number; page?: number; limit?: number;
  activity?: 'all' | CatalogPool['activity']; minLiquidityUsd?: number; sortBy?: 'liquidity' | 'pricedReserves' | 'volume24h' | 'fee' | 'newest' | 'estimatedYield' };
const source = 'HSKSwap V3 Factory.getPool and HashKey Chain RPC';

async function chunked<T, R>(items: T[], read: (item: T) => Promise<R>) {
  const result: R[] = [];
  for (let index = 0; index < items.length; index += 6) result.push(...await Promise.all(items.slice(index, index + 6).map(read)));
  return result;
}
function label(value: string, max: number) {
  const clean = value.trim();
  return clean.length && clean.length <= max && !/[\p{Cc}\p{Cf}]/u.test(clean) ? clean : null;
}
async function tokenMeta(address: Address, blockNumber: bigint): Promise<CatalogToken> {
  const input = { abi, address, blockNumber };
  const [symbol, name, decimals] = await Promise.all([
    rpc.readContract({ ...input, functionName: 'symbol' }).then(value => label(value, 64)).catch(() => null),
    rpc.readContract({ ...input, functionName: 'name' }).then(value => label(value, 128)).catch(() => null),
    rpc.readContract({ ...input, functionName: 'decimals' }).catch(() => null)
  ]);
  return { address, name, symbol: symbol ?? address, decimals };
}
async function pricesAt(block: MarketBlock) {
  const values = await Promise.all([cfg.base, cfg.quote].map(async side => {
    const input = { abi, address: side.feed, blockNumber: block.number };
    try {
      const [decimals, [round, answer,, updated, answered]] = await Promise.all([
        rpc.readContract({ ...input, functionName: 'decimals' }), rpc.readContract({ ...input, functionName: 'latestRoundData' })
      ]);
      if (decimals > 36 || answered < round || !validRound(answer, updated, block.timestamp, side.heartbeat)) return null;
      return { tokenAddress: side.address, feed: side.feed, priceUsd: Number(formatUnits(answer, decimals)), updatedAt: String(updated) };
    } catch { return null; }
  }));
  return values.filter(value => value !== null);
}
function delta(current: string, previous: string, decimals: number | null) {
  if (decimals === null || ![current, previous].every(v => /^\d+(\.\d+)?$/.test(v) && (v.split('.')[1]?.length ?? 0) <= decimals)) return null;
  const diff = parseUnits(current, decimals) - parseUnits(previous, decimals);
  return diff < 0n ? null : formatUnits(diff, decimals);
}
const sameIdentity = (a: Candidate, b: Candidate) => a.fee === b.fee && a.created === b.created &&
  isAddressEqual(a.token0, b.token0) && isAddressEqual(a.token1, b.token1);

async function readCatalog() {
  const head = await pinMarketBlock();
  if (Math.abs(Date.now() / 1000 - Number(head.timestamp)) > 120) throw new Error('Stale HashKey catalog block');
  const indexed = await graphAnchor(head).catch(() => null);
  const block = indexed?.block ?? head;
  const [events, graph, older, prices, factories] = await Promise.all([
    indexFactory(block).catch(() => null),
    indexed ? readGraphPools(block, indexed.deployment).catch(() => null) : null,
    indexed ? windowStart(block).then(async start => ({ block: start, pools: await readGraphPools(start, indexed.deployment) })).catch(() => null) : null,
    pricesAt(block),
    Promise.all([cfg.router, cfg.quoter].map(address => rpc.readContract({ abi, address, blockNumber: block.number, functionName: 'factory' })))
  ]);
  if (!factories.every(value => isAddressEqual(value, cfg.factory))) throw new Error('Router or Quoter factory mismatch');
  if (!events && !graph) throw new Error('HSKSwap pool indexes unavailable');
  const candidates = new Map(events ?? []);
  let graphExtras = 0;
  for (const [id, entry] of graph ?? []) {
    if (!candidates.has(id)) { candidates.set(id, candidateFromGraph(entry)); graphExtras++; }
  }
  if (candidates.size > maxCatalogPools) throw new Error('Verified catalog exceeds capacity');
  const meta = new Map<string, Promise<CatalogToken>>();
  function token(address: Address) {
    const key = address.toLowerCase();
    if (!meta.has(key)) meta.set(key, tokenMeta(address, block.number));
    return meta.get(key)!;
  }
  let rejected = 0;
  const rows = await chunked([...candidates.values()], async candidate => {
    const { token0, token1, fee, address } = candidate;
    const read = { abi, blockNumber: block.number };
    const actual = await rpc.readContract({ ...read, address: cfg.factory, functionName: 'getPool', args: [token0, token1, fee] });
    if (!isAddressEqual(actual, address) || !BigInt(address) || !BigInt(token0) || BigInt(token0) >= BigInt(token1)) { rejected++; return null; }
    const [left, right, active, slot, spacing] = await Promise.all([token(token0), token(token1),
      rpc.readContract({ ...read, address, functionName: 'liquidity' }).catch(() => null),
      rpc.readContract({ ...read, address, functionName: 'slot0' }).catch(() => null),
      rpc.readContract({ ...read, address, functionName: 'tickSpacing' }).catch(() => null)]);
    const reserveTokens = await Promise.all([left, right].map(async side => {
      const raw = await rpc.readContract({ ...read, address: side.address, functionName: 'balanceOf', args: [address] }).catch(() => null);
      return { ...side, balance: raw !== null && side.decimals !== null ? formatUnits(raw, side.decimals) : null };
    }));
    const marked = reserveTokens.map(side => {
      const price = prices.find(p => isAddressEqual(p.tokenAddress, side.address));
      if (!price || side.balance === null) return null;
      const value = Number(side.balance) * price.priceUsd;
      return Number.isFinite(value) ? value : null;
    });
    const rawPrice = slot && left.decimals !== null && right.decimals !== null ?
      (Number(slot[0]) / 2 ** 96) ** 2 * 10 ** (left.decimals - right.decimals) : null;
    const known = marked.filter(value => value !== null);
    const pricedReserveUsd = known.length ? known.reduce((sum, value) => sum + value, 0) : null;
    const current = graph?.get(address.toLowerCase()), prev = older?.pools.get(address.toLowerCase());
    let v0: string | null = null, v1: string | null = null;
    if (current && older && sameIdentity(candidate, candidateFromGraph(current)) &&
        (prev ? sameIdentity(candidate, candidateFromGraph(prev)) : candidate.created > older.block.number)) {
      v0 = delta(current.volumeToken0, prev?.volumeToken0 ?? '0', left.decimals);
      v1 = delta(current.volumeToken1, prev?.volumeToken1 ?? '0', right.decimals);
    }
    return { chainId: cfg.chain.id, dexId: 'hskswap-v3', dexName: 'HSKSwap V3', poolAddress: address,
      token0: reserveTokens[0], token1: reserveTokens[1], feeTier: fee, createdAtBlockNumber: String(candidate.created), activeLiquidity: active?.toString() ?? null,
      initialized: slot ? slot[0] > 0n : null, tick: slot?.[1] ?? null, tickSpacing: spacing,
      spotPrice: { value: rawPrice !== null && Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null, unit: right.symbol + '/' + left.symbol },
      activity: active === null ? 'unknown' : active > 0n ? 'active' : 'inactive', tvlUsd: known.length === 2 ? pricedReserveUsd : null,
      pricedReserveUsd, pricedTokenCount: known.length, volume24hToken0: v0, volume24hToken1: v1,
      volume24hUsd: v0 === '0' && v1 === '0' ? 0 : null, estimatedApyPct: null, blockNumber: String(block.number), dataSource: source,
      reserveSource: known.length ? 'Pinned ERC-20 balanceOf(pool) and fresh USD oracle rounds for priced sides' : null,
      volumeSource: v0 !== null && v1 !== null && older ? { fromBlockExclusive: String(older.block.number),
        toBlockInclusive: String(block.number), url: graphUrl } : null
    } satisfies CatalogPool;
  });
  await assertMarketBlock(block);
  const pools: CatalogPool[] = rows.filter(row => row !== null);
  return {
    pools, chainId: cfg.chain.id, factoryAddress: cfg.factory, blockNumber: String(block.number), blockHash: block.hash,
    blockTime: new Date(Number(block.timestamp) * 1000).toISOString(), queriedAt: new Date().toISOString(), dataSource: source,
    coverage: { complete: Boolean(events) && !rejected && !graphExtras, scope: 'HSKSwap V3 Factory on HashKey Mainnet',
      factoryIndex: events ? 'Blockscout Factory PoolCreated history plus canonical RPC log tail' : null,
      factoryEventCount: events?.size ?? null, graphCount: graph?.size ?? null, rejectedCandidates: rejected,
      subgraph: graph && indexed ? { url: graphUrl, deployment: indexed.deployment, blockNumber: String(block.number) } : null },
    priceFeeds: prices, volumeWindow: older && graph ? { fromBlockExclusive: String(older.block.number), toBlockInclusive: String(block.number),
      fromTime: new Date(Number(block.timestamp - 86400n) * 1000).toISOString(), toTime: new Date(Number(block.timestamp) * 1000).toISOString(),
      source: 'Canonical-block deltas of subgraph volumeToken0 and volumeToken1' } : null
  };
}
export type CatalogSnapshot = Awaited<ReturnType<typeof readCatalog>>;
let cached: CatalogSnapshot | undefined;
let pending: Promise<CatalogSnapshot> | undefined;
let expiresAt = 0;
let retryAfter = 0;
export function peekCatalog() { return Date.now() < expiresAt ? cached : undefined; }
export function loadCatalog() {
  const fresh = peekCatalog();
  if (fresh) return Promise.resolve(fresh);
  if (Date.now() < retryAfter) return Promise.reject(new Error('Pool index retry cooldown'));
  if (!pending) pending = readCatalog().then(value => {
    cached = value;
    expiresAt = Math.min(Date.now() + 60_000, Date.parse(value.blockTime) + 120_000);
    return value;
  }).catch(error => {
    retryAfter = Date.now() + 5000;
    throw error;
  }).finally(() => { pending = undefined; });
  return pending;
}

export async function indexedPoolMetrics(address: string, read = loadCatalog) {
  try { return (await read()).pools.find(p => p.poolAddress.toLowerCase() === address.toLowerCase()) ?? null; }
  catch { return null; }
}
export function matchesCatalogToken(token: { address: string; symbol: string; name?: string | null }, term: string, partial = false) {
  const key = term.toLowerCase().trim();
  if (key.startsWith('0x')) return token.address.toLowerCase() === key;
  const official = Object.entries(cfg.chain.tokens).find(([symbol]) => symbol.toLowerCase() === key);
  if (official && (!partial || token.address.toLowerCase() === official[1].toLowerCase())) return token.address.toLowerCase() === official[1].toLowerCase();
  return [token.symbol, token.name].some(value => partial ? value?.toLowerCase().includes(key) : value?.toLowerCase() === key);
}
function pair(row: CatalogPool, a?: string, b?: string, partial = false) {
  const match = (left: CatalogToken, right: CatalogToken) => (!a || matchesCatalogToken(left, a, partial)) && (!b || matchesCatalogToken(right, b, partial));
  return match(row.token0, row.token1) || match(row.token1, row.token0);
}
const descending = (left: number | null, right: number | null) => left === right ? 0 : left === null ? 1 : right === null ? -1 : right - left;
function volumeGroup(row: CatalogPool) {
  if (row.volume24hUsd !== null && row.volume24hUsd > 0) return 0;
  if (row.volume24hToken0 !== null && row.volume24hToken0 !== '0' || row.volume24hToken1 !== null && row.volume24hToken1 !== '0') return 1;
  return row.volume24hUsd === 0 ? 2 : 3;
}
export function searchCatalog(snapshot: CatalogSnapshot, args: CatalogQuery = {}) {
  const { pools: all, ...meta } = snapshot;
  const sort = args.sortBy ?? 'liquidity';
  const page = args.page ?? 1, limit = args.limit ?? 10;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new RangeError('Invalid catalog page or limit');
  const q = args.query?.trim().toLowerCase();
  const search = q?.split(/\s*\/\s*/);
  const candidates = all.filter(row => (args.feeTier === undefined || args.feeTier === row.feeTier) &&
    (!args.activity || args.activity === 'all' || args.activity === row.activity) && pair(row, args.tokenA, args.tokenB) &&
    (!q || row.poolAddress.toLowerCase() === q || (search && search.length <= 2 && pair(row, search[0], search[1], true))));
  const minimum = args.minLiquidityUsd;
  const eligible = candidates.filter(row => minimum === undefined || (row.tvlUsd !== null && row.tvlUsd >= minimum));
  const metric = { liquidity: 'tvlUsd', pricedReserves: 'pricedReserveUsd', volume24h: 'volume24hUsd', fee: 'feeTier', estimatedYield: 'estimatedApyPct', newest: 'createdAtBlockNumber' } as const;
  eligible.sort((a, b) => {
    let cmp: number;
    if (sort === 'fee') cmp = a.feeTier - b.feeTier;
    else if (sort === 'newest') cmp = Number(BigInt(b.createdAtBlockNumber) - BigInt(a.createdAtBlockNumber));
    else if (sort === 'volume24h') cmp = volumeGroup(a) - volumeGroup(b) || descending(a.volume24hUsd, b.volume24hUsd);
    else cmp = descending(a[metric[sort]], b[metric[sort]]);
    if (!cmp && sort === 'liquidity' && a.tvlUsd === null && b.tvlUsd === null) cmp = descending(a.pricedReserveUsd, b.pricedReserveUsd);
    return cmp || a.poolAddress.localeCompare(b.poolAddress);
  });
  const pageRows = eligible.slice((page - 1) * limit, page * limit).map(row => {
    const tokens = [row.token0, row.token1];
    const usdFeeds = tokens.map(t => {
      const price = meta.priceFeeds.find(p => p.tokenAddress.toLowerCase() === t.address.toLowerCase());
      return { tokenAddress: t.address, feed: price?.feed ?? [cfg.base, cfg.quote].find(s => isAddressEqual(s.address, t.address))?.feed ?? null,
        available: Boolean(price), updated: price?.updatedAt, value: price ? String(price.priceUsd) : 'Fresh USD price unavailable' };
    });
    const warnings = usdFeeds.filter(f => !f.available).map(f => ({ source: f.feed, reason: f.value }));
    return { ...row, factory: cfg.factory, router: cfg.router, quoter: cfg.quoter, tokens, tokenPair: tokens.map(t => t.symbol),
      feePct: row.feeTier / 10000, blockTime: meta.blockTime, blockHash: meta.blockHash, queriedAt: meta.queriedAt,
      activeAtCurrentTick: row.activity === 'unknown' ? null : row.activity === 'active', usdFeeds, poolAgeSeconds: null,
      dataQuality: { status: warnings.length || row.activity === 'unknown' ? 'PARTIAL' : 'VERIFIED', warnings } };
  });
  const unknownTvl = minimum !== undefined && candidates.some(row => row.tvlUsd === null);
  return { ...meta, status: 'OK', pools: pageRows, page, limit, total: eligible.length,
    pageCount: Math.ceil(eligible.length / limit), catalogTotal: all.length, candidateCount: candidates.length, sortBy: sort,
    rankingAvailable: eligible.length > 0 && eligible.every(row => row[metric[sort]] !== null),
    rankingBasis: sort === 'liquidity' ? 'Verified USD TVL first. Unpriced pools follow by the known USD value of priced reserve sides (lower bound).' :
      sort === 'volume24h' ? 'USD-priced trading volume, then token activity of unknown USD value, then zero, then missing data. Ties use pool address.' : metric[sort],
    excludedCount: candidates.length - eligible.length, excludedReason: unknownTvl ? 'Pools with unavailable TVL cannot satisfy the USD minimum.' :
      candidates.length !== eligible.length ? 'Pool TVL is below the requested minimum.' : null };
}
