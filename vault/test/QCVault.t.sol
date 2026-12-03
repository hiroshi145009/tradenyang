// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.24;

import {V3Fixture} from "./helpers/V3Fixture.sol";
import {QCVault} from "../src/QCVault.sol";
import {QCStats} from "../src/libraries/QCStats.sol";
import {TwapLib} from "../src/libraries/TwapLib.sol";

contract QCVaultTest is V3Fixture {
    QCVault internal vault;

    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address internal stranger = makeAddr("stranger");

    uint32 internal constant HORIZON = 3600;
    uint32 internal constant WINDOW = 600;
    uint32 internal constant GRACE = 900;
    uint32 internal constant TIER1_ROUNDS = 12;
    uint32 internal constant TIER2_ROUNDS = 24;
    uint256 internal constant MAX_TRADE = 50e6; // 50 USDT
    uint256 internal constant FUNDING = 200e6;

    int8 internal constant MOVE_DOWN = -1;
    int8 internal constant MOVE_FLAT = 0;
    int8 internal constant MOVE_UP = 1;

    function setUp() public {
        _deployV3();
        vault = new QCVault(owner, agent, pool, router, address(base), MAX_TRADE, _policy(), _limits(), _noPrior());
        base.mint(address(vault), FUNDING);
    }

    function _noPrior() internal pure returns (uint32[3] memory prior) {}

    function _policy() internal pure returns (QCVault.Policy memory) {
        return QCVault.Policy({
            horizon: HORIZON,
            twapWindow: WINDOW,
            resolveGrace: GRACE,
            deadbandTicks: 10,
            tier1Rounds: TIER1_ROUNDS,
            tier1MinEvents: 0,
            tier1ZX1000: 1645,
            tier1CapBps: 2000,
            tier2Rounds: TIER2_ROUNDS,
            tier2MinEvents: 0,
            tier2ZX1000: 2326,
            cusumKX1000: 500,
            cusumHX1000: 4000,
            probationCapBps: 0
        });
    }

    function _limits() internal pure returns (QCVault.Limits memory) {
        return QCVault.Limits({
            maxTradeBase: MAX_TRADE,
            minTradeInterval: 300,
            maxDeviationTicks: 200,
            maxSlippageBps: 100,
            maxDailyLossBps: 500,
            stopSlippageBps: 300
        });
    }

    // ------------------------------------------------------------- helpers

    /// @dev One full round: forecast, optional market move by a third party, wait, resolve.
    function _round(uint16[3] memory p, int8 move) internal returns (QCVault.Round memory r) {
        vm.prank(agent);
        uint256 id = vault.submitForecast(p, bytes32(0));
        if (move == MOVE_UP) _buy(3_000e6);
        if (move == MOVE_DOWN) _sell(37_500e18);
        _skip(HORIZON);
        vault.resolve();
        r = vault.getRound(id);
    }

    function _confident(int8 move) internal pure returns (uint16[3] memory p) {
        p = [uint16(1000), 1000, 1000];
        p[uint256(int256(move) + 1)] = 8000;
    }

    function _wrong(int8 move) internal pure returns (uint16[3] memory p) {
        p = [uint16(1000), 1000, 1000];
        p[uint256(int256(move) + 2) % 3] = 8000;
    }

    function _pattern(uint256 i) internal pure returns (int8) {
        return int8(int256(i % 3)) - 1; // down, flat, up, ...
    }

    function _runSkilled(uint256 rounds) internal {
        uint256 start = vault.roundCount();
        for (uint256 i = start; i < start + rounds; ++i) {
            int8 move = _pattern(i);
            _round(_confident(move), move);
        }
    }

    function _minOut(bool riskOn, uint256 amountIn) internal view returns (uint256) {
        int24 twap = TwapLib.meanTick(pool, WINDOW);
        // asset is token0 in the fixture: risk-on spends base (token1), risk-off spends asset (token0)
        uint256 fair = TwapLib.quoteAtTick(twap, amountIn, !riskOn);
        return (((fair * 997_000) / 1_000_000) * 9900) / 10_000;
    }

    function _agentSwap(bool riskOn, uint256 amountIn) internal returns (uint256) {
        uint256 minOut = _minOut(riskOn, amountIn);
        vm.prank(agent);
        return vault.swap(riskOn, amountIn, minOut, bytes32(0));
    }

    // ---------------------------------------------------------- forecasting

    function test_fixture_matchesMainnetShape() public view {
        assertTrue(vault.assetIsToken0(), "asset should be token0 like WHSK on HSKSwap");
        assertEq(vault.asset(), address(asset));
        assertEq(vault.base(), address(base));
        assertEq(vault.poolFee(), 3000);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified));
        assertEq(vault.tradeCapBase(), 0);
    }

    function test_onlyAgentForecasts() public {
        vm.prank(stranger);
        vm.expectRevert(QCVault.NotAgent.selector);
        vault.submitForecast([uint16(3333), 3334, 3333], bytes32(0));
    }

    function test_forecastMustSumToOne() public {
        vm.prank(agent);
        vm.expectRevert(QCStats.BadProbabilities.selector);
        vault.submitForecast([uint16(3333), 3333, 3333], bytes32(0));
    }

    function test_oneOpenRoundAtATime() public {
        vm.startPrank(agent);
        vault.submitForecast([uint16(3333), 3334, 3333], bytes32(0));
        vm.expectRevert(QCVault.RoundAlreadyOpen.selector);
        vault.submitForecast([uint16(3333), 3334, 3333], bytes32(0));
        vm.stopPrank();
    }

    function test_resolveBeforeHorizonReverts() public {
        vm.prank(agent);
        vault.submitForecast([uint16(3333), 3334, 3333], bytes32(0));
        _skip(HORIZON - 1);
        vm.expectRevert(QCVault.TooEarly.selector);
        vault.resolve();
    }

    function test_resolveWithoutRoundReverts() public {
        vm.expectRevert(QCVault.NoOpenRound.selector);
        vault.resolve();
    }

    function test_outcomesFollowTheTwap() public {
        QCVault.Round memory up = _round(_confident(MOVE_UP), MOVE_UP);
        assertEq(up.outcome, 2, "buy pressure resolves Up");
        assertGt(up.endTick, up.startTick + 10);

        QCVault.Round memory down = _round(_confident(MOVE_DOWN), MOVE_DOWN);
        assertEq(down.outcome, 0, "sell pressure resolves Down");
        assertLt(down.endTick, down.startTick - 10);

        QCVault.Round memory flat = _round(_confident(MOVE_FLAT), MOVE_FLAT);
        assertEq(flat.outcome, 1, "no trading resolves Flat");
    }

    function test_scoringMatchesHandCalculation() public {
        QCVault.Round memory r = _round([uint16(1000), 1000, 8000], MOVE_UP);
        // baseline is uniform on the first round: [3333, 3334, 3333]
        assertEq(r.baseline[0], 3333);
        assertEq(r.baseline[1], 3334);
        assertEq(r.baseline[2], 3333);
        // agent: 1000^2 + 1000^2 + 2000^2 ; baseline: 3333^2 + 3334^2 + 6667^2
        uint256 agentScore = 1_000_000 + 1_000_000 + 4_000_000;
        uint256 baselineScore = 11_108_889 + 11_115_556 + 44_448_889;
        assertEq(int256(r.scoreDiff), int256(baselineScore) - int256(agentScore));
        assertEq(vault.scoredRounds(), 1);
        assertEq(vault.sumDiff(), int256(r.scoreDiff));
        assertEq(vault.sumDiffSquared(), uint256(int256(r.scoreDiff) * int256(r.scoreDiff)));
        uint32[3] memory counts = vault.outcomeCounts();
        assertEq(counts[2], 1);
        // the next baseline has learned the outcome: (1, 1, 2) / 4
        uint16[3] memory next = vault.currentBaseline();
        assertEq(next[2], 5000);
    }

    function test_expiredRoundIsForfeitedNotForgotten() public {
        vm.prank(agent);
        uint256 id = vault.submitForecast(_confident(MOVE_FLAT), bytes32(0));
        _skip(HORIZON + GRACE + 1);
        vault.resolve();
        assertEq(uint8(vault.getRound(id).status), uint8(QCVault.RoundStatus.Forfeited));
        assertEq(vault.scoredRounds(), 1, "the round counts");
        assertEq(vault.sumDiff(), -1e8, "and it counts fully against the agent");
        assertFalse(vault.hasOpenRound());
    }

    function test_outcomeIsFixedAtTheHorizonWhateverTheResolveTime() public {
        vm.prank(agent);
        uint256 id = vault.submitForecast(_confident(MOVE_UP), bytes32(0));
        _skip(HORIZON); // nothing happened by the horizon: the true outcome is Flat
        _buy(3_000e6); // the price rises only afterwards
        _skip(GRACE - 60);
        vault.resolve(); // resolving late must not turn the miss into a hit
        QCVault.Round memory r = vault.getRound(id);
        assertEq(r.outcome, 1, "still Flat");
        assertLt(r.scoreDiff, 0);
    }

    function test_noStageChangeBeforeTheFixedLook() public {
        _runSkilled(TIER1_ROUNDS - 1);
        assertTrue(vault.wouldPass(1645), "the record is already significant");
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified), "but no look happens early");
        assertEq(vault.tradeCapBase(), 0);
    }

    function test_skilledAgentEarnsTier1ThenTier2() public {
        _runSkilled(TIER1_ROUNDS);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier1));
        assertEq(vault.tradeCapBase(), (MAX_TRADE * 2000) / 10_000);
        assertGt(vault.cusumLimit(), 0);

        _runSkilled(TIER2_ROUNDS - TIER1_ROUNDS);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier2));
        assertEq(vault.tradeCapBase(), MAX_TRADE);
        assertEq(vault.cusum(), 0, "chart restarts when a tier is granted");
    }

    function test_baselineCopyingAgentNeverQualifies() public {
        for (uint256 i; i < TIER2_ROUNDS; ++i) {
            _round(vault.currentBaseline(), _pattern(i));
        }
        assertEq(vault.sumDiff(), 0, "copying the baseline earns exactly nothing");
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified));
    }

    function test_wrongAgentNeverQualifiesAndCannotTrade() public {
        for (uint256 i; i < TIER2_ROUNDS; ++i) {
            int8 move = _pattern(i);
            _round(_wrong(move), move);
        }
        assertLt(vault.sumDiff(), 0);
        assertLt(vault.tSquaredX1e6(), 0);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified));

        vm.prank(agent);
        vm.expectRevert(QCVault.NotQualified.selector);
        vault.swap(true, 1e6, 0, bytes32(0));
    }

    /// @dev With the chart limit set out of reach, only the second look can act on fading skill.
    function test_tier1IsRevokedAtSecondLookWhenSkillFades() public {
        QCVault.Policy memory p = _policy();
        p.cusumHX1000 = 20_000;
        vault = new QCVault(owner, agent, pool, router, address(base), MAX_TRADE, p, _limits(), _noPrior());

        _runSkilled(TIER1_ROUNDS);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier1));

        for (uint256 i = TIER1_ROUNDS; i < TIER2_ROUNDS; ++i) {
            int8 move = _pattern(i);
            if (i % 2 == 0) _round(vault.currentBaseline(), move);
            else _round(_wrong(move), move);
            if (i + 1 < TIER2_ROUNDS) {
                assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier1), "no decision between the looks");
            }
        }
        assertFalse(vault.wouldPass(1645), "the record is no longer significant");
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified), "the second look takes the tier back");
        assertEq(vault.tradeCapBase(), 0);
    }

    // -------------------------------------------------------- control chart

    function test_cusumHaltsADegradedAgent() public {
        _runSkilled(TIER1_ROUNDS);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier1));

        uint256 roundsToHalt;
        for (uint256 i = TIER1_ROUNDS; i < TIER2_ROUNDS; ++i) {
            int8 move = _pattern(i);
            _round(_wrong(move), move);
            ++roundsToHalt;
            if (uint8(vault.stage()) == uint8(QCVault.Stage.Halted)) break;
        }
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Halted), "chart signals before the second look");
        assertLe(roundsToHalt, 3, "a broken agent is stopped within three rounds");
        assertEq(vault.tradeCapBase(), 0);

        vm.prank(agent);
        vm.expectRevert(QCVault.NotQualified.selector);
        vault.swap(true, 1e6, 0, bytes32(0));
    }

    function test_haltedStaysHaltedUntilOwnerRequalifies() public {
        _runSkilled(TIER1_ROUNDS);
        for (uint256 i; i < 4; ++i) {
            int8 move = _pattern(i);
            _round(_wrong(move), move);
        }
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Halted));

        _runSkilled(6);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Halted), "good rounds do not lift a halt");

        vm.prank(stranger);
        vm.expectRevert(QCVault.NotOwner.selector);
        vault.requalify();

        vm.prank(owner);
        vault.requalify();
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified));
        assertEq(vault.scoredRounds(), 0);
        assertEq(vault.sumDiff(), 0);
    }

    function test_cusumIgnoresOrdinaryNoise() public {
        _runSkilled(TIER1_ROUNDS);
        // One bad round among good ones must not stop a qualified agent.
        _round(_wrong(MOVE_UP), MOVE_UP);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier1));
        _runSkilled(3);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier1));
    }

    /// @dev A believable agent: confident, right five times out of six.
    function test_imperfectButSkilledAgentQualifiesAndSurvivesMisses() public {
        for (uint256 i; i < TIER2_ROUNDS; ++i) {
            int8 move = _pattern(i);
            _round(i % 6 == 5 ? _wrong(move) : _confident(move), move);
            if (i + 1 == TIER1_ROUNDS) assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier1));
        }
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier2), "scattered misses do not halt a skilled agent");
    }

    // -------------------------------------------------------------- trading

    function test_qualifiedAgentTradesWithinCap() public {
        _runSkilled(TIER1_ROUNDS);
        uint256 cap = vault.tradeCapBase();
        uint256 out = _agentSwap(true, cap);
        assertGt(out, 0);
        assertEq(asset.balanceOf(address(vault)), out);
        assertEq(base.balanceOf(address(vault)), FUNDING - cap);
        assertEq(base.allowance(address(vault), router), 0, "no allowance left behind");
    }

    function test_overCapReverts() public {
        _runSkilled(TIER1_ROUNDS);
        uint256 cap = vault.tradeCapBase();
        vm.prank(agent);
        vm.expectRevert(QCVault.OverCap.selector);
        vault.swap(true, cap + 1, 0, bytes32(0));
    }

    function test_minOutCannotUndercutTheTwap() public {
        _runSkilled(TIER1_ROUNDS);
        uint256 floor = _minOut(true, 5e6);
        vm.prank(agent);
        vm.expectRevert(QCVault.SlippageFloor.selector);
        vault.swap(true, 5e6, floor - 1, bytes32(0));
    }

    function test_cooldownBetweenRiskOnTrades() public {
        _runSkilled(TIER1_ROUNDS);
        _agentSwap(true, 5e6);
        uint256 minOut = _minOut(true, 5e6);
        vm.prank(agent);
        vm.expectRevert(QCVault.Cooldown.selector);
        vault.swap(true, 5e6, minOut, bytes32(0));

        _skip(301);
        _agentSwap(true, 5e6);
    }

    function test_refusesToTradeAManipulatedSpot() public {
        _runSkilled(TIER1_ROUNDS);
        _buy(20_000e6); // spot jumps, the TWAP has not caught up
        vm.prank(agent);
        vm.expectRevert(QCVault.PriceDeviation.selector);
        vault.swap(true, 5e6, 0, bytes32(0));
    }

    function test_agentCannotTradeWhileARoundIsOpen() public {
        _runSkilled(TIER1_ROUNDS);
        vm.prank(agent);
        vault.submitForecast(_confident(MOVE_UP), bytes32(0));

        uint256 minOut = _minOut(true, 5e6);
        vm.prank(agent);
        vm.expectRevert(QCVault.RoundOpen.selector);
        vault.swap(true, 5e6, minOut, bytes32(0));
    }

    function test_stopOutDuringARoundVoidsIt() public {
        _runSkilled(TIER1_ROUNDS);
        _agentSwap(true, 5e6); // between rounds: allowed
        uint256 scoredBefore = vault.scoredRounds();

        vm.prank(agent);
        uint256 id = vault.submitForecast(_confident(MOVE_UP), bytes32(0));
        int24 startTick = vault.getRound(id).startTick;
        vm.prank(owner);
        vault.setStop(true, startTick + 100); // already below the stop price
        vm.prank(stranger);
        vault.stopOut();

        _skip(HORIZON);
        vault.resolve();
        assertEq(uint8(vault.getRound(id).status), uint8(QCVault.RoundStatus.Voided));
        assertEq(vault.scoredRounds(), scoredBefore);
    }

    function test_haltedAgentCanStillUnwind() public {
        _runSkilled(TIER1_ROUNDS);
        uint256 bought = _agentSwap(true, 10e6);
        for (uint256 i; i < 4; ++i) {
            int8 move = _pattern(i);
            _round(_wrong(move), move);
        }
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Halted));

        uint256 out = _agentSwap(false, bought);
        assertGt(out, 0);
        assertEq(asset.balanceOf(address(vault)), 0);
    }

    function test_dailyLossBlocksFurtherRisk() public {
        _runSkilled(TIER2_ROUNDS);
        // Build an asset position worth about half the vault.
        for (uint256 i; i < 2; ++i) {
            _agentSwap(true, MAX_TRADE);
            _skip(301);
        }
        // A third party crashes the asset by more than 10% and the TWAP catches up.
        _sell(700_000e18);
        _skip(WINDOW + 60);

        uint256 minOut = _minOut(true, 5e6);
        vm.prank(agent);
        vm.expectRevert(QCVault.DailyLossBreached.selector);
        vault.swap(true, 5e6, minOut, bytes32(0));

        // Selling is still possible.
        uint256 assetBalance = asset.balanceOf(address(vault));
        _agentSwap(false, assetBalance / 2);
    }

    function test_stopOutIsPermissionlessAndPauses() public {
        _runSkilled(TIER1_ROUNDS);
        _agentSwap(true, 10e6);

        int24 twapNow = TwapLib.meanTick(pool, WINDOW);
        vm.prank(owner);
        vault.setStop(true, twapNow - 500);

        vm.prank(stranger);
        vm.expectRevert(QCVault.StopNotTriggered.selector);
        vault.stopOut();

        _sell(400_000e18); // asset falls about 7%
        _skip(WINDOW + 60);

        vm.prank(stranger);
        uint256 received = vault.stopOut();
        assertGt(received, 0);
        assertEq(asset.balanceOf(address(vault)), 0);
        assertTrue(vault.paused());

        vm.prank(agent);
        vm.expectRevert(QCVault.IsPaused.selector);
        vault.swap(false, 1, 0, bytes32(0));
    }

    // ---------------------------------------------------------------- owner

    function test_agentCannotWithdraw_ownerAlwaysCan() public {
        vm.prank(agent);
        vm.expectRevert(QCVault.NotOwner.selector);
        vault.withdraw(address(base), 1e6);

        vm.startPrank(owner);
        vault.setPaused(true);
        vault.withdraw(address(base), FUNDING);
        vm.stopPrank();
        assertEq(base.balanceOf(owner), FUNDING);
        assertEq(base.balanceOf(address(vault)), 0);
    }

    function test_limitsCannotExceedHardCap() public {
        QCVault.Limits memory l = _limits();
        l.maxTradeBase = MAX_TRADE + 1;
        vm.prank(owner);
        vm.expectRevert(QCVault.BadLimits.selector);
        vault.setLimits(l);
    }

    function test_policyChangeDiscardsTheRecord() public {
        _runSkilled(TIER1_ROUNDS);
        QCVault.Policy memory p = _policy();
        p.deadbandTicks = 20;
        vm.prank(owner);
        vault.setPolicy(p, _noPrior());
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified));
        assertEq(vault.scoredRounds(), 0);
        uint32[3] memory counts = vault.outcomeCounts();
        assertEq(uint256(counts[0]) + counts[1] + counts[2], 0);
    }

    function test_policyBoundsAreEnforced() public {
        QCVault.Policy memory p = _policy();
        p.tier2Rounds = p.tier1Rounds;
        vm.prank(owner);
        vm.expectRevert(QCVault.BadPolicy.selector);
        vault.setPolicy(p, _noPrior());

        p = _policy();
        p.twapWindow = p.horizon + 1;
        vm.prank(owner);
        vm.expectRevert(QCVault.BadPolicy.selector);
        vault.setPolicy(p, _noPrior());
    }

    function test_constructorRejectsForeignBaseToken() public {
        vm.expectRevert(QCVault.BadToken.selector);
        new QCVault(owner, agent, pool, router, address(0xBEEF), MAX_TRADE, _policy(), _limits(), _noPrior());
    }

    // ------------------------------------------------- informed baseline, events, probation

    function test_priorMakesTheBaselineInformedFromRoundOne() public {
        uint32[3] memory prior = [uint32(5), 90, 5];
        vault = new QCVault(owner, agent, pool, router, address(base), MAX_TRADE, _policy(), _limits(), prior);
        uint16[3] memory b = vault.currentBaseline();
        assertEq(uint256(b[0]) + b[1] + b[2], 10_000);
        assertEq(b[0], 582); // (5 + 1) / (100 + 3)
        assertEq(b[2], 582);
        assertGt(b[1], 8800);

        // An agent that only recites the base rate gains nothing against it.
        QCVault.Round memory r = _round(b, MOVE_FLAT);
        assertEq(r.scoreDiff, 0);
        assertEq(vault.sumDiff(), 0);
    }

    function test_quietStretchAloneCannotQualifyAnOverconfidentAgent() public {
        QCVault.Policy memory p = _policy();
        p.tier1MinEvents = 3;
        p.tier2MinEvents = 6;
        uint32[3] memory prior = [uint32(5), 90, 5];
        vault = new QCVault(owner, agent, pool, router, address(base), MAX_TRADE, p, _limits(), prior);
        uint16[3] memory alwaysFlat = [uint16(100), 9800, 100];

        // Twelve quiet rounds: a small win every time, so the bare t test would pass ...
        for (uint256 i; i < TIER1_ROUNDS; ++i) _round(alwaysFlat, MOVE_FLAT);
        assertTrue(vault.wouldPass(1645));
        // ... but no look is taken until the sample contains real price moves.
        assertEq(vault.looksTaken(), 0);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified));

        // The moves arrive, the same forecast is badly wrong on each, and the look fails.
        _round(alwaysFlat, MOVE_UP);
        _round(alwaysFlat, MOVE_DOWN);
        assertEq(vault.looksTaken(), 0);
        _round(alwaysFlat, MOVE_UP);
        assertEq(vault.eventRounds(), 3);
        assertEq(vault.looksTaken(), 1);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified));
        assertLt(vault.sumDiff(), 0);
    }

    function test_lookWaitsForEventsThenGrantsASkilledAgent() public {
        QCVault.Policy memory p = _policy();
        p.tier1MinEvents = 10;
        p.tier2MinEvents = 10;
        vault = new QCVault(owner, agent, pool, router, address(base), MAX_TRADE, p, _limits(), _noPrior());

        _runSkilled(TIER1_ROUNDS); // 12 rounds hold only 8 non-flat outcomes
        assertEq(vault.eventRounds(), 8);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Unqualified));
        _runSkilled(3); // rounds 13 to 15 add two more
        assertEq(vault.eventRounds(), 10);
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Tier1));
    }

    function test_probationAllowsOnlySmallTradesBeforeQualification() public {
        QCVault.Policy memory p = _policy();
        p.probationCapBps = 500; // 5% of the per-trade limit
        vault = new QCVault(owner, agent, pool, router, address(base), MAX_TRADE, p, _limits(), _noPrior());
        base.mint(address(vault), FUNDING);
        _skip(WINDOW + 1);

        assertEq(vault.tradeCapBase(), MAX_TRADE / 20);
        _agentSwap(true, MAX_TRADE / 20);

        _skip(301);
        uint256 over = MAX_TRADE / 20 + 1;
        uint256 minOut = _minOut(true, over);
        vm.prank(agent);
        vm.expectRevert(QCVault.OverCap.selector);
        vault.swap(true, over, minOut, bytes32(0));
    }

    function test_haltRemovesEvenTheProbationAllowance() public {
        QCVault.Policy memory p = _policy();
        p.probationCapBps = 500;
        vault = new QCVault(owner, agent, pool, router, address(base), MAX_TRADE, p, _limits(), _noPrior());
        base.mint(address(vault), FUNDING);

        _runSkilled(TIER1_ROUNDS);
        for (uint256 i; i < 4; ++i) {
            int8 move = _pattern(i);
            _round(_wrong(move), move);
        }
        assertEq(uint8(vault.stage()), uint8(QCVault.Stage.Halted));
        assertEq(vault.tradeCapBase(), 0);
    }

    function test_policyRejectsInconsistentEventAndProbationSettings() public {
        QCVault.Policy memory p = _policy();
        p.tier1MinEvents = TIER1_ROUNDS + 1;
        vm.startPrank(owner);
        vm.expectRevert(QCVault.BadPolicy.selector);
        vault.setPolicy(p, _noPrior());

        p = _policy();
        p.probationCapBps = p.tier1CapBps + 1;
        vm.expectRevert(QCVault.BadPolicy.selector);
        vault.setPolicy(p, _noPrior());
        vm.stopPrank();
    }
}
