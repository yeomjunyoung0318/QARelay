import json
import time
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from local_service import BackendProcessTest, example


class DemoAIHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        stub = self.server
        size = int(self.headers["Content-Length"])
        stub.received.append((self.path, json.loads(self.rfile.read(size))))
        try:
            time.sleep(stub.header_delay)
            self.send_response(stub.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(stub.body) + stub.missing_bytes))
            self.end_headers()
            if stub.chunk_delay:
                for offset in range(0, len(stub.body), 16):
                    self.wfile.write(stub.body[offset:offset + 16])
                    self.wfile.flush()
                    time.sleep(stub.chunk_delay)
            else:
                self.wfile.write(stub.body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def log_message(self, format, *args):
        pass


class HandoffHTTPTests(BackendProcessTest):
    def start_demo_ai(self):
        stub = ThreadingHTTPServer(("127.0.0.1", 0), DemoAIHandler)
        self.ai_port = stub.server_port
        stub.received = []
        stub.status = 200
        stub.missing_bytes = 0
        stub.header_delay = 0
        stub.chunk_delay = 0
        stub.body = json.dumps(example("summary-output.json")).encode("utf-8")
        thread = Thread(target=stub.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        thread.start()

        def stop():
            stub.shutdown()
            stub.server_close()
            thread.join(timeout=2)

        self.addCleanup(stop)
        return stub

    def assert_unavailable(self, handoff):
        expected = example("handoff.json")
        self.assertEqual((handoff["summaryMode"], handoff["summary"]), ("unavailable", None))
        for field in ("reviewState", "prNumber", "headSha"):
            self.assertEqual(handoff[field], expected[field], field)
        for field in ("scope", "unverified", "evidence"):
            self.assertCountEqual(handoff[field], expected[field], field)

    def test_demo_summary_only_receives_contract_projection(self):
        stub = self.start_demo_ai()
        self.start_backend()
        source = example("evidence/ev-unit.json")
        source["message"] = "합성 원본 전용 문구와 https://example.invalid/demo 안내"
        self.write_source(source)
        before = datetime.now(UTC)
        report = self.handoff()
        self.assertEqual(len(stub.received), 1)
        path, received = stub.received[0]
        expected = example("summary-input.json")
        self.assertEqual(path, "/v1/summaries")
        self.assertCountEqual(received["checks"], expected["checks"])
        self.assertEqual(received, dict(expected, checks=received["checks"]))
        generated = datetime.fromisoformat(report["generatedAt"])
        self.assertLessEqual(before, generated)
        self.assertLessEqual(generated, datetime.now(UTC))
        expected_report = example("handoff.json")
        for field in ("scope", "unverified", "evidence"):
            self.assertCountEqual(report[field], expected_report[field])
            expected_report[field] = report[field]
        self.assertEqual(report, dict(expected_report, generatedAt=report["generatedAt"]))
        self.assertEqual(self.request("GET", "/api/evidence/ev-unit")["message"], source["message"])

    def test_connection_refusal_preserves_policy_and_links_even_after_rerun(self):
        self.start_backend()
        self.assert_unavailable(self.handoff())
        board = self.rerun()
        report = self.handoff()
        self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))
        self.assertEqual((report["reviewState"], board["reviewState"]), ("reviewable", "reviewable"))
        self.assertEqual({item["id"] for item in report["evidence"]}, {row["evidenceId"] for row in board["checks"]})
        for item in report["evidence"]:
            self.assertEqual(self.request("GET", item["sourceUrl"])["id"], item["id"])

    def test_invalid_citations_and_response_format_leave_report_usable(self):
        stub = self.start_demo_ai()
        self.start_backend()
        valid = example("summary-output.json")
        for change in [
            {"evidenceIds": ["ev-previous-checkout"]}, {"evidenceIds": ["ev-unlisted"]},
            {"evidenceIds": ["ev-unit", "ev-unit"]}, {"evidenceIds": [None]},
            {"schemaVersion": True}, {"mode": "other"}, {"reviewState": "reviewable"},
            {"summary": ""}, {"nextSteps": [""]}, {"unresolved": {}},
        ]:
            with self.subTest(change=change):
                stub.body = json.dumps(dict(valid, **change)).encode("utf-8")
                self.assert_unavailable(self.handoff())
        stub.body = b"invalid json"
        self.assert_unavailable(self.handoff())
        stub.body = json.dumps(valid).encode("utf-8")
        stub.missing_bytes = 12
        self.assert_unavailable(self.handoff())
        stub.missing_bytes = 0
        stub.status = 503
        self.assert_unavailable(self.handoff())

    def test_timeout_covers_initial_silence_and_slow_stream(self):
        stub = self.start_demo_ai()
        self.start_backend(timeout_ms=150)
        for header_delay, chunk_delay in [(1.5, 0), (0, 0.05)]:
            with self.subTest(header_delay=header_delay, chunk_delay=chunk_delay):
                stub.header_delay, stub.chunk_delay = header_delay, chunk_delay
                start = time.monotonic()
                self.assert_unavailable(self.handoff())
                self.assertLess(time.monotonic() - start, 1)
                self.assertEqual(self.board()["reviewState"], "on_hold")
