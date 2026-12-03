// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {QCVault} from "../../src/QCVault.sol";
import {Deploy} from "../../script/Deploy.s.sol";
import {TwapLib} from "../../src/libraries/TwapLib.sol";
import {IERC20Minimal} from "../../src/interfaces/IERC20Minimal.sol";

/// @notice Runs the vault against the real HSKSwap contracts on a fork of HSK Chain mainnet.
/// @dev Skipped unless the test run forks chain 177:
///      forge test --match-path "test/fork/*" --fork-url https://mainnet.hsk.xyz -vv
contract MainnetForkTest is Test {
    address internal constant POOL = 0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC;
    address internal constant ROUTER = 0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3;
    address internal constant USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address internal constant WHSK = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;

    QCVault internal vault;
    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");

    function setUp() public {
        if (block.chainid != 177) return;
        Deploy d = new Deploy();
        vault = new QCVault(owner, agent, POOL, ROUTER, USDT, 20e6, d.defaultPolicy(), d.defaultLimits(20e6), d.defaultPrior());
        vm.prank(POOL); // the pool holds plenty of USDT; borrow some for the test
        (bool ok,) = USDT.call(abi.encodeWithSignature("transfer(address,uint256)", address(vault), 40e6));
        require(ok, "funding failed");
    }

    function test_fork_fullCycleAgainstRealPool() public {
        if (block.chainid != 177) {
            vm.skip(true);
            return;
        }
        assertTrue(vault.assetIsToken0(), "WHSK is token0");
        assertEq(vault.asset(), WHSK);
        assertEq(vault.nav(), 40e6);
        QCVault.Policy memory p = vault.getPolicy();

        // Between rounds: a probation-sized buy through the real router.
        uint256 cap = vault.tradeCapBase();
        assertEq(cap, 1e6, "5% of 20 USDT");
        int24 twap = TwapLib.meanTick(POOL, p.twapWindow);
        uint256 fair = TwapLib.quoteAtTick(twap, cap, false);
        uint256 minOut = (fair * 997 / 1000) * 995 / 1000;
        vm.prank(agent);
        uint256 got = vault.swap(true, cap, minOut, bytes32("fork"));
        assertGe(got, minOut);
        assertEq(IERC20Minimal(WHSK).balanceOf(address(vault)), got);

        // A round: forecast, wait for the horizon, resolve late but inside the grace period.
        uint16[3] memory f = [uint16(1000), 8000, 1000];
        vm.prank(agent);
        uint256 id = vault.submitForecast(f, bytes32("fork"));
        vm.warp(block.timestamp + p.horizon + 900);
        vm.roll(block.number + (p.horizon + 900) / 2);
        vault.resolve();
        QCVault.Round memory r = vault.getRound(id);
        assertEq(uint8(r.status), uint8(QCVault.RoundStatus.Scored));
        assertEq(r.outcome, 1, "no swaps on the fork, so the round is flat");
        assertGt(r.scoreDiff, -1e8);
        assertEq(vault.scoredRounds(), 1);

        // Between rounds again: sell everything back.
        uint256 held = IERC20Minimal(WHSK).balanceOf(address(vault));
        twap = TwapLib.meanTick(POOL, p.twapWindow);
        uint256 minBase = (TwapLib.quoteAtTick(twap, held, true) * 997 / 1000) * 995 / 1000;
        vm.prank(agent);
        vault.swap(false, held, minBase, bytes32("fork"));
        assertEq(IERC20Minimal(WHSK).balanceOf(address(vault)), 0);
        assertGt(vault.nav(), 39_900_000, "a round trip of 1 USDT costs about 0.6%");

        // The owner can always take everything out.
        uint256 bal = IERC20Minimal(USDT).balanceOf(address(vault));
        vm.prank(owner);
        vault.withdraw(USDT, bal);
        assertEq(IERC20Minimal(USDT).balanceOf(owner), bal);
    }
}
