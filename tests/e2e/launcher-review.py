"""Windows 데모 실행기의 PR 42 기동 안내와 실제 보고서 응답을 대조한다."""

import argparse
from contextlib import closing, redirect_stdout
from datetime import UTC, datetime
from http.client import HTTPConnection, HTTPResponse
import json
import os
from pathlib import Path
import platform
import re
import runpy
import sqlite3
import subprocess
import sys
import tempfile
from unittest.mock import patch
from urllib.parse import urlsplit
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from ops.observability.measure_flow import available_ports


def older_events():
    for commit in range(1, 129):
        for check in range(8):
            for attempt in (1, 2):
                yield dict(schemaVersion=1, eventId=f"event-startup-{commit}-{check}-{attempt}", prNumber=42,
                           headSha=f"{commit:040x}", checkId=f"suite-{check}", attempt=attempt, sequence=1,
                           status="pending", observedAt="2025-12-01T08:00:00Z", evidenceId=None)


def collect_checkout(backend_port, event):
    with closing(HTTPConnection("127.0.0.1", backend_port, timeout=5)) as other:
        other.request("POST", "/api/events", json.dumps(event), {"Content-Type": "application/json"})
        with other.getresponse() as response:
            receipt = json.load(response)
            assert response.status == 201 and receipt["eventId"] == event["eventId"] and receipt["result"] == "accepted"
            return dict(httpStatus=response.status, receipt=receipt)


def scenario(source, case, *, returning=False, collect=False):
    db = source / (case + ".sqlite3")
    config = json.loads((source / "contracts/examples/demo.json").read_bytes())
    if returning:
        store = runpy.run_path(str(source / "backend/src/ingest/event_store.py"))["EventStore"](db)
        store.seed(older_events())
    frontend, backend, ai = available_ports()
    entry = source / "ops/run_demo.py"
    args = [str(entry), "--smoke", "--frontend-port", str(frontend), "--backend-port", str(backend),
            "--ai-port", str(ai), "--db-path", str(db)]
    if collect:
        args.append("--without-ai")
    requests = []
    receipts = []
    read = HTTPResponse.read

    def observe(response, *args, **kwargs):
        raw = read(response, *args, **kwargs)
        url = urlsplit(getattr(response, "url", None) or "")
        if url.port != frontend or not url.path.startswith("/api/"):
            return raw
        path = url.path + ("?" + url.query if url.query else "")
        body = json.loads(raw)
        requests.append(dict(method=response._method, path=path, httpStatus=response.status, bytes=len(raw),
                             historyRows=len(body.get("history", [])), historyIds=len(body.get("historyEventIds", [])),
                             reviewState=body.get("reviewState"), headSha=body.get("headSha", body.get("pr", {}).get("headSha"))))
        if collect and len(requests) == 1:
            receipts.append(collect_checkout(backend, config["rerunEvents"][0]))
        return raw

    # 실제 실행기의 GET 응답을 다 읽은 시점에 독립 수집기가 다음 관찰을 한 번 제출한다.
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("QA_")}
    with (source / (case + ".log")).open("w+", encoding="utf-8") as console:
        with redirect_stdout(console), patch.dict(os.environ, env, clear=True), patch.object(sys, "argv", args), \
                patch.object(HTTPResponse, "read", observe):
            runpy.run_path(str(entry), run_name="__main__")
        console.seek(0)
        line, = [text for text in console.read().splitlines() if "PR 42 ·" in text]
    with closing(sqlite3.connect(db)) as connection:
        rows, = connection.execute("SELECT count(*) FROM check_events WHERE prNumber = '42'").fetchone()
    assert len(receipts) == int(collect) and rows == 8 + 2048 * int(returning) + int(collect)
    assert len(requests) == 2 and all(r["method"] == "GET" and r["httpStatus"] == 200 for r in requests)
    report = requests[-1]
    assert report["path"] == "/api/prs/42/handoff" and report["headSha"] == config["pr"]["headSha"]
    assert report["reviewState"] == ("reviewable" if collect else "on_hold")
    assert line.endswith("요약 미제공" if collect else "데모 요약")
    return dict(case=case, persistedOlderEvents=2048 if returning else 0, finalHistory=rows,
                launcherLine=line, matchesReport=f" · {report['reviewState']} · " in line,
                launcherRequests=requests, collectorReceipts=receipts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--phase", choices=["before", "after"], required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    assert platform.system() == "Windows" and re.fullmatch("[a-f0-9]{7,40}", args.target)
    if args.output.exists():
        parser.error("결과를 저장할 새 파일 경로를 지정하세요.")
    sha = subprocess.check_output(["git", "rev-parse", "--verify", args.target + "^{commit}"], cwd=ROOT, text=True).strip()
    result = dict(product=sha, phase=args.phase, windows=platform.version(), python=platform.python_version(),
                  startedAt=datetime.now(UTC).isoformat(), samplesPerCase=1, cases=[])
    with tempfile.TemporaryDirectory(prefix="qa-relay-launch-review-") as name:
        source = Path(name)
        archive = source / "product.zip"
        subprocess.run(["git", "archive", "--format=zip", "-o", str(archive), sha,
                        "frontend", "backend", "ai-server", "contracts", "ops/run_demo.py"], cwd=ROOT, check=True)
        with ZipFile(archive) as snapshot:
            snapshot.extractall(source)
        for name, options in (("fresh", {}), ("returning", {"returning": True}), ("collect", {"collect": True})):
            result["cases"].append(scenario(source, name, **options))
    fresh, returning, collect = result["cases"]
    before = args.phase == "before"
    assert fresh["matchesReport"] and returning["matchesReport"] and collect["matchesReport"] == (not before)
    for case in result["cases"]:
        first = case["launcherRequests"][0]
        assert first["path"] == ("/api/prs/42" if before else "/api/prs")
        assert first["historyRows"] == (8 + case["persistedOlderEvents"] if before else 0) and first["historyIds"] == 0
    if not before:
        assert fresh["launcherRequests"][0]["bytes"] == returning["launcherRequests"][0]["bytes"]
    result.update(passed=3, failed=0, skipped=0, notRun=0, finishedAt=datetime.now(UTC).isoformat())
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(result, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(f"{args.phase} 3/3 · {args.output}")


if __name__ == "__main__":
    main()
