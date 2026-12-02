"""합성 프론트 HTTP 응답으로 기동 안내의 출력과 종료 코드를 확인한다."""

from contextlib import nullcontext
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
from threading import Thread
import unittest
from unittest.mock import patch

from ops import run_demo


SHA = "2" * 40
OTHER_SHA = "3" * 40
LISTING = {"prs": [{"number": 41, "headSha": OTHER_SHA}, {"number": 43, "headSha": SHA},
                   {"number": 42, "headSha": SHA}]}
REPORT = {"prNumber": 42, "headSha": SHA, "reviewState": "on_hold", "summaryMode": "demo"}
FORMAT_ERROR = "보고서 형식 또는 대상 SHA를 확인할 수 없습니다. 로그 fixture-logs"


class FrontendResponse(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.paths.append(self.path)
        if self.path not in self.server.responses:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(self.server.responses[self.path]).encode("utf-8"))

    def log_message(self, *_):
        pass


def launch_against_fixture():
    # 기동한 서비스를 대신해 합성 프론트만 두고, 대화형 실행은 안내 직후 Ctrl+C로 끝낸다.
    with (patch.object(run_demo, "running_demo", return_value=nullcontext(({}, Path("fixture-logs")))),
          patch.object(run_demo.time, "sleep", side_effect=KeyboardInterrupt)):
        run_demo.main()


class LauncherReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.frontend = HTTPServer(("127.0.0.1", 0), FrontendResponse)
        server_thread = Thread(target=cls.frontend.serve_forever)
        server_thread.start()
        cls.addClassCleanup(cls.frontend.server_close)
        cls.addClassCleanup(server_thread.join)
        cls.addClassCleanup(cls.frontend.shutdown)

    def launch(self, listing, report, *flags, ai_enabled="1"):
        port = self.frontend.server_port
        self.frontend.paths = []
        self.frontend.responses = {"/api/prs": listing, "/api/prs/42/handoff": report}
        env = {key: value for key, value in os.environ.items() if not key.upper().startswith("QA_")}
        entry = "from ops.test_run_demo import launch_against_fixture\nlaunch_against_fixture()"
        result = subprocess.run([sys.executable, "-c", entry, "--frontend-port", str(port), *flags],
                                cwd=run_demo.ROOT, env=dict(env, QA_AI_ENABLED=ai_enabled),
                                capture_output=True, encoding="utf-8", timeout=10)
        self.assertEqual(self.frontend.paths, ["/api/prs", "/api/prs/42/handoff"])
        return result

    def assert_rejected(self, listing, report, *flags, message=FORMAT_ERROR):
        result = self.launch(listing, report, *flags)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (1, "", message + "\n"))

    def test_report_state_and_summary_on_startup_and_smoke(self):
        cases = [
            (("--smoke",), "1", "reviewable", "demo", "데모 요약"),
            (("--smoke", "--without-ai"), "1", "on_hold", "unavailable", "요약 미제공"),
            (("--smoke",), "0", "reviewable", "unavailable", "요약 미제공"),
            ((), "1", "on_hold", "unavailable", "요약 미제공"),
        ]
        for flags, enabled, state, mode, label in cases:
            with self.subTest(flags=flags, enabled=enabled):
                result = self.launch(LISTING, dict(REPORT, reviewState=state, summaryMode=mode), *flags,
                                     ai_enabled=enabled)
                expected = f"http://127.0.0.1:{self.frontend.server_port}/  PR 42 · {state} · {label}\n"
                if "--smoke" not in flags:
                    expected += "종료는 Ctrl+C\n"
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, ""))

    def test_pr_and_sha_must_identify_the_target(self):
        cases = [
            ({"prs": LISTING["prs"][:2]}, REPORT),
            (LISTING, dict(REPORT, prNumber=43)),
            (LISTING, {key: value for key, value in REPORT.items() if key != "prNumber"}),
            (LISTING, dict(REPORT, headSha=OTHER_SHA)),
            ({"prs": [{"number": 42}]}, {key: value for key, value in REPORT.items() if key != "headSha"}),
            ({"prs": [{"number": 42, "headSha": "222"}]}, dict(REPORT, headSha="222")),
            ({"prs": [*LISTING["prs"], {"number": 42, "headSha": OTHER_SHA}]}, REPORT),
            ({"prs": None}, REPORT),
            (LISTING, None),
        ]
        for listing, report in cases:
            with self.subTest(listing=listing, report=report):
                self.assert_rejected(listing, report, "--smoke")

    def test_report_requires_a_known_state_and_mode(self):
        for field, invalid in [("reviewState", "passed"), ("summaryMode", "live")]:
            with self.subTest(missing=field):
                self.assert_rejected(LISTING, {key: value for key, value in REPORT.items() if key != field})
            with self.subTest(invalid=field):
                self.assert_rejected(LISTING, dict(REPORT, **{field: invalid}), "--smoke")

    def test_smoke_requires_the_requested_summary_mode(self):
        for flags, mode in [((), "unavailable"), (("--without-ai",), "demo")]:
            with self.subTest(flags=flags):
                self.assert_rejected(LISTING, dict(REPORT, summaryMode=mode), "--smoke", *flags,
                                     message=f"요약 검증 실패: {mode}. 로그 fixture-logs")
