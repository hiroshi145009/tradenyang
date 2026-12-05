import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, HttpRequestError, RpcRequestError,
  createPublicClient, formatUnits, getAddress, http, isAddress, isAddressEqual, maxInt256, zeroAddress, type Address, type Hash } from 'viem';
import { abi, analysisConfig as cfg } from '../blockchain/hskSwap.js';
import { activeBands, atPriceLimit, blockFreshness, executionMetrics, validRound } from './liquidity-math.js';
import { MarketInputError } from './pool-analysis.js';

const client = createPublicClient({
  transport: http(cfg.chain.rpcUrl, { timeout: 8000, retryCount: 0, batch: { batchSize: 4, wait: 10 } })
});
type MarketClient = typeof client;
function check(ok: boolean) {
  if (!ok) throw Error('On-chain validation failed');
}
export function failure(error: unknown) {
  if (error instanceof BaseError && error.walk(e => (e instanceof HttpRequestError && e.status === 429) ||
      (e instanceof RpcRequestError && (e.code === -32000 || e.code === -32005) && /^(too many requests|rate limit)/i.test(e.details))))
    return 'RPC rate limit';
  if (error instanceof BaseError && error.walk(e => e instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError)
    return 'Contract reverted';
  return 'RPC or invalid response';
}
export type MarketBlock = { chainId: number; number: bigint; hash: Hash; timestamp: bigint };
export async function pinMarketBlock(): Promise<MarketBlock> {
  const [chainId, block] = await Promise.all([client.getChainId(), client.getBlock({ blockTag: 'latest' })]);
  check(chainId === cfg.chain.id);
  return { chainId, number: block.number, hash: block.hash, timestamp: block.timestamp };
}
export async function assertMarketBlock(block: MarketBlock) {
  check(block.chainId === cfg.chain.id && (await client.getBlock({ blockNumber: block.number })).hash === block.hash);
}
function missingContractMethod(error: unknown) {
  return error instanceof BaseError && Boolean(error.walk(e => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError));
}
function cleanLabel(value: string, max: number) {
  const trimmed = value.trim();
  return trimmed.length <= max && trimmed.length > 0 && !/[\p{Cc}\p{Cf}]/u.test(trimmed) ? trimmed : null;
}
async function readMarketSnapshot(address: Address = cfg.pool, pinned?: MarketBlock) {
  const block = pinned ?? await pinMarketBlock();
  return readVerifiedPoolSnapshot(address, block, cfg, client);
}
export interface PoolDeployment {
  chain: { id: number; tokens: Record<string, Address> }; factory: Address; router: Address; quoter: Address; pool: Address;
  base: { address: Address; feed?: Address; heartbeat?: number }; quote: { address: Address; feed?: Address; heartbeat?: number };
  fee: number; sizes: readonly number[]; radius: number; source?: string;
}
// Deployment and client are trusted application dependencies. Public routes only select the HashKey deployment above.
export async function readVerifiedPoolSnapshot(address: Address, block: MarketBlock, cfg: PoolDeployment, client: MarketClient) {
  const { chainId } = block;
  check(chainId === cfg.chain.id);
  const poolAddress = getAddress(address);
  const legacy = isAddressEqual(poolAddress, cfg.pool);
  const blockNumber = block.number;
  const blockTime = new Date(Number(block.timestamp) * 1000).toISOString();
  const context = { abi, blockNumber };
  const poolRead = { ...context, address: poolAddress };
  const contractFactory = (address: Address) => client.readContract({ ...context, address, functionName: 'factory' });
  const [token0, token1, fee, poolFactory] = await Promise.all([
    client.readContract({ ...poolRead, functionName: 'token0' }), client.readContract({ ...poolRead, functionName: 'token1' }),
    client.readContract({ ...poolRead, functionName: 'fee' }), contractFactory(poolAddress)
  ]).catch(error => {
    if (missingContractMethod(error)) throw new MarketInputError('UNSUPPORTED_POOL', 'This address does not expose an HSKSwap V3 pool.');
    throw error;
  });
  if (!isAddressEqual(poolFactory, cfg.factory) || BigInt(token0) === 0n || BigInt(token0) >= BigInt(token1) || fee >= 1e6)
    throw new MarketInputError('UNSUPPORTED_POOL', 'The pool identity does not match the verified HSKSwap V3 Factory.');
  const [registered, routerFactory, quoterFactory] = await Promise.all([
    client.readContract({ ...context, address: cfg.factory, functionName: 'getPool', args: [token0, token1, fee] }),
    contractFactory(cfg.router), contractFactory(cfg.quoter)
  ]);
  if (!isAddressEqual(registered, poolAddress))
    throw new MarketInputError('UNSUPPORTED_POOL', 'Factory.getPool for these token addresses and fee returned a different address.');
  check([routerFactory, quoterFactory].every(a => isAddressEqual(a, cfg.factory)));
  const [spacing, active, [sqrt, tick]] = await Promise.all([
    client.readContract({ ...poolRead, functionName: 'tickSpacing' }),
    client.readContract({ ...poolRead, functionName: 'liquidity' }), client.readContract({ ...poolRead, functionName: 'slot0' })
  ]);
  const baseFirst = !legacy || isAddressEqual(token0, cfg.base.address);
  if (legacy) check(isAddressEqual(token0, baseFirst ? cfg.base.address : cfg.quote.address) &&
    isAddressEqual(token1, baseFirst ? cfg.quote.address : cfg.base.address) && fee === cfg.fee);
  check(spacing > 0 && spacing < 16384 && Math.abs(tick) <= 887272 && (sqrt > 0n || active === 0n));
  async function token(address: Address) {
    const read = { ...context, address };
    const [decimals, raw, symbol, name] = await Promise.all([
      client.readContract({ ...read, functionName: 'decimals' }),
      client.readContract({ ...read, functionName: 'balanceOf', args: [poolAddress] }),
      client.readContract({ ...read, functionName: 'symbol' }).then(v => cleanLabel(v, 64)).catch(() => null),
      client.readContract({ ...read, functionName: 'name' }).then(v => cleanLabel(v, 128)).catch(() => null)
    ]).catch(error => {
      if (missingContractMethod(error)) throw new MarketInputError('UNAVAILABLE_TOKEN_DATA', 'Token decimals or the pool token balance could not be read at this block.');
      throw error;
    });
    const verifiedLabel = Object.entries(cfg.chain.tokens).find(([, value]) => isAddressEqual(value, address))?.[0];
    return { symbol: symbol ?? verifiedLabel ?? address, name, onchainSymbol: symbol, address, decimals, balance: formatUnits(raw, decimals) };
  }
  async function oracle(address: Address) {
    const side = [cfg.base, cfg.quote].find(t => isAddressEqual(t.address, address));
    if (!side?.feed || !side.heartbeat) return { available: false, feed: null, updated: undefined, reason: 'No trusted USD feed for this token' } as const;
    if (blockFreshness(blockTime).staleBlock)
      return { available: false, feed: side.feed, updated: undefined, reason: 'RPC block is outside the freshness window' } as const;
    const params = { ...context, address: side.feed };
    try {
      const [decimals, [round, answer,, updated, answered]] = await Promise.all([
        client.readContract({ ...params, functionName: 'decimals' }), client.readContract({ ...params, functionName: 'latestRoundData' })
      ]);
      if (!validRound(answer, updated, block.timestamp, side.heartbeat) || decimals > 36 || answered < round)
        return { available: false, feed: side.feed, reason: 'Stale or invalid oracle round', updated: String(updated) } as const;
      return { available: true, feed: side.feed, price: formatUnits(answer, decimals), updated: String(updated), answer, decimals } as const;
    } catch (error) { return { available: false, feed: side.feed, reason: failure(error) } as const; }
  }
  const baseAddress = baseFirst ? token0 : token1, quoteAddress = baseFirst ? token1 : token0;
  const [base, quote, baseUsd, quoteUsd] = await Promise.all([
    token(baseAddress), token(quoteAddress), oracle(baseAddress), oracle(quoteAddress)
  ]);
  const scale = 10 ** (baseFirst ? base.decimals - quote.decimals : quote.decimals - base.decimals);
  function normalized(rawPrice: number) {
    const price = rawPrice * scale;
    return baseFirst ? price : 1 / price;
  }
  const priceFromSqrt = (value: bigint) => normalized((Number(value) / 2 ** 96) ** 2);
  const normalizedSpot = sqrt > 0n ? priceFromSqrt(sqrt) : 0;
  const spot = Number.isFinite(normalizedSpot) && normalizedSpot > 0 ? normalizedSpot : null;
  const meta = { source: cfg.source ?? 'HSKSwap · HashKey Mainnet', chainId, block: String(blockNumber), blockHash: block.hash,
    blockTime, queriedAt: new Date().toISOString(), poolAddress };
  const pool = { ...meta, base, quote, token0, token1, spot, initialized: sqrt > 0n, active: String(active), fee, tick, spacing,
    feeds: [baseUsd, quoteUsd].map(({feed, available, updated, ...rest}, i) => ({feed, tokenAddress: i === 0 ? base.address : quote.address, available, updated,
      value: 'price' in rest ? rest.price : rest.reason})),
    tvlUsd: baseUsd.available && quoteUsd.available ? Number(base.balance)*Number(baseUsd.price) + Number(quote.balance)*Number(quoteUsd.price) : null };
  async function distribution() {
    const center = Math.floor(tick / spacing);
    const lo = Math.max(Math.ceil(-887272 / spacing), center - cfg.radius);
    const hi = Math.min(Math.floor(887272 / spacing), center + cfg.radius + 1);
    const net = new Map<number, bigint>();
    for (let word = lo >> 8; word <= (hi >> 8); word++) {
      const bitmap = await client.readContract({ ...poolRead, functionName: 'tickBitmap', args: [word] });
      for (let i = Math.max(lo, word * 256); i < Math.min(hi, (word + 1) * 256); i++) {
        if (!(bitmap & (1n << BigInt(i & 255)))) continue;
        const row = await client.readContract({ ...poolRead, functionName: 'ticks', args: [i * spacing] });
        check(row[7] && row[0] > 0n);
        net.set(i * spacing, row[1]);
      }
    }
    return activeBands(lo * spacing, hi * spacing, tick, spacing, active, net).map(b => ({
      ...b, from: normalized(1.0001 ** b.tick), to: normalized(1.0001 ** (b.tick + spacing))
    }));
  }
  type Bands = Awaited<ReturnType<typeof distribution>>;
  async function quoteAmount(amount: bigint, buy: boolean, bands: Bands = []) {
    const [input, output] = buy ? [quote, base] : [base, quote];
    const order = { input: input.symbol, output: output.symbol, inputAddress: input.address, outputAddress: output.address, amount: formatUnits(amount, input.decimals) };
    // An initialized pool can cross an empty tick range to reach liquidity. Only the Quoter can establish a fill.
    if (spot === null) return { ...order, status: 'Unavailable',
      reason: sqrt === 0n ? 'Pool price is uninitialized' : 'Spot price is outside numeric range' } as const;
    if (amount <= 0n || amount > maxInt256)
      return { ...order, status: 'Unavailable', reason: 'Input amount is outside the V3 swap range' } as const;
    try {
      const { result: [out, after, crossed, gas] } = await client.simulateContract({ ...context, address: cfg.quoter, functionName: 'quoteExactInputSingle',
        args: [{ tokenIn: input.address, tokenOut: output.address, amountIn: amount, fee, sqrtPriceLimitX96: 0n }] });
      if (atPriceLimit(after)) return { ...order, status: 'Incomplete', reason: 'Price limit reached; full input unconfirmed', crossed } as const;
      if (out === 0n) return { ...order, status: 'Unavailable', reason: 'Quoter returned zero output at this size' } as const;
      check(isAddressEqual(input.address, token0) ? after <= sqrt : after >= sqrt);
      const received = formatUnits(out, output.decimals);
      const inputValue = Number(order.amount), outputValue = Number(received);
      const afterPrice = priceFromSqrt(after);
      const endBand = bands.find(b => afterPrice > Math.min(b.from, b.to) && afterPrice < Math.max(b.from, b.to));
      return { ...order, status: 'Quoted', received, crossed, afterPrice, gasUnits: String(gas),
        activeAfter: crossed === 0 ? String(active) : endBand?.liquidity ?? null,
        average: buy ? inputValue/outputValue : outputValue/inputValue,
        ...executionMetrics(inputValue, outputValue, buy ? 1/spot : spot, fee) } as const;
    } catch (error) { return { ...order, status: 'Failed', reason: failure(error) } as const; }
  }
  // Reject number-pinned reads if this height was reorganized during collection.
  async function assertCanonical() {
    check((await client.getBlock({ blockNumber })).hash === block.hash);
  }
  await assertCanonical();
  async function sections() {
    let bands: Bands = [];
    let distributionError: string | null = null;
    if (sqrt === 0n) distributionError = 'Pool price is uninitialized';
    else try { bands = await distribution(); } catch (error) { distributionError = failure(error); }
    async function estimate(size: number, buy: boolean) {
      const [input, output] = buy ? [quote, base] : [base, quote];
      const usdSized = legacy && !buy;
      const sizeUnit = usdSized ? 'USD' : input.symbol;
      if (usdSized && !baseUsd.available)
        return { size, sizeUnit, input: input.symbol, output: output.symbol, inputAddress: input.address, outputAddress: output.address,
          status: 'Unavailable', reason: 'No fresh base/USD feed' } as const;
      const unit = 10n ** BigInt(input.decimals);
      const amount = usdSized && baseUsd.available ? BigInt(size) * unit * 10n ** BigInt(baseUsd.decimals) / baseUsd.answer : BigInt(size) * unit;
      return { size, sizeUnit, ...await quoteAmount(amount, buy, bands) };
    }
    const rows = [];
    for (const size of cfg.sizes) rows.push(...await Promise.all([estimate(size,true), estimate(size,false)]));
    await assertCanonical();
    return { pool, depth: { ...meta, quoter: cfg.quoter, rows }, distribution: { ...meta, bands, error: distributionError } };
  }
  async function walletBalances(owner: Address) {
    const sides = [[base, baseUsd], [quote, quoteUsd]] as const;
    const balances = await Promise.all(sides.map(async ([token, feed]) => {
      const raw = await client.readContract({ ...context, address: token.address, functionName: 'balanceOf', args: [owner] });
      return {
        symbol: token.symbol, address: token.address, decimals: token.decimals, balance: formatUnits(raw, token.decimals),
        estimatedValueUsd: raw === 0n ? '0' : feed.available ? formatUnits(raw * feed.answer, token.decimals + feed.decimals) : null
      };
    }));
    await assertCanonical();
    return balances;
  }
  async function allowance(owner: Address, token: Address) {
    check(isAddressEqual(token, base.address) || isAddressEqual(token, quote.address));
    const amount = await client.readContract({ ...context, address: token, functionName: 'allowance', args: [owner, cfg.router] });
    await assertCanonical();
    return amount;
  }
  let full: ReturnType<typeof sections> | undefined;
  return { pool, walletBalances, allowance, analysis: () => full ??= sections(), async quote(amount: bigint, buy: boolean) {
    const result = await quoteAmount(amount, buy);
    await assertCanonical();
    return result;
  } };
}
export type MarketSnapshot = Awaited<ReturnType<typeof readMarketSnapshot>>;
export async function readAnalysis() {
  return (await readMarketSnapshot()).analysis();
}
export type Analysis = Awaited<ReturnType<typeof readAnalysis>>;

// One in-flight snapshot per process, including simultaneous requests from all three routes.
export function cachedReader<T>(load: () => Promise<T>, ttl = 15000) {
  let pending: Promise<T> | undefined;
  let expires = 0;
  let refreshAfter = Infinity;
  return (refresh = false) => {
    if (!pending || Date.now() >= expires || (refresh && Date.now() >= refreshAfter)) {
      expires = Infinity;
      refreshAfter = Infinity;
      pending = load().then(value => {
        refreshAfter = Date.now() + 1000;
        return value;
      }).finally(() => { expires = Date.now() + ttl; });
    }
    return pending;
  };
}
export const getMarketSnapshot = cachedReader(readMarketSnapshot);
const recentPools = new Map<string, ReturnType<typeof cachedReader<MarketSnapshot>>>();
export function getPoolSnapshot(address: Address, block?: MarketBlock, options: { refresh?: boolean } = {}): Promise<MarketSnapshot> {
  if (!isAddress(address) || isAddressEqual(address, zeroAddress))
    throw new MarketInputError('INVALID_POOL', 'Enter a valid nonzero EVM pool address.');
  if (!block && isAddressEqual(address, cfg.pool)) return getMarketSnapshot(options.refresh);
  const key = address.toLowerCase() + '/' + (block?.hash ?? 'latest');
  let read = recentPools.get(key);
  if (!read) {
    if (recentPools.size >= 96) recentPools.delete(recentPools.keys().next().value!);
    read = cachedReader(() => readMarketSnapshot(address, block));
    recentPools.set(key, read);
  }
  return read(options.refresh);
}
// Keep all dashboard sections together even if depth collection takes longer than the pool cache TTL.
export const getAnalysis = cachedReader(async () => (await getMarketSnapshot(true)).analysis());
