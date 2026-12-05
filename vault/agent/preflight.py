"""TradeNyang's read-only quote protocol and the vault's integer TWAP floor."""
import json
import math
import os
import re
import time
import urllib.request
from urllib.parse import urlsplit

DEFAULT_URL = "http://127.0.0.1:3001/api/agent/preflight"
HASH = re.compile(r"0x[0-9a-fA-F]{64}")
RAW = re.compile(r"[1-9][0-9]{0,77}")
REJECTIONS = {
    "PRICE_IMPACT_LIMIT", "TRADE_SIZE_LIMIT", "SLIPPAGE_LIMIT", "STALE_BLOCK",
    "QUOTE_EXPIRED", "QUOTE_UNAVAILABLE", "TWAP_MINIMUM", "TWAP_FLOOR",
    "TWAP_FLOOR_EXCEEDS_QUOTE", "NO_ACTIVE_LIQUIDITY", "UNSUPPORTED_MARKET",
    "UNSUPPORTED_POOL", "UNSUPPORTED_CHAIN", "INVALID_INPUT", "MARKET_DATA_UNAVAILABLE",
    "ROUTE_MISMATCH", "UNVERIFIED_MARKET", "INVALID_AMOUNT", "TWAP_MINIMUM_UNMET", "INVALID_MINIMUM",
}


class Refusal(Exception):
    def __init__(self, code, evidence=None):
        super().__init__(code)
        self.code, self.evidence = code, evidence


# Integer factors and rounding from the vendored Uniswap TickMath.getSqrtRatioAtTick
# (GPL-2.0-or-later). QCVault uses the same Q192/Q128 split in TwapLib.quoteAtTick.
FACTORS = (
    0xfffcb933bd6fad37aa2d162d1a594001, 0xfff97272373d413259a46990580e213a,
    0xfff2e50f5f656932ef12357cf3c7fdcc, 0xffe5caca7e10e4e61c3624eaa0941cd0,
    0xffcb9843d60f6159c9db58835c926644, 0xff973b41fa98c081472e6896dfb254c0,
    0xff2ea16466c96a3843ec78b326b52861, 0xfe5dee046a99a2a811c461f1969c3053,
    0xfcbe86c7900a88aedcffc83b479aa3a4, 0xf987a7253ac413176f2b074cf7815e54,
    0xf3392b0822b70005940c7a398e4b70f3, 0xe7159475a2c29b7443b29c7fa6e889d9,
    0xd097f3bdfd2022b8845ad8f792aa5825, 0xa9f746462d870fdf8a65dc1f90e061e5,
    0x70d869a156d2a1b890bb3df62baf32f7, 0x31be135f97d08fd981231505542fcfa6,
    0x9aa508b5b7a84e1c677de54f3e99bc9, 0x5d6af8dedb81196699c329225ee604,
    0x2216e584f5fa1ea926041bedfe98, 0x48a170391f7dc42444e8fa2,
)


def fair_at_tick(tick, amount, input_is_token0):
    if not -887272 <= tick <= 887272:
        raise Refusal("INVALID_TWAP")
    ratio = 1 << 128
    for bit, factor in enumerate(FACTORS):
        if abs(tick) & (1 << bit):
            ratio = ratio * factor >> 128
    if tick > 0:
        ratio = ((1 << 256) - 1) // ratio
    sqrt = (ratio + (1 << 32) - 1) >> 32
    square, scale = sqrt * sqrt, 1 << 192
    if sqrt >= 1 << 128:
        square, scale = square >> 64, 1 << 128
    return (amount * square // scale) if input_is_token0 else (amount * scale // square)


def twap_floor(tick, amount, input_is_token0, fee, slippage):
    fair = fair_at_tick(tick, amount, input_is_token0)
    return (fair * (1_000_000 - fee) // 1_000_000) * (10_000 - slippage) // 10_000


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def loopback(url):
    return urlsplit(url).hostname in {"localhost", "127.0.0.1", "::1"}


def request_quote(request, rpc_url):
    url = os.environ.get("TRADE_PREFLIGHT_URL") or DEFAULT_URL
    target = urlsplit(url)
    if (target.username or target.password or target.query or target.fragment or
            not (target.scheme == "https" or target.scheme == "http" and loopback(url))):
        raise Refusal("INVALID_PREFLIGHT_ENDPOINT")
    if request["chainId"] != 177 and not (request["chainId"] == 31337 and loopback(rpc_url) and loopback(url)):
        raise Refusal("UNSUPPORTED_CHAIN")
    try:
        req = urllib.request.Request(url, data=json.dumps(request).encode(), headers={"Content-Type": "application/json"})
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=15) as response:
            raw = response.read(32769)
        if len(raw) > 32768:
            raise ValueError("oversize")
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            raise ValueError("invalid response")
        return parsed
    except (OSError, ValueError):
        raise Refusal("PREFLIGHT_UNAVAILABLE") from None


def checked_quote(request, reply, rpc, vault_router):
    if reply.get("approved") is not True or reply.get("status") != "PASSED":
        code = reply.get("code")
        reason = code if isinstance(code, str) and code in REJECTIONS else "PREFLIGHT_REJECTED"
        evidence = dict(status="REJECTED", code=reason, slippageToleranceBps=request["slippageToleranceBps"])
        for key in ("totalImpactPct", "feePct"):
            if type(reply.get(key)) in (int, float) and math.isfinite(reply[key]):
                evidence[key] = reply[key]
        for key in ("blockNumber", "expectedOutRaw", "quoterMinimumOutRaw", "twapMinimumOutRaw", "minimumOutRaw"):
            if isinstance(reply.get(key), str) and RAW.fullmatch(reply[key]):
                evidence[key] = reply[key]
        if isinstance(reply.get("blockHash"), str) and HASH.fullmatch(reply["blockHash"]):
            evidence["blockHash"] = reply["blockHash"]
        raise Refusal(reason, evidence)
    for key, value in request.items():
        received = reply.get(key)
        if key in ("poolAddress", "tokenIn", "tokenOut"):
            if not isinstance(received, str) or received.lower() != value.lower():
                raise Refusal("QUOTE_MISMATCH")
        elif type(received) is not type(value) or received != value:
            raise Refusal("QUOTE_MISMATCH")
    if not isinstance(reply.get("routerAddress"), str) or reply["routerAddress"].lower() != vault_router.lower():
        raise Refusal("ROUTE_MISMATCH")
    try:
        keys = ("expectedOutRaw", "quoterMinimumOutRaw", "twapMinimumOutRaw", "minimumOutRaw", "poolInputBalanceRaw")
        if not all(isinstance(reply[k], str) and RAW.fullmatch(reply[k]) for k in keys):
            raise Refusal("INVALID_QUOTE")
        expected, quoted, twap, minimum, reserve = (int(reply[k]) for k in keys)
        if (reply.get("twapChecked") is not True or quoted != expected * (10000 - request["slippageToleranceBps"]) // 10000
                or minimum != max(quoted, twap) or minimum > expected):
            raise Refusal("INVALID_MINIMUM")
        if int(request["amountInRaw"]) * 100 > reserve:
            raise Refusal("TRADE_SIZE_LIMIT")
        impact = reply["totalImpactPct"]
        if type(impact) not in (int, float) or not math.isfinite(impact) or impact > 1:
            raise Refusal("PRICE_IMPACT_LIMIT")
        if reply["feePct"] != request["feeTier"] / 10000:
            raise Refusal("QUOTE_MISMATCH")
        if (not isinstance(reply["blockNumber"], str) or not RAW.fullmatch(reply["blockNumber"]) or
                not isinstance(reply["blockHash"], str) or not HASH.fullmatch(reply["blockHash"])):
            raise Refusal("INVALID_QUOTE_BLOCK")
        if not all(type(reply[key]) is int for key in ("quotedAt", "expiresAt", "blockTimestamp")):
            raise Refusal("INVALID_QUOTE_TIME")
        block = rpc("eth_getBlockByNumber", [hex(int(reply["blockNumber"])), False])
        if not block or block["hash"].lower() != reply["blockHash"].lower() or int(block["timestamp"], 16) != reply["blockTimestamp"]:
            raise Refusal("QUOTE_CHAIN_MISMATCH")
        tip = rpc("eth_getBlockByNumber", ["latest", False])
        now = int(tip["timestamp"], 16)
        if request["chainId"] == 177:
            now = max(now, time.time())
        at, expiry = reply["quotedAt"], reply["expiresAt"]
        if (reply["blockTimestamp"] > now + 5 or at > now + 5 or now - reply["blockTimestamp"] >= 120 or
                not at < expiry <= min(at + 60, reply["blockTimestamp"] + 120) or expiry <= now):
            raise Refusal("QUOTE_EXPIRED")
    except (TypeError, KeyError, ValueError, OverflowError):
        raise Refusal("INVALID_QUOTE") from None
    # Retain only typed, verified evidence. Backend messages, URLs and arbitrary fields never enter the log.
    evidence = {k: reply[k] for k in ("status", "blockNumber", "blockHash", "quotedAt", "expiresAt", "totalImpactPct",
                "feePct", "slippageToleranceBps", "expectedOutRaw", "quoterMinimumOutRaw", "twapMinimumOutRaw", "minimumOutRaw")}
    return evidence, time.monotonic() + expiry - now
