"""같은 HTTP 404가 난 PR 조회와 원본 조회를 Windows 프론트 경유 추적에서 대조한다."""

import argparse
from datetime import UTC, datetime
from hashlib import sha256
import json
from pathlib import Path
import platform
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.error import HTTPError
from urllib.request import Request
from uuid import uuid4

from ci_fixture import frozen_tree


def exercise(frontend, opener, originals):
    calls = []

    def get(path, status, template):
        trace = uuid4().hex
        request = Request(frontend + path, headers={"traceparent": f"00-{trace}-f101aa5b7e3d20c1-01"})
        try:
            response = opener.open(request, timeout=5)
        except HTTPError as error:
            response = error
        with response:
            assert response.status == status, (path, response.status)
            value = json.load(response)
        calls.append((path, status, trace, template))
        return value

    board_path = "/api/prs/42?include=checks"
    board_route = "/api/prs/{number}"
    source_route = "/api/evidence/{id}"
    board = get(board_path, 200, board_route)
    row = next(check for check in board["checks"] if check["checkId"] == "unit-tests")
    assert row["status"] == "passed" and row["evidenceId"] == "ev-unit"
    original = originals / "ev-unit.json"
    raw = original.read_bytes()
    assert get(row["sourceUrl"], 200, source_route) == json.loads(raw)
    get("/api/prs/59?include=checks", 404, board_route)
    temporary = original.with_suffix(".held")
    original.rename(temporary)
    try:
        get(row["sourceUrl"], 404, source_route)
    finally:
        temporary.rename(original)
    assert get(row["sourceUrl"], 200, source_route) == json.loads(raw)
    get("/api/unregistered-fixture-route", 404, None)
    assert get(board_path, 200, board_route) == board
    assert original.read_bytes() == raw
    return calls, {"pr": board["pr"], "reviewState": board["reviewState"], "reviewedAt": board["reviewedAt"],
                   "events": len(board["historyEventIds"]), "source": row["evidenceId"], "sha256": sha256(raw).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--phase", choices=("before", "after"), required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    assert platform.system() == "Windows" and not args.output.exists()
    started = datetime.now(UTC).isoformat()
    observations = []
    with TemporaryDirectory(prefix="qa-relay-http-routes-") as temp:
        root = Path(temp)
        target = frozen_tree(root, args.target, "backend", "frontend", "contracts", "ops/run_demo.py",
                             "ops/observability/measure_flow.py", "ops/observability/trace_report.py")
        sys.path.insert(0, str(root))
        from ops.observability.measure_flow import available_ports
        from ops.observability.trace_report import read_spans
        from ops.run_demo import LOCAL_HTTP, running_demo

        traces = root / "traces"
        originals = root / "contracts/examples/evidence"
        ports = available_ports()
        options = {"QA_EVIDENCE_DIR": str(originals), "QA_OTLP_DIR": str(traces), "QA_ADDITIONAL_DEMOS_DIR": ""}
        with running_demo(*ports, root / "events.sqlite3", without_ai=True, extra_env=options):
            calls, board = exercise(f"http://127.0.0.1:{ports[0]}", LOCAL_HTTP, originals)
            # 응답을 먼저 받은 마지막 요청도 내보낸 뒤에만 서버를 닫는다.
            last_trace = calls[-1][2].encode("ascii")
            deadline = time.monotonic() + 3
            while not any(last_trace in line for file in traces.glob("*.jsonl")
                          for line in file.read_bytes().split(b"\n")[:-1]):
                if time.monotonic() >= deadline:
                    raise TimeoutError("마지막 서버 요청의 추적 기록을 찾을 수 없습니다.")
                time.sleep(0.02)
        spans, duplicates = read_spans(traces)
        assert duplicates == 0
        for path, status, trace, template in calls:
            batch = [span for (tid, _), (_, span) in spans.items() if tid == trace]
            server, = [span for span in batch if span["kind"] == 2]
            assert server["name"] == "qa.http.request" and server["parentSpanId"] == "f101aa5b7e3d20c1"
            route = template if args.phase == "after" else None
            attrs = {a["key"]: a["value"] for a in server["attributes"]}
            assert attrs.get("http.route") == ({"stringValue": route} if route else None)
            assert attrs["http.request.method"] == {"stringValue": "GET"}
            assert int(attrs["http.response.status_code"]["intValue"]) == status
            command = [sys.executable, "ops/observability/trace_report.py", str(traces), "--trace-id", trace]
            timeline = json.loads(subprocess.check_output(command, cwd=root, timeout=10))["timeline"]
            server_row, = [item for item in timeline if item["spanId"] == server["spanId"]]
            assert (server_row.get("httpRoute"), server_row["httpStatus"], server_row["error"]) == (route, status, status >= 400)
            assert all("httpRoute" not in item for item in timeline if item is not server_row)
            for marker in ("ev-unit", "/prs/42", "/prs/59", "include=checks", "unregistered-fixture-route"):
                assert marker not in json.dumps([batch, timeline])
            observations.append({"path": path, "status": status, "traceId": trace, "attributes": attrs,
                                 "timeline": timeline})
    result = {"startedAt": started, "finishedAt": datetime.now(UTC).isoformat(), "productSha": target,
              "windows": platform.platform(), "python": platform.python_version(), "phase": args.phase,
              "restoredBoard": board, "observations": observations, "passed": 1, "failed": 0, "skipped": 0, "notRun": 0}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(result, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(json.dumps({"output": str(args.output), "observations": len(observations), "sampleRuns": 1}))


if __name__ == "__main__":
    main()
