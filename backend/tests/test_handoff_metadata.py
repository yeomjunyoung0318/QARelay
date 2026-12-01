import json
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from http.client import HTTPConnection
from threading import Thread
from unittest.mock import patch

from backend.src.evidence import read_evidence
from backend.src.handoff import build_handoff
from backend.src.http_api import RelayHTTPServer
from backend.src.relay import Relay
from backend.src.release_policy import evaluate_release
from backend.src.settings import Settings
from backend.src.summary_client import request_summary
from backend.src.wire_format import UTC_TIME
from local_ai import start_demo_ai
from local_service import EXAMPLES, BackendProcessTest, example, http_json


def cite(stub, *ids):
    document = dict(example("summary-output.json"), summary="합성 근거 확인", evidenceIds=list(ids),
                    unresolved=[], nextSteps=[])
    stub.body = json.dumps(document).encode("utf-8")


class HandoffMetadataTests(BackendProcessTest):
    def response(self, path, method="GET", status=200):
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=5)) as connection:
            connection.request(method, path)
            with connection.getresponse() as reply:
                raw = reply.read()
                self.assertEqual(reply.status, status, (method, path, raw))
                self.assertEqual(len(reply.headers.get_all("Server", [])), 1)
                self.assertEqual(len(reply.headers.get_all("Date", [])), 1)
                self.assertEqual(reply.headers.get_all("Content-Type"), ["application/json; charset=utf-8"])
                self.assertEqual(reply.headers.get_all("Cache-Control"), ["no-store"])
                self.assertEqual(reply.headers.get_all("Content-Length"), [str(len(raw))])
                return json.loads(raw), reply.headers.get_all("QA-Reviewed-At", [])

    def report(self, number=42):
        document, stamps = self.response(f"/api/prs/{number}/handoff")
        self.assertEqual(set(document), set(example("handoff.json")))
        self.assertEqual(len(stamps), 1)
        self.assertRegex(stamps[0], UTC_TIME)
        self.assertEqual(document["prNumber"], number)
        return document, stamps[0]

    def detailed_handoff(self, number=42):
        document, stamps = self.response(f"/api/prs/{number}/handoff?include=checks")
        self.assertEqual(set(document), {"schemaVersion", "report", "checks"})
        self.assertEqual(document["schemaVersion"], 1)
        self.assertEqual(len(stamps), 1)
        self.assertRegex(stamps[0], UTC_TIME)
        report, checks = document["report"], document["checks"]
        self.assertEqual(set(report), set(example("handoff.json")))
        self.assertEqual(report["prNumber"], number)
        self.assertCountEqual(report["scope"], [row["checkId"] for row in checks])
        links = [{"id": row["evidenceId"], "sourceUrl": row["sourceUrl"]} for row in checks if row["evidenceId"]]
        self.assertCountEqual(report["evidence"], links)
        return document, stamps[0]

    @contextmanager
    def serving_relay(self, *, ai_enabled, additional_dir=None):
        settings = Settings(self.port, self.db_path, self.evidence_dir, "127.0.0.1", self.ai_port,
                            ai_timeout=2, ai_enabled=ai_enabled, additional_demos_dir=additional_dir)
        relay = Relay(settings)
        with RelayHTTPServer(relay) as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
            thread.start()
            try:
                yield relay
            finally:
                server.shutdown()
                thread.join(timeout=2)

    def test_only_successful_handoffs_have_the_header(self):
        self.start_backend(ai_enabled="0")
        board = self.board()
        report, stamp = self.report()
        self.assertEqual(stamp, board["reviewedAt"])
        self.assertNotEqual(stamp, report["generatedAt"])
        self.assertEqual((report["headSha"], report["reviewState"]), (board["pr"]["headSha"], board["reviewState"]))
        self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))
        for method, path, status in (
            ("GET", "/health", 200), ("GET", "/api/prs", 200), ("GET", self.board_url, 200),
            ("GET", "/api/evidence/ev-unit", 200), ("GET", "/api/evidence/no-record", 404),
            ("GET", "/api/prs/43/handoff", 404), ("GET", "/api/prs/x/handoff", 400),
            ("POST", "/api/events", 400),
            ("POST", self.board_url + "/handoff", 404), ("PUT", self.board_url + "/handoff", 501),
            ("POST", self.rerun_url, 200),
        ):
            with self.subTest(method=method, path=path):
                body, stamps = self.response(path, method, status)
                self.assertEqual(stamps, [])
                if status >= 400:
                    self.assertEqual(set(body), {"schemaVersion", "error"})

    def test_late_observations_and_failed_summary_keep_the_target_time(self):
        stub = start_demo_ai(self)
        self.start_backend()
        before = self.board()
        skip = self.observation("handoff-skip", attempt=2, sequence=2, status="skipped", executed=False,
                                observedAt="2026-01-12T11:45:00.120000Z")
        self.request("POST", "/api/events", skip, status=201)
        cite(stub, skip["evidenceId"])
        report, stamp = self.report()
        self.assertNotEqual(before["reviewedAt"], stamp)
        self.assertEqual((stamp, report["reviewState"], report["headSha"]),
                         (skip["observedAt"], before["reviewState"], skip["headSha"]))
        self.assertEqual(report["summary"]["evidenceIds"], [skip["evidenceId"]])
        self.assertIn(skip["evidenceId"], {item["id"] for item in report["evidence"]})
        self.assertIn(skip["checkId"], report["unverified"])

        late = self.observation("handoff-late", attempt=1, sequence=2, observedAt="2026-01-12T10:55:00Z")
        prior = self.observation("handoff-prior", headSha="1" * 40, attempt=9, observedAt="2026-02-01T00:00:00Z")
        for event in (late, prior):
            self.request("POST", "/api/events", event, status=201)
        stub.status = 503
        unavailable, failed_stamp = self.report()
        self.assertEqual((failed_stamp, stub.received[-1][1]["reviewedAt"]), (stamp, stamp))
        self.assertEqual((unavailable["summaryMode"], unavailable["summary"]), ("unavailable", None))
        for key in ("headSha", "reviewState", "scope", "unverified", "evidence"):
            self.assertEqual(unavailable[key], report[key])

        # 더 낮은 시도의 관찰도 대상 SHA의 가장 최근 시각이 될 수 있다.
        later_time = self.observation("handoff-old-attempt", attempt=1, sequence=3,
                                      observedAt="2026-01-12T12:00:00.0150Z")
        self.request("POST", "/api/events", later_time, status=201)
        stub.status = 200
        unchanged, advanced_stamp = self.report()
        self.assertEqual(advanced_stamp, later_time["observedAt"])
        self.assertEqual(advanced_stamp, stub.received[-1][1]["reviewedAt"])
        for key in ("reviewState", "evidence", "summary"):
            self.assertEqual(unchanged[key], report[key])

    def test_no_current_observations_use_the_time_of_that_evaluation(self):
        prior = [e for e in self.demo["initialEvents"] if e["headSha"] != self.pr["headSha"]]
        self.assertTrue(prior)
        self.use_demo_events(prior, [])
        stub = start_demo_ai(self)
        cite(stub)
        stub.header_delay = 0.04
        self.start_backend(timeout_ms=1000)
        for status, mode in ((200, "demo"), (503, "unavailable")):
            with self.subTest(mode=mode):
                stub.status = status
                start = datetime.now(UTC)
                report, stamp = self.report()
                self.assertEqual(stamp, stub.received[-1][1]["reviewedAt"])
                self.assertLessEqual(start, datetime.fromisoformat(stamp))
                self.assertLess(datetime.fromisoformat(stamp), datetime.fromisoformat(report["generatedAt"]))
                self.assertEqual((report["reviewState"], report["evidence"], report["summaryMode"]),
                                 ("on_hold", [], mode))

    def test_one_history_select_and_evaluation_for_observed_and_empty_pr(self):
        folder = self.temp / "demos"
        folder.mkdir()
        extra = dict(example("additional-pr/pr-43.json"), initialEvents=[], rerunEvents=[])
        (folder / "43.json").write_text(json.dumps(extra), encoding="utf-8")
        with self.serving_relay(ai_enabled=False, additional_dir=folder) as relay:
            statements = []
            connect = relay.events._connect

            def traced_connection():
                db = connect()
                db.set_trace_callback(statements.append)
                return db

            for number, source_count in ((42, 7), (43, 0)):
                with (
                    self.subTest(pr=number),
                    patch.object(relay.events, "_connect", side_effect=traced_connection),
                    patch("backend.src.relay.evaluate_release", wraps=evaluate_release) as policy,
                    patch("backend.src.relay.read_evidence", wraps=read_evidence) as originals,
                    patch("backend.src.relay.build_handoff", wraps=build_handoff) as assembly,
                ):
                    statements.clear()
                    report, stamp = self.report(number)
                    self.assertEqual(sum(query.lstrip().upper().startswith("SELECT") for query in statements), 1)
                    policy.assert_called_once()
                    self.assertEqual(originals.call_count, source_count)
                    self.assertEqual(report["summaryMode"], "unavailable")
                    assembly.assert_called_once()
                    self.assertEqual(stamp, assembly.call_args.args[0]["reviewedAt"])

            with (
                patch("backend.src.relay.build_handoff", side_effect=RuntimeError("합성 조립 실패")),
                self.assertLogs("backend.src.http_api", level="ERROR"),
            ):
                error, stamps = self.response(self.board_url + "/handoff", status=500)
            self.assertEqual(set(error), {"schemaVersion", "error"})
            self.assertEqual(stamps, [])

    def test_collection_during_evaluation_and_overlapping_pr_reports(self):
        stub = start_demo_ai(self)
        old_id = "ev-checkout-blocked"
        cite(stub, old_id)
        rerun = self.demo["rerunEvents"][0]
        other = example("additional-pr/pr-43.json")["initialEvents"][0]
        old_time = example("board.json")["reviewedAt"]
        receipts, overlapping = [], {}

        def collect_during_policy(pr, latest, originals):
            if not receipts:
                receipts.append(http_json(self.port, "POST", "/api/events", rerun))
            return evaluate_release(pr, latest, originals)

        def summarize(settings, prepared, *, traceparent):
            summary = request_summary(settings, prepared, traceparent=traceparent)
            # 첫 보고서가 응답하기 전에 같은 서버에서 다른 PR과 갱신된 PR의 요청을 끝낸다.
            if prepared["prNumber"] == 42 and prepared["reviewedAt"] == old_time and not overlapping:
                for number, source_id in ((43, other["evidenceId"]), (42, rerun["evidenceId"])):
                    cite(stub, source_id)
                    overlapping[number] = self.report(number)
            return summary

        with (
            self.serving_relay(ai_enabled=True, additional_dir=EXAMPLES / "additional-pr") as relay,
            patch("backend.src.relay.evaluate_release", side_effect=collect_during_policy) as policy,
            patch("backend.src.relay.request_summary", side_effect=summarize),
            patch.object(relay.events, "history", wraps=relay.events.history) as history,
        ):
            original = self.report()
        self.assertEqual((receipts[0][0], receipts[0][1]["result"]), (201, "accepted"))
        self.assertEqual((history.call_count, policy.call_count, len(stub.received)), (3, 3, 3))
        inputs = {(body["prNumber"], body["reviewedAt"]): body for _, body in stub.received}
        for (report, stamp), expected_time, state, source_id in (
            (original, old_time, "on_hold", old_id),
            (overlapping[43], other["observedAt"], "reviewable", other["evidenceId"]),
            (overlapping[42], rerun["observedAt"], "reviewable", rerun["evidenceId"]),
        ):
            prepared = inputs[report["prNumber"], stamp]
            self.assertEqual((stamp, report["reviewState"], report["headSha"]), (expected_time, state, self.pr["headSha"]))
            self.assertEqual((prepared["reviewedAt"], prepared["reviewState"], prepared["prNumber"]),
                             (stamp, state, report["prNumber"]))
            self.assertEqual(report["headSha"], prepared["headSha"])
            ids = {row["evidenceId"] for row in prepared["checks"] if row["evidenceId"]}
            self.assertCountEqual([item["id"] for item in report["evidence"]], ids)
            self.assertEqual(report["summary"]["evidenceIds"], [source_id])
            self.assertIn(source_id, ids)

    def test_detailed_handoff_reads_and_evaluates_once_in_each_summary_mode(self):
        expected = example("board.json")
        stub = start_demo_ai(self)
        for enabled, upstream_status, mode in ((True, 200, "demo"), (True, 503, "unavailable"),
                                               (False, 200, "unavailable")):
            stub.status = upstream_status
            previous = len(stub.received)
            with (
                self.subTest(enabled=enabled, upstream_status=upstream_status),
                self.serving_relay(ai_enabled=enabled) as relay,
                patch.object(relay.events, "history", wraps=relay.events.history) as history,
                patch("backend.src.relay.evaluate_release", wraps=evaluate_release) as policy,
                patch("backend.src.relay.read_evidence", wraps=read_evidence) as sources,
                patch("backend.src.relay.build_handoff", wraps=build_handoff) as assembly,
            ):
                doc, stamp = self.detailed_handoff()
                history.assert_called_once_with(42)
                policy.assert_called_once()
                assembly.assert_called_once()
                self.assertEqual(sources.call_count, 7)
                evaluated = assembly.call_args.args[0]
                self.assertEqual((doc["checks"], stamp), (evaluated["checks"], evaluated["reviewedAt"]))
                self.assertCountEqual(doc["checks"], expected["checks"])
                self.assertEqual(stamp, expected["reviewedAt"])
                self.assertEqual((doc["report"]["summaryMode"], doc["report"]["summary"]),
                                 (mode, example("summary-output.json") if mode == "demo" else None))
                self.assertEqual(len(stub.received) - previous, int(enabled))
                if enabled:
                    self.assertEqual(stub.received[-1][1]["reviewedAt"], stamp)

    def test_detailed_handoff_keeps_default_python_callers_and_error_header(self):
        with self.serving_relay(ai_enabled=False) as relay:
            plain, stamp = self.report()
            default, service_stamp = relay.handoff_with_reviewed_at(42)
            self.assertEqual(stamp, service_stamp)
            for report in (default, relay.handoff(42)):
                self.assertEqual(report, dict(plain, generatedAt=report["generatedAt"]))
            error, stamps = self.response("/api/prs/999/handoff?include=checks", status=404)
            self.assertEqual(set(error), {"schemaVersion", "error"})
            self.assertEqual(stamps, [])

    def test_detailed_handoff_keeps_required_rows_without_a_current_observation(self):
        prior = [event for event in self.demo["initialEvents"] if event["headSha"] != self.pr["headSha"]]
        self.assertTrue(prior)
        self.use_demo_events(prior, [])
        stub = start_demo_ai(self)
        cite(stub)
        self.start_backend(timeout_ms=1000)
        doc, stamp = self.detailed_handoff()
        self.assertCountEqual(doc["checks"], [
            {"checkId": check_id, "required": True, "status": "not_run", "reason": "missing_event",
             "attempt": None, "evidenceId": None, "sourceUrl": None}
            for check_id in self.pr["requiredChecks"]
        ])
        report = doc["report"]
        self.assertEqual((report["headSha"], report["reviewState"], report["evidence"], report["summaryMode"]),
                         (self.pr["headSha"], "on_hold", [], "demo"))
        self.assertCountEqual(report["unverified"], self.pr["requiredChecks"])
        self.assertEqual(len(stub.received), 1)
        self.assertEqual(stamp, stub.received[0][1]["reviewedAt"])

    def test_detailed_handoff_keeps_its_rows_during_collection_and_across_prs(self):
        stub = start_demo_ai(self)
        rerun = self.demo["rerunEvents"][0]
        other = example("additional-pr/pr-43.json")["initialEvents"][0]
        initial = example("board.json")
        old_id = "ev-checkout-blocked"
        receipts = []

        def collect_during_summary(settings, prepared, *, traceparent):
            receipts.append(http_json(self.port, "POST", "/api/events", rerun))
            return request_summary(settings, prepared, traceparent=traceparent)

        with self.serving_relay(ai_enabled=True, additional_dir=EXAMPLES / "additional-pr"):
            cite(stub, old_id)
            with patch("backend.src.relay.request_summary", side_effect=collect_during_summary):
                first = self.detailed_handoff(42)
            cite(stub, rerun["evidenceId"])
            latest = self.detailed_handoff(42)
            cite(stub, other["evidenceId"])
            separate = self.detailed_handoff(43)

        self.assertEqual(receipts, [(201, {"schemaVersion": 1, "eventId": rerun["eventId"], "result": "accepted"})])
        self.assertEqual(len(stub.received), 3)
        for (doc, stamp), number, when, state, status, attempt, evidence_id in (
            (first, 42, initial["reviewedAt"], "on_hold", "environment_blocked", 1, old_id),
            (latest, 42, rerun["observedAt"], "reviewable", "passed", 2, rerun["evidenceId"]),
            (separate, 43, other["observedAt"], "reviewable", "passed", 1, other["evidenceId"]),
        ):
            with self.subTest(number=number, when=when):
                report = doc["report"]
                self.assertEqual((stamp, report["prNumber"], report["headSha"], report["reviewState"]),
                                 (when, number, self.pr["headSha"], state))
                checkout = next(row for row in doc["checks"] if row["checkId"] == "checkout-flow")
                self.assertEqual((checkout["status"], checkout["attempt"], checkout["evidenceId"]),
                                 (status, attempt, evidence_id))
                self.assertEqual(checkout["sourceUrl"], f"/api/evidence/{evidence_id}")
                self.assertEqual(report["summary"]["evidenceIds"], [evidence_id])
