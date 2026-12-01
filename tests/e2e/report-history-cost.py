"""Windows에서 두 보고서 형태의 SQLite 행 수와 상세 보고서의 지연을 측정한다."""

import argparse
from contextlib import closing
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


ROOT = Path(__file__).resolve().parents[2]
HEAD = "7" * 40
OLD_COMMITS = 128
OLD_CHECKS = 8
SAMPLES = 7


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def setup_pr(number, previous_commits, originals, configs):
    checks = ["unit-tests", "checkout-flow", "report-format", "keyboard"]
    pr = dict(number=number, title="합성 보고서 이력 측정", headSha=HEAD, requiredChecks=checks[:2])
    observations = []

    def add(tag, sha, check, sequence, status, observed_at):
        evidence_id = None if status == "pending" else "ev-" + tag
        observation = dict(schemaVersion=1, prNumber=number, headSha=sha, checkId=check, attempt=1,
                           sequence=sequence, status=status, observedAt=observed_at)
        observations.append(dict(observation, eventId="event-" + tag, evidenceId=evidence_id))
        if evidence_id:
            save(originals / (evidence_id + ".json"), dict(observation, id=evidence_id, kind="check_result",
                 executed=status in ("passed", "failed"), message="로컬 합성 관찰"))

    for revision in range(1, previous_commits + 1):
        for check in range(OLD_CHECKS):
            for seq, state in enumerate(("pending", "passed"), 1):
                tag = f"{number}-{revision}-{check}-{seq}"
                add(tag, f"{revision:040x}", f"suite-{check}", seq, state, "2025-12-01T08:00:00Z")
    for index, (check, status) in enumerate(zip(checks, ("passed", "passed", "failed", "skipped"))):
        add(f"{number}-current-{index}", HEAD, check, 1, status, "2026-01-12T11:00:00Z")
    save(configs / f"pr-{number}.json", dict(schemaVersion=1, pr=pr, initialEvents=observations, rerunEvents=[]))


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
    args = parser.parse_args()
    assert platform.system() == "Windows" and re.fullmatch("[a-f0-9]{7,40}", args.target)
    sha = subprocess.check_output(["git", "rev-parse", "--verify", args.target + "^{commit}"], cwd=ROOT, text=True).strip()
    output = ROOT / ".qa-relay" / "measurements"
    output.mkdir(parents=True, exist_ok=True)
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
        configs.mkdir()
        setup_pr(48, OLD_COMMITS, originals, configs)
        setup_pr(49, 0, originals, configs)
        config = settings(port=0, db_path=work / "history.sqlite3", evidence_dir=originals, ai_host="127.0.0.1",
                          ai_port=4311, ai_timeout=1, ai_enabled=False, additional_demos_dir=configs)
        with server(relay(config)) as http:
            thread = Thread(target=http.serve_forever, daemon=True)
            thread.start()
            try:
                stats = measure(http.server_port, store, args.baseline)
            finally:
                http.shutdown()
                thread.join()
    result = dict(productSha=sha, platform=platform.platform(), python=platform.python_version(), aiEnabled=False,
                  olderCommits=OLD_COMMITS, checksPerOlderCommit=OLD_CHECKS, samplesPerPr=SAMPLES, prs=stats)
    destination = Path(tempfile.mkdtemp(prefix="report-history-", dir=output)) / "result.json"
    save(destination, result)
    print(json.dumps(dict(output=str(destination), prs=stats), ensure_ascii=True))


if __name__ == "__main__":
    main()
