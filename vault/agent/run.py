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
from contextlib import contextmanager
import json
import math
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from preflight import HASH, Refusal, checked_quote, loopback, request_quote, twap_floor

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
    "pool": "0x16f0115b", "poolFee": "0x089fe6aa", "router": "0xf887ea40", "balanceOf": "0x70a08231", "slot0": "0x3850c7bd",
}


# ----------------------------------------------------------------------------- chain access

def rpc(method, params, tries=4):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(RPC, data=body, headers=UA), timeout=45) as r:
                out = json.load(r)
            if "error" in out:
                raise RuntimeError(str(out["error"]))
            return out["result"]
        except Exception:  # noqa: BLE001
            time.sleep(1 + attempt)
    raise RuntimeError("RPC read unavailable") from None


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
    if not math.isfinite(price) or price <= 0:
        raise ValueError("invalid reference price")
    return math.log(price * 1e-12) / LOG_1P0001


def reference_ticks(now_ts, horizon, allow_override=False):
    """Reference-venue tick now and one horizon ago, from the last fully closed 5-minute candles."""
    if allow_override and os.environ.get("CEX_PRICE_NOW"):
        now_p = float(os.environ["CEX_PRICE_NOW"])
        prev_p = float(os.environ.get("CEX_PRICE_PREV", now_p))
        return price_to_tick(now_p), price_to_tick(prev_p), "override", None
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
        opened, price = candles[i]
        if t - (opened + 300) > 600:
            raise RuntimeError("stale reference candle")
        return price, opened + 300

    current, closed = close_before(now_ts)
    previous, _ = close_before(now_ts - horizon)
    return price_to_tick(current), price_to_tick(previous), "kucoin", closed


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
        base=addr(view(vault, "base")[0]), asset=addr(view(vault, "asset")[0]), poolFee=uint(view(vault, "poolFee")[0]),
        router=addr(view(vault, "router")[0]),
        chainId=int(rpc("eth_chainId", []), 16),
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

class SubmissionError(Exception):
    def __init__(self, code, sent=None, tx=None):
        super().__init__(code)
        self.code, self.sent, self.tx = code, sent, tx


def send(vault, signature, *args, deadline=None, expiry_code="QUOTE_EXPIRED"):
    key = (os.environ.get("AGENT_KEY") or "").strip()
    if not key:
        raise SubmissionError("SIGNER_UNAVAILABLE", False)
    if not key.startswith("0x"):
        key = "0x" + key  # wallets often export keys without the prefix
    try:
        gas_price = int(rpc("eth_gasPrice", []), 16) * 125 // 100
    except Exception:
        raise SubmissionError("GAS_UNAVAILABLE", False) from None
    cmd = ["cast", "send", vault, signature, *[str(a) for a in args], "--rpc-url", RPC, "--private-key", key,
           "--legacy", "--gas-price", str(gas_price), "--json"]
    if deadline is not None and time.monotonic() >= deadline:
        raise Refusal(expiry_code)
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    except FileNotFoundError:
        raise SubmissionError("SIGNER_UNAVAILABLE", False) from None
    except (OSError, subprocess.SubprocessError):
        # TimeoutExpired embeds argv (including the signer credential). Never log it.
        raise SubmissionError("SUBMISSION_UNKNOWN") from None
    try:
        receipt = json.loads(res.stdout)
        tx = receipt["transactionHash"]
        if not isinstance(tx, str) or not HASH.fullmatch(tx):
            raise ValueError("Invalid receipt")
        status = int(str(receipt["status"]), 0)
    except (ValueError, KeyError, TypeError):
        raise SubmissionError("SUBMISSION_UNKNOWN") from None
    if status == 0:
        raise SubmissionError("VAULT_REVERTED", True, tx)
    if res.returncode or status != 1:
        raise SubmissionError("SUBMISSION_UNKNOWN", True, tx)
    return tx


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
        ref_now, ref_prev, source, closed = reference_ticks(now_ts, horizon, state["chainId"] == 31337 and loopback(RPC))
        features.update(gap=ref_now - twap_now, cexReturn=ref_now - ref_prev, referenceSource=source, referenceTimestamp=closed)
        probs = predict(model, features)
        method = model["version"]
    except Exception:  # noqa: BLE001
        # Without a reference price the model has nothing to say: recite the baseline (score difference zero).
        features.update(gap=None, cexReturn=None, referenceSource="unavailable", referenceTimestamp=None)
        probs = [b / 10000 for b in state["baseline"]]
        method = "baseline-fallback"
    return to_basis_points(probs), dict(method=method, features=features, probabilities=probs, block=head, timestamp=now_ts)


def decision_path():
    return os.environ.get("VAULT_DECISION_FILE") or os.path.join(DATA, "decision.json")


@contextmanager
def decision_lock():
    path = os.path.abspath(decision_path()) + ".lock"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a+b") as f:
        if os.name == "nt":
            import msvcrt
            if not f.tell():
                f.write(b"0")
                f.flush()
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # Closing the descriptor releases the OS lock, including on process failure.
        yield


def previous_decision(state, round_id):
    try:
        with open(decision_path(), encoding="utf-8") as f:
            prev = json.load(f)
    except FileNotFoundError:
        return None
    if not isinstance(prev, dict):
        raise RuntimeError("Invalid decision journal")
    if (prev.get("chainId"), str(prev.get("vaultAddress")).lower()) == (state["chainId"], state["vault"].lower()):
        saved_round = prev.get("roundId")
        if type(saved_round) is int and saved_round > round_id:
            raise RuntimeError("A newer vault round already has a decision")
        if saved_round == round_id:
            return prev
    return None


def write_text_atomic(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def record(decision, status, reason, sent=False, tx=None):
    updated = dict(decision, recordedAt=int(time.time()), status=status, reasonCode=reason, sent=sent, transactionHash=tx)
    write_text_atomic(os.path.abspath(decision_path()), json.dumps(updated, allow_nan=False))
    decision.update(updated)
    return decision


def decision_base(state, forecast=None, rationale=None):
    rationale = rationale or {}
    f = rationale.get("features", {})
    ref = f.get("referenceSource")
    return dict(schemaVersion=1, chainId=state["chainId"], vaultAddress=state["vault"], roundId=state.get("roundCount"),
                marketBlock=str(rationale["block"]) if "block" in rationale else None, marketTimestamp=rationale.get("timestamp"),
                forecastBps=dict(zip(("down", "flat", "up"), forecast)) if forecast else None,
                referenceSource=ref if ref in ("kucoin", "override") else "unavailable",
                referenceTimestamp=f.get("referenceTimestamp"), gapTicks=f.get("gap"), stage=state.get("stage"), paused=state.get("paused"),
                tradeCapBaseRaw=str(state["tradeCapBase"]) if "tradeCapBase" in state else None,
                tradingEnabled=os.environ.get("TRADING_ENABLED", "").lower() == "true", signal=None, amountInRaw=None, preflight=None)


def simulate_swap(state, buy, amount, minimum, rationale_hash):
    # eth_call executes all existing QCVault guards at the latest state without a signature.
    data = "0x352ff9fd" + "%064x%064x%064x" % (int(buy), amount, minimum) + rationale_hash[2:]
    try:
        result = rpc("eth_call", [{"from": state["agent"], "to": state["vault"], "data": data}, "latest"], tries=1)
        if len(result) != 66 or int(result, 16) < minimum:
            raise ValueError("unconfirmed output")
    except Exception:
        raise Refusal("VAULT_SIMULATION_FAILED") from None


def trade_decision(state, forecast, rationale, rationale_hash, decision):
    f = rationale["features"]
    if state["hasOpenRound"] or state["paused"] or not state["assetIsToken0"]:
        reason = "ROUND_OPEN" if state["hasOpenRound"] else "VAULT_PAUSED" if state["paused"] else "UNSUPPORTED_ORIENTATION"
        return record(decision, "BLOCKED", reason)
    vault, tick = state["vault"], f["twapTick"]
    asset_bal = balance(state["asset"], vault)
    price_raw = 1.0001 ** tick
    holding = asset_bal * price_raw > 100_000
    edge_bps, gap = forecast[2] - forecast[0], f.get("gap")
    if holding and (state["stage"] == "Halted" or gap is not None and (edge_bps <= 0 or gap <= 0)):
        buy = False
        amount = min(asset_bal, int(state["limits"]["maxTradeBase"] * 0.98 / price_raw))
    elif not holding and gap is not None and edge_bps >= 1000 and gap >= 40:
        buy = True
        amount = min(state["tradeCapBase"], balance(state["base"], vault))
    else:
        decision["signal"] = "hold"
        reason = "REFERENCE_UNAVAILABLE" if gap is None else "HOLD_POSITION" if holding else "NO_SIGNAL"
        return record(decision, "HELD", reason)
    decision.update(signal="buy" if buy else "sell", amountInRaw=str(amount))
    if not decision["tradingEnabled"]:
        return record(decision, "HELD", "TRADING_DISABLED")
    if buy and state["chainId"] == 177:
        closed = f.get("referenceTimestamp")
        if (f.get("referenceSource") != "kucoin" or type(closed) is not int or
                not 0 <= time.time() - closed <= 600 or not 0 <= time.time() - rationale["timestamp"] <= 120):
            return record(decision, "BLOCKED", "REFERENCE_UNAVAILABLE")
    if amount <= 0:
        reason = "ZERO_CAP" if buy and not state["tradeCapBase"] else "NO_BALANCE" if buy else "ZERO_AMOUNT"
        return record(decision, "BLOCKED", reason)
    # Keep the agent's historical 50-bps tolerance, tightened by any stricter owner limit.
    slip = min(50, state["limits"]["maxSlippageBps"])
    for attempt in range(2):
        try:
            # Re-read the TWAP for the order independently of the forecast's market timestamp.
            minimum = twap_floor(twap_tick(state["pool"], state["policy"]["twapWindow"]), amount, not buy, state["poolFee"], slip)
            if minimum <= 0:
                raise Refusal("INVALID_MINIMUM")
            req = dict(chainId=state["chainId"], poolAddress=state["pool"], feeTier=state["poolFee"],
                       direction=decision["signal"], tokenIn=state["base"] if buy else state["asset"],
                       tokenOut=state["asset"] if buy else state["base"], amountInRaw=str(amount),
                       slippageToleranceBps=slip, twapMinimumOutRaw=str(minimum))
            reply = request_quote(req, RPC)
            evidence, deadline = checked_quote(req, reply, rpc, state["router"])
            decision["preflight"] = evidence
            minimum = int(evidence["minimumOutRaw"])
            simulate_swap(state, buy, amount, minimum, rationale_hash)
            if buy and state["chainId"] == 177:
                remaining = min(rationale["timestamp"] + 120, f["referenceTimestamp"] + 600) - time.time()
                if remaining <= 0:
                    return record(decision, "BLOCKED", "REFERENCE_UNAVAILABLE")
                deadline = min(deadline, time.monotonic() + remaining)
            if time.monotonic() >= deadline:
                raise Refusal("QUOTE_EXPIRED")
            # Persist the uncertain state before entering the external signer. Never replay an ambiguous submission.
            record(decision, "SUBMISSION_UNKNOWN", "SUBMISSION_IN_PROGRESS", sent=None)
            tx = send(vault, "swap(bool,uint256,uint256,bytes32)", "true" if buy else "false",
                      amount, minimum, rationale_hash, deadline=deadline)
            return record(decision, "CONFIRMED", "TRADE_CONFIRMED", sent=True, tx=tx)
        except Refusal as ex:
            if ex.code == "QUOTE_EXPIRED" and attempt == 0:
                continue
            if ex.code != "VAULT_SIMULATION_FAILED":
                decision["preflight"] = ex.evidence or dict(status="REJECTED", code=ex.code, slippageToleranceBps=slip)
            return record(decision, "BLOCKED", ex.code)


def maybe_trade(state, forecast_bp, rationale, rationale_hash):
    # The cycle lock covers the rationale, journal, swap and forecast as one writer.
    previous = previous_decision(state, state["roundCount"])
    if previous and previous.get("status") in ("CONFIRMED", "SUBMISSION_UNKNOWN"):
        return previous
    decision = decision_base(state, forecast_bp, rationale)
    decision["rationaleHash"] = rationale_hash
    try:
        return trade_decision(state, forecast_bp, rationale, rationale_hash, decision)
    except SubmissionError as ex:
        return record(decision, "SUBMISSION_UNKNOWN" if ex.sent is None or ex.code == "SUBMISSION_UNKNOWN" else "FAILED",
                      ex.code, sent=ex.sent, tx=ex.tx)
    except Exception:
        if decision.get("status") == "SUBMISSION_UNKNOWN":
            return record(decision, "SUBMISSION_UNKNOWN", "SUBMISSION_UNKNOWN", sent=None)
        return record(decision, "BLOCKED", "DATA_UNAVAILABLE")


def record_without_trade(state, round_id, status, reason, forecast=None):
    if previous_decision(state, round_id):
        return
    d = decision_base(state, forecast)
    d["roundId"] = round_id
    record(d, status, reason)


def forecast_lifetime(state, timestamp, tip_timestamp):
    now = max(time.time(), tip_timestamp) if state["chainId"] == 177 else tip_timestamp
    return timestamp + 120 - now if timestamp <= now + 5 else 0


def prepare_forecast(state, model, head, now_ts):
    round_id = state["roundCount"]
    folder = os.path.join(DATA, "rationales")
    previous = previous_decision(state, round_id)
    prior_hash = None
    if previous and previous.get("status") in ("CONFIRMED", "SUBMISSION_UNKNOWN"):
        prior_hash = previous.get("rationaleHash")
        if not isinstance(prior_hash, str) or not HASH.fullmatch(prior_hash):
            raise RuntimeError("Cannot verify the original trade rationale hash")
        with open(os.path.join(folder, "by-hash", prior_hash + ".json"), encoding="utf-8") as f:
            text = f.read()
        if keccak_text(text) != prior_hash:
            raise RuntimeError("Archived trade rationale does not match its hash")
        rationale = json.loads(text)
        forecast = rationale["forecastBasisPoints"]
        if (rationale["round"] != round_id or
                rationale["chainId"] != state["chainId"] or rationale["vaultAddress"] != state["vault"].lower() or
                rationale["timestamp"] != previous.get("marketTimestamp") or
                str(rationale["block"]) != previous.get("marketBlock") or
                len(forecast) != 3 or dict(zip(("down", "flat", "up"), forecast)) != previous.get("forecastBps")):
            raise RuntimeError("Original trade rationale does not match the decision journal")
        if forecast_lifetime(state, rationale["timestamp"], now_ts) > 0:
            write_text_atomic(os.path.join(folder, "%05d.json" % round_id), text)
            return forecast, rationale, prior_hash
    try:
        forecast, rationale = build_forecast(state, model, head, now_ts)
    except Exception:
        record_without_trade(state, round_id, "BLOCKED", "DATA_UNAVAILABLE")
        raise RuntimeError("Forecast inputs unavailable") from None
    rationale.update(round=round_id, forecastBasisPoints=forecast, chainId=state["chainId"], vaultAddress=state["vault"].lower())
    if prior_hash:
        # The new forecast starts at a new market observation. Keep the swap's evidence addressable.
        rationale["priorTradeRationaleHash"] = prior_hash
    text = json.dumps(rationale, sort_keys=True, separators=(",", ":"), allow_nan=False)
    rationale_hash = keccak_text(text)
    if not HASH.fullmatch(rationale_hash):
        raise RuntimeError("Invalid rationale hash")
    archive = os.path.join(folder, "by-hash", rationale_hash + ".json")
    if os.path.exists(archive):
        with open(archive, encoding="utf-8") as f:
            if f.read() != text:
                raise RuntimeError("Archived rationale does not match its hash")
    else:
        write_text_atomic(archive, text)
    write_text_atomic(os.path.join(folder, "%05d.json" % round_id), text)
    return forecast, rationale, rationale_hash


def write_ledger(vault, state, actions):
    os.makedirs(DATA, exist_ok=True)
    first = max(0, state["roundCount"] - 200)
    rounds = [read_round(vault, i) for i in range(first, state["roundCount"])]
    with open(os.path.join(DATA, "ledger.json"), "w") as f:
        json.dump(dict(updatedAt=int(time.time()), chainId=state["chainId"], state=state, rounds=rounds, lastActions=actions), f, indent=1)


def main():
    vault = os.environ.get("VAULT")
    if not vault:
        path = os.path.join(ROOT, "deployments", "mainnet.json")
        if not os.path.exists(path):
            print("no deployment yet: nothing to do")
            return
        vault = json.load(open(path))["vault"]
    with decision_lock():
        run_cycle(vault)


def run_cycle(vault):
    with open(os.path.join(HERE, "model.json"), encoding="utf-8") as f:
        model = json.load(f)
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
            # Preserve the original trade decision for this same forecast on repeated polls.
            record_without_trade(state, cur["id"], "HELD", "ROUND_OPEN", cur["forecast"])
        else:
            tx = send(vault, "resolve()")
            actions.append(dict(action="resolve", round=cur["id"], tx=tx))
            state = read_state(vault)
            head, now_ts = latest_block()

    if not state["hasOpenRound"]:
        if model["horizonSeconds"] != pol["horizon"] or model["deadbandTicks"] != pol["deadbandTicks"]:
            sys.exit("model was trained for a different horizon or deadband than the vault's policy")
        forecast_bp, rationale, rationale_hash = prepare_forecast(state, model, head, now_ts)
        decision = maybe_trade(state, forecast_bp, rationale, rationale_hash)
        if decision["status"] == "CONFIRMED":
            actions.append(dict(action="risk-on" if decision["signal"] == "buy" else "de-risk", tx=decision["transactionHash"]))
        elif decision["status"] == "SUBMISSION_UNKNOWN":
            actions.append(dict(action="trade-submission-unknown", reason=decision["reasonCode"], tx=decision["transactionHash"]))
        else:
            actions.append(dict(action="trade-skipped", reason=decision["reasonCode"]))
        _, tip_timestamp = latest_block()
        remaining = forecast_lifetime(state, rationale["timestamp"], tip_timestamp)
        if remaining <= 0:
            raise Refusal("STALE_FORECAST")
        tx = send(vault, "submitForecast(uint16[3],bytes32)", "[%d,%d,%d]" % tuple(forecast_bp), rationale_hash,
                  deadline=time.monotonic() + remaining, expiry_code="STALE_FORECAST")
        actions.append(dict(action="forecast", round=state["roundCount"], forecast=forecast_bp, method=rationale["method"], tx=tx))
        state = read_state(vault)

    write_ledger(vault, state, actions)
    print(json.dumps(dict(stage=state["stage"], scoredRounds=state["scoredRounds"], eventRounds=state["eventRounds"],
                          tStatistic=state["tStatistic"], actions=actions)))


if __name__ == "__main__":
    main()
