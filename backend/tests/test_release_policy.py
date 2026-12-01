import unittest

from backend.src.release_policy import evaluate_release, latest_for_target
from local_service import check_row, example


class PolicyTests(unittest.TestCase):
    def test_failed_claim_without_execution_remains_unverified(self):
        pr = example("demo.json")["pr"]
        event = dict(example("demo.json")["rerunEvents"][0], status="failed")
        latest, stamp = latest_for_target([event], pr["headSha"])
        for executed in (False, None):
            with self.subTest(executed=executed):
                source = dict(example("evidence/ev-checkout-pass.json"), status="failed", executed=executed)
                rows, state = evaluate_release(pr, latest, {source["id"]: source})
                checkout = check_row({"checks": rows})
                self.assertEqual((checkout["status"], checkout["reason"]), ("unknown", "not_executed"))
                self.assertEqual((state, stamp), ("on_hold", event["observedAt"]))

    def test_skipped_required_check_holds_even_when_other_required_check_passes(self):
        demo = example("demo.json")
        unit = next(event for event in demo["initialEvents"] if event["checkId"] == "unit-tests")
        checkout = dict(demo["rerunEvents"][0], status="skipped")
        latest, _ = latest_for_target([unit, checkout], demo["pr"]["headSha"])
        originals = {
            unit["evidenceId"]: example("evidence/ev-unit.json"),
            checkout["evidenceId"]: dict(example("evidence/ev-checkout-pass.json"), status="skipped", executed=False),
        }
        rows, state = evaluate_release(demo["pr"], latest, originals)
        self.assertEqual(state, "on_hold")
        self.assertEqual({row["checkId"]: row["status"] for row in rows},
                         {"unit-tests": "passed", "checkout-flow": "skipped"})
