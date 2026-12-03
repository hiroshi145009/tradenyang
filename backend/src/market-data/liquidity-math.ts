export function blockFreshness(blockTime: string, now = Date.now()) {
  const maxBlockAgeSeconds = 120;
  const ageSeconds = Math.floor((now - Date.parse(blockTime)) / 1000);
  const staleBlock = !Number.isFinite(ageSeconds) || ageSeconds > maxBlockAgeSeconds || ageSeconds < -30;
  return { ageSeconds, maxBlockAgeSeconds, staleBlock };
}

export function executionMetrics(input: number, output: number, spotOutPerIn: number, fee: number) {
  const ratio = output / (input * spotOutPerIn);
  if (!(ratio > 0 && Number.isFinite(ratio))) throw Error('Invalid quote');
  return { totalImpact: 100 * (1 - ratio), curveImpact: 100 * (1 - ratio / (1 - fee / 1e6)) };
}

// The V3 loop can exit at its default sqrt-price limit with unconsumed exact input.
export function atPriceLimit(sqrt: bigint) {
  return sqrt <= 4295128740n || sqrt >= 1461446703485210103287273052203988822378723970341n;
}

export function activeBands(lower: number, upper: number, current: number, spacing: number,
  active: bigint, net: Map<number, bigint>) {
  const pivot = Math.floor(current / spacing) * spacing;
  let running = active;
  for (let t = pivot; t > lower; t -= spacing) running -= net.get(t) ?? 0n;
  const bands = [];
  for (let t = lower; t < upper; t += spacing) {
    if (t !== lower) running += net.get(t) ?? 0n;
    if (running < 0n) throw Error('Invalid tick liquidity');
    bands.push({ tick: t, liquidity: running.toString() });
  }
  return bands;
}

export function validRound(answer: bigint, updated: bigint, blockTime: bigint, heartbeat: number) {
  return answer > 0n && updated > 0n && updated <= blockTime && blockTime - updated <= BigInt(heartbeat);
}
