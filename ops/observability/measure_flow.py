"""격리한 합성 PR에 서로 다른 검사 시도를 보내 프론트 경유 HTTP 지연을 측정한다."""

import argparse
from contextlib import ExitStack
from datetime import datetime, timezone
from http.client import HTTPException
import json
import math
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request
import uuid

from ops.run_demo import LOCAL_HTTP, ROOT, running_demo


STATES = ("passed", "failed", "skipped", "environment_blocked", "not_run", "pending", "unknown")


def available_ports():
    with ExitStack() as stack:
        sockets = [stack.enter_context(socket.socket()) for _ in range(3)]
        for sock in sockets:
            sock.bind(("127.0.0.1", 0))
        return [sock.getsockname()[1] for sock in sockets]


def request(port, path, parent, payload=None):
    headers = {"traceparent": parent}
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    call = Request(f"http://127.0.0.1:{port}{path}", headers=headers, data=data)
    with LOCAL_HTTP.open(call, timeout=8) as response:
        return json.load(response)


def measure_attempt(port, evidence_dir, pr, index, without_ai):
    trace_id = uuid.uuid4().hex
    parent = f"00-{trace_id}-{uuid.uuid4().hex[:16]}-01"
    state = STATES[index % len(STATES)]
    number = pr["number"]
    evidence_id = f"ev-measure-{index + 1}"
    event = {
        "schemaVersion": 1, "headSha": pr["headSha"], "prNumber": number,
        "checkId": "checkout-flow", "attempt": index + 2, "sequence": 1,
        "status": state, "observedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    executed = None if state in {"unknown", "pending"} else state in {"passed", "failed"}
    source = dict(event, id=evidence_id, kind="check_result", executed=executed, message="로컬 측정용 합성 원본")
    (evidence_dir / f"{evidence_id}.json").write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
    record = {"traceId": trace_id, "attempt": event["attempt"], "status": state}
    stages = (
        ("ack", "/api/events", dict(event, eventId=f"measure-{index + 1}", evidenceId=evidence_id)),
        ("board", f"/api/prs/{number}", None),
        ("report", f"/api/prs/{number}/handoff", None),
    )
    responses = {}
    start = time.perf_counter_ns()
    for stage, path, payload in stages:
        try:
            responses[stage] = request(port, path, parent, payload)
        except (OSError, HTTPException, ValueError) as error:
            record.update(passed=False, error=type(error).__name__, failedStage=stage)
            if isinstance(error, HTTPError):
                record["httpStatus"] = error.code
                error.close()
            return record
        record[f"{stage}Ms"] = round((time.perf_counter_ns() - start) / 1e6, 3)

    board = responses["board"]
    handoff = responses["report"]
    try:
        row = next(row for row in board["checks"] if row["checkId"] == event["checkId"])
        expected_review = "reviewable" if state == "passed" else "on_hold"
        expected_mode = "unavailable" if without_ai else "demo"
        checks = {
            "eventAccepted": responses["ack"]["result"] == "accepted",
            "latestVisible": row["status"] == state and row["attempt"] == event["attempt"] and row["evidenceId"] == evidence_id,
            "reviewCorrect": board["reviewState"] == handoff["reviewState"] == expected_review,
            "reportHasSource": any(item["id"] == evidence_id for item in handoff["evidence"]),
            "summaryModeCorrect": handoff["summaryMode"] == expected_mode,
        }
        record.update(checks=checks, passed=all(checks.values()))
    except (KeyError, StopIteration, TypeError) as error:
        record.update(passed=False, error=type(error).__name__)
    return record


def percentiles(rows):
    metrics = {}
    for field in ("ackMs", "boardMs", "reportMs"):
        values = sorted(row[field] for row in rows if field in row)
        if values:
            metrics[field] = {"n": len(values), "p50": values[math.ceil(len(values) * .5) - 1],
                              "p95": values[math.ceil(len(values) * .95) - 1]}
    return metrics


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", type=int, default=14)
    parser.add_argument("--without-ai", action="store_true")
    parser.add_argument("--traces", action="store_true", help="선택적 로컬 OTLP 파일 기록 요청")
    args = parser.parse_args()
    if not 1 <= args.samples <= 250:
        parser.error("샘플 수는 1~250이어야 한다.")
    folder = ROOT / ".qa-relay" / "measurements" / uuid.uuid4().hex
    evidence = folder / "originals"
    examples = ROOT / "contracts" / "examples"
    shutil.copytree(examples / "evidence", evidence)
    pr = json.loads((examples / "demo.json").read_text(encoding="utf-8"))["pr"]
    trace_dir = folder / "traces"
    if args.traces:
        trace_dir.mkdir()
    options = {
        "QA_EVIDENCE_DIR": str(evidence), "QA_OTLP_DIR": str(trace_dir) if args.traces else "",
        "QA_AI_ENABLED": "0" if args.without_ai else "1",
    }
    ports = available_ports()
    with running_demo(*ports, folder / "events.sqlite3", without_ai=args.without_ai, extra_env=options):
        rows = [measure_attempt(ports[0], evidence, pr, i, args.without_ai) for i in range(args.samples)]
    report = {
        "codeSha": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True, cwd=ROOT).strip(),
        "fixtureSha": pr["headSha"], "environment": f"{platform.system()} / Python {platform.python_version()}",
        "origin": "local-synthetic", "path": "HTTP event POST -> board GET -> handoff GET via frontend",
        "summaryMode": "unavailable" if args.without_ai else "demo", "traceRequested": args.traces,
        "samples": len(rows), "passed": sum(r["passed"] for r in rows), "failed": sum(not r["passed"] for r in rows),
        "skipped": 0, "unmeasuredLatencies": sum("reportMs" not in r for r in rows),
        "latencyMs": percentiles(rows), "results": rows,
    }
    (folder / "measurements.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "results"}))
    print(folder)
    return int(report["failed"] > 0)


if __name__ == "__main__":
    sys.exit(main())
