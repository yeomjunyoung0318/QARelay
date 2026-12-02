import copy
import http.client
import io
import json
import os
import sys
import threading
import unittest
from contextlib import redirect_stderr
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch


AI_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(AI_ROOT))
import server

EXAMPLES = AI_ROOT.parent / "contracts" / "examples"


class SummaryHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer((server.HOST, 0), server.SummaryHandler)
        thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(cls.httpd.server_close)
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.httpd.shutdown)

    def setUp(self):
        self.input = json.loads((EXAMPLES / "summary-input.json").read_text(encoding="utf-8"))

    def call(self, method, path, body=None, media="application/json"):
        conn = http.client.HTTPConnection(server.HOST, self.httpd.server_port, timeout=3)
        try:
            conn.request(method, path, body, {"Content-Type": media})
            response = conn.getresponse()
            self.assertEqual(response.getheader("Content-Type"), "application/json; charset=utf-8")
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            conn.close()

    def post(self, document):
        return self.call("POST", "/v1/summaries", json.dumps(document).encode("utf-8"))

    def reject(self, document):
        status, error = self.post(document)
        self.assertEqual(status, 400)
        self.assertEqual(set(error), {"schemaVersion", "error"})
        self.assertEqual(error["schemaVersion"], 1)
        self.assertTrue(error["error"])
        return error["error"]

    def test_health_and_unknown_routes(self):
        self.assertEqual(self.call("GET", "/health"), (200, {"status": "ok"}))
        for method, path in [("GET", "/missing"), ("POST", "/v1/rerun"), ("POST", "/v1/deploy")]:
            with self.subTest(path=path):
                status, error = self.call(method, path)
                self.assertEqual(status, 404)
                self.assertEqual(set(error), {"schemaVersion", "error"})

    def test_contract_example_and_repeat(self):
        status, output = self.post(self.input)
        self.assertEqual(status, 200)
        self.assertEqual(self.post(self.input), (status, output))
        expected = json.loads((EXAMPLES / "summary-output.json").read_text(encoding="utf-8"))
        self.assertEqual(output.keys(), expected.keys())
        self.assertEqual(output["mode"], "demo")
        self.assertIn(self.input["headSha"], output["summary"])
        self.assertIn(self.input["reviewedAt"], output["summary"])
        self.assertIn("필수 검사 checkout-flow · 환경 차단 [ev-checkout-blocked]", output["unresolved"])
        self.assertCountEqual(output["evidenceIds"], [row["evidenceId"] for row in self.input["checks"]])

    def test_next_steps_cite_only_the_current_source_of_each_check(self):
        self.input["checks"] = [
            {"checkId": "checkout-flow", "required": True, "status": "environment_blocked", "evidenceId": "ev-current-env"},
            {"checkId": "receipt", "required": False, "status": "unknown", "evidenceId": None},
            {"checkId": "format", "required": False, "status": "failed", "evidenceId": "ev-current-format"},
        ]
        status, output = self.post(self.input)
        self.assertEqual(status, 200)
        self.assertCountEqual(output["nextSteps"], [
            "필수 검사 checkout-flow · 검사에 필요한 환경 조건을 확인하세요. [ev-current-env]",
            "receipt · 같은 SHA의 개별 검사 원본을 확보하세요.",
            "선택 검사 format · 원본에서 실패한 항목을 확인하세요. [ev-current-format]",
        ])
        self.assertCountEqual(output["evidenceIds"], ["ev-current-env", "ev-current-format"])

    def test_trusted_review_and_optional_failure(self):
        self.input["reviewState"] = "reviewable"
        status, output = self.post(self.input)
        self.assertEqual(status, 200)
        self.assertIn("백엔드 판정 · 검토 가능", output["summary"])
        self.assertIn("선택 검사 report-format · 실패 [ev-report]", output["unresolved"])
        self.assertNotIn("reviewState", output)

    def test_missing_sources_do_not_confirm_execution(self):
        for check in self.input["checks"]:
            check["evidenceId"] = None
        status, output = self.post(self.input)
        self.assertEqual(status, 200)
        self.assertEqual(output["evidenceIds"], [])
        self.assertEqual(len(output["unresolved"]), 7)
        self.assertTrue(all("실행 근거가 없어 결과를 알 수 없음" in row for row in output["unresolved"]))
        self.assertNotIn("통과", output["summary"])
        self.assertNotIn("실패", " ".join(output["unresolved"] + output["nextSteps"]))
        self.assertIn("기록상 미실행", " ".join(output["unresolved"]))

    def test_empty_scope_and_known_unknown(self):
        self.input["checks"] = [self.input["checks"][-1]]
        status, output = self.post(self.input)
        self.assertEqual(status, 200)
        self.assertIn("알 수 없음 [ev-coverage]", output["unresolved"][0])
        self.input["checks"] = []
        status, output = self.post(self.input)
        self.assertEqual(status, 200)
        self.assertIn("범위와 결과를 알 수 없음", output["unresolved"][0])
        self.assertEqual(output["evidenceIds"], [])

    def test_missing_and_extra_fields(self):
        for key in self.input:
            with self.subTest(missing=key):
                self.reject({k: v for k, v in self.input.items() if k != key})
        for key in self.input["checks"][0]:
            with self.subTest(missing_row=key):
                request = copy.deepcopy(self.input)
                del request["checks"][0][key]
                self.reject(request)
        for field in ("rawLog", "command", "sourceUrl"):
            with self.subTest(extra=field):
                request = copy.deepcopy(self.input)
                request["checks"][0][field] = "synthetic-extra-value"
                self.assertNotIn("synthetic-extra-value", self.reject(request))
                self.assertNotIn("synthetic-extra-value", self.reject({**self.input, field: "synthetic-extra-value"}))

    def test_invalid_metadata(self):
        for key, values in [
            ("schemaVersion", [True, 2, "1"]), ("prNumber", [True, 0, -1, 1.5, "42"]),
            ("headSha", ["A" * 40, "123abc", "a" * 40 + "\n"]),
            ("reviewedAt", ["2025-02-29T12:00:00Z", "2024-02-29T25:00:00Z", "2026-01-12", "2026-01-12T10:00:00+00:00"]),
            ("reviewState", ["approved", [], None]), ("checks", [{}, None, [1]]),
        ]:
            for value in values:
                with self.subTest(field=key, value=value):
                    self.reject({**self.input, key: value})
        self.reject([])

    def test_valid_fractional_utc_timestamp_and_integer_value(self):
        request = dict(self.input, reviewedAt="2024-02-29T12:00:00.123456Z", schemaVersion=1.0)
        self.assertEqual(self.post(request)[0], 200)

    def test_invalid_check_values(self):
        check = self.input["checks"][0]
        for key, values in [
            ("checkId", ["bad id", "", "a" * 65, "../source", []]),
            ("required", [1, "true"]), ("status", ["success", "PASSED", None, {}]),
            ("evidenceId", ["ev?test", 123, "_no", "a" * 65]),
        ]:
            for value in values:
                with self.subTest(field=key, value=value):
                    self.reject(dict(self.input, checks=[{**check, key: value}]))

    def test_duplicate_check_or_evidence_id(self):
        for key in ("checkId", "evidenceId"):
            with self.subTest(field=key):
                request = copy.deepcopy(self.input)
                request["checks"][1][key] = request["checks"][0][key]
                self.reject(request)

    def test_bad_json_encoding_and_duplicate_keys(self):
        example = json.dumps(self.input)
        for body, media in [
            (b"\xff", "application/json"), (b"{", "application/json"),
            (example.encode(), "text/plain"), (example.encode(), "application/json; charset=utf-16"),
            (example.replace('"schemaVersion": 1', '"schemaVersion": 0, "schemaVersion": 1').encode(), "application/json"),
            (example.replace('"required": true', '"required": false, "required": true').encode(), "application/json"),
        ]:
            with self.subTest(media=media, size=len(body)):
                status, error = self.call("POST", "/v1/summaries", body, media)
                self.assertEqual(status, 400)
                self.assertEqual(set(error), {"schemaVersion", "error"})

    def test_invalid_provider_response_fails_closed(self):
        _, valid = self.post(self.input)
        error_log = io.StringIO()
        for change in [
            {"evidenceIds": ["missing-id"]}, {"evidenceIds": ["ev-unit", "ev-unit"]},
            {"evidenceIds": []}, {"summary": "검사 통과 [missing-id]"}, {"mode": "live"},
            {"unresolved": [""]}, {"nextSteps": {}}, {"reviewState": "reviewable"},
        ]:
            with self.subTest(change=change), redirect_stderr(error_log):
                with patch.object(server, "create_demo_summary", return_value={**valid, **change}):
                    status, error = self.post(self.input)
                    self.assertEqual(status, 500)
                    self.assertEqual(set(error), {"schemaVersion", "error"})
        self.assertNotIn("missing-id", error_log.getvalue())
        self.assertEqual(self.post(self.input), (200, valid))

    def test_port_config(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(server.configured_port(), 4311)
            for value in ("1", "65535"):
                os.environ["QA_AI_PORT"] = value
                self.assertEqual(server.configured_port(), int(value))
            for value in ("0", "65536", "bad"):
                os.environ["QA_AI_PORT"] = value
                with self.assertRaises(ValueError):
                    server.configured_port()
