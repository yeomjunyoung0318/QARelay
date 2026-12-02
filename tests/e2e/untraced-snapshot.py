"""추적 없이 얻은 Windows HTTP 측정 파일을 세 운영 CLI에서 다시 읽는다."""

import argparse
from datetime import UTC, datetime
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
from tempfile import TemporaryDirectory

from ci_fixture import ROOT, frozen_tree

sys.path.insert(0, str(ROOT))
from ops.observability.dashboard.test_render import TableRows


DEFAULT_INPUT = ROOT / "ops/evidence/observability/untraced-flow/input"


def run_cli(root, module, *arguments):
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    env["PYTHONIOENCODING"] = "utf-8"
    return subprocess.run([sys.executable, "-B", "-m", module, *map(str, arguments)],
                          cwd=root, env=env, encoding="utf-8", capture_output=True, timeout=30)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--phase", required=True, choices=("before", "after"))
    parser.add_argument("--folder", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    assert platform.system() == "Windows" and not args.output.exists()
    source = args.folder.resolve()
    assert not (source / "traces").exists() and not (source / "traces.jsonl").exists()
    path = source / "measurements.json"
    original = path.read_bytes()
    run = json.loads(original)
    assert run["traceRequested"] is False
    assert run["passed"] == run["samples"] > 0 and run["failed"] == run["skipped"] == 0
    started = datetime.now(UTC).isoformat()
    with TemporaryDirectory(prefix="qa-relay-untraced-") as temporary:
        root = Path(temporary)
        sha = frozen_tree(root, args.target, "ops/observability", "frontend/src/vendor/bootstrap-5.3.8.min.css",
                          "docs/frontend-evidence/bootstrap-LICENSE.txt")
        page = root / "comparison.html"
        commands = {
            "json": run_cli(root, "ops.observability.flow_snapshot", source),
            "prometheus": run_cli(root, "ops.observability.flow_snapshot", source, "--prometheus"),
            "html": run_cli(root, "ops.observability.dashboard.render", source, "--output", page),
        }
        codes = {name: command.returncode for name, command in commands.items()}
        expected = 1 if args.phase == "before" else 0
        for command in commands.values():
            assert command.returncode == expected, command.stderr
        result = {"productSha": sha, "measurementSha": run["codeSha"], "phase": args.phase,
                  "windows": platform.version(), "python": platform.python_version(), "startedAt": started,
                  "inputSha256": sha256(original).hexdigest(), "traceRequested": run["traceRequested"],
                  "samples": run["samples"], "latencyMs": run["latencyMs"], "commandExit": codes,
                  "dashboardCreated": page.is_file()}
        if args.phase == "before":
            assert not page.exists()
            for command in commands.values():
                assert "traces.jsonl" in command.stderr and not command.stdout.strip()
            result["error"] = commands["json"].stderr.strip().replace(str(source), "<측정 폴더>")
        else:
            snap = json.loads(commands["json"].stdout)
            for field in ("codeSha", "fixtureSha", "samples", "passed", "failed", "skipped", "latencyMs"):
                assert snap[field] == run[field]
            for field in ("samplesWithSpans", "spanCount", "connectedSamples"):
                assert snap[field] == 0
            for field in ("summaryCalls", "summaryErrors", "blockedSamples"):
                assert snap[field] is None
            gauges = commands["prometheus"].stdout.splitlines()
            assert f'qa_relay_snapshot_samples {run["samples"]}' in gauges
            assert not any("qa_relay_snapshot_summary_" in line or "qa_relay_snapshot_blocked_samples" in line for line in gauges)
            rows = TableRows(page.read_text(encoding="utf-8")).rows
            assert rows["표본 수"] == rows["통과"] == [str(run["samples"])]
            assert rows["요약 호출"] == rows["요약 오류"] == rows["환경 차단 표본"] == ["미측정"]
            for stage, label in (("ack", "수집 응답"), ("board", "보드 조회"), ("report", "보고서 조회")):
                for point in ("p50", "p95"):
                    milliseconds = run["latencyMs"][stage + "Ms"][point]
                    assert rows[f"{label} {point}"] == [str(milliseconds)]
                    assert f'qa_relay_snapshot_http_seconds{{stage="{stage}",statistic="{point}"}} {milliseconds / 1000:.6f}' in gauges
            result.update(snapshot=snap, prometheus=gauges, dashboard=rows)
    assert path.read_bytes() == original
    assert not (source / "traces").exists() and not (source / "traces.jsonl").exists()
    result.update(finishedAt=datetime.now(UTC).isoformat(), verification={"passed": 3, "failed": 0, "skipped": 0, "notRun": 0})
    args.output.parent.mkdir(exist_ok=True, parents=True)
    with args.output.open("x", encoding="utf-8") as handle:
        handle.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(args.output, codes)


if __name__ == "__main__":
    main()
