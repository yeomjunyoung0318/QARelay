from uuid import uuid4

from local_ai import start_demo_ai
from local_service import check_row, example
from local_trace import MARKER, TraceFileTest, caller_headers


class HttpRouteTests(TraceFileTest):
    def request_with_route(self, method, path, route, *, status=200, body=None):
        trace_id = uuid4().hex
        document = self.request(method, path, body, status=status, headers=caller_headers(trace_id))
        record, = self.records(1, trace_id)
        server = self.assert_tree(record, trace_id)
        expected = {"http.request.method": {"stringValue": method},
                    "http.response.status_code": {"intValue": str(status)}}
        if route is not None:
            expected["http.route"] = {"stringValue": route}
        self.assertEqual({item["key"]: item["value"] for item in server["attributes"]}, expected)
        self.assertEqual((server["name"], server["status"]["code"]), ("qa.http.request", 2 if status >= 400 else 1))
        return document

    def test_missing_pr_missing_original_and_unmatched_path(self):
        self.start_backend(ai_enabled="0", otlp_dir=self.trace_dir)
        checks = self.board_url + "?include=checks&note=" + MARKER
        board = self.request_with_route("GET", checks, "/api/prs/{number}")
        self.assertEqual(board, example("check-overview.json"))
        source_url = check_row(board, "unit-tests")["sourceUrl"]
        source = self.request_with_route("GET", source_url, "/api/evidence/{id}")
        self.request_with_route("GET", "/api/prs/59?include=checks", "/api/prs/{number}", status=404)
        source_file = self.evidence_dir / (source["id"] + ".json")
        original = source_file.read_bytes()
        source_file.unlink()
        try:
            self.request_with_route("GET", source_url, "/api/evidence/{id}", status=404)
        finally:
            source_file.write_bytes(original)
        self.assertEqual(self.request_with_route("GET", source_url, "/api/evidence/{id}"), source)
        self.request_with_route("GET", "/api/" + MARKER, None, status=404)
        self.assertEqual(self.request_with_route("GET", checks, "/api/prs/{number}"), board)

    def test_public_get_and_post_routes_with_nested_spans(self):
        stub = start_demo_ai(self)
        self.start_backend(otlp_dir=self.trace_dir)
        self.assertEqual(self.request_with_route("GET", "/health?note=" + MARKER, "/health"), {"status": "ok"})
        self.assertEqual(self.request_with_route("GET", "/api/prs", "/api/prs")["prs"], [self.pr])
        board = self.request_with_route("GET", self.board_url, "/api/prs/{number}")
        self.assertEqual(board, example("board.json"))
        report = self.request_with_route("GET", self.board_url + "/handoff?include=checks", "/api/prs/{number}/handoff")
        self.assertEqual(report["checks"], board["checks"])
        self.assertEqual((report["report"]["summaryMode"], len(stub.received)), ("demo", 1))
        event = self.demo["rerunEvents"][0]
        for status, result in ((201, "accepted"), (200, "duplicate")):
            receipt = self.request_with_route("POST", "/api/events?note=" + MARKER, "/api/events",
                                              status=status, body=event)
            self.assertEqual(receipt, {"schemaVersion": 1, "eventId": event["eventId"], "result": result})
        rerun = self.request_with_route("POST", self.rerun_url + "?include=checks", "/api/demo/prs/{number}/rerun",
                                        body={"expectedHeadSha": self.pr["headSha"]})
        self.assertEqual((rerun["reviewState"], len(rerun["historyEventIds"])), ("reviewable", 9))

    def test_matched_errors_and_wrong_method(self):
        self.start_backend(ai_enabled="0", otlp_dir=self.trace_dir)
        conflict = dict(self.demo["initialEvents"][0], observedAt="2026-01-12T22:00:00Z")
        cases = [
            ("GET", "/api/prs/" + MARKER, "/api/prs/{number}", 400, None),
            ("GET", "/api/prs/" + MARKER + "/handoff", "/api/prs/{number}/handoff", 400, None),
            ("POST", "/api/events", "/api/events", 400, {"note": MARKER}),
            ("POST", "/api/events", "/api/events", 409, conflict),
            ("POST", self.rerun_url, "/api/demo/prs/{number}/rerun", 412, {"expectedHeadSha": "a" * 40}),
            ("POST", self.board_url, None, 404, None),
            ("GET", self.rerun_url, None, 404, None),
            ("GET", self.board_url + "/handoff/", None, 404, None),
        ]
        for method, path, route, status, body in cases:
            with self.subTest(method=method, path=path):
                self.request_with_route(method, path, route, status=status, body=body)
        self.assertEqual(self.board(), example("board.json"))
        (self.evidence_dir / "ev-unit.json").write_bytes(b"{")
        self.request_with_route("GET", "/api/evidence/ev-unit", "/api/evidence/{id}", status=500)
