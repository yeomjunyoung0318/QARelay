"""RE-06 보관 파일과 합성 span으로 시간순 보기 및 기존 집계를 대조한다."""

import json
from pathlib import Path
import subprocess
import sys
import unittest

from ops.observability.trace_report import recorded_http_status, summarize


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
