"""Windows에서 두 보고서 형태의 SQLite 행 수와 상세 보고서의 지연을 측정한다."""

import argparse
from contextlib import closing
from datetime import UTC, datetime
from http.client import HTTPConnection
import importlib
import json
import math
from pathlib import Path
import platform
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
from threading import Thread
from time import perf_counter
from unittest.mock import patch
from zipfile import ZipFile

from report_attempt_memory import EARLIER_ATTEMPTS, measure_current_attempts, prepare_current_attempts
from report_history_fixture import HEAD, OLD_CHECKS, OLD_COMMITS, prepare_reports, save
from report_query_order import measure_report_query_order

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = 7


def get(port, path):
    started = perf_counter()
    with closing(HTTPConnection("127.0.0.1", port, timeout=10)) as connection:
        connection.request("GET", path)
        with connection.getresponse() as response:
            assert response.status == 200, (path, response.status)
            content = bytearray()
            size = int(response.getheader("Content-Length"))
            try:
                while len(content) < size:
                    chunk = response.read1(min(65536, size - len(content)))
                    if not chunk:
                        break
                    content.extend(chunk)
            except TimeoutError as error:
                raise TimeoutError(f"{path}: received {len(content)}/{size} bytes") from error
            assert len(content) == size, (path, len(content), size)
            value = json.loads(content)
            return value, round((perf_counter() - started) * 1000, 3), response.getheader("QA-Reviewed-At")


def counted_report(port, store, path):
    original = store.event_from_row
    observed = []

    def count_event(row):
        event = original(row)
        observed.append(event["headSha"])
        return event

    # 행 계측과 지연 표본을 분리해 래퍼의 비용을 지연에 포함하지 않는다.
    with patch.object(store, "event_from_row", count_event):
        body, _, reviewed_at = get(port, path)
    current = observed.count(HEAD)
    return body, reviewed_at, {"currentRowsRead": current, "oldRowsRead": len(observed) - current}


def measure(port, store, baseline):
    route = lambda n: f"/api/prs/{n}/handoff?include=checks"
    numbers = (48, 49)
    result = {}
    for number in numbers:
        board, _, _ = get(port, f"/api/prs/{number}")
        expected = OLD_COMMITS * OLD_CHECKS * 2 if number == 48 else 0
        assert len(board["history"]) == expected + 4
        detail, detail_at, detail_rows = counted_report(port, store, route(number))
        plain, plain_at, plain_rows = counted_report(port, store, f"/api/prs/{number}/handoff")
        assert detail_at == plain_at == board["reviewedAt"]
        assert set(plain) == set(detail["report"])
        assert all(plain[key] == detail["report"][key] for key in plain if key != "generatedAt")
        assert detail["checks"] == board["checks"]
        assert [row["status"] for row in detail["checks"]] == ["passed", "passed", "failed", "skipped"]
        assert detail["report"]["summaryMode"] == "unavailable" and detail["report"]["reviewState"] == "reviewable"
        assert set(detail["report"]["scope"]) == {r["checkId"] for r in detail["checks"]}
        assert [e["id"] for e in detail["report"]["evidence"]] == [row["evidenceId"] for row in board["checks"]]
        assert detail_rows == plain_rows == {"currentRowsRead": 4, "oldRowsRead": expected if baseline else 0}, (
            number, detail_rows, plain_rows)
        result[str(number)] = dict(boardHistory=len(board["history"]), **detail_rows, plainReport=plain_rows,
                                   reviewedAt=detail_at, samplesMs=[])
    old_source, _, _ = get(port, "/api/evidence/ev-48-1-0-2")
    assert old_source["headSha"] == f"{1:040x}" and old_source["status"] == "passed"
    for index in range(SAMPLES):
        for number in numbers if index % 2 == 0 else reversed(numbers):
            _, elapsed, _ = get(port, route(number))
            result[str(number)]["samplesMs"].append(elapsed)
    for stats in result.values():
        samples = sorted(stats["samplesMs"])
        stats.update(p50Ms=statistics.median(samples), p95Ms=samples[math.ceil(len(samples) * .95) - 1])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--baseline", action="store_true")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--current-attempts", action="store_true", help="PR 54·55의 같은 SHA 관찰과 보고서 최대 할당을 비교한다.")
    mode.add_argument("--sqlite-order", action="store_true", help="PR 54·55의 보고서 조회 순서와 SQLite 진행 콜백 수를 측정한다.")
    args = parser.parse_args()
    assert platform.system() == "Windows" and re.fullmatch("[a-f0-9]{7,40}", args.target)
    sha = subprocess.check_output(["git", "rev-parse", "--verify", args.target + "^{commit}"], cwd=ROOT, text=True).strip()
    output = ROOT / ".qa-relay" / "measurements"
    output.mkdir(parents=True, exist_ok=True)
    started_at = datetime.now(UTC).isoformat()
    with tempfile.TemporaryDirectory(prefix="qa-relay-report-history-") as name:
        work = Path(name)
        archive = work / "snapshot.zip"
        subprocess.run(["git", "archive", "--format=zip", "--output=" + str(archive), sha, "backend", "contracts"], cwd=ROOT, check=True)
        with ZipFile(archive) as product:
            product.extractall(work)
        sys.path.insert(0, str(work))
        settings = importlib.import_module("backend.src.settings").Settings
        relay = importlib.import_module("backend.src.relay").Relay
        server = importlib.import_module("backend.src.http_api").RelayHTTPServer
        store = importlib.import_module("backend.src.ingest.event_store")
        originals, configs = work / "originals", work / "prs"
        shutil.copytree(work / "contracts/examples/evidence", originals)
        if args.current_attempts or args.sqlite_order:
            prepare_current_attempts(originals, configs)
        else:
            prepare_reports(originals, configs)
        config = settings(port=0, db_path=work / "history.sqlite3", evidence_dir=originals, ai_host="127.0.0.1",
                          ai_port=4311, ai_timeout=1, ai_enabled=False, additional_demos_dir=configs)
        service = relay(config)
        with server(service) as http:
            thread = Thread(target=http.serve_forever, daemon=True)
            thread.start()
            try:
                if args.sqlite_order:
                    baseline_path = ROOT / "ops/evidence/observability/report-query-order-before.json"
                    before = None if args.baseline else json.loads(baseline_path.read_bytes())
                    stats, storage = measure_report_query_order(http.server_port, service, get, SAMPLES, before)
                elif args.current_attempts:
                    baseline_path = ROOT / "ops/evidence/observability/report-current-attempts-before.json"
                    baseline_peak = json.loads(baseline_path.read_bytes())["prs"]["54"]["reportPythonPeakBytes"]
                    limit = None if args.baseline else baseline_peak // 4
                    stats = measure_current_attempts(http, service, store, get, SAMPLES, limit)
                else:
                    stats = measure(http.server_port, store, args.baseline)
            finally:
                http.shutdown()
                thread.join()
    result = dict(productSha=sha, platform=platform.platform(), python=platform.python_version(), aiEnabled=False,
                  startedAt=started_at, finishedAt=datetime.now(UTC).isoformat(), samplesPerPr=SAMPLES, prs=stats)
    if args.sqlite_order:
        result.update(storage=storage, olderAttemptsPerCheck=EARLIER_ATTEMPTS,
                      verification=dict(passed=1, failed=0, skipped=0, notRun=0))
    elif args.current_attempts:
        result.update(olderAttemptsPerCheck=EARLIER_ATTEMPTS, baselinePeakBytes=baseline_peak, maximumPeakBytes=limit)
    else:
        result.update(olderCommits=OLD_COMMITS, checksPerOlderCommit=OLD_CHECKS)
    destination = Path(tempfile.mkdtemp(prefix="report-history-", dir=output)) / "result.json"
    save(destination, result)
    print(json.dumps(dict(output=str(destination), prs=stats), ensure_ascii=True))


if __name__ == "__main__":
    main()
