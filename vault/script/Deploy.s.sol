// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {QCVault} from "../src/QCVault.sol";
import {IUniswapV3PoolMinimal} from "../src/interfaces/IUniswapV3PoolMinimal.sol";

/// @notice Deploys QCVault against the HSKSwap WHSK/USDT 0.3% pool on HSK Chain mainnet.
/// @dev Environment:
///        DEPLOYER_KEY   private key that pays for the deployment (required)
///        AGENT_ADDRESS  address allowed to forecast and trade (required)
///        OWNER_ADDRESS  owner of the vault (default: the deployer)
///        HARD_CAP_USDT  immutable per-trade ceiling in whole USDT (default 20)
///        POOL, ROUTER, BASE_TOKEN  override the mainnet addresses, for local runs only
contract Deploy is Script {
    address internal constant MAINNET_POOL = 0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC;
    address internal constant MAINNET_ROUTER = 0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3;
    address internal constant MAINNET_USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    uint256 internal constant HSK_MAINNET = 177;

    function run() external returns (QCVault vault) {
        uint256 key = vm.envUint("DEPLOYER_KEY");
        address agent = vm.envAddress("AGENT_ADDRESS");
        address owner = vm.envOr("OWNER_ADDRESS", vm.addr(key));
        address pool = vm.envOr("POOL", MAINNET_POOL);
        address router = vm.envOr("ROUTER", MAINNET_ROUTER);
        address base = vm.envOr("BASE_TOKEN", MAINNET_USDT);
        uint256 hardCap = vm.envOr("HARD_CAP_USDT", uint256(20)) * 1e6;

        require(agent != address(0) && agent != owner, "agent must be a separate address");
        if (pool == MAINNET_POOL) require(block.chainid == HSK_MAINNET, "mainnet addresses on another chain");
        require(IUniswapV3PoolMinimal(pool).fee() == 3000, "unexpected pool fee");
        require(
            IUniswapV3PoolMinimal(pool).token0() == base || IUniswapV3PoolMinimal(pool).token1() == base,
            "base token is not in the pool"
        );

        vm.startBroadcast(key);
        vault = new QCVault(owner, agent, pool, router, base, hardCap, defaultPolicy(), defaultLimits(hardCap), defaultPrior());
        vm.stopBroadcast();

        console2.log("QCVault", address(vault));
        console2.log("owner", owner);
        console2.log("agent", agent);
    }

    /// @dev Two-hour rounds with a 5-tick deadband: the setting under which 45 days of pool history
    ///      gave the forecaster its best chance, while no-skill forecasters stayed near the nominal
    ///      5% pass rate. See research/backtest.py.
    function defaultPolicy() public pure returns (QCVault.Policy memory) {
        return QCVault.Policy({
            horizon: 2 hours,
            twapWindow: 10 minutes,
            resolveGrace: 6 hours, // the outcome is fixed at the horizon, so a long grace only tolerates a late caller
            deadbandTicks: 5,
            tier1Rounds: 30,
            tier1MinEvents: 8,
            tier1ZX1000: 1645,
            tier1CapBps: 2000,
            tier2Rounds: 60,
            tier2MinEvents: 16,
            tier2ZX1000: 2326,
            cusumKX1000: 500,
            cusumHX1000: 4000,
            probationCapBps: 500
        });
    }

    function defaultLimits(uint256 hardCap) public pure returns (QCVault.Limits memory) {
        return QCVault.Limits({
            maxTradeBase: hardCap,
            minTradeInterval: 10 minutes,
            maxDeviationTicks: 100,
            maxSlippageBps: 100,
            maxDailyLossBps: 500,
            stopSlippageBps: 300
        });
    }

    /// @dev Outcome frequencies of 509 two-hour rounds between 2026-10-16 and 2026-11-27
    ///      (down 64, flat 401, up 44), scaled to a prior worth 100 rounds.
    function defaultPrior() public pure returns (uint32[3] memory prior) {
        prior = [uint32(13), 78, 9];
    }
}
