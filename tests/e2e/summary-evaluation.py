"""격리된 로컬 요약 응답을 평가해 미해결 항목의 위치와 중복을 검출하는지 확인한다."""

import argparse
from datetime import UTC, datetime
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import tempfile
from threading import Thread
from unittest.mock import patch
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[2]


def evaluate_case(product, service, port, scenario, target_request, case_count):
    original = service.create_demo_summary
    changed = []

    def response(request):
        output = original(request)
        if scenario == "control" or request != target_request:
            return output
        if scenario == "passed-listed-as-unresolved":
            line = next(line for line in output["summary"].splitlines() if "unit-tests" in line)
            output["unresolved"].append(line)
        elif scenario == "duplicate-unresolved":
            line = output["unresolved"][0]
            output["unresolved"].append(line)
        else:
            line = output["unresolved"].pop()
        changed.append(line)
        return output

    with patch.object(service, "create_demo_summary", response):
        call = subprocess.run([sys.executable, "ai-server/evaluate.py"], cwd=product, timeout=20,
                              env={**os.environ, "QA_AI_PORT": str(port), "PYTHONUTF8": "1"},
                              capture_output=True, encoding="utf-8")
    entries = call.stdout.splitlines()
    result = json.loads(entries[-1])
    assert len(changed) == (0 if scenario == "control" else 1), changed
    assert result["cases"] == result["scored"] == case_count and result["unmeasured"] == 0, entries
    failed_ids = [line.split()[0] for line in entries[:-1] if ' FAIL ' in line]
    assert failed_ids == (["reviewable-with-optional-failure"] if result["failed"] else []), entries
    return dict(scenario=scenario, modifiedLines=changed, exitCode=call.returncode, cases=entries[:-1], result=result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--baseline", action="store_true", help="수정 전 두 오판도 재현한다.")
    args = parser.parse_args()
    assert platform.system() == "Windows" and re.fullmatch("[0-9a-f]{7,40}", args.target)
    sha = subprocess.check_output(["git", "rev-parse", "--verify", args.target + "^{commit}"], cwd=ROOT, text=True).strip()
    record = dict(productSha=sha, windows=platform.version(), python=platform.python_version(),
                  startedAt=datetime.now(UTC).isoformat(), scenarios=[])
    with tempfile.TemporaryDirectory(prefix="qa-relay-summary-evaluation-") as name:
        source = Path(name)
        archive = source / "source.zip"
        subprocess.run(["git", "archive", "--format=zip", "-o", str(archive), sha, "ai-server", "contracts"],
                       cwd=ROOT, check=True)
        with ZipFile(archive) as snapshot:
            snapshot.extractall(source)
        sys.path.insert(0, str(source / "ai-server"))
        import server as service
        from evaluate import load_cases

        cases = load_cases()
        target_request = next(request for case_id, request, _ in cases if case_id == "reviewable-with-optional-failure")

        with ThreadingHTTPServer(("127.0.0.1", 0), service.SummaryHandler) as http:
            thread = Thread(target=http.serve_forever, daemon=True)
            thread.start()
            try:
                for scenario in ("control", "passed-listed-as-unresolved", "duplicate-unresolved", "omitted-unresolved"):
                    record["scenarios"].append(evaluate_case(source, service, http.server_port, scenario, target_request, len(cases)))
            finally:
                http.shutdown()
                thread.join()
    record["finishedAt"] = datetime.now(UTC).isoformat()
    parent = ROOT / ".qa-relay/measurements"
    parent.mkdir(parents=True, exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix="summary-sections-", dir=parent)) / "result.json"
    output.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    observed = [(s["exitCode"], s["result"]["failed"]) for s in record["scenarios"]]
    print(json.dumps({"output": str(output), "outcomes": observed}))
    assert observed == ([(0, 0), (0, 0), (0, 0), (1, 1)] if args.baseline else [(0, 0), (1, 1), (1, 1), (1, 1)])


if __name__ == "__main__":
    main()
