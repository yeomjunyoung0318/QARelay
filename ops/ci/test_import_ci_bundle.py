"""격리된 실제 백엔드와 PR 44로 로컬 CI 묶음의 설치·전송·복구를 검증한다."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid


ROOT = Path(__file__).resolve().parents[2]
BEFORE = ROOT / "ops/evidence/ci-to-board/before"
IMPORTER = ROOT / "ops/ci/import_ci_bundle.py"
# 신뢰할 PR 대상은 가져올 묶음을 읽기 전에 고정한다.
PR_SHA = "c47b154ddeb376a0ab928290c486e5772b3ccd98"
LATER_SHA = "c0e81e11524074134f6cd1cce1ea7b2ea69ec151"


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def read(path):
    return json.loads(path.read_bytes())


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


@contextmanager
def local_http(handler):
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            worker.join(timeout=3)


class ImportBoardCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="qa-relay-ci-")
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.sources = self.folder / "sources"
        self.sources.mkdir()
        self.demos = self.folder / "demos"
        self.demos.mkdir()
        self.backend = None
        self.addCleanup(self.stop_backend)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.observations = {}

    def start_backend(self, head=PR_SHA, *, trace_dir=None, pr_number=44):
        self.trace_dir = trace_dir
        self.board_path = f"/api/prs/{pr_number}"
        write(self.demos / f"pr{pr_number}.json", {"schemaVersion": 1, "pr": {
            "number": pr_number, "title": "로컬 CI 계약 검사", "headSha": head, "requiredChecks": ["contracts"]},
            "initialEvents": [], "rerunEvents": []})
        env = {**os.environ, "QA_BACKEND_PORT": str(self.port), "QA_DB_PATH": str(self.folder / "db.sqlite3"),
               "QA_EVIDENCE_DIR": str(self.sources), "QA_ADDITIONAL_DEMOS_DIR": str(self.demos),
               "QA_AI_ENABLED": "0", "QA_AI_URL": "http://127.0.0.1:4311", "QA_OTLP_DIR": str(trace_dir or ""),
               "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1"}
        self.backend = subprocess.Popen([sys.executable, str(ROOT / "backend/server.py")], env=env,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if self.backend.poll() is not None:
                self.fail("백엔드 기동 실패 " + self.backend.stderr.read().decode("utf-8", "replace"))
            try:
                if self.get(self.board_path)["pr"]["headSha"] == head:
                    return
            except OSError:
                pass
            time.sleep(0.05)
        self.fail("격리 백엔드 기동 시간 초과")

    def stop_backend(self):
        if self.backend is not None:
            if self.backend.poll() is None:
                self.backend.terminate()
            try:
                self.backend.wait(timeout=4)
            except subprocess.TimeoutExpired:
                self.backend.kill()
                self.backend.wait(timeout=4)
            self.backend.stderr.close()
            self.backend = None

    def get(self, path):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=3)
        try:
            connection.request("GET", path)
            result = connection.getresponse()
            self.assertEqual(result.status, 200)
            return json.load(result)
        finally:
            connection.close()

    def board(self, status, review, history):
        board = self.get(self.board_path)
        self.assertEqual(board["pr"]["requiredChecks"], ["contracts"])
        self.assertEqual(len(board["checks"]), 1)
        row = board["checks"][0]
        self.assertTrue(row["required"])
        self.assertEqual((row["checkId"], row["status"], board["reviewState"], len(board["history"])),
                         ("contracts", status, review, history))
        return {"headSha": board["pr"]["headSha"], "review": review, "history": history, **row}

    def invoke(self, bundle=BEFORE, *, code=0, port=None):
        start = time.perf_counter()
        call = subprocess.run([sys.executable, str(IMPORTER), "--bundle", str(bundle),
                               "--evidence-dir", str(self.sources), "--port", str(port or self.port)],
                              timeout=28, capture_output=True)
        self.assertEqual(call.returncode, code, (call.stdout, call.stderr))
        result = json.loads(call.stdout if code == 0 else call.stderr)
        return {**result, "exitCode": code, "elapsedMs": round((time.perf_counter() - start) * 1000, 1)}

    def copy_bundle(self, name):
        return Path(shutil.copytree(BEFORE, self.folder / name))

    def post_statuses(self):
        requests = []
        for path in self.trace_dir.glob("*.jsonl"):
            for line in path.read_bytes().splitlines(keepends=True):
                if not line.endswith(b"\n"):
                    continue
                for span in json.loads(line)["resourceSpans"][0]["scopeSpans"][0]["spans"]:
                    if span["name"] == "qa.http.request":
                        attrs = {item["key"]: item["value"] for item in span["attributes"]}
                        requests.append((attrs["http.request.method"]["stringValue"],
                                         int(attrs["http.response.status_code"]["intValue"])))
        self.assertIn(("GET", 200), requests)
        return [code for method, code in requests if method == "POST"]


class ImportTests(ImportBoardCase):
    def test_board_install_and_replay(self):
        self.start_backend()
        before = self.board("not_run", "on_hold", 0)
        self.assertEqual(before["reason"], "missing_event")
        first = self.invoke()
        self.assertEqual((first["source"], first["publication"]), ("installed", "accepted"))
        after = self.board("passed", "reviewable", 1)
        self.assertEqual(after["evidenceId"], first["evidenceId"])
        original = self.get(after["sourceUrl"])
        self.assertEqual(original["prNumber"], 44)
        name = after["evidenceId"] + ".json"
        self.assertEqual(original, read(BEFORE / "evidence" / name))
        self.assertEqual((self.sources / name).read_bytes(), (BEFORE / "evidence" / name).read_bytes())
        second = self.invoke()
        self.assertEqual((second["source"], second["publication"]), ("reused", "duplicate"))
        self.assertEqual(self.board("passed", "reviewable", 1), after)
        self.assertEqual(list(self.sources.iterdir()), [self.sources / name])
        self.observations.update(initial=before, first=first, board=after, replay=second, sourceResponse=original,
                                 installedSha256=sha256((self.sources / name).read_bytes()).hexdigest())

    def test_resume_same_command_after_http_failure(self):
        self.start_backend()
        self.board("not_run", "on_hold", 0)
        self.stop_backend()
        stopped = self.invoke(code=4)
        self.assertEqual((stopped["publication"], stopped["source"]), ("unconfirmed", "installed"))
        original = self.sources / (stopped["evidenceId"] + ".json")
        contents = original.read_bytes()
        self.start_backend()
        before = self.board("not_run", "on_hold", 0)
        retried = self.invoke()
        self.assertEqual((retried["publication"], retried["source"]), ("accepted", "reused"))
        self.assertEqual(contents, original.read_bytes())
        self.observations.update(stopped=stopped, beforeRetry=before, retried=retried,
                                 after=self.board("passed", "reviewable", 1))

    def test_lost_receipt_resumes_as_duplicate(self):
        self.start_backend()
        backend_port = self.port
        post_statuses = []

        class DropFirstReceipt(BaseHTTPRequestHandler):
            def forward(self):
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                backend = HTTPConnection("127.0.0.1", backend_port, timeout=3)
                try:
                    backend.request(self.command, self.path, body=body)
                    response = backend.getresponse()
                    data = response.read()
                finally:
                    backend.close()
                if self.command == "POST":
                    post_statuses.append(response.status)
                    if len(post_statuses) == 1:
                        return
                self.send_response(response.status)
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = forward

            def log_message(self, *args):
                pass

        with local_http(DropFirstReceipt) as port:
            stopped = self.invoke(port=port, code=4)
            self.assertEqual((stopped["source"], stopped["publication"]), ("installed", "unconfirmed"))
            after_submit = self.board("passed", "reviewable", 1)
            retried = self.invoke(port=port)
        self.assertEqual((retried["source"], retried["publication"]), ("reused", "duplicate"))
        self.assertEqual(post_statuses, [201, 200])
        self.assertEqual(self.board("passed", "reviewable", 1), after_submit)
        self.observations.update(stopped=stopped, beforeRetry=after_submit, retried=retried,
                                 backendPostStatuses=post_statuses)

    def test_concurrent_imports_share_one_original_and_event(self):
        self.start_backend()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.invoke(), range(2)))
        self.assertCountEqual([r["source"] for r in results], ["installed", "reused"])
        self.assertCountEqual([r["publication"] for r in results], ["accepted", "duplicate"])
        self.assertEqual(len(list(self.sources.iterdir())), 1)
        self.observations.update(receipts=results, board=self.board("passed", "reviewable", 1))

    def test_conflicting_original_is_preserved(self):
        self.start_backend()
        source = next((BEFORE / "evidence").glob("*.json"))
        target = self.sources / source.name
        write(target, dict(read(source), message="먼저 저장된 다른 원본"))
        original = target.read_bytes()
        result = self.invoke(code=3)
        self.assertEqual(target.read_bytes(), original)
        self.assertEqual(list(self.sources.iterdir()), [target])
        self.observations.update(result=result, originalUnchanged=True, board=self.board("not_run", "on_hold", 0))

    def test_collector_only_attributes_contracts(self):
        self.start_backend()
        bundle = self.copy_bundle("wrong-check")
        event = bundle / "event.json"
        source = bundle / "evidence" / (read(event)["evidenceId"] + ".json")
        for file in (event, source):
            write(file, dict(read(file), checkId="unit-tests"))
        rejected = self.invoke(bundle, code=2)
        self.assertEqual(rejected["publication"], "unconfirmed")
        self.assertEqual(list(self.sources.iterdir()), [])
        before = self.board("not_run", "on_hold", 0)
        original = self.invoke()
        self.assertEqual((original["source"], original["publication"]), ("installed", "accepted"))
        self.observations.update(rejectedCheckId="unit-tests", rejected=rejected, installedAfterRejection=0,
                                 before=before, original=original, after=self.board("passed", "reviewable", 1))

    def test_misconfigured_source_directory_does_not_submit_event(self):
        self.start_backend()
        service_sources = self.sources
        self.sources = self.folder / "other-local-directory"
        self.sources.mkdir()
        rejected = self.invoke(code=4)
        self.assertEqual(rejected["publication"], "unconfirmed")
        self.assertEqual(list(service_sources.iterdir()), [])
        self.assertEqual(len(list(self.sources.iterdir())), 1)
        self.observations.update(result=rejected, board=self.board("not_run", "on_hold", 0))

    def test_mismatched_documents_have_no_side_effect(self):
        self.start_backend()
        bundle = self.copy_bundle("mismatched")
        source = next((bundle / "evidence").glob("*.json"))
        cases = [(source, key, value) for key, value in {
            "id": "ev-other", "prNumber": 45, "headSha": LATER_SHA, "checkId": "unit-tests", "attempt": 2,
            "sequence": 2, "status": "failed", "observedAt": "2026-01-01T00:00:00Z", "executed": False,
            "kind": "workflow_result", "message": 17}.items()]
        cases.extend((bundle / "run.json", key, value) for key, value in {
            "runId": "0" * 32, "headSha": LATER_SHA, "eventId": "event-other", "evidenceId": "ev-other",
            "status": "skipped", "durationMs": -1, "counts": {"passed": 0, "failed": 0, "skipped": 0}}.items())
        for file, key, value in cases:
            with self.subTest(file=file.name, key=key):
                saved = file.read_bytes()
                write(file, dict(read(file), **{key: value}))
                try:
                    self.assertEqual(self.invoke(bundle, code=2)["publication"], "unconfirmed")
                finally:
                    file.write_bytes(saved)
                self.assertEqual(list(self.sources.iterdir()), [])
        event = bundle / "event.json"
        matched = [
            ((event, source), '"contracts"', '"contracts\\n"'),
            ((event, source, bundle / "run.json"), json.dumps(PR_SHA), json.dumps(PR_SHA + "\n")),
            ((event, source), '"attempt": 1,', '"attempt": 1.00000000000000000000000000001,'),
            ((event, source), '"schemaVersion": 1,', '"schemaVersion": 1.00000000000000000000000000001,'),
        ]
        for documents, valid, invalid in matched:
            with self.subTest(value=invalid):
                originals = {file: file.read_bytes() for file in documents}
                try:
                    for file, original in originals.items():
                        self.assertIn(valid.encode(), original)
                        file.write_bytes(original.replace(valid.encode(), invalid.encode()))
                    self.assertEqual(self.invoke(bundle, code=2)["publication"], "unconfirmed")
                    self.assertEqual(list(self.sources.iterdir()), [])
                finally:
                    for file, original in originals.items():
                        file.write_bytes(original)
        self.observations.update(invalidInputs=len(cases) + len(matched), installed=0,
                                 board=self.board("not_run", "on_hold", 0))

    def test_previous_commit_stays_in_history(self):
        subprocess.run(["git", "merge-base", "--is-ancestor", PR_SHA, LATER_SHA], cwd=ROOT, check=True, timeout=5)
        self.start_backend(LATER_SHA)
        result = self.invoke()
        row = self.board("not_run", "on_hold", 1)
        history = self.get("/api/prs/44")["history"]
        self.assertEqual(history, [read(BEFORE / "event.json")])
        self.assertIsNone(row["evidenceId"])
        self.observations.update(receipt=result, board=row, historicalSha=history[0]["headSha"])

    def test_nonpassing_observations_remain_distinct(self):
        self.start_backend()
        cases = [("failed", True), ("skipped", False), ("not_run", False), ("environment_blocked", False),
                 ("pending", None), ("unknown", None)]
        for attempt, (status, executed) in enumerate(cases, 1):
            bundle = self.copy_bundle("observation-" + status)
            run_id = uuid.uuid4().hex
            ids = dict(eventId="event-" + run_id, evidenceId="ev-" + run_id)
            run = read(bundle / "run.json")
            counts = {"passed": 0, "failed": int(status == "failed"), "skipped": int(status == "skipped")}
            write(bundle / "run.json", dict(run, **ids, runId=run_id, status=status, counts=counts))
            write(bundle / "event.json", dict(read(bundle / "event.json"), **ids, attempt=attempt, status=status))
            source = read(bundle / "evidence" / (run["evidenceId"] + ".json"))
            write(bundle / "evidence" / (ids["evidenceId"] + ".json"), dict(source, id=ids["evidenceId"],
                  attempt=attempt, executed=executed, status=status, message="합성 비통과 관찰"))
            self.assertEqual(self.invoke(bundle)["publication"], "accepted")
            self.observations[status] = self.board(status, "on_hold", attempt)

    def test_http_status_result_and_id_must_match(self):
        event_id = read(BEFORE / "event.json")["eventId"]
        replies = iter([(201, "accepted", "event-other"), (201, "duplicate", event_id), (200, "accepted", event_id)])

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(next((BEFORE / "evidence").glob("*.json")).read_bytes())

            def do_POST(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                code, result, receipt_id = next(replies)
                self.send_response(code)
                self.end_headers()
                self.wfile.write(json.dumps(dict(schemaVersion=1, eventId=receipt_id, result=result)).encode())

            def log_message(self, *args):
                pass

        with local_http(Handler) as port:
            rejected = [self.invoke(code=4, port=port) for _ in range(3)]
        self.assertEqual([r["publication"] for r in rejected], ["unconfirmed"] * 3)
        self.assertEqual(len(list(self.sources.iterdir())), 1)
        self.observations.update(rejected=rejected)


class Measurements(unittest.TextTestResult):
    def startTest(self, test):
        self.start_time = time.perf_counter()
        super().startTest(test)

    def stopTest(self, test):
        failed = {getattr(case, "test_case", case).id() for case, _ in [*self.errors, *self.failures]}
        skipped = {getattr(case, "test_case", case).id() for case, _ in self.skipped}
        status = "failed" if test.id() in failed else "skipped" if test.id() in skipped else "passed"
        self.records.append({"test": test.id().split(".")[-1],
                             "status": status,
                             "elapsedMs": round((time.perf_counter() - self.start_time) * 1000, 1),
                             "observed": getattr(test, "observations", {})})
        super().stopTest(test)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.records = []


def run_import_tests(test_case):
    parser = argparse.ArgumentParser(description=test_case.__doc__ or __doc__)
    parser.add_argument("--record", type=Path, help="새 결과 폴더. 기존 기록은 보존한다.")
    args = parser.parse_args()
    if args.record:
        args.record.mkdir(parents=True, exist_ok=False)
    started = now()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(test_case)
    planned = suite.countTestCases()
    result = unittest.TextTestRunner(verbosity=2, resultclass=Measurements).run(suite)
    if args.record:
        write(args.record / "result.json", {
            "productCommit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
            "trustedPr": {"number": 44, "headSha": PR_SHA, "requiredChecks": ["contracts"]},
            "bundle": "ops/evidence/ci-to-board/before", "collectorRun": read(BEFORE / "run.json"),
            "startedAt": started, "finishedAt": now(), "windows": platform.version(), "platform": platform.system(),
            "python": platform.python_version(), "powershell": subprocess.check_output(
                ["pwsh", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], text=True).strip(),
            "counts": {**{status: sum(case["status"] == status for case in result.records)
                          for status in ("passed", "failed", "skipped")}, "notRun": planned - result.testsRun},
            "cases": result.records,
            "failures": [name.id() for name, _ in [*result.failures, *result.errors]],
        })
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(run_import_tests(ImportTests))
