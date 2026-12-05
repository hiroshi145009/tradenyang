#!/usr/bin/env bash
# End-to-end check on a local chain: real Uniswap V3, the vault, and the agent run for three cycles.
# Needs Foundry (anvil, forge, cast), python3 and `npm ci`. Uses anvil's public test keys only.
set -euo pipefail
cd "$(dirname "$0")/../.."
PORT=${PORT:-8547}
PYTHON_BIN=${PYTHON_BIN:-python3}
export HSK_RPC="http://127.0.0.1:$PORT"
export DATA_DIR=${DATA_DIR:-$(mktemp -d)}
export VAULT_DECISION_FILE="$DATA_DIR/decision.json"
coproc E2E_ANVIL { exec anvil --port "$PORT" --chain-id 31337 2>&1; }
ANVIL=$E2E_ANVIL_PID
exec {ANVIL_OUTPUT}<&"${E2E_ANVIL[0]}"
PREFLIGHT_PID=""
trap 'if [ -n "$PREFLIGHT_PID" ]; then kill "$PREFLIGHT_PID" 2>/dev/null || true; fi; kill "$ANVIL" 2>/dev/null || true' EXIT
# Capture the first two published Anvil development accounts from the startup pipe, never a log file.
KEYS=()
while IFS= read -r -t 20 line <&"$ANVIL_OUTPUT"; do
  if [[ $line =~ ^\([01]\)[[:space:]]+(0x[0-9a-fA-F]{64})[[:space:]]*$ ]]; then KEYS+=("${BASH_REMATCH[1]}"); fi
  [[ $line != *"Listening on"* ]] || break
done
[[ ${#KEYS[@]} -eq 2 ]] || { echo "Anvil fixture did not start with its two development accounts." >&2; exit 1; }
unset line BASH_REMATCH
cat <&"$ANVIL_OUTPUT" >/dev/null &
export DEPLOYER_KEY=${KEYS[0]}
export AGENT_KEY=${KEYS[1]}
unset KEYS
export AGENT_ADDRESS=$(cast wallet address "$AGENT_KEY")
ME=$(cast wallet address "$DEPLOYER_KEY")
say() { printf '\n== %s\n' "$*"; }
field() { grep -E "^\s*$1 " | awk '{print $NF}' | tail -1; }
forge_failure() { printf '%s\n' "$1" | sed -E 's/(0x)?[a-fA-F0-9]{64}/[redacted]/g' | tail -30 >&2; }
tx() { cast send "$@" --rpc-url "$HSK_RPC" --private-key "$DEPLOYER_KEY" >/dev/null; }
warp() { cast rpc evm_increaseTime "$1" --rpc-url "$HSK_RPC" >/dev/null; cast rpc evm_mine --rpc-url "$HSK_RPC" >/dev/null; }
check_decision() {
  "$PYTHON_BIN" - "$1" <<'PY'
import json
import os
import sys
with open(os.environ["VAULT_DECISION_FILE"], encoding="utf-8") as file:
    d = json.load(file)
q = d["preflight"]
assert d["chainId"] == 31337 and d["signal"] == sys.argv[1] and d["status"] == "CONFIRMED" and d["sent"] is True
assert q["status"] == "PASSED" and q["totalImpactPct"] <= 1
floor = max(int(q["quoterMinimumOutRaw"]), int(q["twapMinimumOutRaw"]))
assert 0 < floor == int(q["minimumOutRaw"]) <= int(q["expectedOutRaw"])
assert len(d["transactionHash"]) == 66 and q["blockHash"].startswith("0x")
print("verified", d["signal"], "preflight at local block", q["blockNumber"], "and both output floors")
PY
}

say "deploy Uniswap V3 fixture"
OUT=$(forge script script/local/LocalFixture.s.sol --rpc-url "$HSK_RPC" --broadcast --slow 2>&1) || { forge_failure "$OUT"; exit 1; }
export POOL=$(echo "$OUT" | field POOL) ROUTER=$(echo "$OUT" | field ROUTER) BASE_TOKEN=$(echo "$OUT" | field BASE_TOKEN)
export ASSET=$(echo "$OUT" | field ASSET) FACTORY=$(echo "$OUT" | field FACTORY) QUOTER=$(echo "$OUT" | field QUOTER)
echo "pool $POOL router $ROUTER base $BASE_TOKEN asset $ASSET"

say "deploy the vault with the production script"
OUT=$(forge script script/Deploy.s.sol --rpc-url "$HSK_RPC" --broadcast --slow 2>&1) || { forge_failure "$OUT"; exit 1; }
export VAULT=$(echo "$OUT" | field QCVault)
echo "vault $VAULT"
tx "$BASE_TOKEN" "mint(address,uint256)" "$VAULT" 40000000
warp 900

say "start read-only TradeNyang preflight on the local V3 fixture"
export PREFLIGHT_PORT=${PREFLIGHT_PORT:-3057}
export TRADE_PREFLIGHT_URL="http://127.0.0.1:$PREFLIGHT_PORT/api/agent/preflight"
env -u AGENT_KEY -u DEPLOYER_KEY node --import tsx script/local/preflight.mts &
PREFLIGHT_PID=$!
for _ in $(seq 1 50); do curl -fsS "http://127.0.0.1:$PREFLIGHT_PORT/health" >/dev/null 2>&1 && break; sleep 0.2; done
curl -fsS "http://127.0.0.1:$PREFLIGHT_PORT/health" >/dev/null

SWAP="exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))"
say "cycle 1: first forecast (reference price 1% above the pool, trading on)"
export TRADING_ENABLED=true CEX_PRICE_NOW=0.0810 CEX_PRICE_PREV=0.0800
"$PYTHON_BIN" agent/run.py | tee /tmp/c1.json
grep -q '"risk-on"' /tmp/c1.json
check_decision buy

say "price rises during the round, then two hours pass"
tx "$ROUTER" "$SWAP" "($BASE_TOKEN,$ASSET,3000,$ME,3000000000,0,0)"
warp 7300

say "cycle 2: resolve round 0, forecast round 1"
export CEX_PRICE_NOW=0.0795 CEX_PRICE_PREV=0.0810
"$PYTHON_BIN" agent/run.py | tee /tmp/c2.json
grep -q '"de-risk"' /tmp/c2.json
check_decision sell

say "cycle 3: nothing is due yet"
"$PYTHON_BIN" agent/run.py

say "ledger"
"$PYTHON_BIN" - <<'PY'
import json
import os
l = json.load(open(os.path.join(os.environ["DATA_DIR"], "ledger.json")))
s = l["state"]
print("stage", s["stage"], "scored", s["scoredRounds"], "events", s["eventRounds"], "nav", s["nav"], "cap", s["tradeCapBase"])
for r in l["rounds"]:
    print(r["id"], r["status"], "outcome", r["outcome"], "traded", r["traded"], "diff", r["scoreDiff"], r["forecast"], r["baseline"])
assert l["rounds"][0]["status"] in ("Scored", "Voided") and l["rounds"][1]["status"] == "Open"
print("e2e ok")
PY

# Optional: run another check against the same chain before it is shut down.
if [ -n "${E2E_HOOK:-}" ]; then say "hook"; eval "$E2E_HOOK"; fi
