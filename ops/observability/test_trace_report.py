"""RE-06 보관 파일과 합성 span으로 시간순 보기 및 기존 집계를 대조한다."""

import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from ops.observability.trace_report import recorded_http_route, recorded_http_status, summarize


ROOT = Path(__file__).resolve().parents[2]
TRACE = "6655c7a93e1540e781688f8cee687fd2"
STATUS = "http.response.status_code"


def sample_report(*args):
    output = subprocess.check_output(
        [sys.executable, "ops/observability/trace_report.py", "backend/examples/re06-trace.jsonl", *args], cwd=ROOT)
    return json.loads(output)


class TraceReportTests(unittest.TestCase):
    def test_existing_file_and_percentiles(self):
        timeline_report = sample_report("--trace-id", TRACE)
        timeline = timeline_report.pop("timeline")
        self.assertEqual(len(timeline), 15)
        self.assertFalse(any("httpRoute" in row for row in timeline))
        statuses = [(r["name"], r["httpStatus"]) for r in timeline if "httpStatus" in r]
        self.assertEqual(statuses, [("qa.http.request", 200)] * 5)
        self.assertEqual(sample_report(), timeline_report)
        summary = next(m for m in timeline_report["measurements"] if m["span"] == "qa.summary.request")
        self.assertEqual((summary["n"], summary["p50Ms"], summary["p95Ms"], summary["errorSpans"]),
                         (2, 7.554, 165.968, 1))

    def test_status_belongs_to_its_span_and_other_attributes_stay_private(self):
        spans = {}
        for index, (kind, status, error) in enumerate([(2, 200, False), (3, "503", True), (3, None, True)], 1):
            attributes = [{"key": "http.response.header.example", "value": {"stringValue": "private-header"}},
                          {"key": "http.response.body", "value": {"stringValue": "private-body"}}]
            if status is not None:
                attributes.append({"key": STATUS, "value": {"intValue": status}})
            span_id = f"{index:016x}"
            span = {"name": "request", "kind": kind, "startTimeUnixNano": str(index), "endTimeUnixNano": "4",
                    "attributes": attributes, "status": {"code": 2 if error else 1, "message": "private-error"}}
            spans[TRACE, span_id] = ("local", span)
        result = summarize(spans, 0, TRACE)
        server, rejected, no_response = result["timeline"]
        self.assertEqual((server["httpStatus"], rejected["httpStatus"]), (200, 503))
        self.assertTrue(rejected["error"] and no_response["error"])
        self.assertNotIn("httpStatus", no_response)
        self.assertNotIn("private-", json.dumps(result))

    def test_wrong_or_ambiguous_types_do_not_supply_a_status(self):
        for value in ({"stringValue": "200"}, {"intValue": True}, {"intValue": 200.5}, {"intValue": "200 OK"},
                      {"intValue": "200", "stringValue": "503"}):
            with self.subTest(value=value):
                self.assertIsNone(recorded_http_status({"attributes": [{"key": STATUS, "value": value}]}))
        both = [{"key": STATUS, "value": {"intValue": status}} for status in (200, 503)]
        self.assertIsNone(recorded_http_status({"attributes": both}))
        self.assertIsNone(recorded_http_status({}))

    def test_standalone_timeline_shows_the_seven_public_server_routes(self):
        public = ("/health", "/api/prs", "/api/prs/{number}", "/api/prs/{number}/handoff",
                  "/api/evidence/{id}", "/api/events", "/api/demo/prs/{number}/rerun")
        cases = [(2, route) for route in public]
        cases.extend([(2, None), (2, "/api/prs/59"), (2, "/api/evidence/ev-unit"),
                      (2, "/api/prs/{number}?include=checks"), (3, public[2]), (1, public[4])])
        spans = []
        for index, (kind, route) in enumerate(cases, 1):
            attrs = [{"key": STATUS, "value": {"intValue": "404"}},
                     {"key": "url.path", "value": {"stringValue": "/api/prs/42"}},
                     {"key": "url.query", "value": {"stringValue": "include=checks"}}]
            if route is not None:
                attrs.append({"key": "http.route", "value": {"stringValue": route}})
            spans.append({"traceId": TRACE, "spanId": f"{index:016x}", "kind": kind,
                          "parentSpanId": "f101aa5b7e3d20c1" if kind == 2 else "0000000000000003",
                          "name": "request", "startTimeUnixNano": str(index), "endTimeUnixNano": str(index + 1),
                          "attributes": attrs, "status": {"code": 2}})
        resource = {"attributes": [{"key": "service.name", "value": {"stringValue": "qa-relay-backend"}}]}
        batch = {"resourceSpans": [{"resource": resource, "scopeSpans": [{"spans": spans}]}]}
        with TemporaryDirectory() as folder:
            script = shutil.copyfile(ROOT / "ops/observability/trace_report.py", Path(folder) / "trace_report.py")
            (Path(folder) / "routes.jsonl").write_text(json.dumps(batch) + "\n", encoding="utf-8")
            report = json.loads(subprocess.check_output([sys.executable, "-I", str(script), ".", "--trace-id", TRACE],
                                                        cwd=folder, timeout=10))
        timeline = report["timeline"]
        self.assertEqual([row["spanId"] for row in timeline], [span["spanId"] for span in spans])
        self.assertEqual([row["httpRoute"] for row in timeline[:len(public)]], list(public))
        self.assertTrue(all("httpRoute" not in row for row in timeline[len(public):]))
        self.assertTrue(all(row["httpStatus"] == 404 and row["error"] for row in timeline))
        self.assertTrue(all("httpRoute" not in row for row in report["measurements"]))
        for marker in ("/api/prs/42", "/api/prs/59", "ev-unit", "include=checks"):
            self.assertNotIn(marker, json.dumps(report))

    def test_ambiguous_or_invalid_route_attributes_are_omitted(self):
        route = {"key": "http.route", "value": {"stringValue": "/health"}}
        for attributes in (None, {}, [], [route, route], [route, {"key": "http.route"}],
                           [route, {"key": "http.route", "value": {"stringValue": "/api/prs"}}]):
            with self.subTest(attributes=attributes):
                self.assertIsNone(recorded_http_route({"kind": 2, "attributes": attributes}))
        for value in (None, "/health", {"intValue": 200}, {"stringValue": True}, {"stringValue": []},
                      {"stringValue": "/health", "intValue": 1}, {"stringValue": "/health/"},
                      {"stringValue": "/api/unregistered-fixture-route"}):
            with self.subTest(value=value):
                self.assertIsNone(recorded_http_route({"kind": 2, "attributes": [{"key": "http.route", "value": value}]}))
        for kind in (None, True, "2", 2.0, 0, 1, 3, 4, 5):
            with self.subTest(kind=kind):
                self.assertIsNone(recorded_http_route({"kind": kind, "attributes": [route]}))
