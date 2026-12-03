#!/usr/bin/env python3
"""Gongjeong agent: one cycle per invocation.

  1. If the open round has reached its horizon, resolve it (anyone may).
  2. If no round is open, build a forecast and submit it.
  3. Optionally trade inside whatever cap the vault currently grants (TRADING_ENABLED=true).
  4. Write a snapshot of the on-chain record to data/ledger.json for the dashboard.

Reads use plain JSON-RPC. Transactions are signed and sent by Foundry's `cast`, with the key taken
from the AGENT_KEY environment variable. The agent key can forecast and trade within the vault's
limits; it can never withdraw.
"""
import bisect
import json
import math
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.environ.get("DATA_DIR", os.path.join(ROOT, "data"))
RPC = os.environ.get("HSK_RPC", "https://mainnet.hsk.xyz")
LOG_1P0001 = math.log(1.0001)
TOPIC_SWAP = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67"
UA = {"Content-Type": "application/json", "User-Agent": "gongjeong-agent"}
STAGES = ["Unqualified", "Tier1", "Tier2", "Halted"]
STATUSES = ["None", "Open", "Scored", "Voided", "Forfeited"]

SEL = {
    "hasOpenRound": "0xd7b38179", "roundCount": "0x127f0b3f", "getRound": "0x8f1327c0", "getPolicy": "0xce1e4626",
    "stage": "0xc040e6b8", "tradeCapBase": "0x64a7fb7a", "scoredRounds": "0x545f7ef8", "sumDiff": "0xe68227f3",
    "sumDiffSquared": "0xbac9097b", "eventRounds": "0x162a7418", "looksTaken": "0x01f8f2d1", "cusum": "0xaf7bfb96",
    "cusumRef": "0xdb72e820", "cusumLimit": "0x69df811e", "currentBaseline": "0xa57ca6b6", "outcomeCounts": "0x01baeaea",
    "nav": "0xc1590cd7", "paused": "0x5c975abb", "agent": "0xf5ff5c76", "owner": "0x8da5cb5b", "limits": "0x860aefcf",
    "lastTradeTime": "0xd5eee8b6", "assetIsToken0": "0x59a1a53b", "base": "0x5001f3b5", "asset": "0x38d52e0f",
    "pool": "0x16f0115b", "balanceOf": "0x70a08231", "slot0": "0x3850c7bd",
}


# ----------------------------------------------------------------------------- chain access

def rpc(method, params, tries=4):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    last = None
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(RPC, data=body, headers=UA), timeout=45) as r:
                out = json.load(r)
            if "error" in out:
                raise RuntimeError(str(out["error"]))
            return out["result"]
        except Exception as ex:  # noqa: BLE001
            last = ex
            time.sleep(1 + attempt)
    raise last


def call(to, data):
    return rpc("eth_call", [{"to": to, "data": data}, "latest"])


def words(hexdata):
    body = hexdata[2:]
    return [body[i:i + 64] for i in range(0, len(body), 64)]


def uint(w):
    return int(w, 16)


def sint(w):
    v = int(w, 16)
    return v - (1 << 256) if v >> 255 else v


def addr(w):
    return "0x" + w[-40:]


def view(vault, name, arg=None):
    data = SEL[name] + ("" if arg is None else "%064x" % arg)
    return words(call(vault, data))


def twap_tick(pool, window):
    """Mean tick over the last `window` seconds, rounded like the vault does (toward minus infinity)."""
    data = "0x883bdbfd" + "%064x" % 32 + "%064x" % 2 + "%064x" % window + "%064x" % 0
    w = words(call(pool, data))
    # two dynamic arrays: offsets at w[0], w[1]; first array starts at w[2] with its length
    cum_then, cum_now = sint(w[3]), sint(w[4])
    return (cum_now - cum_then) // window


def latest_block():
    b = rpc("eth_getBlockByNumber", ["latest", False])
    return int(b["number"], 16), int(b["timestamp"], 16)


def swap_history(pool, head, head_ts, seconds, block_seconds=2):
    """(timestamp, tick, amount1) of pool swaps over the last `seconds`, oldest first."""
    start = max(0, head - seconds // block_seconds)
    out, b, step, fails = [], start, 4000, 0
    while b <= head:
        e = min(b + step - 1, head)
        try:
            logs = rpc("eth_getLogs", [{"address": pool, "topics": [TOPIC_SWAP], "fromBlock": hex(b), "toBlock": hex(e)}], tries=2)
        except Exception:  # noqa: BLE001
            fails += 1
            step = max(250, step // 2)
            if fails > 12:
                raise
            continue
        for l in logs:
            w = words(l["data"])
            blk = int(l["blockNumber"], 16)
            out.append((head_ts - (head - blk) * block_seconds, sint(w[4]), sint(w[1])))
        b = e + 1
    out.sort()
    return out


def mean_tick_from_history(hist, t_end, window, fallback_tick):
    """Time-weighted mean tick over [t_end - window, t_end] rebuilt from swap events."""
    if not hist:
        return float(fallback_tick)
    ts = [h[0] for h in hist]
    lo = t_end - window
    i = bisect.bisect_right(ts, lo) - 1
    cur = hist[i][1] if i >= 0 else hist[0][1]
    acc, last = 0.0, lo
    for t, tick, _ in hist[max(i + 1, 0):]:
        if t > t_end:
            break
        if t > last:
            acc += cur * (t - last)
            last = t
        cur = tick
    acc += cur * (t_end - last)
    return acc / window


# ----------------------------------------------------------------------------- reference price

def price_to_tick(price):
    """Pool tick equivalent of a USDT-per-HSK price (token0 has 18 decimals, token1 has 6)."""
    return math.log(price * 1e-12) / LOG_1P0001


def reference_ticks(now_ts, horizon):
    """Reference-venue tick now and one horizon ago, from the last fully closed 5-minute candles."""
    if os.environ.get("CEX_PRICE_NOW"):
        now_p = float(os.environ["CEX_PRICE_NOW"])
        prev_p = float(os.environ.get("CEX_PRICE_PREV", now_p))
        return price_to_tick(now_p), price_to_tick(prev_p), "override"
    url = ("https://api.kucoin.com/api/v1/market/candles?type=5min&symbol=HSK-USDT&startAt=%d&endAt=%d"
           % (now_ts - horizon - 3600, now_ts))
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
        rows = json.load(r).get("data") or []
    candles = sorted((int(c[0]), float(c[2])) for c in rows)  # (open time, close)
    opens = [c[0] for c in candles]

    def close_before(t):
        i = bisect.bisect_right(opens, t - 300) - 1
        if i < 0:
            raise RuntimeError("no closed reference candle before %d" % t)
        return candles[i][1]

    return price_to_tick(close_before(now_ts)), price_to_tick(close_before(now_ts - horizon)), "kucoin"


# ----------------------------------------------------------------------------- model

def clip(x, lo, hi):
    return max(lo, min(hi, x))


def feature_vector(f):
    g = f["gap"]
    return [
        1.0,
        clip(g, -150, 150) / 30,
        clip(abs(g) - 30, 0, 150) / 30,
        clip(g - 30, 0, 150) / 30,
        clip(-g - 30, 0, 150) / 30,
        clip(f["momentum"], -100, 100) / 30,
        clip(f["spotMinusTwap"], -50, 50) / 10,
        math.log1p(f["swaps"]),
        clip(f["cexReturn"], -150, 150) / 30,
    ]


def predict(model, f):
    x = feature_vector(f)
    z = [sum(x[i] * model["weights"][i][k] for i in range(len(x))) for k in range(3)]
    m = max(z)
    e = [math.exp(v - m) for v in z]
    p = [v / sum(e) for v in e]
    lo, hi = model["clip"]
    p = [clip(v, lo, hi) for v in p]
    return [v / sum(p) for v in p]


def to_basis_points(p):
    bp = [int(v * 10000) for v in p]
    bp[bp.index(max(bp))] += 10000 - sum(bp)
    return bp


# ----------------------------------------------------------------------------- vault state

def read_state(vault):
    pol = [uint(w) for w in view(vault, "getPolicy")]
    policy = dict(horizon=pol[0], twapWindow=pol[1], resolveGrace=pol[2], deadbandTicks=sint("%064x" % pol[3]),
                  tier1Rounds=pol[4], tier1MinEvents=pol[5], tier1ZX1000=pol[6], tier1CapBps=pol[7], tier2Rounds=pol[8],
                  tier2MinEvents=pol[9], tier2ZX1000=pol[10], cusumKX1000=pol[11], cusumHX1000=pol[12], probationCapBps=pol[13])
    n = uint(view(vault, "scoredRounds")[0])
    s = sint(view(vault, "sumDiff")[0])
    q = uint(view(vault, "sumDiffSquared")[0])
    t_stat = None
    if n >= 2:
        var = (q - s * s / n) / (n - 1)
        if var > 0:
            t_stat = (s / n) / math.sqrt(var / n)
    lim = [uint(w) for w in view(vault, "limits")]
    limits = dict(maxTradeBase=lim[0], minTradeInterval=lim[1], maxDeviationTicks=lim[2], maxSlippageBps=lim[3],
                  maxDailyLossBps=lim[4], stopSlippageBps=lim[5])
    return dict(
        vault=vault, policy=policy, limits=limits, stage=STAGES[uint(view(vault, "stage")[0])], paused=bool(uint(view(vault, "paused")[0])),
        roundCount=uint(view(vault, "roundCount")[0]), hasOpenRound=bool(uint(view(vault, "hasOpenRound")[0])),
        scoredRounds=n, eventRounds=uint(view(vault, "eventRounds")[0]), looksTaken=uint(view(vault, "looksTaken")[0]),
        sumDiff=s, sumDiffSquared=q, tStatistic=t_stat, meanDiff=(s / n / 1e8 if n else None),
        cusum=uint(view(vault, "cusum")[0]), cusumRef=sint(view(vault, "cusumRef")[0]), cusumLimit=uint(view(vault, "cusumLimit")[0]),
        baseline=[uint(w) for w in view(vault, "currentBaseline")], outcomeCounts=[uint(w) for w in view(vault, "outcomeCounts")],
        tradeCapBase=uint(view(vault, "tradeCapBase")[0]), nav=uint(view(vault, "nav")[0]),
        agent=addr(view(vault, "agent")[0]), owner=addr(view(vault, "owner")[0]), pool=addr(view(vault, "pool")[0]),
        base=addr(view(vault, "base")[0]), asset=addr(view(vault, "asset")[0]),
        assetIsToken0=bool(uint(view(vault, "assetIsToken0")[0])),
    )


def read_round(vault, round_id):
    w = view(vault, "getRound", round_id)
    return dict(id=round_id, startTime=uint(w[0]), startTick=sint(w[1]), endTick=sint(w[2]), status=STATUSES[uint(w[3])],
                outcome=uint(w[4]), traded=bool(uint(w[5])), scoreDiff=sint(w[6]) / 1e8,
                forecast=[uint(x) for x in w[7:10]], baseline=[uint(x) for x in w[10:13]], rationaleHash="0x" + w[13])


def balance(token, holder):
    return uint(words(call(token, SEL["balanceOf"] + "%064x" % int(holder, 16)))[0])


# ----------------------------------------------------------------------------- transactions

def send(vault, signature, *args):
    key = (os.environ.get("AGENT_KEY") or "").strip()
    if not key:
        raise RuntimeError("AGENT_KEY is not set")
    if not key.startswith("0x"):
        key = "0x" + key  # wallets often export keys without the prefix
    gas_price = int(int(rpc("eth_gasPrice", []), 16) * 1.25)
    cmd = ["cast", "send", vault, signature, *[str(a) for a in args], "--rpc-url", RPC, "--private-key", key,
           "--legacy", "--gas-price", str(gas_price), "--json"]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if res.returncode != 0:
        raise RuntimeError("transaction failed: %s" % res.stderr.strip()[-400:].replace(key, "<key>"))
    receipt = json.loads(res.stdout)
    if int(receipt.get("status", "0x0"), 16) != 1:
        raise RuntimeError("transaction reverted: %s" % receipt.get("transactionHash"))
    return receipt["transactionHash"]


def keccak_text(text):
    return subprocess.run(["cast", "keccak", text], capture_output=True, text=True, check=True).stdout.strip()


# ----------------------------------------------------------------------------- one cycle

def build_forecast(state, model, head, now_ts):
    pool, pol = state["pool"], state["policy"]
    horizon, window = pol["horizon"], pol["twapWindow"]
    twap_now = twap_tick(pool, window)
    spot = sint(words(call(pool, SEL["slot0"]))[1])
    hist = swap_history(pool, head, now_ts, 3 * horizon)
    twap_prev = mean_tick_from_history(hist, now_ts - horizon, window, spot)
    recent = [h for h in hist if h[0] > now_ts - horizon]
    features = dict(twapTick=twap_now, spotMinusTwap=spot - twap_now, momentum=twap_now - twap_prev, swaps=len(recent),
                    netBaseFlow=sum(h[2] for h in recent) / 1e6)
    try:
        ref_now, ref_prev, source = reference_ticks(now_ts, horizon)
        features.update(gap=ref_now - twap_now, cexReturn=ref_now - ref_prev, referenceSource=source)
        probs = predict(model, features)
        method = model["version"]
    except Exception as ex:  # noqa: BLE001
        # Without a reference price the model has nothing to say: recite the baseline (score difference zero).
        features.update(gap=None, cexReturn=None, referenceSource="unavailable: %s" % ex)
        probs = [b / 10000 for b in state["baseline"]]
        method = "baseline-fallback"
    return to_basis_points(probs), dict(method=method, features=features, probabilities=probs, block=head, timestamp=now_ts)


def maybe_trade(state, forecast_bp, rationale, rationale_hash):
    """Small one-directional position, only when the forecast and the reference gap agree."""
    if os.environ.get("TRADING_ENABLED", "").lower() != "true" or state["paused"] or not state["assetIsToken0"]:
        return None
    vault, f = state["vault"], rationale["features"]
    twap = f["twapTick"]
    price_raw = 1.0001 ** twap  # base units per asset unit
    asset_bal, base_bal = balance(state["asset"], vault), balance(state["base"], vault)
    edge = (forecast_bp[2] - forecast_bp[0]) / 10000
    haircut = 0.997 * 0.995  # pool fee, then half of the vault's 1% slippage allowance
    holding = asset_bal * price_raw > 100_000  # more than 0.10 USDT of the asset
    no_reference = f.get("gap") is None
    # A halted agent only unwinds. Otherwise leave when the forecast or the reference gap turns.
    if holding and (state["stage"] == "Halted" or (not no_reference and (edge <= 0 or f["gap"] <= 0))):
        amount = min(asset_bal, int(state["limits"]["maxTradeBase"] * 0.98 / price_raw))
        min_out = int(amount * price_raw * haircut)
        return ("de-risk", send(vault, "swap(bool,uint256,uint256,bytes32)", "false", amount, min_out, rationale_hash))
    if no_reference or holding:
        return None
    cap = min(state["tradeCapBase"], base_bal)
    if cap > 0 and edge >= 0.10 and f["gap"] >= 40:
        min_out = int(cap / price_raw * haircut)
        return ("risk-on", send(vault, "swap(bool,uint256,uint256,bytes32)", "true", cap, min_out, rationale_hash))
    return None


def write_ledger(vault, state, actions):
    os.makedirs(DATA, exist_ok=True)
    first = max(0, state["roundCount"] - 200)
    rounds = [read_round(vault, i) for i in range(first, state["roundCount"])]
    with open(os.path.join(DATA, "ledger.json"), "w") as f:
        json.dump(dict(updatedAt=int(time.time()), rpc=RPC, state=state, rounds=rounds, lastActions=actions), f, indent=1)


def main():
    vault = os.environ.get("VAULT")
    if not vault:
        path = os.path.join(ROOT, "deployments", "mainnet.json")
        if not os.path.exists(path):
            print("no deployment yet: nothing to do")
            return
        vault = json.load(open(path))["vault"]
    model = json.load(open(os.path.join(HERE, "model.json")))
    actions = []
    state = read_state(vault)
    head, now_ts = latest_block()
    pol = state["policy"]

    if state["hasOpenRound"]:
        cur = read_round(vault, state["roundCount"] - 1)
        due = cur["startTime"] + pol["horizon"]
        wait_limit = int(os.environ.get("WAIT_IF_DUE_WITHIN", "0"))
        if 0 < due - now_ts <= wait_limit:
            # Scheduled runs are irregular. If the round ends soon, wait for it here instead of
            # leaving it to the next run, so rounds follow one another without long gaps.
            print("round %d resolves in %d s: waiting" % (cur["id"], due - now_ts))
            time.sleep(due - now_ts + 6)
            head, now_ts = latest_block()
        if now_ts < due:
            print("round %d resolves in %d s" % (cur["id"], due - now_ts))
        else:
            tx = send(vault, "resolve()")
            actions.append(dict(action="resolve", round=cur["id"], tx=tx))
            state = read_state(vault)
            head, now_ts = latest_block()

    if not state["hasOpenRound"]:
        if model["horizonSeconds"] != pol["horizon"] or model["deadbandTicks"] != pol["deadbandTicks"]:
            sys.exit("model was trained for a different horizon or deadband than the vault's policy")
        forecast_bp, rationale = build_forecast(state, model, head, now_ts)
        rationale["round"] = state["roundCount"]
        rationale["forecastBasisPoints"] = forecast_bp
        text = json.dumps(rationale, sort_keys=True, separators=(",", ":"))
        rationale_hash = keccak_text(text)
        os.makedirs(os.path.join(DATA, "rationales"), exist_ok=True)
        with open(os.path.join(DATA, "rationales", "%05d.json" % state["roundCount"]), "w") as f:
            f.write(text)
        try:
            traded = maybe_trade(state, forecast_bp, rationale, rationale_hash)
            if traded:
                actions.append(dict(action=traded[0], tx=traded[1]))
        except Exception as ex:  # noqa: BLE001
            # A refused trade (cooldown, price guard, cap) must not stop the forecast from going out.
            actions.append(dict(action="trade-skipped", reason=str(ex)[-200:]))
        tx = send(vault, "submitForecast(uint16[3],bytes32)", "[%d,%d,%d]" % tuple(forecast_bp), rationale_hash)
        actions.append(dict(action="forecast", round=state["roundCount"], forecast=forecast_bp, method=rationale["method"], tx=tx))
        state = read_state(vault)

    write_ledger(vault, state, actions)
    print(json.dumps(dict(stage=state["stage"], scoredRounds=state["scoredRounds"], eventRounds=state["eventRounds"],
                          tStatistic=state["tStatistic"], actions=actions)))


if __name__ == "__main__":
    main()
