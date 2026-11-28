import { BaseError, ContractFunctionRevertedError, HttpRequestError, createPublicClient, formatUnits, http, isAddressEqual, type Address } from 'viem';
import { abi, analysisConfig as cfg } from '../blockchain/hskSwap.js';
import { activeBands, atPriceLimit, executionMetrics, validRound } from './liquidity-math.js';

const client = createPublicClient({
  transport: http(cfg.chain.rpcUrl, { timeout: 8000, retryCount: 0, batch: { batchSize: 4, wait: 10 } })
});
type Side = typeof cfg.base | typeof cfg.quote;
function check(ok: boolean) {
  if (!ok) throw Error('On-chain validation failed');
}
export function failure(error: unknown) {
  if (error instanceof BaseError && error.walk(e => e instanceof HttpRequestError && e.status === 429) instanceof HttpRequestError)
    return 'RPC rate limit';
  if (error instanceof BaseError && error.walk(e => e instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError)
    return 'Contract reverted';
  return 'RPC or invalid response';
}
export async function readAnalysis() {
  const [chainId, block] = await Promise.all([client.getChainId(), client.getBlock({ blockTag: 'latest' })]);
  check(chainId === cfg.chain.id);
  const blockNumber = block.number;
  const context = { abi, blockNumber };
  const poolRead = { ...context, address: cfg.pool };
  const contractFactory = (address: Address) => client.readContract({ ...context, address, functionName: 'factory' });
  const [registered, routerFactory, quoterFactory, poolFactory] = await Promise.all([
    client.readContract({ ...context, address: cfg.factory, functionName: 'getPool', args: [cfg.base.address, cfg.quote.address, cfg.fee] }),
    contractFactory(cfg.router), contractFactory(cfg.quoter), contractFactory(cfg.pool)
  ]);
  check(isAddressEqual(registered, cfg.pool) && [routerFactory, quoterFactory, poolFactory].every(a => isAddressEqual(a, cfg.factory)));
  const [token0, token1, fee, spacing, active, [sqrt, tick]] = await Promise.all([
    client.readContract({ ...poolRead, functionName: 'token0' }), client.readContract({ ...poolRead, functionName: 'token1' }),
    client.readContract({ ...poolRead, functionName: 'fee' }), client.readContract({ ...poolRead, functionName: 'tickSpacing' }),
    client.readContract({ ...poolRead, functionName: 'liquidity' }), client.readContract({ ...poolRead, functionName: 'slot0' })
  ]);
  const baseFirst = isAddressEqual(token0, cfg.base.address);
  check(isAddressEqual(token0, baseFirst ? cfg.base.address : cfg.quote.address) &&
    isAddressEqual(token1, baseFirst ? cfg.quote.address : cfg.base.address) && fee === cfg.fee && spacing > 0 && sqrt > 0n && Math.abs(tick) <= 887272);
  async function token(side: Side) {
    const address = side.address;
    const [decimals, raw] = await Promise.all([
      client.readContract({ ...context, address, functionName: 'decimals' }),
      client.readContract({ ...context, address, functionName: 'balanceOf', args: [cfg.pool] })
    ]);
    check(decimals <= 36);
    return { symbol: side.symbol, address, decimals, balance: formatUnits(raw, decimals) };
  }
  async function oracle(side: Side) {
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
  const [base, quote] = await Promise.all([token(cfg.base), token(cfg.quote)]);
  const [baseUsd, quoteUsd] = await Promise.all([oracle(cfg.base), oracle(cfg.quote)]);
  const scale = 10 ** (baseFirst ? base.decimals - quote.decimals : quote.decimals - base.decimals);
  function normalized(rawPrice: number) {
    const price = rawPrice * scale;
    return baseFirst ? price : 1 / price;
  }
  const priceFromSqrt = (value: bigint) => normalized((Number(value) / 2 ** 96) ** 2);
  const spot = priceFromSqrt(sqrt);
  const meta = { source: 'HSKSwap · HashKey Mainnet', chainId, block: String(blockNumber), blockHash: block.hash,
    blockTime: new Date(Number(block.timestamp) * 1000).toISOString(), queriedAt: new Date().toISOString(), poolAddress: cfg.pool };
  const pool = { ...meta, base, quote, token0, token1, spot, active: String(active), fee, tick, spacing,
    feeds: [baseUsd, quoteUsd].map(({feed, available, updated, ...rest}) => ({feed, available, updated,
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
  let bands: Awaited<ReturnType<typeof distribution>> = [];
  let distributionError: string | null = null;
  try { bands = await distribution(); } catch (error) { distributionError = failure(error); }
  async function estimate(size: number, buy: boolean) {
    const [input, output] = buy ? [quote, base] : [base, quote];
    const label = { size, input: input.symbol, output: output.symbol };
    if (!buy && !baseUsd.available) return { ...label, status: 'Unavailable', reason: 'No fresh base/USD feed' } as const;
    const unit = 10n ** BigInt(input.decimals);
    const amount = !buy && baseUsd.available ? BigInt(size) * unit * 10n ** BigInt(baseUsd.decimals) / baseUsd.answer : BigInt(size) * unit;
    const order = { ...label, amount: formatUnits(amount, input.decimals) };
    try {
      const { result: [out, after, crossed] } = await client.simulateContract({ ...context, address: cfg.quoter, functionName: 'quoteExactInputSingle',
        args: [{ tokenIn: input.address, tokenOut: output.address, amountIn: amount, fee, sqrtPriceLimitX96: 0n }] });
      if (atPriceLimit(after)) return { ...order, status: 'Incomplete', reason: 'Price limit reached; full input unconfirmed', crossed } as const;
      check(out > 0n && (isAddressEqual(input.address, token0) ? after <= sqrt : after >= sqrt));
      const received = formatUnits(out, output.decimals);
      const inputValue = Number(order.amount), outputValue = Number(received);
      const afterPrice = priceFromSqrt(after);
      const endBand = bands.find(b => afterPrice > Math.min(b.from, b.to) && afterPrice < Math.max(b.from, b.to));
      return { ...order, status: 'Quoted', received, crossed, afterPrice,
        activeAfter: crossed === 0 ? String(active) : endBand?.liquidity ?? null,
        average: buy ? inputValue/outputValue : outputValue/inputValue,
        ...executionMetrics(inputValue, outputValue, buy ? 1/spot : spot, fee) } as const;
    } catch (error) { return { ...order, status: 'Failed', reason: failure(error) } as const; }
  }
  const rows = [];
  for (const size of cfg.sizes) rows.push(...await Promise.all([estimate(size,true), estimate(size,false)]));
  // Reject number-pinned reads if this height was reorganized during collection.
  check((await client.getBlock({ blockNumber })).hash === block.hash);
  return { pool, depth: { ...meta, quoter: cfg.quoter, rows }, distribution: { ...meta, bands, error: distributionError } };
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
export const getAnalysis = cachedReader(readAnalysis);
