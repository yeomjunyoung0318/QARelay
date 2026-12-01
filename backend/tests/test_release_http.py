import json
from datetime import UTC, datetime

from local_service import BackendProcessTest, check_row, example


class ReleaseHTTPTests(BackendProcessTest):
    def test_prior_sha_alone_yields_missing_required_rows_and_query_time(self):
        old = self.demo["initialEvents"][0]
        self.use_demo_events([old], self.demo["rerunEvents"])
        before = datetime.now(UTC)
        self.start_backend()
        board = self.board()
        self.assertEqual(board["reviewState"], "on_hold")
        self.assertLessEqual(before, datetime.fromisoformat(board["reviewedAt"]))
        self.assertLessEqual(datetime.fromisoformat(board["reviewedAt"]), datetime.now(UTC))
        self.assertEqual(board["history"], [old])
        self.assertEqual({row["checkId"] for row in board["checks"]}, set(self.pr["requiredChecks"]))
        for row in board["checks"]:
            self.assertEqual((row["status"], row["reason"], row["attempt"], row["evidenceId"], row["sourceUrl"]),
                             ("not_run", "missing_event", None, None, None))
        self.assertEqual(self.handoff()["evidence"], [])

    def test_missing_corrupt_and_restored_file_rechecked_after_pass(self):
        self.start_backend()
        self.assertEqual(self.rerun()["reviewState"], "reviewable")
        source = example("evidence/ev-checkout-pass.json")
        path = self.evidence_dir / "ev-checkout-pass.json"
        path.unlink()
        missing = self.board()
        self.assertEqual(missing["reviewState"], "on_hold")
        self.assertEqual(check_row(missing)["reason"], "evidence_missing")
        self.assertIsNone(check_row(missing)["sourceUrl"])
        self.assertIn(self.demo["rerunEvents"][0], missing["history"])
        self.assertNotIn(source["id"], {item["id"] for item in self.handoff()["evidence"]})
        self.request("GET", "/api/evidence/ev-checkout-pass", status=404)
        path.write_bytes(b"{")
        self.assertEqual(check_row(self.board())["reason"], "evidence_mismatch")
        self.request("GET", "/api/evidence/ev-checkout-pass", status=500)
        path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8-sig")
        self.assertEqual(self.board()["reviewState"], "reviewable")
        self.assertEqual(self.request("GET", "/api/evidence/ev-checkout-pass"), source)

    def test_matching_fields_workflow_level_and_individual_execution(self):
        self.start_backend()
        self.rerun()
        source = example("evidence/ev-checkout-pass.json")
        cases = [
            ({"id": "different-id"}, "evidence_mismatch"), ({"headSha": "1" * 40}, "evidence_mismatch"),
            ({"prNumber": 999}, "evidence_mismatch"), ({"checkId": "unit-tests"}, "evidence_mismatch"),
            ({"attempt": 1}, "evidence_mismatch"), ({"sequence": 2}, "evidence_mismatch"),
            ({"status": "failed"}, "evidence_mismatch"), ({"kind": "workflow_result"}, "not_check_result"),
            ({"executed": False}, "not_executed"), ({"executed": None}, "not_executed"),
            ({"executed": 1}, "evidence_mismatch"),
        ]
        for changes, reason in cases:
            with self.subTest(changes=changes):
                self.write_source(dict(source, **changes), file_id=source["id"])
                board = self.board()
                row = check_row(board)
                self.assertEqual(board["reviewState"], "on_hold")
                self.assertEqual((row["status"], row["reason"]), ("unknown", reason))
                has_original = reason == "not_executed"
                self.assertEqual(row["evidenceId"], source["id"] if has_original else None)
                self.assertEqual(row["sourceUrl"], "/api/evidence/ev-checkout-pass" if has_original else None)

    def test_every_nonpassing_required_status_holds_review_then_recovers(self):
        self.start_backend()
        observations = [("skipped", False), ("not_run", False), ("environment_blocked", False),
                        ("pending", None), ("unknown", None), ("failed", True), ("passed", True)]
        for sequence, (status, executed) in enumerate(observations, 1):
            with self.subTest(status=status):
                event = self.observation(status, sequence=sequence, status=status, executed=executed)
                self.request("POST", "/api/events", event, status=201)
                board = self.board()
                self.assertEqual((check_row(board)["status"], check_row(board)["reason"]), (status, "observed"))
                self.assertEqual(board["reviewState"], "reviewable" if status == "passed" else "on_hold")
                report = self.handoff()
                self.assertEqual("checkout-flow" in report["unverified"], status not in ("failed", "passed"))
        no_source = dict(event, eventId="event-no-source", evidenceId=None, sequence=sequence + 1)
        self.request("POST", "/api/events", no_source, status=201)
        board = self.board()
        self.assertEqual(board["reviewState"], "on_hold")
        self.assertEqual(check_row(board)["reason"], "evidence_missing")
