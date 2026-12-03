# Gongjeong (공정): the on-chain vault of TradeNyang

This folder holds the contracts, agent and research behind TradeNyang's trading vault. It was developed in [hajinmo0725-max/gongjeong-hsk](https://github.com/hajinmo0725-max/gongjeong-hsk). Run every command below from this folder.

한국어 설명서: [docs/OVERVIEW.md](docs/OVERVIEW.md). 제출작 전체 설명은 [저장소 README](../README.md)에 있다.

A trading agent on HSK Chain that has to **earn** its permission to trade, and loses it when its
forecasts stop being better than chance. Part of TradeNyang, the entry for the HSK Chain Horizon Hackathon · Seoul, Track 1 (AI Agent Trading).

Status: contracts, deployment script and agent are complete and tested on a local chain and a mainnet fork. Not on mainnet at submission time.

## Idea

Most agent vaults limit *how much* an agent may trade. This one also decides *whether* it may trade,
using the statistics a factory uses to qualify and monitor a process:

1. **Forecast.** Each round the agent commits a three-way probability forecast (down / flat / up) for
   the WHSK/USDT pool's time-weighted price one horizon ahead.
2. **Score.** The contract resolves the round from the pool's own TWAP and scores the forecast with
   the multi-category Brier score, next to a baseline that only knows past outcome frequencies.
3. **Qualify.** At two looks a one-sided t test on the score differences decides whether the agent
   is better than the baseline. A look waits until the sample is large enough *and* contains enough
   rounds in which the price actually moved. Passing unlocks a small trading tier, then a full one.
   Before that the agent has, at most, a small probation allowance.
4. **Monitor.** After qualification a one-sided CUSUM chart watches the same differences. When it
   crosses its limit the agent is halted and can only reduce exposure until the owner requalifies it.

The agent cannot improve its record by choosing what gets scored: it may not trade while a round
is open, the end price is read from the pool's oracle at the horizon itself rather than at the moment
someone resolves the round, and a round left unresolved is booked as a loss.

Everything above runs on-chain in `src/QCVault.sol`; the arithmetic is in `src/libraries/QCStats.sol`.
The agent can never withdraw. The owner always can.

## Layout

| Path | Contents |
| --- | --- |
| `src/QCVault.sol` | Vault, forecast ledger, qualification gates, CUSUM monitor, guarded swaps |
| `src/libraries/QCStats.sol` | Brier score, baseline, square-root-free t test, CUSUM step |
| `src/libraries/TwapLib.sol` | Pool TWAP and quotes |
| `test/` | Foundry tests against real Uniswap V3 bytecode |
| `script/Deploy.s.sol` | Mainnet deployment with the default policy |
| `agent/run.py` | One agent cycle: resolve, forecast, optionally trade |
| `script/local/e2e.sh` | Runs the agent against a local chain with real Uniswap V3 |
| `research/` | Read-only data collector, backtest and gate simulation |
| `../backend/`, `../frontend/` | TradeNyang: pool analytics, MCP server and dashboard (by hiroshi145009), with tools that read this vault |
| `data/` | 45 days of pool history and reference prices |

## What the data said

Run on 45 days of the real pool (`research/backtest.py`, `research/gate_simulation.py`):

- 79% of two-hour rounds end flat. Against a baseline that starts with no knowledge, a forecaster
  with no skill passed the gate 55 to 75% of the time. The baseline now starts from historical
  outcome counts, and a look needs a minimum number of non-flat rounds. With both, no-skill
  forecasters pass 0 to 11% of the time.
- The forecaster in `agent/model.json` has a small edge. In the setting deployed here it passed the
  first look in roughly 45% of historical windows; that setting was the best of several, so the true
  figure is lower. The agent may well stay unqualified. That is the mechanism working, not failing.

## Run the tests

```bash
npm ci
forge test -vv
```

The tests deploy the unmodified Uniswap V3 factory, position manager and SwapRouter02 from their npm
artifacts and reproduce the shape of the mainnet pool (18-decimal WHSK as token0, 6-decimal USDT as
token1, 0.3% fee).

## Caveats

Not audited. Built in a few days for a hackathon. Keep balances small.

## License

GPL-3.0-or-later. Files under `src/libraries/uniswap/` come from Uniswap V3 and keep their own
license headers.
