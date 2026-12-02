"""실제로 읽은 JSON 단계만 시도 지연과 분위수에 남는지 확인한다."""

from contextlib import nullcontext, redirect_stdout
from http.client import IncompleteRead
from io import BytesIO, StringIO
import json
from pathlib import Path
import socket
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from ops.observability import measure_flow as flow
from ops.observability.flow_snapshot import snapshot


PR = {"number": 42, "headSha": "2" * 40}
CALLS = [("POST", "/api/events"), ("GET", "/api/prs/42"), ("GET", "/api/prs/42/handoff")]
ACK = b'{"result":"accepted"}'
BOARD = (b'{"reviewState":"reviewable","checks":[{"checkId":"checkout-flow",'
         b'"status":"passed","attempt":2,"evidenceId":"ev-measure-1"}]}')
REPORT = b'{"reviewState":"reviewable","evidence":[{"id":"ev-measure-1"}],"summaryMode":"unavailable"}'
TIMES = {"ackMs": 1.25, "boardMs": 4.5, "reportMs": 10.75}
EVIDENCE = flow.ROOT / "ops/evidence/observability"


class MeasureFlowTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))

    def measure(self, *replies):
        responses = [BytesIO(reply) if isinstance(reply, bytes) else reply for reply in replies]
        with (patch.object(flow.LOCAL_HTTP, "open", side_effect=responses) as opened,
              patch.object(flow.time, "perf_counter_ns", side_effect=(1_000_000, 2_250_000, 5_500_000, 11_750_000))):
            row = flow.measure_attempt(80, self.folder, PR, 0, without_ai=True)
        requests = [call.args[0] for call in opened.call_args_list]
        self.assertEqual([(req.get_method(), req.selector) for req in requests], CALLS[:len(replies)])
        return row

    def test_success_records_all_three_cumulative_times(self):
        row = self.measure(ACK, BOARD, REPORT)
        self.assertTrue(row["passed"])
        self.assertTrue(all(row["checks"].values()))
        self.assertEqual({key: row[key] for key in TIMES}, TIMES)
        self.assertTrue({"error", "failedStage", "httpStatus"}.isdisjoint(row))

    def test_http_errors_preserve_each_preceding_sample(self):
        rows = []
        for index, (stage, code) in enumerate((("ack", 409), ("board", 503), ("report", 502))):
            with self.subTest(stage=stage):
                error = HTTPError("http://127.0.0.1" + CALLS[index][1], code, "fixture", {}, BytesIO(b"fixture"))
                row = self.measure(*(ACK, BOARD)[:index], error)
                self.assertFalse(row["passed"])
                self.assertEqual((row["failedStage"], row["error"], row["httpStatus"]), (stage, "HTTPError", code))
                self.assertEqual({key: row[key] for key in TIMES if key in row}, dict(list(TIMES.items())[:index]))
                rows.append(row)
        rows.append(self.measure(ACK, BOARD, REPORT))
        self.assertEqual(flow.percentiles(rows), {key: {"n": n, "p50": ms, "p95": ms}
                                                 for (key, ms), n in zip(TIMES.items(), (3, 2, 1))})

    def test_connection_refused_before_response_has_no_http_status(self):
        with socket.socket() as bound:
            bound.bind(("127.0.0.1", 0))
            port = bound.getsockname()[1]
            row = flow.measure_attempt(port, self.folder, PR, 0, without_ai=True)
        self.assertEqual((row["passed"], row["failedStage"], row["error"]), (False, "ack", "URLError"))
        self.assertTrue({"httpStatus", *TIMES}.isdisjoint(row))

    def test_unreadable_report_body_has_no_report_time_or_http_error_status(self):
        with BytesIO(b"partial") as truncated, patch.object(truncated, "read", side_effect=IncompleteRead(b"", 8)):
            for response, error in ((b"{", "JSONDecodeError"), (truncated, "IncompleteRead")):
                with self.subTest(error=error):
                    row = self.measure(ACK, BOARD, response)
                    self.assertEqual((row["passed"], row["failedStage"], row["error"]), (False, "report", error))
                    self.assertEqual((row["ackMs"], row["boardMs"]), (1.25, 4.5))
                    self.assertTrue({"httpStatus", "reportMs"}.isdisjoint(row))

    def test_valid_json_with_unexpected_contents_keeps_all_times(self):
        for report, error in ((REPORT.replace(b"reviewable", b"on_hold"), None), (b"{}", "KeyError")):
            with self.subTest(error=error):
                row = self.measure(ACK, BOARD, report)
                self.assertFalse(row["passed"])
                self.assertEqual(row.get("error"), error)
                if error is None:
                    self.assertFalse(row["checks"]["reviewCorrect"])
                self.assertEqual({key: row[key] for key in TIMES}, TIMES)
                self.assertTrue({"failedStage", "httpStatus"}.isdisjoint(row))

    def test_cli_counts_failed_flows_and_missing_reports_separately(self):
        examples = self.folder / "contracts/examples"
        (examples / "evidence").mkdir(parents=True)
        (examples / "demo.json").write_text(json.dumps({"pr": PR}), encoding="utf-8")
        replies = [BytesIO(ACK), BytesIO(BOARD), BytesIO(b"{}"), BytesIO(ACK), BytesIO(b"{")]
        with (patch.object(flow, "ROOT", self.folder),
              patch.object(flow, "running_demo", return_value=nullcontext()),
              patch.object(flow.LOCAL_HTTP, "open", side_effect=replies),
              patch.object(flow.subprocess, "check_output", return_value="1" * 40),
              patch.object(flow.sys, "argv", ["measure_flow", "--samples", "2", "--without-ai"]),
              redirect_stdout(StringIO())):
            self.assertEqual(flow.main(), 1)
        run = json.loads(next(self.folder.rglob("measurements.json")).read_bytes())
        self.assertEqual((run["passed"], run["failed"], run["unmeasuredLatencies"]), (0, 2, 1))
        self.assertEqual([run["latencyMs"][key]["n"] for key in TIMES], [2, 1, 1])

    def test_older_measurements_and_snapshot_keep_the_recorded_percentiles(self):
        folder = EVIDENCE / "before-tracing"
        run = json.loads((folder / "measurements.json").read_bytes())
        self.assertEqual(flow.percentiles(run["results"]), run["latencyMs"])
        self.assertEqual(snapshot(folder)["latencyMs"], run["latencyMs"])
        interrupted = json.loads((EVIDENCE / "flow-interruption-before.json").read_bytes())
        rows = [sample["measurement"] for sample in interrupted["samples"]]
        self.assertEqual(flow.percentiles(rows), interrupted["latencyMs"])
