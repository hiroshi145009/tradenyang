// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.24;

import {IERC20Minimal} from "./interfaces/IERC20Minimal.sol";
import {IUniswapV3PoolMinimal} from "./interfaces/IUniswapV3PoolMinimal.sol";
import {ISwapRouter02Minimal} from "./interfaces/ISwapRouter02Minimal.sol";
import {SafeToken} from "./libraries/SafeToken.sol";
import {TwapLib} from "./libraries/TwapLib.sol";
import {QCStats} from "./libraries/QCStats.sol";

/// @title QCVault: a trading vault whose limits are earned by forecast skill
/// @notice The agent posts a three-way probability forecast of the pool price each round. The vault
///         scores it against the pool's own TWAP, compares it with a frequency baseline, and
///         - grants a trading limit only when a one-sided t test says the agent beats the baseline
///           (qualification), and
///         - takes the limit away when a CUSUM chart on the same score stream signals a loss of
///           skill (process control).
///         The owner keeps custody: the agent can forecast and swap inside the earned limit, and
///         nothing else.
/// @dev Outcomes are in asset-price orientation: Up means the asset got more expensive in base
///      terms, whichever of token0/token1 the asset is. Not audited. Keep balances small.
contract QCVault {
    using SafeToken for address;

    // ------------------------------------------------------------------ types

    enum Stage {
        Unqualified,
        Tier1,
        Tier2,
        Halted
    }

    enum RoundStatus {
        None,
        Open,
        Scored,
        Voided,
        Forfeited
    }

    uint8 internal constant DOWN = 0;
    uint8 internal constant FLAT = 1;
    uint8 internal constant UP = 2;

    uint8 internal constant VOID_TRADED = 1;
    /// @notice Score difference booked for a forfeited round: one full Brier unit against the agent.
    uint256 public constant FORFEIT_PENALTY = 1e8;

    struct Round {
        uint40 startTime;
        int24 startTick; // TWAP tick at submission, asset-price orientation
        int24 endTick; // TWAP tick at resolution, asset-price orientation
        RoundStatus status;
        uint8 outcome;
        bool traded; // the vault swapped during the round, so the round is not scored
        int64 scoreDiff; // baseline Brier minus agent Brier, scaled 1e8
        uint16[3] forecast; // [down, flat, up] in basis points
        uint16[3] baseline;
        bytes32 rationaleHash;
    }

    /// @notice Parameters of the scoring and qualification procedure. Changing them resets the record.
    struct Policy {
        uint32 horizon; // seconds between forecast and resolution
        uint32 twapWindow; // seconds averaged for the start and end price
        uint32 resolveGrace; // seconds after the horizon in which a round can still be scored
        int24 deadbandTicks; // |change| at or below this is Flat
        uint32 tier1Rounds; // smallest sample size of the first look
        uint32 tier1MinEvents; // non-flat outcomes the sample must contain before the first look
        uint32 tier1ZX1000; // critical value of the first look, times 1000
        uint16 tier1CapBps; // share of maxTradeBase available in Tier1
        uint32 tier2Rounds; // smallest sample size of the second look
        uint32 tier2MinEvents; // non-flat outcomes required before the second look
        uint32 tier2ZX1000;
        uint32 cusumKX1000; // slack below the in-control mean, in standard deviations times 1000
        uint32 cusumHX1000; // decision interval, in standard deviations times 1000
        uint16 probationCapBps; // share of maxTradeBase available before qualification (0 = none)
    }

    /// @notice Ordinary trading guards, set by the owner within fixed bounds.
    struct Limits {
        uint256 maxTradeBase; // per-trade ceiling in base units at full qualification
        uint32 minTradeInterval; // seconds between risk-on trades
        uint24 maxDeviationTicks; // refuse to trade when spot is this far from TWAP
        uint16 maxSlippageBps; // allowed shortfall of minOut below the TWAP quote net of the pool fee
        uint16 maxDailyLossBps; // risk-on trading stops for the day beyond this NAV loss
        uint16 stopSlippageBps; // slippage allowed for the permissionless stop-out
    }

    // ----------------------------------------------------------------- errors

    error NotOwner();
    error NotAgent();
    error IsPaused();
    error Reentrancy();
    error RoundAlreadyOpen();
    error NoOpenRound();
    error RoundOpen();
    error TooEarly();
    error BadPolicy();
    error BadLimits();
    error BadToken();
    error ZeroAmount();
    error NotQualified();
    error OverCap();
    error Cooldown();
    error DailyLossBreached();
    error PriceDeviation();
    error SlippageFloor();
    error InsufficientOutput();
    error StopNotTriggered();

    // ----------------------------------------------------------------- events

    event ForecastSubmitted(
        uint256 indexed roundId, uint16[3] forecast, uint16[3] baseline, int24 startTick, bytes32 rationaleHash
    );
    event RoundScored(
        uint256 indexed roundId,
        uint8 outcome,
        int24 endTick,
        uint256 agentScore,
        uint256 baselineScore,
        int256 scoreDiff,
        uint256 scoredRounds,
        int256 sumDiff,
        uint256 sumDiffSquared,
        uint256 cusum
    );
    event RoundVoided(uint256 indexed roundId, uint8 reason);
    event RoundForfeited(
        uint256 indexed roundId, int256 scoreDiff, uint256 scoredRounds, int256 sumDiff, uint256 sumDiffSquared, uint256 cusum
    );
    event StageChanged(Stage indexed from, Stage indexed to, uint256 scoredRounds, int256 cusumRef, uint256 cusumLimit);
    event Swapped(bool indexed riskOn, uint256 amountIn, uint256 amountOut, int24 twapTick, bytes32 rationaleHash);
    event StoppedOut(int24 twapAssetTick, uint256 assetSold, uint256 baseReceived);
    event Requalified(uint256 discardedRounds);
    event PolicyChanged(Policy policy);
    event LimitsChanged(Limits limits);
    event StopChanged(bool enabled, int24 stopAssetTick);
    event AgentChanged(address indexed agent);
    event PausedChanged(bool paused);
    event Withdrawn(address indexed token, uint256 amount);

    // ------------------------------------------------------------- immutables

    address public immutable owner;
    IUniswapV3PoolMinimal public immutable pool;
    ISwapRouter02Minimal public immutable router;
    address public immutable asset;
    address public immutable base;
    uint24 public immutable poolFee;
    bool public immutable assetIsToken0;
    /// @notice Ceiling that `limits.maxTradeBase` can never exceed, fixed at deployment.
    uint256 public immutable hardCapBase;

    // ------------------------------------------------------------------ state

    address public agent;
    bool public paused;
    Stage public stage;

    /// @dev Read through `getPolicy()`: the struct has too many fields for an automatic getter.
    Policy internal policy;
    Limits public limits;

    Round[] private _rounds;
    /// @dev Outcome counts behind the baseline forecast: [down, flat, up]. They start from a
    ///      prior taken from market history, so the baseline is informed from the first round and
    ///      an agent cannot qualify merely by knowing the base rates better than an empty table.
    uint32[3] private _counts;

    uint256 public scoredRounds; // n
    int256 public sumDiff; // S
    uint256 public sumDiffSquared; // Q
    /// @notice Scored rounds in the current record whose outcome was not Flat.
    uint256 public eventRounds;
    /// @notice Qualification looks already taken on the current record (0, 1 or 2).
    uint8 public looksTaken;

    uint256 public cusum; // C
    int256 public cusumRef; // in-control mean minus slack, fixed when a tier is granted
    uint256 public cusumLimit; // decision interval, fixed when a tier is granted

    uint256 public lastTradeTime;
    uint256 public dayIndex;
    uint256 public dayStartNav;

    bool public stopEnabled;
    int24 public stopAssetTick;

    uint256 private _lock = 1;

    // -------------------------------------------------------------- modifiers

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    // ------------------------------------------------------------ constructor

    constructor(
        address owner_,
        address agent_,
        address pool_,
        address router_,
        address base_,
        uint256 hardCapBase_,
        Policy memory policy_,
        Limits memory limits_,
        uint32[3] memory priorCounts_
    ) {
        if (owner_ == address(0) || pool_ == address(0) || router_ == address(0)) revert BadToken();
        owner = owner_;
        agent = agent_;
        pool = IUniswapV3PoolMinimal(pool_);
        router = ISwapRouter02Minimal(router_);

        address token0 = IUniswapV3PoolMinimal(pool_).token0();
        address token1 = IUniswapV3PoolMinimal(pool_).token1();
        if (base_ != token0 && base_ != token1) revert BadToken();
        base = base_;
        asset = base_ == token0 ? token1 : token0;
        assetIsToken0 = asset == token0;
        poolFee = IUniswapV3PoolMinimal(pool_).fee();
        hardCapBase = hardCapBase_;
        _setPrior(priorCounts_);

        _validatePolicy(policy_);
        _validateLimits(limits_, hardCapBase_);
        policy = policy_;
        limits = limits_;
    }

    // ------------------------------------------------------------- forecasting

    /// @notice Open a round with a forecast of the asset price change over `policy.horizon`.
    /// @param p Probabilities of [down, flat, up] in basis points, summing to 10_000.
    /// @param rationaleHash Hash of the off-chain decision record for this forecast.
    function submitForecast(uint16[3] calldata p, bytes32 rationaleHash) external onlyAgent returns (uint256 roundId) {
        if (_hasOpenRound()) revert RoundAlreadyOpen();
        uint16[3] memory forecast = p;
        QCStats.requireProbabilities(forecast);

        int24 startTick = _assetTwapTick();
        uint16[3] memory baselineForecast = QCStats.baseline(_counts);

        roundId = _rounds.length;
        Round storage r = _rounds.push();
        r.startTime = uint40(block.timestamp);
        r.startTick = startTick;
        r.status = RoundStatus.Open;
        r.forecast = forecast;
        r.baseline = baselineForecast;
        r.rationaleHash = rationaleHash;

        emit ForecastSubmitted(roundId, forecast, baselineForecast, startTick, rationaleHash);
    }

    /// @notice Close the open round. Anyone may call once the horizon has passed.
    /// @dev The round is voided instead of scored when the vault traded during it (the agent could
    ///      otherwise make its own forecast come true) or when the grace period has run out.
    function resolve() external nonReentrant returns (RoundStatus status) {
        if (!_hasOpenRound()) revert NoOpenRound();
        uint256 roundId = _rounds.length - 1;
        Round storage r = _rounds[roundId];

        uint256 end = uint256(r.startTime) + policy.horizon;
        if (block.timestamp < end) revert TooEarly();

        // Only the permissionless stop-out can trade during a round; such a round is not scored.
        if (r.traded) {
            r.status = RoundStatus.Voided;
            emit RoundVoided(roundId, VOID_TRADED);
            return RoundStatus.Voided;
        }

        // A round left unresolved past the grace period is forfeited, not forgotten. If it were
        // simply dropped, the agent could discard its losing rounds by not resolving them.
        if (block.timestamp > end + policy.resolveGrace) {
            int256 penalty = -int256(FORFEIT_PENALTY);
            r.scoreDiff = int64(penalty);
            r.status = RoundStatus.Forfeited;
            scoredRounds += 1;
            sumDiff += penalty;
            sumDiffSquared += FORFEIT_PENALTY * FORFEIT_PENALTY;
            _updateStage(penalty);
            emit RoundForfeited(roundId, penalty, scoredRounds, sumDiff, sumDiffSquared, cusum);
            return RoundStatus.Forfeited;
        }

        // The end price is the TWAP at the horizon itself, read back from the pool's oracle, so
        // the result does not depend on when within the grace period someone calls resolve().
        int24 endTick = _assetTwapTickAt(uint32(block.timestamp - end));
        int256 change = int256(endTick) - int256(r.startTick);
        int256 band = int256(policy.deadbandTicks);
        uint8 outcome = change > band ? UP : (change < -band ? DOWN : FLAT);

        uint256 agentScore = QCStats.brier(r.forecast, outcome);
        uint256 baselineScore = QCStats.brier(r.baseline, outcome);
        int256 d = int256(baselineScore) - int256(agentScore);

        r.endTick = endTick;
        r.outcome = outcome;
        r.scoreDiff = int64(d);
        r.status = RoundStatus.Scored;

        _counts[outcome] += 1;
        if (outcome != 1) eventRounds += 1;
        scoredRounds += 1;
        sumDiff += d;
        sumDiffSquared += uint256(d * d);

        _updateStage(d);

        emit RoundScored(
            roundId, outcome, endTick, agentScore, baselineScore, d, scoredRounds, sumDiff, sumDiffSquared, cusum
        );
        return RoundStatus.Scored;
    }

    // ----------------------------------------------------------------- trading

    /// @notice Swap inside the earned limit.
    /// @param riskOn True to buy the asset with base (needs a qualified stage); false to sell the
    ///        asset back to base (allowed in every stage, so a halted agent can still unwind).
    /// @param minOut Minimum output; must not undercut the TWAP quote by more than the policy allows.
    function swap(bool riskOn, uint256 amountIn, uint256 minOut, bytes32 rationaleHash)
        external
        onlyAgent
        nonReentrant
        returns (uint256 amountOut)
    {
        if (paused) revert IsPaused();
        if (amountIn == 0) revert ZeroAmount();
        // The agent trades between rounds only. Otherwise it could nudge the price toward its own
        // forecast, or void a round that is going badly by trading during it.
        if (_hasOpenRound()) revert RoundOpen();

        int24 twapPoolTick = _checkedTwapTick();
        uint256 navNow = _rollDay(twapPoolTick);

        if (riskOn) {
            uint256 cap = tradeCapBase();
            if (cap == 0) revert NotQualified();
            if (amountIn > cap) revert OverCap();
            if (block.timestamp < lastTradeTime + limits.minTradeInterval) revert Cooldown();
            if (navNow * 10_000 < dayStartNav * (10_000 - limits.maxDailyLossBps)) revert DailyLossBreached();
        } else {
            if (TwapLib.quoteAtTick(twapPoolTick, amountIn, assetIsToken0) > limits.maxTradeBase) revert OverCap();
        }

        address tokenIn = riskOn ? base : asset;
        address tokenOut = riskOn ? asset : base;
        if (minOut < _floor(twapPoolTick, tokenIn, amountIn, limits.maxSlippageBps)) revert SlippageFloor();

        amountOut = _swap(tokenIn, tokenOut, amountIn, minOut);
        lastTradeTime = block.timestamp;
        _markTraded();

        emit Swapped(riskOn, amountIn, amountOut, twapPoolTick, rationaleHash);
    }

    /// @notice Sell the whole asset balance and pause once the TWAP is below the owner's stop price.
    /// @dev Permissionless, so the stop does not depend on the agent being alive.
    function stopOut() external nonReentrant returns (uint256 baseReceived) {
        if (!stopEnabled) revert StopNotTriggered();
        int24 twapPoolTick = TwapLib.meanTick(address(pool), policy.twapWindow);
        int24 assetTick = assetIsToken0 ? twapPoolTick : -twapPoolTick;
        if (assetTick >= stopAssetTick) revert StopNotTriggered();

        paused = true;
        emit PausedChanged(true);

        uint256 assetBalance = IERC20Minimal(asset).balanceOf(address(this));
        if (assetBalance != 0) {
            uint256 minOut = _floor(twapPoolTick, asset, assetBalance, limits.stopSlippageBps);
            baseReceived = _swap(asset, base, assetBalance, minOut);
            _markTraded();
        }
        emit StoppedOut(assetTick, assetBalance, baseReceived);
    }

    // ------------------------------------------------------------------- owner

    /// @notice Withdraw any token to the owner. Never depends on a price or on the agent.
    function withdraw(address token, uint256 amount) external onlyOwner nonReentrant {
        token.safeTransfer(owner, amount);
        dayIndex = 0; // re-anchor the daily loss baseline at the next trade
        emit Withdrawn(token, amount);
    }

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedChanged(paused_);
    }

    function setAgent(address agent_) external onlyOwner {
        agent = agent_;
        emit AgentChanged(agent_);
    }

    function setLimits(Limits calldata limits_) external onlyOwner {
        _validateLimits(limits_, hardCapBase);
        limits = limits_;
        emit LimitsChanged(limits_);
    }

    /// @param stopAssetTick_ Stop price as a tick in asset-price orientation.
    function setStop(bool enabled, int24 stopAssetTick_) external onlyOwner {
        stopEnabled = enabled;
        stopAssetTick = stopAssetTick_;
        emit StopChanged(enabled, stopAssetTick_);
    }

    /// @notice Discard the score record and start qualification again. The only way out of Halted.
    /// @dev Outcome counts are kept: they describe the market, not the agent.
    function requalify() external onlyOwner {
        _resetRecord();
    }

    /// @notice Change the scoring procedure. Scores under different rules are not comparable, so
    ///         the record is discarded.
    /// @param priorCounts_ Outcome counts the baseline starts from under the new rules.
    function setPolicy(Policy calldata policy_, uint32[3] calldata priorCounts_) external onlyOwner {
        if (_hasOpenRound()) revert RoundAlreadyOpen();
        _validatePolicy(policy_);
        policy = policy_;
        _setPrior(priorCounts_);
        _resetRecord();
        emit PolicyChanged(policy_);
    }

    // ------------------------------------------------------------------- views

    /// @notice Per-trade ceiling for risk-on swaps at the current stage, in base units.
    function tradeCapBase() public view returns (uint256) {
        if (stage == Stage.Tier2) return limits.maxTradeBase;
        if (stage == Stage.Tier1) return (limits.maxTradeBase * policy.tier1CapBps) / 10_000;
        if (stage == Stage.Unqualified) return (limits.maxTradeBase * policy.probationCapBps) / 10_000;
        return 0; // Halted
    }

    /// @notice Vault value in base units, with the asset valued at the pool TWAP.
    function nav() external view returns (uint256) {
        return _nav(TwapLib.meanTick(address(pool), policy.twapWindow));
    }

    function roundCount() external view returns (uint256) {
        return _rounds.length;
    }

    function getRound(uint256 roundId) external view returns (Round memory) {
        return _rounds[roundId];
    }

    function hasOpenRound() external view returns (bool) {
        return _hasOpenRound();
    }

    function getPolicy() external view returns (Policy memory) {
        return policy;
    }

    function outcomeCounts() external view returns (uint32[3] memory) {
        return _counts;
    }

    /// @notice The baseline forecast a round opened now would be scored against.
    function currentBaseline() external view returns (uint16[3] memory) {
        return QCStats.baseline(_counts);
    }

    /// @notice t^2 of the score differences times 1e6, negative when the agent trails the baseline.
    function tSquaredX1e6() external view returns (int256) {
        return QCStats.tSquaredX1e6(scoredRounds, sumDiff, sumDiffSquared);
    }

    /// @notice Whether the record would pass a one-sided test at the given critical value now.
    /// @dev Informational. Stage changes happen only at the two fixed sample sizes.
    function wouldPass(uint256 zX1000) external view returns (bool) {
        return QCStats.passes(scoredRounds, sumDiff, sumDiffSquared, zX1000);
    }

    // --------------------------------------------------------------- internals

    function _hasOpenRound() private view returns (bool) {
        uint256 len = _rounds.length;
        return len != 0 && _rounds[len - 1].status == RoundStatus.Open;
    }

    function _markTraded() private {
        if (_hasOpenRound()) _rounds[_rounds.length - 1].traded = true;
    }

    function _assetTwapTickAt(uint32 endAgo) private view returns (int24) {
        int24 t = TwapLib.meanTickEndingAgo(address(pool), policy.twapWindow, endAgo);
        return assetIsToken0 ? t : -t;
    }

    function _assetTwapTick() private view returns (int24) {
        int24 t = TwapLib.meanTick(address(pool), policy.twapWindow);
        return assetIsToken0 ? t : -t;
    }

    /// @dev TWAP tick in pool orientation, after checking that spot has not been pushed away from it.
    function _checkedTwapTick() private view returns (int24 twapPoolTick) {
        twapPoolTick = TwapLib.meanTick(address(pool), policy.twapWindow);
        int256 gap = int256(TwapLib.spotTick(address(pool))) - int256(twapPoolTick);
        if (gap < 0) gap = -gap;
        if (gap > int256(uint256(limits.maxDeviationTicks))) revert PriceDeviation();
    }

    function _nav(int24 twapPoolTick) private view returns (uint256) {
        uint256 assetBalance = IERC20Minimal(asset).balanceOf(address(this));
        return IERC20Minimal(base).balanceOf(address(this))
            + TwapLib.quoteAtTick(twapPoolTick, assetBalance, assetIsToken0);
    }

    function _rollDay(int24 twapPoolTick) private returns (uint256 navNow) {
        navNow = _nav(twapPoolTick);
        uint256 today = block.timestamp / 1 days;
        if (today != dayIndex) {
            dayIndex = today;
            dayStartNav = navNow;
        }
    }

    /// @dev Lowest acceptable output: the TWAP quote, less the pool fee, less the allowed slippage.
    function _floor(int24 twapPoolTick, address tokenIn, uint256 amountIn, uint256 slippageBps)
        private
        view
        returns (uint256)
    {
        bool inIsToken0 = (tokenIn == asset) == assetIsToken0;
        uint256 fair = TwapLib.quoteAtTick(twapPoolTick, amountIn, inIsToken0);
        return (((fair * (1_000_000 - poolFee)) / 1_000_000) * (10_000 - slippageBps)) / 10_000;
    }

    function _swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut)
        private
        returns (uint256 received)
    {
        uint256 before = IERC20Minimal(tokenOut).balanceOf(address(this));
        tokenIn.forceApprove(address(router), amountIn);
        router.exactInputSingle(
            ISwapRouter02Minimal.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: poolFee,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        );
        tokenIn.forceApprove(address(router), 0);
        received = IERC20Minimal(tokenOut).balanceOf(address(this)) - before;
        if (received < minOut) revert InsufficientOutput();
    }

    function _updateStage(int256 d) private {
        Stage current = stage;
        if (current == Stage.Halted) return;

        if (current == Stage.Tier1 || current == Stage.Tier2) {
            uint256 c = QCStats.cusumNext(cusum, cusumRef, d);
            cusum = c;
            if (c > cusumLimit) {
                _setStage(Stage.Halted);
                return;
            }
        }

        // Stage decisions are taken at two looks only. Testing after every round would inflate
        // the chance of qualifying an agent with no skill. A look waits until the sample is large
        // enough and contains enough non-flat outcomes: when to look depends on the market, never
        // on the agent's score. Without the event requirement an overconfident "always flat"
        // forecaster could collect small wins through a quiet stretch and pass.
        uint256 n = scoredRounds;
        uint8 looks = looksTaken;
        if (looks == 0) {
            if (n < policy.tier1Rounds || eventRounds < policy.tier1MinEvents) return;
            looksTaken = 1;
            if (QCStats.passes(n, sumDiff, sumDiffSquared, policy.tier1ZX1000)) _grant(Stage.Tier1);
        } else if (looks == 1) {
            if (n < policy.tier2Rounds || eventRounds < policy.tier2MinEvents) return;
            looksTaken = 2;
            if (QCStats.passes(n, sumDiff, sumDiffSquared, policy.tier2ZX1000)) {
                _grant(Stage.Tier2);
            } else if (QCStats.passes(n, sumDiff, sumDiffSquared, policy.tier1ZX1000)) {
                if (current != Stage.Tier1) _grant(Stage.Tier1);
            } else if (current != Stage.Unqualified) {
                cusum = 0;
                _setStage(Stage.Unqualified);
            }
        }
    }

    /// @dev Grant a tier and calibrate the control chart from the record that earned it.
    function _grant(Stage to) private {
        (int256 mean, uint256 sd) = QCStats.meanAndSd(scoredRounds, sumDiff, sumDiffSquared);
        // A short, unusually consistent record understates the spread of an agent's scores and
        // would make the chart trip on the first ordinary miss. As a robustness rule the spread
        // used for the chart is never taken to be smaller than the mean it was earned with.
        uint256 absMean = mean >= 0 ? uint256(mean) : uint256(-mean);
        if (sd < absMean) sd = absMean;
        cusumRef = mean - int256((sd * policy.cusumKX1000) / 1000);
        uint256 limit = (sd * policy.cusumHX1000) / 1000;
        cusumLimit = limit == 0 ? 1 : limit;
        cusum = 0;
        _setStage(to);
    }

    function _setStage(Stage to) private {
        Stage from = stage;
        stage = to;
        emit StageChanged(from, to, scoredRounds, cusumRef, cusumLimit);
    }

    function _setPrior(uint32[3] memory prior) private {
        if (uint256(prior[0]) + prior[1] + prior[2] > 100_000) revert BadPolicy();
        _counts = prior;
    }

    function _resetRecord() private {
        uint256 discarded = scoredRounds;
        scoredRounds = 0;
        sumDiff = 0;
        sumDiffSquared = 0;
        eventRounds = 0;
        looksTaken = 0;
        cusum = 0;
        cusumRef = 0;
        cusumLimit = 0;
        if (stage != Stage.Unqualified) _setStage(Stage.Unqualified);
        emit Requalified(discarded);
    }

    function _validatePolicy(Policy memory p) private pure {
        if (p.horizon < 60 || p.horizon > 7 days) revert BadPolicy();
        if (p.twapWindow < 30 || p.twapWindow > p.horizon) revert BadPolicy();
        if (p.resolveGrace < 30 || p.resolveGrace > 7 days) revert BadPolicy();
        if (p.deadbandTicks < 0 || p.deadbandTicks > 2000) revert BadPolicy();
        if (p.tier1Rounds < 10 || p.tier2Rounds <= p.tier1Rounds) revert BadPolicy();
        if (p.tier1MinEvents > p.tier1Rounds || p.tier2MinEvents > p.tier2Rounds) revert BadPolicy();
        if (p.tier2MinEvents < p.tier1MinEvents) revert BadPolicy();
        if (p.probationCapBps > p.tier1CapBps) revert BadPolicy();
        if (p.tier1ZX1000 < 1000 || p.tier1ZX1000 > 5000) revert BadPolicy();
        if (p.tier2ZX1000 < p.tier1ZX1000 || p.tier2ZX1000 > 5000) revert BadPolicy();
        if (p.tier1CapBps == 0 || p.tier1CapBps > 10_000) revert BadPolicy();
        if (p.cusumKX1000 > 3000) revert BadPolicy();
        if (p.cusumHX1000 < 1000 || p.cusumHX1000 > 20_000) revert BadPolicy();
    }

    function _validateLimits(Limits memory l, uint256 hardCap) private pure {
        if (l.maxTradeBase > hardCap) revert BadLimits();
        if (l.minTradeInterval > 7 days) revert BadLimits();
        if (l.maxDeviationTicks == 0 || l.maxDeviationTicks > 1000) revert BadLimits();
        if (l.maxSlippageBps > 500) revert BadLimits();
        if (l.maxDailyLossBps == 0 || l.maxDailyLossBps > 5000) revert BadLimits();
        if (l.stopSlippageBps > 1000) revert BadLimits();
    }
}
