import os
import subprocess
import sys
import time
import unittest
from contextlib import contextmanager
from dataclasses import replace
from http.client import HTTPConnection
from unittest.mock import patch

from backend.src.settings import Settings
from backend.src.summary_client import request_summary
from local_ai import start_demo_ai
from local_service import BACKEND, BackendProcessTest, example


@contextmanager
def running_ai_process(test):
    entry = BACKEND.parent / "ai-server/server.py"
    env = dict(os.environ, QA_AI_PORT=str(test.ai_port), PYTHONDONTWRITEBYTECODE="1")
    with subprocess.Popen([sys.executable, str(entry)], env=env, cwd=test.temp,
                          stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as process:
        try:
            test.wait_for_health(process, test.ai_port)
            yield
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=5)


class ConnectTimeoutSettingsTests(unittest.TestCase):
    def test_default_bounds_and_invalid_values(self):
        key = "QA_AI_CONNECT_TIMEOUT_MS"
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(Settings.from_env().ai_connect_timeout, 0.25)
            self.assertEqual(Settings.from_env().ai_timeout, 1)
            for value, seconds in (("1", 0.001), ("480", 0.48), ("60000", 60)):
                os.environ[key] = value
                self.assertEqual(Settings.from_env().ai_connect_timeout, seconds)
            for value in ("", "0", "60001", "-1", "1.5", " 250", "1e2", "２５０"):
                with self.subTest(value=value):
                    os.environ[key] = value
                    with self.assertRaisesRegex(ValueError, key):
                        Settings.from_env()


class ConnectTimeoutHTTPTests(BackendProcessTest):
    def test_stopped_ai_process_preserves_reports_then_recovers_on_first_request(self):
        self.refused_socket.close()
        with running_ai_process(self):
            self.start_backend(timeout_ms=1000)
            self.assertEqual(self.handoff()["summaryMode"], "demo")

        for load_board, state in ((self.board, "on_hold"), (self.rerun, "reviewable")):
            board = load_board()
            self.assertEqual(board["reviewState"], state)
            start = time.perf_counter()
            report = self.handoff()
            self.assertLess(time.perf_counter() - start, 0.75)
            self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))
            self.assertEqual((report["prNumber"], report["headSha"], report["reviewState"]),
                             (board["pr"]["number"], board["pr"]["headSha"], state))
            checks = board["checks"]
            self.assertCountEqual(report["scope"], [row["checkId"] for row in checks])
            self.assertCountEqual(report["unverified"], [row["checkId"] for row in checks
                                                        if row["status"] not in ("passed", "failed")])
            evidence = [{"id": row["evidenceId"], "sourceUrl": row["sourceUrl"]} for row in checks if row["evidenceId"]]
            self.assertEqual(len(evidence), 7)
            self.assertCountEqual(report["evidence"], evidence)
            for link in evidence:
                source = self.request("GET", link["sourceUrl"])
                self.assertEqual((source["id"], source["prNumber"], source["headSha"]),
                                 (link["id"], report["prNumber"], report["headSha"]))
            self.assertEqual(self.board(), board)

        with running_ai_process(self):
            restored = self.handoff()
        self.assertEqual(restored["summaryMode"], "demo")
        for key in ("headSha", "reviewState", "unverified", "scope", "evidence"):
            self.assertEqual(restored[key], report[key])

    def test_established_connection_allows_slow_summary_until_total_deadline(self):
        stub = start_demo_ai(self)
        self.start_backend(connect_timeout_ms=250, timeout_ms=1000)
        stub.header_delay = 0.45
        start = time.perf_counter()
        ready = self.handoff()
        self.assertGreaterEqual(time.perf_counter() - start, stub.header_delay)
        self.assertEqual(ready["summaryMode"], "demo")

        stub.header_delay = 2
        start = time.perf_counter()
        expired = self.handoff()
        self.assertLess(time.perf_counter() - start, 1.7)
        self.assertEqual((expired["summaryMode"], expired["summary"]), ("unavailable", None))
        for key in ("headSha", "reviewState", "unverified", "scope", "evidence"):
            self.assertEqual(expired[key], ready[key])
        self.assertEqual((stub.connections, len(stub.received)), (2, 2))

    def test_socket_uses_smaller_connect_limit_and_remaining_total_for_request(self):
        stub = start_demo_ai(self)
        connect_limits, io_limits = [], []

        class DelayedConnection(HTTPConnection):
            def connect(self):
                super().connect()
                connect_limits.append(self.sock.gettimeout())
                # 실제 연결 직후의 지연으로 전체 기한에서 차감할 시간을 만든다.
                time.sleep(0.08)

            def request(self, *args, **kwargs):
                io_limits.append(self.sock.gettimeout())
                return super().request(*args, **kwargs)

        prepared = example("summary-input.json")
        base = Settings(self.port, self.db_path, self.evidence_dir, "127.0.0.1", self.ai_port, ai_timeout=1)
        with patch("backend.src.summary_client.HTTPConnection", DelayedConnection):
            for connect, total in ((0.125, 1), (1, 0.5)):
                with self.subTest(connect=connect, total=total):
                    settings = replace(base, ai_timeout=total, ai_connect_timeout=connect)
                    result = request_summary(settings, prepared)
                    self.assertEqual(result["mode"], "demo")
                    self.assertAlmostEqual(connect_limits[-1], min(connect, total))
                    self.assertGreater(io_limits[-1], 0)
                    self.assertLessEqual(io_limits[-1], total - 0.07)

            with self.assertLogs("backend.src.summary_client", level="WARNING") as logs:
                self.assertIsNone(request_summary(replace(base, ai_timeout=0.04), prepared))
            self.assertIn("TimeoutError", logs.output[0])
            self.assertAlmostEqual(connect_limits[-1], 0.04)
        self.assertEqual((len(io_limits), len(stub.received)), (2, 2))
