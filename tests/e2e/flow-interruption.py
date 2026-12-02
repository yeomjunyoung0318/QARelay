"""프론트가 HTTP 응답을 몇 건 반환한 뒤 멈췄는지와 운영 측정기의 단계별 지연을 대조한다."""

import argparse
from datetime import UTC, datetime
import json
from pathlib import Path
import platform
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError

from ci_fixture import frozen_tree


PATHS = ("/api/events", "/api/prs/42", "/api/prs/42/handoff")
FIELDS = ("ackMs", "boardMs", "reportMs")
STAGES = ("ack", "board", "report")


def observe_sample(flow, demo, root, pr, originals, index, fail_at):
    ports = flow.available_ports()
    calls = []
    options = {"QA_EVIDENCE_DIR": str(originals), "QA_ADDITIONAL_DEMOS_DIR": "", "QA_OTLP_DIR": ""}
    recorded_open = flow.LOCAL_HTTP.open
    with demo.running_demo(*ports, root / "attempts.sqlite3", without_ai=True, extra_env=options) as (children, _):
        def open_with_interruption(request, **kwargs):
            if len(calls) == fail_at:
                # 이미 읽은 이전 응답을 보존한 상태에서 다음 요청 직전에 이 실행의 백엔드만 멈춘다.
                demo.stop_child(children["backend"])
            call = {"method": request.get_method(), "path": request.selector}
            calls.append(call)
            try:
                response = recorded_open(request, **kwargs)
            except HTTPError as error:
                call["status"] = error.code
                error.close()
                raise
            call["status"] = response.status
            return response

        with patch.object(flow.LOCAL_HTTP, "open", open_with_interruption):
            row = flow.measure_attempt(ports[0], originals, pr, index, without_ai=True)
        assert [c["path"] for c in calls] == list(PATHS[:len(calls)])
        statuses = [201, 200, 200]
        if fail_at is not None:
            statuses = statuses[:fail_at] + [502]
        assert [c["status"] for c in calls] == statuses, calls
        assert row["passed"] == (fail_at is None), row
        history = None
        if fail_at is None:
            board = demo.read_json(ports[0], PATHS[1])
            seen = [event for event in board["history"] if event["eventId"].startswith("measure-")]
            assert [event["eventId"] for event in seen] == ["measure-2", "measure-3", "measure-4"]
            assert board["reviewState"] == "on_hold" and len(board["history"]) == 11
            source_ids = []
            for event in seen:
                source = demo.read_json(ports[0], "/api/evidence/" + event["evidenceId"])
                assert (source["prNumber"], source["headSha"], source["attempt"], source["status"]) == (
                    pr["number"], pr["headSha"], event["attempt"], event["status"])
                source_ids.append(source["id"])
            assert source_ids == [event["evidenceId"] for event in seen]
            history = {"count": len(board["history"]), "reviewState": board["reviewState"], "sources": source_ids}
    return {"interruptedBefore": STAGES[fail_at] if fail_at is not None else None,
            "calls": calls, "measurement": row}, history


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--phase", required=True, choices=("before", "after"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    assert platform.system() == "Windows" and not args.output.exists()
    started = datetime.now(UTC).isoformat()
    samples = []
    with TemporaryDirectory(prefix="qa-relay-interrupted-flow-") as folder:
        root = Path(folder)
        sha = frozen_tree(root, args.target, "backend", "frontend", "contracts", "ops/run_demo.py", "ops/observability")
        sys.path.insert(0, str(root))
        from ops import run_demo
        from ops.observability import measure_flow

        fixtures = root / "contracts/examples"
        pr = json.loads((fixtures / "demo.json").read_bytes())["pr"]
        for index, fail_at in enumerate((0, 1, 2, None)):
            sample, history = observe_sample(measure_flow, run_demo, root, pr, fixtures / "evidence", index, fail_at)
            samples.append(sample)
            row = sample["measurement"]
            received = len(FIELDS) if fail_at is None else fail_at
            expected = received if args.phase == "after" or fail_at is None else 0
            times = [row[key] for key in FIELDS if key in row]
            assert [key for key in FIELDS if key in row] == list(FIELDS[:expected]), row
            assert all(t >= 0 for t in times) and times == sorted(times), row
            if args.phase == "after" and fail_at is not None:
                assert (row["failedStage"], row["httpStatus"]) == (STAGES[fail_at], 502), row
        rows = [sample["measurement"] for sample in samples]
        latency = measure_flow.percentiles(rows)
        assert [latency[field]["n"] for field in FIELDS] == ([3, 2, 1] if args.phase == "after" else [1, 1, 1])
    result = {"productSha": sha, "phase": args.phase, "windows": platform.version(), "python": platform.python_version(),
              "startedAt": started, "finishedAt": datetime.now(UTC).isoformat(), "aiEnabled": False,
              "samples": samples, "latencyMs": latency, "afterRestart": history,
              "measurement": {"passed": sum(row["passed"] for row in rows),
                              "failed": sum(not row["passed"] for row in rows),
                              "skipped": 0, "unmeasuredLatencies": sum("reportMs" not in row for row in rows)},
              "verification": {"passed": len(samples), "failed": 0, "skipped": 0, "notRun": 0}}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as handle:
        handle.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(args.output, {name: info["n"] for name, info in latency.items()})


if __name__ == "__main__":
    main()
