import json
from datetime import UTC, datetime

from local_ai import running_ai_process, start_demo_ai
from local_service import BackendProcessTest, check_row, example


class ReleaseHTTPTests(BackendProcessTest):
    def test_required_observation_time_controls_review_sources_and_demo_citations(self):
        cases = (
            ("copied-time", "2026-01-12T11:15:00Z", "2026-01-12T10:10:00Z", False),
            ("fraction", "2026-01-12T11:16:00.125Z", "2026-01-12T11:16:00.125000Z", True),
            ("microsecond", "2026-01-12T11:17:00.123401Z", "2026-01-12T11:17:00.123400Z", False),
            ("recovered", "2026-01-12T11:18:00Z", "2026-01-12T11:18:00Z", True),
            ("whole-second", "2026-01-12T11:19:00.000000Z", "2026-01-12T11:19:00Z", True),
        )
        self.refused_socket.close()
        with running_ai_process(self):
            self.start_backend(timeout_ms=1000)
            initial = self.rerun()
            self.assertEqual(initial["reviewState"], "reviewable")
            history = list(initial["history"])
            original_times = {}
            for attempt, (name, event_time, source_time, matches) in enumerate(cases, 3):
                with self.subTest(case=name):
                    event = self.observation(name, attempt=attempt, observedAt=source_time)
                    event["observedAt"] = event_time
                    self.request("POST", "/api/events", event, status=201)
                    history.append(event)
                    board = self.board()
                    row = check_row(board)
                    report = self.handoff()
                    source_id = event["evidenceId"]
                    path = f"/api/evidence/{source_id}"
                    original_times[path] = source_time
                    expected_state = "reviewable" if matches else "on_hold"
                    self.assertEqual((board["reviewedAt"], row["attempt"]), (event_time, attempt))
                    self.assertCountEqual(board["history"], history)
                    self.assertEqual(self.request("GET", path)["observedAt"], source_time)
                    self.assertEqual((board["reviewState"], report["reviewState"]), (expected_state, expected_state))
                    self.assertEqual(report["headSha"], event["headSha"])
                    self.assertEqual(report["summaryMode"], "demo")
                    self.assertEqual(source_id in report["summary"]["evidenceIds"], matches)
                    report_links = {item["id"]: item["sourceUrl"] for item in report["evidence"]}
                    self.assertEqual(source_id in report_links, matches)
                    self.assertEqual(report_links.get(source_id), row["sourceUrl"])
                    self.assertEqual(event["checkId"] in report["unverified"], not matches)
                    expected = (("passed", "observed", source_id, path) if matches
                                else ("unknown", "evidence_mismatch", None, None))
                    self.assertEqual((row["status"], row["reason"], row["evidenceId"], row["sourceUrl"]), expected)

            self.stop_backend()
            self.start_backend(timeout_ms=1000)
            self.assertCountEqual(self.board()["history"], history)
            for path, source_time in original_times.items():
                self.assertEqual(self.request("GET", path)["observedAt"], source_time)

    def test_optional_observation_time_mismatch_is_omitted_from_summary_input(self):
        stub = start_demo_ai(self)
        self.start_backend()
        self.rerun()
        # 계약상 먼 미래에도 인접한 두 마이크로초를 구별해야 한다.
        event = self.observation("optional-time", checkId="report-format", attempt=3, status="failed",
                                 observedAt="9999-12-31T23:59:59.999999Z")
        event["observedAt"] = "9999-12-31T23:59:59.999998Z"
        self.request("POST", "/api/events", event, status=201)
        stub.body = json.dumps(dict(example("summary-output.json"), evidenceIds=[event["evidenceId"]])).encode()
        report = self.handoff()
        prepared = stub.received[-1][1]
        row = check_row(prepared, event["checkId"])
        self.assertEqual((row["required"], row["status"], row["evidenceId"]), (False, "unknown", None))
        self.assertEqual((prepared["reviewedAt"], report["reviewState"]), (event["observedAt"], "reviewable"))
        self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))
        self.assertNotIn(event["evidenceId"], {item["id"] for item in report["evidence"]})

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
