// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {QCStats} from "../src/libraries/QCStats.sol";

/// @dev Exposes the internal library so reverts can be asserted.
contract QCStatsHarness {
    function brier(uint16[3] memory p, uint8 o) external pure returns (uint256) {
        return QCStats.brier(p, o);
    }

    function requireProbabilities(uint16[3] memory p) external pure {
        QCStats.requireProbabilities(p);
    }
}

contract QCStatsTest is Test {
    QCStatsHarness internal h = new QCStatsHarness();

    function test_brier_perfectAndWorst() public view {
        uint16[3] memory p = [uint16(0), 0, 10_000];
        assertEq(h.brier(p, 2), 0, "certain and right scores zero");
        assertEq(h.brier(p, 0), 2e8, "certain and wrong scores the maximum");
    }

    function test_brier_uniformForecast() public view {
        uint16[3] memory p = [uint16(3333), 3334, 3333];
        // 3333^2 + (10000-3334)^2 + 3333^2
        assertEq(h.brier(p, 1), 11_108_889 + 44_435_556 + 11_108_889);
    }

    function test_brier_rejectsBadOutcome() public {
        uint16[3] memory p = [uint16(3333), 3334, 3333];
        vm.expectRevert(QCStats.BadOutcome.selector);
        h.brier(p, 3);
    }

    function test_requireProbabilities() public {
        h.requireProbabilities([uint16(2000), 3000, 5000]);
        vm.expectRevert(QCStats.BadProbabilities.selector);
        h.requireProbabilities([uint16(2000), 3000, 5001]);
    }

    function test_baseline_startsUniform() public pure {
        uint16[3] memory q = QCStats.baseline([uint32(0), 0, 0]);
        assertEq(q[0], 3333);
        assertEq(q[1], 3334);
        assertEq(q[2], 3333);
    }

    function test_baseline_addOneSmoothing() public pure {
        // counts 1/7/2 -> (2, 8, 3) / 13
        uint16[3] memory q = QCStats.baseline([uint32(1), 7, 2]);
        assertEq(q[0], 1538);
        assertEq(q[2], 2307);
        assertEq(q[1], 10_000 - 1538 - 2307);
    }

    function testFuzz_baseline_sumsToOne(uint32 a, uint32 b, uint32 c) public pure {
        a = uint32(bound(a, 0, 1_000_000));
        b = uint32(bound(b, 0, 1_000_000));
        c = uint32(bound(c, 0, 1_000_000));
        uint16[3] memory q = QCStats.baseline([a, b, c]);
        assertEq(uint256(q[0]) + q[1] + q[2], 10_000);
    }

    function testFuzz_sqrt(uint256 x) public pure {
        x = bound(x, 0, type(uint128).max);
        uint256 y = QCStats.sqrt(x);
        assertLe(y * y, x);
        assertGt((y + 1) * (y + 1), x);
    }

    function test_meanAndSd_knownSample() public pure {
        // d = 1e6..5e6: mean 3e6, sample variance 2.5e12, sd 1_581_138
        int256 s = 15e6;
        uint256 q = (1 + 4 + 9 + 16 + 25) * 1e12;
        (int256 mean, uint256 sd) = QCStats.meanAndSd(5, s, q);
        assertEq(mean, 3e6);
        assertEq(sd, 1_581_138);
    }

    function test_passes_knownSample() public pure {
        // Same sample: t = 3e6 / (1.5811e6 / sqrt(5)) = 4.2426
        int256 s = 15e6;
        uint256 q = 55e12;
        assertTrue(QCStats.passes(5, s, q, 1645));
        assertTrue(QCStats.passes(5, s, q, 4242));
        assertFalse(QCStats.passes(5, s, q, 4243));
        assertEq(QCStats.tSquaredX1e6(5, s, q), 18_000_000); // t^2 = 18
    }

    function test_passes_needsPositiveMean() public pure {
        assertFalse(QCStats.passes(30, 0, 1e16, 1645));
        assertFalse(QCStats.passes(30, -5e7, 1e16, 1645));
        assertFalse(QCStats.passes(1, 5e7, 25e14, 1645), "one round is never enough");
    }

    function test_passes_zeroVariancePositiveMean() public pure {
        // Ten identical positive differences: the test statistic is unbounded.
        assertTrue(QCStats.passes(10, 10e6, 10e12, 5000));
    }

    /// @dev The square-root-free gate must agree with the textbook t statistic.
    function testFuzz_passes_matchesTStatistic(int64[20] memory raw, uint8 lenSeed, uint16 zSeed) public pure {
        uint256 n = bound(lenSeed, 3, 20);
        uint256 z = bound(zSeed, 1000, 4000);
        int256 s;
        uint256 q;
        for (uint256 i; i < n; ++i) {
            int256 d = bound(int256(raw[i]), -2e8, 2e8);
            s += d;
            q += uint256(d * d);
        }
        uint256 nq = n * q;
        uint256 s2 = uint256(s >= 0 ? s : -s) ** 2;
        vm.assume(nq > s2 && s != 0);
        // t * 1000 = |S| * 1000 * sqrt(n-1) / sqrt(nQ - S^2), computed with a scaled square root
        uint256 tX1000 = (uint256(s >= 0 ? s : -s) * 1000 * QCStats.sqrt((n - 1) * 1e12)) / QCStats.sqrt((nq - s2) * 1e12);
        vm.assume(tX1000 > z + 5 || tX1000 + 5 < z); // skip the rounding band at the boundary
        bool expected = s > 0 && tX1000 >= z;
        assertEq(QCStats.passes(n, s, q, z), expected);
    }

    function test_cusum_accumulatesShortfallsOnly() public pure {
        // reference 10: d = 4 adds 6, d = 30 would go negative and clamps at zero
        assertEq(QCStats.cusumNext(0, 10, 4), 6);
        assertEq(QCStats.cusumNext(6, 10, 4), 12);
        assertEq(QCStats.cusumNext(12, 10, 30), 0);
        assertEq(QCStats.cusumNext(0, -5, -9), 4);
    }
}
