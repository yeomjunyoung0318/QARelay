import json
import os
import socket
import stat
import time
import unittest
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
from unittest.mock import patch

from backend.src.otlp_file import otlp_attributes, parse_traceparent
from backend.src.relay import Relay
from backend.src.settings import Settings
from local_ai import start_demo_ai
from local_service import BackendProcessTest, example, http_json


SAMPLE_TRACE = "6655c7a93e1540e781688f8cee687fd2"
CALLER_SPAN = "b25938f83e057ab3"
MARKER = "synthetic-private-note"


def caller_headers(trace_id=SAMPLE_TRACE):
    return {"traceparent": f"00-{trace_id}-{CALLER_SPAN}-01", "X-Test-Note": MARKER}


def spans(record):
    return record["resourceSpans"][0]["scopeSpans"][0]["spans"]


def attributes(span):
    return {item["key"]: next(iter(item["value"].values())) for item in span["attributes"]}


class TraceHTTPTests(BackendProcessTest):
    def setUp(self):
        super().setUp()
        self.trace_dir = self.temp / "otlp"

    def records(self, count, trace_id=None):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            matches = []
            for path in self.trace_dir.glob("*.jsonl"):
                # 응답 전송 후 내보내므로 줄바꿈까지 기록된 요청을 기다린다.
                for line in path.read_bytes().split(b"\n")[:-1]:
                    self.assertNotIn(b"\r", line)
                    self.assertNotIn(MARKER.encode(), line)
                    record = json.loads(line.decode("utf-8"))
                    if trace_id is None or spans(record)[0]["traceId"] == trace_id:
                        matches.append(record)
            if len(matches) >= count:
                return matches
            time.sleep(0.01)
        self.fail(f"{count} complete trace records expected, got {len(matches)}")

    def assert_tree(self, record, trace_id):
        resource = record["resourceSpans"][0]
        self.assertEqual(resource["resource"]["attributes"], [
            {"key": "service.name", "value": {"stringValue": "qa-relay-backend"}}
        ])
        batch = spans(record)
        by_id = {span["spanId"]: span for span in batch}
        self.assertEqual(len(by_id), len(batch))
        server, = [span for span in batch if span["kind"] == 2]
        self.assertEqual(server["parentSpanId"], CALLER_SPAN)
        for span in batch:
            self.assertEqual(span["traceId"], trace_id)
            self.assertRegex(span["spanId"], r"^[0-9a-f]{16}$")
            self.assertNotEqual(int(span["spanId"], 16), 0)
            for key in ("startTimeUnixNano", "endTimeUnixNano"):
                self.assertRegex(span[key], r"^[1-9][0-9]+$")
            start, end = (int(span[key]) for key in ("startTimeUnixNano", "endTimeUnixNano"))
            self.assertLess(start, end)
            for item in span["attributes"]:
                if "intValue" in item["value"]:
                    self.assertRegex(item["value"]["intValue"], r"^[0-9]+$")
            if span is not server:
                parent = by_id[span["parentSpanId"]]
                self.assertLessEqual(int(parent["startTimeUnixNano"]), start)
                self.assertLessEqual(end, int(parent["endTimeUnixNano"]))
        return server

    def traced_handoff(self, trace_id):
        report = self.request("GET", self.board_url + "/handoff", headers=caller_headers(trace_id))
        record, = self.records(1, trace_id)
        return report, {span["name"]: span for span in spans(record)}

    def test_ai_setting_off_preserves_current_evidence_without_contacting_live_ai(self):
        stub = start_demo_ai(self)
        self.start_backend(otlp_dir=self.trace_dir, ai_enabled="0")
        for index, read_board in enumerate((self.board, self.rerun), 1):
            board = read_board()
            report, measured = self.traced_handoff(f"{index:032x}")
            checks = board["checks"]
            self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))
            self.assertEqual((report["headSha"], report["reviewState"]), (board["pr"]["headSha"], board["reviewState"]))
            self.assertCountEqual(report["scope"], [row["checkId"] for row in checks])
            unverified = [row["checkId"] for row in checks if row["status"] not in ("passed", "failed")]
            links = [{"id": row["evidenceId"], "sourceUrl": row["sourceUrl"]}
                     for row in checks if row["evidenceId"]]
            self.assertCountEqual(report["unverified"], unverified)
            self.assertCountEqual(report["evidence"], links)
            for item in report["evidence"]:
                self.assertEqual(self.request("GET", item["sourceUrl"])["headSha"], report["headSha"])
            self.assertEqual(board, self.board())
            self.assertEqual(set(measured), {"qa.http.request", "qa.handoff.build", "qa.release.evaluate"})
            self.assertEqual(attributes(measured["qa.handoff.build"]), {
                "qa.summary.mode": "unavailable", "qa.summary.enabled": False,
            })
        self.assertEqual((stub.connections, len(stub.received)), (0, 0))
        code, output = http_json(self.ai_port, "POST", "/v1/summaries", example("summary-input.json"))
        self.assertEqual((code, output["mode"]), (200, "demo"))

    def test_disabled_ai_settings_and_enabled_restart(self):
        stub = start_demo_ai(self)
        self.start_backend(otlp_dir=self.trace_dir, ai_enabled="0", timeout_ms="250ms", connect_timeout_ms="0",
                           env_overrides={"QA_AI_URL": "http://127.0.0.1:invalid", "QA_AI_PORT": "unset"})
        board = self.board()
        report, measured = self.traced_handoff("1" * 32)
        self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))
        self.assertEqual(set(measured), {"qa.http.request", "qa.handoff.build", "qa.release.evaluate"})
        self.assertIs(attributes(measured["qa.handoff.build"])["qa.summary.enabled"], False)
        self.assertEqual((stub.connections, len(stub.received)), (0, 0))
        self.assertEqual(len(report["evidence"]), 7)
        for link in report["evidence"]:
            source = self.request("GET", link["sourceUrl"])
            self.assertEqual((source["id"], source["prNumber"], source["headSha"]),
                             (link["id"], report["prNumber"], report["headSha"]))
        self.stop_backend()
        self.start_backend(otlp_dir=self.trace_dir, ai_enabled="1")
        restored, measured = self.traced_handoff("2" * 32)
        self.assertEqual(restored, dict(report, generatedAt=restored["generatedAt"], summaryMode="demo",
                                        summary=example("summary-output.json")))
        self.assertEqual(self.board(), board)
        self.assertEqual((stub.connections, len(stub.received)), (1, 1))
        self.assertEqual(measured["qa.summary.request"]["status"]["code"], 1)

    def test_ai_setting_off_constructs_no_summary_connection_or_timer(self):
        settings = Settings(self.port, self.db_path, self.evidence_dir, "127.0.0.1",
                            self.ai_port, ai_timeout=1, ai_enabled=False)
        relay = Relay(settings)
        with (
            patch("backend.src.summary_client.HTTPConnection") as connection,
            patch("backend.src.summary_client.Timer") as timer,
        ):
            self.assertEqual(relay.handoff(self.pr["number"])["summaryMode"], "unavailable")
            connection.assert_not_called()
            timer.assert_not_called()

    def test_ai_setting_on_calls_again_after_local_ai_shuts_down_and_restarts(self):
        first = start_demo_ai(self)
        self.start_backend(otlp_dir=self.trace_dir, ai_enabled="1")
        ready = self.traced_handoff("1" * 32)
        self.assertEqual(len(first.received), 1)
        first.shutdown()
        first.server_close()
        outage = self.traced_handoff("2" * 32)
        restarted = start_demo_ai(self, port=self.ai_port)
        restored = self.traced_handoff("3" * 32)
        self.assertEqual(len(restarted.received), 1)
        stages = ((ready, "demo", 1), (outage, "unavailable", 2), (restored, "demo", 1))
        for (report, measured), mode, client_status in stages:
            self.assertEqual(report["summaryMode"], mode)
            self.assertEqual(measured["qa.summary.request"]["status"]["code"], client_status)
            self.assertEqual(attributes(measured["qa.summary.request"])["qa.summary.mode"], mode)
            self.assertEqual(attributes(measured["qa.handoff.build"]), {
                "qa.summary.mode": mode, "qa.summary.enabled": True,
            })
            for key in ("headSha", "reviewState", "unverified", "scope", "evidence"):
                self.assertEqual(ready[0][key], report[key])

    def test_linked_rerun_review_handoffs_with_demo_and_timeout(self):
        stub = start_demo_ai(self)
        output = dict(example("summary-output.json"), summary="필수 검사 두 건이 통과했다.",
                      evidenceIds=["ev-unit", "ev-checkout-pass"], unresolved=[], nextSteps=[])
        stub.body = json.dumps(output).encode()
        self.start_backend(timeout_ms=150, otlp_dir=self.trace_dir)
        headers = caller_headers()
        source = example("evidence/ev-unit.json")
        self.write_source(dict(source, message=MARKER))
        initial = self.request("GET", self.board_url + "?note=" + MARKER, headers=headers)
        rerun = self.request("POST", self.rerun_url, headers=headers)
        board = self.request("GET", self.board_url, headers=headers)
        demo = self.request("GET", self.board_url + "/handoff", headers=headers)
        stub.header_delay = 1
        unavailable = self.request("GET", self.board_url + "/handoff", headers=headers)
        self.assertEqual((initial["reviewState"], rerun["reviewState"], board["reviewState"]),
                         ("on_hold", "reviewable", "reviewable"))
        self.assertEqual((demo["summaryMode"], unavailable["summaryMode"]), ("demo", "unavailable"))
        for key in ("reviewState", "scope", "unverified", "evidence"):
            self.assertEqual(demo[key], unavailable[key])

        records = self.records(5, SAMPLE_TRACE)
        self.assertEqual(len(records), 5)
        all_spans = [span for record in records for span in spans(record)]
        self.assertEqual(Counter(span["name"] for span in all_spans), {
            "qa.http.request": 5, "qa.release.evaluate": 5, "qa.events.collect": 1,
            "qa.handoff.build": 2, "qa.summary.request": 2,
        })
        self.assertEqual(len({span["spanId"] for span in all_spans}), 15)
        sent_headers = []
        for record in records:
            server = self.assert_tree(record, SAMPLE_TRACE)
            self.assertEqual(server["status"]["code"], 1)
            by_name = {span["name"]: span for span in spans(record)}
            evaluation = by_name["qa.release.evaluate"]
            evaluation_attrs = attributes(evaluation)
            blocked = "1" if evaluation_attrs["qa.review.state"] == "on_hold" else "0"
            self.assertEqual(evaluation_attrs["qa.checks.environment_blocked"], blocked)
            report = by_name.get("qa.handoff.build")
            self.assertEqual(evaluation["parentSpanId"], (report or server)["spanId"])
            if "qa.events.collect" in by_name:
                collection = by_name["qa.events.collect"]
                self.assertEqual(collection["parentSpanId"], server["spanId"])
                self.assertEqual(attributes(collection), {"qa.ingest.source": "demo_rerun",
                                 "qa.ingest.result": "accepted", "qa.ingest.accepted": "1",
                                 "qa.ingest.duplicate": "0"})
            if report:
                client = by_name["qa.summary.request"]
                self.assertEqual(report["parentSpanId"], server["spanId"])
                self.assertEqual(client["parentSpanId"], report["spanId"])
                self.assertEqual(client["kind"], 3)
                mode = attributes(client)["qa.summary.mode"]
                self.assertEqual(attributes(report)["qa.summary.mode"], mode)
                self.assertEqual(client["status"]["code"], 2 if mode == "unavailable" else 1)
                if mode == "unavailable":
                    self.assertGreaterEqual(int(client["endTimeUnixNano"]) - int(client["startTimeUnixNano"]), 100_000_000)
                sent_headers.append([f"00-{SAMPLE_TRACE}-{client['spanId']}-01"])
        self.assertCountEqual(sent_headers, stub.traceparents)

    def test_concurrent_replay_and_conflict_keep_request_parents_separate(self):
        self.start_backend(otlp_dir=self.trace_dir)
        event = self.demo["rerunEvents"][0]
        ids = [f"{index:032x}" for index in range(1, 13)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            tasks = [pool.submit(http_json, self.port, "POST", "/api/events", event,
                                 headers=caller_headers(trace_id)) for trace_id in ids]
            replies = [task.result() for task in tasks]
        self.assertCountEqual([code for code, _ in replies], [201] + [200] * 11)
        for trace_id, (_, reply) in zip(ids, replies):
            record, = self.records(1, trace_id)
            server = self.assert_tree(record, trace_id)
            child, = [span for span in spans(record) if span["kind"] == 1]
            self.assertEqual(child["parentSpanId"], server["spanId"])
            self.assertEqual(attributes(child)["qa.ingest.result"], reply["result"])
            self.assertEqual(attributes(child)["qa.ingest.source"], "event")
        self.request("POST", "/api/events", dict(event, status="failed"), status=409, headers=caller_headers())
        conflict, = self.records(1, SAMPLE_TRACE)
        self.assertTrue(all(span["status"]["code"] == 2 for span in spans(conflict)))
        collection, = [span for span in spans(conflict) if span["name"] == "qa.events.collect"]
        self.assertEqual(attributes(collection)["qa.ingest.result"], "conflict")
        self.assertNotIn("qa.ingest.accepted", attributes(collection))
        self.assertEqual(len(self.board()["history"]), 9)
        self.assertEqual(len(list(self.trace_dir.glob("*.jsonl"))), 1)

    def test_interrupted_request_records_error_without_collecting(self):
        self.start_backend(otlp_dir=self.trace_dir)
        body = json.dumps(self.demo["rerunEvents"][0]).encode()
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=3)) as conn:
            conn.request("POST", "/api/events", body[:len(body) // 2],
                         {**caller_headers(), "Content-Length": str(len(body))})
            conn.sock.shutdown(socket.SHUT_WR)
            with conn.getresponse() as reply:
                self.assertEqual(reply.status, 400)
        record, = self.records(1, SAMPLE_TRACE)
        server, = spans(record)
        self.assertEqual(server["status"]["code"], 2)
        self.assertEqual(attributes(server)["http.response.status_code"], "400")
        self.assertEqual(len(self.board()["history"]), 8)

    def test_disabled_and_unwritable_exports_preserve_product_responses(self):
        self.start_backend()
        expected = self.rerun()
        evidence = self.request("GET", "/api/evidence/ev-checkout-pass")
        self.assertEqual(list(self.temp.rglob("*.jsonl")), [])
        self.stop_backend()
        self.trace_dir.write_text("reserved", encoding="utf-8")
        self.start_backend(otlp_dir=self.trace_dir)
        self.assertEqual(self.rerun(), expected)
        event = self.observation("extra", attempt=3)
        self.assertEqual(self.request("POST", "/api/events", event, status=201)["result"], "accepted")
        self.assertEqual(len(self.board()["history"]), 10)
        self.assertEqual(self.request("GET", "/api/evidence/ev-checkout-pass"), evidence)
        self.assertEqual(self.handoff()["reviewState"], "reviewable")
        self.assertEqual(self.trace_dir.read_text(encoding="utf-8"), "reserved")

    def test_invalid_parent_starts_new_trace_and_restart_preserves_file(self):
        self.start_backend(otlp_dir=self.trace_dir)
        self.request("GET", self.board_url, headers={"traceparent": MARKER})
        records = self.records(2)
        server, = [span for record in records if len(spans(record)) == 2
                   for span in spans(record) if span["kind"] == 2]
        self.assertNotIn("parentSpanId", server)
        self.assertRegex(server["traceId"], r"^[0-9a-f]{32}$")
        self.assertNotEqual(int(server["traceId"], 16), 0)
        first_file, = self.trace_dir.glob("*.jsonl")
        baseline = first_file.read_bytes()
        self.stop_backend()
        self.start_backend(otlp_dir=self.trace_dir)
        self.records(3)
        self.assertEqual(len(list(self.trace_dir.glob("*.jsonl"))), 2)
        self.assertEqual(first_file.read_bytes(), baseline)

    @unittest.skipUnless(os.name == "nt", "Windows 파일 읽기 전용 속성")
    def test_readonly_trace_file_preserves_rerun_and_original(self):
        self.start_backend(otlp_dir=self.trace_dir)
        self.records(1)
        path, = self.trace_dir.glob("*.jsonl")
        baseline = path.read_bytes()
        path.chmod(stat.S_IREAD)
        try:
            self.assertEqual(self.rerun()["reviewState"], "reviewable")
            self.assertTrue(self.request("GET", "/api/evidence/ev-checkout-pass")["executed"])
            self.assertEqual(len(self.board()["history"]), 9)
            self.assertEqual(path.read_bytes(), baseline)
        finally:
            path.chmod(stat.S_IWRITE | stat.S_IREAD)
        self.request("GET", self.board_url, headers=caller_headers())
        self.assertEqual(len(self.records(1, SAMPLE_TRACE)), 1)


class TraceFormatTests(unittest.TestCase):
    def test_invalid_header_and_future_versions(self):
        valid = caller_headers()["traceparent"]
        for values in ([], [valid, valid], [valid.upper()], ["ff" + valid[2:]], [valid + "-extra"],
                       [valid.replace(SAMPLE_TRACE, "0" * 32)], [valid.replace(CALLER_SPAN, "0" * 16)]):
            with self.subTest(values=values):
                self.assertIsNone(parse_traceparent(values))
        for value in (valid, valid[:-2] + "00", "01" + valid[2:] + "-future"):
            self.assertEqual(parse_traceparent([value]), (SAMPLE_TRACE, CALLER_SPAN))

    def test_export_only_includes_registered_keys_types_and_values(self):
        self.assertEqual(otlp_attributes({"raw.message": MARKER, "http.request.method": MARKER,
                                         "qa.ingest.accepted": True, "qa.review.state": "on_hold"}),
                         [{"key": "qa.review.state", "value": {"stringValue": "on_hold"}}])
