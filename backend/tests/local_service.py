import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread

from backend.src.http_api import RelayHTTPServer
from backend.src.relay import Relay
from backend.src.settings import Settings


BACKEND = Path(__file__).resolve().parents[1]
CONTRACTS = BACKEND.parent / "contracts"
EXAMPLES = CONTRACTS / "examples"


def example(name):
    return json.loads((EXAMPLES / name).read_text(encoding="utf-8"))


def http_json(port, method, path, body=None, *, headers=None):
    if body is not None and not isinstance(body, bytes):
        body = json.dumps(body).encode("utf-8")
    with closing(HTTPConnection("127.0.0.1", port, timeout=5)) as conn:
        conn.request(method, path, body, {"Content-Type": "application/json", **(headers or {})})
        with conn.getresponse() as response:
            return response.status, json.loads(response.read().decode("utf-8"))


def available_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class BackendProcessTest(unittest.TestCase):
    def setUp(self):
        scratch = BACKEND / ".qa-relay"
        scratch.mkdir(exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)
        self.evidence_dir = self.temp / "originals"
        shutil.copytree(EXAMPLES / "evidence", self.evidence_dir)
        self.db_path = self.temp / "data" / "events.sqlite3"
        self.demo = example("demo.json")
        self.pr = self.demo["pr"]
        self.board_url = f"/api/prs/{self.pr['number']}"
        self.rerun_url = f"/api/demo/prs/{self.pr['number']}/rerun"
        self.port = available_port()
        # 주소를 예약하고 listen하지 않아 다른 서비스와 무관하게 연결 실패를 재현한다.
        self.refused_socket = socket.socket()
        self.addCleanup(self.refused_socket.close)
        self.refused_socket.bind(("127.0.0.1", 0))
        self.ai_port = self.refused_socket.getsockname()[1]
        self.entry = BACKEND / "server.py"
        self.process = None
        self.addCleanup(self.stop_backend)

    def start_backend(self, timeout_ms=250, otlp_dir=None, ai_enabled=None, additional_demos_dir=None,
                      *, connect_timeout_ms=None, env_overrides=None):
        env = dict(os.environ, QA_BACKEND_PORT=str(self.port), QA_DB_PATH=str(self.db_path),
                   QA_EVIDENCE_DIR=str(self.evidence_dir), QA_AI_TIMEOUT_MS=str(timeout_ms),
                   QA_AI_URL=f"http://127.0.0.1:{self.ai_port}")
        env.pop("QA_OTLP_DIR", None)
        env.pop("QA_AI_ENABLED", None)
        env.pop("QA_ADDITIONAL_DEMOS_DIR", None)
        env.pop("QA_AI_CONNECT_TIMEOUT_MS", None)
        if connect_timeout_ms is not None:
            env["QA_AI_CONNECT_TIMEOUT_MS"] = str(connect_timeout_ms)
        if additional_demos_dir is not None:
            env["QA_ADDITIONAL_DEMOS_DIR"] = str(additional_demos_dir)
        if ai_enabled is not None:
            env["QA_AI_ENABLED"] = ai_enabled
        if otlp_dir is not None:
            env["QA_OTLP_DIR"] = str(otlp_dir)
        if env_overrides:
            env.update(env_overrides)
        self.process = subprocess.Popen(
            [sys.executable, str(self.entry)], cwd=self.temp, env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.wait_for_health(self.process, self.port)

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

    def wait_for_health(self, process, port):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if process.poll() is not None:
                self.fail(f"{process.args[-1]} exited: {process.stderr.read()!r}")
            try:
                if http_json(port, "GET", "/health") == (200, {"status": "ok"}):
                    return
            except OSError:
                pass
            time.sleep(0.015)
        self.fail(f"{process.args[-1]} readiness timed out")

    def stop_backend(self):
        if self.process is not None:
            if self.process.poll() is None:
                self.process.terminate()
            self.process.wait(timeout=5)
            self.process.stderr.close()
            self.process = None

    def request(self, method, path, body=None, *, status=200, headers=None):
        actual_status, value = http_json(self.port, method, path, body, headers=headers)
        self.assertEqual(actual_status, status, (method, path, value))
        if actual_status >= 400:
            self.assertEqual(set(value), {"schemaVersion", "error"})
            self.assertEqual(value["schemaVersion"], 1)
            self.assertTrue(value["error"])
        return value

    def response(self, path, method="GET", status=200, *, headers=None):
        document, stamps, _ = self.response_with_size(path, method, status, headers=headers)
        return document, stamps

    def response_with_size(self, path, method="GET", status=200, *, headers=None, body=None):
        if body is not None:
            body = json.dumps(body).encode("utf-8")
            headers = {"Content-Type": "application/json", **(headers or {})}
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=5)) as connection:
            connection.request(method, path, body, headers or {})
            with connection.getresponse() as reply:
                raw = bytearray()
                while chunk := reply.read1(65536):
                    raw.extend(chunk)
                self.assertEqual(reply.status, status, (method, path, raw))
                self.assertEqual(len(reply.headers.get_all("Server", [])), 1)
                self.assertEqual(len(reply.headers.get_all("Date", [])), 1)
                self.assertEqual(reply.headers.get_all("Content-Type"), ["application/json; charset=utf-8"])
                self.assertEqual(reply.headers.get_all("Cache-Control"), ["no-store"])
                self.assertEqual(reply.headers.get_all("Content-Length"), [str(len(raw))])
                return json.loads(raw), reply.headers.get_all("QA-Reviewed-At", []), len(raw)

    def board(self):
        return self.request("GET", self.board_url)

    def rerun(self):
        return self.request("POST", self.rerun_url)

    def handoff(self):
        return self.request("GET", self.board_url + "/handoff")

    def fetch_stub_report(self, stub, board, query, output):
        stub.body = json.dumps(output).encode("utf-8")
        before = len(stub.received)
        document, reviewed_at = self.response(self.board_url + "/handoff" + query)
        self.assertEqual((len(stub.received), stub.connections), (before + 1, before + 1))
        path, prepared = stub.received[-1]
        self.assertEqual(path, "/v1/summaries")
        self.assertEqual((prepared["prNumber"], prepared["headSha"], prepared["reviewState"], prepared["reviewedAt"]),
                         (board["pr"]["number"], board["pr"]["headSha"], board["reviewState"], board["reviewedAt"]))
        self.assertCountEqual(prepared["checks"], [
            {key: row[key] for key in ("checkId", "required", "status", "evidenceId")} for row in board["checks"]
        ])
        self.assertEqual(reviewed_at, [board["reviewedAt"]])
        if query:
            self.assertEqual(document["checks"], board["checks"])
            return document["report"]
        return document

    def write_source(self, source, file_id=None):
        path = self.evidence_dir / ((file_id or source["id"]) + ".json")
        path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")

    def observation(self, name, *, executed=True, **changes):
        event = dict(self.demo["rerunEvents"][0], eventId="event-" + name, evidenceId="ev-" + name)
        event.update(changes)
        source = example("evidence/ev-checkout-pass.json")
        for field in ("prNumber", "checkId", "headSha", "attempt", "sequence", "status", "observedAt"):
            source[field] = event[field]
        source.update(id=event["evidenceId"], executed=executed)
        self.write_source(source)
        return event

    def use_demo_events(self, initial, reruns):
        # 운영 계약 원본을 보존한 채 다른 시드 이력을 가진 복제본으로 같은 진입점을 실행한다.
        checkout = self.temp / "checkout"
        scripts = checkout / "backend"
        shutil.copytree(BACKEND / "src", scripts / "src", ignore=shutil.ignore_patterns("__pycache__"))
        self.entry = scripts / "server.py"
        shutil.copy2(BACKEND / "server.py", self.entry)
        examples = checkout / "contracts/examples"
        examples.mkdir(parents=True)
        shutil.copy2(CONTRACTS / "v1.schema.json", examples.parent)
        (examples / "demo.json").write_text(
            json.dumps(dict(self.demo, initialEvents=initial, rerunEvents=reruns)), encoding="utf-8"
        )


def check_row(board, check_id="checkout-flow"):
    return next(row for row in board["checks"] if row["checkId"] == check_id)
