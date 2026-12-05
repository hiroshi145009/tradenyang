"""Offline decision-path tests. Network reads and the Vault signer are test doubles."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import run
from preflight import Refusal, fair_at_tick, twap_floor


def address(n):
    return "0x" + format(n, "040x")


class AgentDecisionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "decision.json"
        self.enterContext(patch.dict(os.environ, {"TRADING_ENABLED": "true", "VAULT_DECISION_FILE": str(self.path)}, clear=True))
        self.state = dict(chainId=177, vault=address(1), pool=address(2), agent=address(3), base=address(4), asset=address(5), router=address(6),
                          tradeCapBase=4000000, stage="Tier1", paused=False, hasOpenRound=False, assetIsToken0=True, roundCount=10,
                          policy={"twapWindow": 900}, poolFee=3000, limits=dict(maxTradeBase=20000000, maxSlippageBps=100))
        self.now = int(time.time())
        self.market_hash = "0x" + "11" * 32
        self.tx_hash = "0x" + "22" * 32
        self.rationale = dict(block=99, timestamp=self.now, features=dict(twapTick=0, gap=70, referenceSource="kucoin",
                                                                          referenceTimestamp=self.now - 100))
        self.enterContext(patch.object(run, "balance", side_effect=lambda token, holder: 10000000 if token == self.state["base"] else 0))
        self.enterContext(patch.object(run, "twap_tick", return_value=0))
        self.rpc = self.enterContext(patch.object(run, "rpc", side_effect=self.fake_rpc))
        self.quote = self.enterContext(patch.object(run, "request_quote", side_effect=self.good_quote))
        self.signer = self.enterContext(patch.object(run, "send", side_effect=self.fake_signer))

    def fake_rpc(self, method, params, **kwargs):
        if method == "eth_getBlockByNumber":
            return {"hash": self.market_hash, "timestamp": hex(self.now), "number": "0x63"}
        self.assertEqual(method, "eth_call")
        self.assertEqual(params[0]["to"], self.state["vault"])
        self.assertEqual(params[0]["from"], self.state["agent"])
        return "0x" + format(4000000, "064x")

    def good_quote(self, req, rpc_url):
        expected = 3969000
        quoted = expected * (10000 - req["slippageToleranceBps"]) // 10000
        return {**req, "status": "PASSED", "approved": True, "expectedOutRaw": str(expected),
                "quoterMinimumOutRaw": str(quoted), "minimumOutRaw": str(max(quoted, int(req["twapMinimumOutRaw"]))),
                "twapChecked": True, "feePct": 0.3, "totalImpactPct": 0.775, "poolInputBalanceRaw": "5000000000", "routerAddress": self.state["router"],
                "blockNumber": "99", "blockHash": self.market_hash, "blockTimestamp": self.now, "quotedAt": self.now, "expiresAt": self.now + 60}

    def fake_signer(self, *args, **kwargs):
        self.assertEqual(json.loads(self.path.read_text())["reasonCode"], "SUBMISSION_IN_PROGRESS")
        self.assertGreater(kwargs["deadline"], time.monotonic())
        return self.tx_hash

    def cycle(self):
        with run.decision_lock():
            result = run.maybe_trade(self.state, [1000, 3000, 6000], self.rationale, "0x" + "33" * 32)
        self.assertEqual(result, json.loads(self.path.read_text()))
        return result

    def test_risk_rejection_records_observations_and_never_reaches_vault(self):
        self.quote.side_effect = lambda req, _: {**req, "approved": False, "status": "REJECTED",
            "code": "PRICE_IMPACT_LIMIT", "totalImpactPct": 2.8, "reason": "fixture-private-marker"}
        record = self.cycle()
        self.assertEqual((record["signal"], record["reasonCode"]), ("buy", "PRICE_IMPACT_LIMIT"))
        self.assertEqual(record["preflight"]["totalImpactPct"], 2.8)
        self.assertFalse(record["sent"])
        self.assertIsNone(record["transactionHash"])
        self.assertNotIn("fixture-private-marker", self.path.read_text())
        self.signer.assert_not_called()
        self.rpc.assert_not_called()

    def test_valid_route_honors_tier_cap_and_more_restrictive_twap_minimum(self):
        record = self.cycle()
        self.assertEqual(record["status"], "CONFIRMED")
        price = record["preflight"]
        self.assertGreater(int(price["twapMinimumOutRaw"]), int(price["quoterMinimumOutRaw"]))
        args = self.signer.call_args.args
        self.assertEqual(args[:5], (self.state["vault"], "swap(bool,uint256,uint256,bytes32)", "true", 4000000, int(price["twapMinimumOutRaw"])))
        self.assertEqual(record["transactionHash"], self.tx_hash)
        self.assertEqual(self.cycle(), record)
        self.assertEqual(self.signer.call_count, 1)

    def test_stale_response_requotes_once_and_mismatched_chain_proof_blocks(self):
        responses = 0
        def stale_then_bad(req, url):
            nonlocal responses
            responses += 1
            result = self.good_quote(req, url)
            if responses == 1:
                result.update(quotedAt=self.now - 100, expiresAt=self.now - 40)
            else:
                result["blockHash"] = "0x" + "44" * 32
            return result
        self.quote.side_effect = stale_then_bad
        self.assertEqual(self.cycle()["reasonCode"], "QUOTE_CHAIN_MISMATCH")
        self.assertEqual(self.quote.call_count, 2)
        self.signer.assert_not_called()

    def test_authored_route_and_policy_must_match_before_signing(self):
        for key, value, expected in [("tokenIn", address(99), "QUOTE_MISMATCH"), ("totalImpactPct", 3, "PRICE_IMPACT_LIMIT"),
                                     ("poolInputBalanceRaw", "1000", "TRADE_SIZE_LIMIT"), ("minimumOutRaw", "2", "INVALID_MINIMUM")]:
            with self.subTest(key=key):
                self.quote.side_effect = lambda req, url: {**self.good_quote(req, url), key: value}
                self.assertEqual(self.cycle()["reasonCode"], expected)
        self.signer.assert_not_called()

    def test_switch_off_and_vault_preconditions_fail_closed(self):
        del os.environ["TRADING_ENABLED"]
        self.assertEqual(self.cycle()["reasonCode"], "TRADING_DISABLED")
        os.environ["TRADING_ENABLED"] = "true"
        self.state["paused"] = True
        self.assertEqual(self.cycle()["reasonCode"], "VAULT_PAUSED")
        self.quote.assert_not_called()
        self.state["paused"] = False
        self.quote.side_effect = Refusal("PREFLIGHT_UNAVAILABLE")
        self.assertEqual(self.cycle()["reasonCode"], "PREFLIGHT_UNAVAILABLE")
        self.signer.assert_not_called()

    def test_halted_agent_can_only_request_an_unwind_and_it_needs_preflight(self):
        self.state.update(stage="Halted", tradeCapBase=0)
        with patch.object(run, "balance", return_value=30000000):
            self.quote.side_effect = Refusal("PREFLIGHT_UNAVAILABLE")
            record = self.cycle()
        self.assertEqual(record["signal"], "sell")
        req = self.quote.call_args.args[0]
        self.assertEqual(req["tokenIn"], self.state["asset"])
        self.assertLessEqual(int(req["amountInRaw"]), self.state["limits"]["maxTradeBase"])
        self.signer.assert_not_called()

    def test_uncertain_signer_result_never_claims_no_submission_or_a_transaction_hash(self):
        self.signer.side_effect = run.SubmissionError("SUBMISSION_UNKNOWN")
        record = self.cycle()
        self.assertEqual(record["status"], "SUBMISSION_UNKNOWN")
        self.assertIsNone(record["sent"])
        self.assertIsNone(record["transactionHash"])
        self.assertEqual(self.cycle(), record)
        run.record_without_trade(self.state, self.state["roundCount"], "BLOCKED", "DATA_UNAVAILABLE")
        self.assertEqual(json.loads(self.path.read_text()), record)
        self.assertEqual(self.signer.call_count, 1)

    def test_concurrent_worker_cannot_enter_or_overwrite_another_decision(self):
        os.environ["VAULT"] = self.state["vault"]
        with run.decision_lock():
            with self.assertRaises(OSError):
                run.main()
        self.assertFalse(self.path.exists())
        self.signer.assert_not_called()

    def failed_forecast_submission(self, uncertain_swap=False):
        os.environ["VAULT"] = self.state["vault"]
        self.state["policy"].update(horizon=7200, deadbandTicks=5)
        self.state.update(scoredRounds=1, eventRounds=1, tStatistic=None)
        self.enterContext(patch.object(run, "DATA", self.tmp.name))
        self.enterContext(patch.object(run, "read_state", return_value=self.state))
        self.enterContext(patch.object(run, "latest_block", side_effect=lambda: (99, self.now)))
        self.enterContext(patch.object(run, "write_ledger"))
        self.enterContext(patch.object(run, "keccak_text", side_effect=lambda s: "0x" + hashlib.sha256(s.encode()).hexdigest()))
        self.build = self.enterContext(patch.object(run, "build_forecast", side_effect=lambda state, model, head, ts:
            ([1000, 3000, 6000], {**self.rationale, "method": "fixture", "timestamp": ts})))
        def send(vault, signature, *args, **kwargs):
            if signature.startswith("swap"):
                if uncertain_swap:
                    raise run.SubmissionError("SUBMISSION_UNKNOWN")
                return self.fake_signer(vault, signature, *args, **kwargs)
            raise run.SubmissionError("GAS_UNAVAILABLE", False)
        self.signer.side_effect = send
        with self.assertRaises(run.SubmissionError):
            run.main()
        self.assertEqual(self.signer.call_count, 2)
        d = json.loads(self.path.read_text())
        self.assertEqual(d["status"], "SUBMISSION_UNKNOWN" if uncertain_swap else "CONFIRMED")
        self.archive = self.path.parent / "rationales" / "by-hash" / (d["rationaleHash"] + ".json")
        self.round_file = self.path.parent / "rationales" / "00010.json"
        self.assertEqual(self.archive.read_bytes(), self.round_file.read_bytes())
        self.original_journal = self.path.read_bytes()
        self.signer.reset_mock()
        self.signer.side_effect = None
        self.signer.return_value = self.tx_hash
        return d["rationaleHash"]

    def test_confirmed_swap_failed_forecast_retry_uses_identical_evidence(self):
        original_hash = self.failed_forecast_submission()
        run.main()
        self.assertEqual(self.build.call_count, 1)
        self.signer.assert_called_once()
        self.assertEqual(self.signer.call_args.args[1:], ("submitForecast(uint16[3],bytes32)", "[1000,3000,6000]", original_hash))
        self.assertEqual(self.path.read_bytes(), self.original_journal)
        self.assertEqual(self.archive.read_bytes(), self.round_file.read_bytes())

    def test_stale_forecast_after_uncertain_swap_keeps_evidence_and_observes_again(self):
        original_hash = self.failed_forecast_submission(uncertain_swap=True)
        original = self.archive.read_bytes()
        self.now += 300
        self.build.side_effect = lambda state, model, head, ts: (
            [5000, 3000, 2000], {**self.rationale, "method": "fixture", "timestamp": ts})
        run.main()
        new = json.loads(self.round_file.read_text())
        self.assertEqual(new["timestamp"], self.now)
        self.assertEqual(new["priorTradeRationaleHash"], original_hash)
        self.assertEqual(self.archive.read_bytes(), original)
        self.assertEqual(self.path.read_bytes(), self.original_journal)
        self.signer.assert_called_once()
        self.assertEqual(self.signer.call_args.args[1:], ("submitForecast(uint16[3],bytes32)", "[5000,3000,2000]",
                                                         run.keccak_text(self.round_file.read_text())))

    def test_missing_or_changed_trade_artifact_and_legacy_hash_fail_closed(self):
        self.failed_forecast_submission()
        self.archive.write_text("{}")
        with self.assertRaises(RuntimeError):
            run.main()
        self.archive.unlink()
        with self.assertRaises(FileNotFoundError):
            run.main()
        legacy = json.loads(self.original_journal)
        del legacy["rationaleHash"]
        self.path.write_text(json.dumps(legacy))
        with self.assertRaises(RuntimeError):
            run.main()
        self.signer.assert_not_called()
        self.assertEqual(self.build.call_count, 1)

    def test_stale_future_or_override_reference_cannot_trigger_mainnet_risk_on(self):
        for source, closed in [("kucoin", self.now - 601), ("kucoin", self.now + 100), ("override", None)]:
            self.rationale["features"].update(referenceSource=source, referenceTimestamp=closed)
            self.assertEqual(self.cycle()["reasonCode"], "REFERENCE_UNAVAILABLE")
        self.quote.assert_not_called()
        self.signer.assert_not_called()

    def test_integer_twap_matches_zero_tick_and_tickmath_boundaries(self):
        self.assertEqual(twap_floor(0, 4000000, True, 3000, 50), 3968060)
        # Uniswap TickMath minimum and maximum sqrt ratios from the pinned Solidity library.
        self.assertEqual(fair_at_tick(-887272, 1 << 192, True), 4295128739**2)
        maximum = 1461446703485210103287273052203988822378723970342
        self.assertEqual(fair_at_tick(887272, 1 << 128, True), maximum**2 >> 64)


if __name__ == "__main__":
    unittest.main()
