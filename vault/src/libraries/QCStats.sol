// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.24;

/// @title Scoring and test statistics for forecast quality control
/// @notice Pure integer arithmetic for the three steps the vault applies to an agent's forecasts:
///         score each round (Brier), test whether the agent beats a baseline (one-sided t test),
///         and watch for a later loss of skill (one-sided CUSUM).
/// @dev Probabilities are in basis points (ONE = 10_000). A Brier score is therefore scaled by
///      ONE^2 = 1e8 and lies in [0, 2e8]. Score differences inherit that scale.
library QCStats {
    uint256 internal constant ONE = 10_000;
    uint256 internal constant OUTCOMES = 3;

    error BadProbabilities();
    error BadOutcome();

    /// @notice Multi-category Brier score of forecast `p` against the realised `outcome`.
    /// @param p Three probabilities in basis points that sum to ONE.
    /// @param outcome Index of the category that occurred (0, 1 or 2).
    /// @return score Sum of squared errors, scaled by 1e8. Lower is better.
    function brier(uint16[3] memory p, uint8 outcome) internal pure returns (uint256 score) {
        if (outcome >= OUTCOMES) revert BadOutcome();
        for (uint256 k; k < OUTCOMES; ++k) {
            uint256 o = k == outcome ? ONE : 0;
            uint256 diff = p[k] > o ? p[k] - o : o - p[k];
            score += diff * diff;
        }
    }

    /// @notice Reverts unless `p` is a probability vector in basis points.
    function requireProbabilities(uint16[3] memory p) internal pure {
        if (uint256(p[0]) + p[1] + p[2] != ONE) revert BadProbabilities();
    }

    /// @notice Baseline forecast: observed outcome frequencies with add-one smoothing.
    /// @dev q_k = (c_k + 1) / (n + 3). Flooring leaves a remainder of at most 2 bp, which is
    ///      assigned to the middle category so the vector sums to ONE exactly.
    function baseline(uint32[3] memory counts) internal pure returns (uint16[3] memory q) {
        uint256 total = uint256(counts[0]) + counts[1] + counts[2] + OUTCOMES;
        q[0] = uint16(((uint256(counts[0]) + 1) * ONE) / total);
        q[2] = uint16(((uint256(counts[2]) + 1) * ONE) / total);
        q[1] = uint16(ONE - q[0] - q[2]);
    }

    /// @notice One-sided t test of H0: mean score difference <= 0, without a square root.
    /// @dev With S = sum(d) and Q = sum(d^2) over n rounds, t^2 = S^2 (n-1) / (nQ - S^2).
    ///      The test passes when S > 0 and t >= z, i.e. S^2 (n-1) >= z^2 (nQ - S^2).
    /// @param zX1000 Critical value times 1000 (1645 for a one-sided 5% test).
    function passes(uint256 n, int256 sumD, uint256 sumD2, uint256 zX1000) internal pure returns (bool) {
        if (n < 2 || sumD <= 0) return false;
        uint256 s2 = uint256(sumD) * uint256(sumD);
        uint256 nQ = n * sumD2;
        // nQ >= S^2 always (Cauchy-Schwarz). Equality means zero variance with a positive mean.
        if (nQ <= s2) return true;
        return s2 * (n - 1) * 1e6 >= zX1000 * zX1000 * (nQ - s2);
    }

    /// @notice t^2 scaled by 1e6, signed by the direction of the mean. For display only.
    function tSquaredX1e6(uint256 n, int256 sumD, uint256 sumD2) internal pure returns (int256) {
        if (n < 2 || sumD == 0) return 0;
        uint256 absS = sumD > 0 ? uint256(sumD) : uint256(-sumD);
        uint256 s2 = absS * absS;
        uint256 nQ = n * sumD2;
        if (nQ <= s2) return sumD > 0 ? type(int256).max : type(int256).min;
        int256 t2 = int256((s2 * (n - 1) * 1e6) / (nQ - s2));
        return sumD > 0 ? t2 : -t2;
    }

    /// @notice Sample mean and sample standard deviation of the score differences.
    function meanAndSd(uint256 n, int256 sumD, uint256 sumD2) internal pure returns (int256 mean, uint256 sd) {
        if (n == 0) return (0, 0);
        mean = sumD / int256(n);
        if (n < 2) return (mean, 0);
        uint256 absS = sumD >= 0 ? uint256(sumD) : uint256(-sumD);
        uint256 s2 = absS * absS;
        uint256 nQ = n * sumD2;
        if (nQ <= s2) return (mean, 0);
        sd = sqrt((nQ - s2) / (n * (n - 1)));
    }

    /// @notice One step of a lower-sided CUSUM: accumulates shortfalls of `d` below `ref`.
    /// @dev C_i = max(0, C_{i-1} + ref - d_i). `ref` is the in-control mean minus a slack.
    function cusumNext(uint256 current, int256 ref, int256 d) internal pure returns (uint256) {
        int256 next = int256(current) + ref - d;
        return next > 0 ? uint256(next) : 0;
    }

    /// @notice Integer square root, rounded down (Babylonian method).
    function sqrt(uint256 x) internal pure returns (uint256 y) {
        if (x == 0) return 0;
        uint256 z = (x + 1) / 2;
        y = x;
        while (z < y) {
            y = z;
            z = (x / z + z) / 2;
        }
    }
}
