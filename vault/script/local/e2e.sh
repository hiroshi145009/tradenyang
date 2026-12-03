#!/usr/bin/env bash
# End-to-end check on a local chain: real Uniswap V3, the vault, and the agent run for three cycles.
# Needs Foundry (anvil, forge, cast), python3 and `npm ci`. Uses anvil's public test keys only.
set -euo pipefail
cd "$(dirname "$0")/../.."
PORT=${PORT:-8547}
export HSK_RPC="http://127.0.0.1:$PORT"
LOG=$(mktemp)
export DATA_DIR=${DATA_DIR:-$(mktemp -d)}
anvil --port "$PORT" --chain-id 31337 >"$LOG" 2>&1 &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null || true' EXIT
for _ in $(seq 1 50); do grep -q "Listening on" "$LOG" && break; sleep 0.2; done
mapfile -t KEYS < <(grep -oE '0x[0-9a-f]{64}' "$LOG" | head -2)
export DEPLOYER_KEY=${KEYS[0]}
export AGENT_KEY=${KEYS[1]}
export AGENT_ADDRESS=$(cast wallet address "$AGENT_KEY")
ME=$(cast wallet address "$DEPLOYER_KEY")
say() { printf '\n== %s\n' "$*"; }
field() { grep -E "^\s*$1 " | awk '{print $NF}' | tail -1; }
tx() { cast send "$@" --rpc-url "$HSK_RPC" --private-key "$DEPLOYER_KEY" >/dev/null; }
warp() { cast rpc evm_increaseTime "$1" --rpc-url "$HSK_RPC" >/dev/null; cast rpc evm_mine --rpc-url "$HSK_RPC" >/dev/null; }

say "deploy Uniswap V3 fixture"
OUT=$(forge script script/local/LocalFixture.s.sol --rpc-url "$HSK_RPC" --broadcast --slow 2>&1) || { echo "$OUT" | tail -30; exit 1; }
export POOL=$(echo "$OUT" | field POOL) ROUTER=$(echo "$OUT" | field ROUTER) BASE_TOKEN=$(echo "$OUT" | field BASE_TOKEN)
ASSET=$(echo "$OUT" | field ASSET)
echo "pool $POOL router $ROUTER base $BASE_TOKEN asset $ASSET"

say "deploy the vault with the production script"
OUT=$(forge script script/Deploy.s.sol --rpc-url "$HSK_RPC" --broadcast --slow 2>&1) || { echo "$OUT" | tail -30; exit 1; }
export VAULT=$(echo "$OUT" | field QCVault)
echo "vault $VAULT"
tx "$BASE_TOKEN" "mint(address,uint256)" "$VAULT" 40000000
warp 900

SWAP="exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))"
say "cycle 1: first forecast (reference price 1% above the pool, trading on)"
export TRADING_ENABLED=true CEX_PRICE_NOW=0.0810 CEX_PRICE_PREV=0.0800
python3 agent/run.py | tee /tmp/c1.json
grep -q '"risk-on"' /tmp/c1.json

say "price rises during the round, then two hours pass"
tx "$ROUTER" "$SWAP" "($BASE_TOKEN,$ASSET,3000,$ME,3000000000,0,0)"
warp 7300

say "cycle 2: resolve round 0, forecast round 1"
export CEX_PRICE_NOW=0.0795 CEX_PRICE_PREV=0.0810
python3 agent/run.py | tee /tmp/c2.json
grep -q '"de-risk"' /tmp/c2.json

say "cycle 3: nothing is due yet"
python3 agent/run.py

say "ledger"
python3 - <<'PY'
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
