"""계약 검사를 지정 커밋에서 실행해 이벤트와 개별 검사 증빙을 함께 보관한다."""

import argparse
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
from time import perf_counter
import uuid
import zipfile


ROOT = Path(__file__).resolve().parents[2]
CONTRACT_ENTRY = "contracts/Test-Contracts.ps1"


def summary_fields(pairs):
    fields = {}
    for key, value in pairs:
        # 한 집계가 여러 행 번호를 제시하면 마지막 값도 위치의 근거가 될 수 없다.
        fields[key] = None if key == "firstFailureLine" and key in fields else value
    return fields


def execute_suite(checkout):
    entry = checkout / CONTRACT_ENTRY
    if not entry.is_file():
        return "not_run", False, "대상 커밋에 계약 검사 진입점이 없다.", None
    shell = shutil.which("pwsh")
    if not shell:
        return "environment_blocked", False, "PowerShell 7.5 이상을 찾을 수 없다.", None
    try:
        run = subprocess.run(
            [shell, "-NoProfile", "-NonInteractive", "-File", str(entry), "-AsJson"],
            cwd=checkout, capture_output=True, timeout=120,
        )
    except subprocess.TimeoutExpired:
        return "unknown", None, "제한 시간 안에 개별 검사 결과를 받지 못했다.", None
    try:
        result = json.loads(run.stdout, object_pairs_hook=summary_fields)
    except (ValueError, UnicodeError):
        return "unknown", None, "개별 검사 집계가 반환되지 않았다.", None
    return classify_result(result, run.returncode, checkout)


def failure_message(result, checkout):
    unknown = "개별 계약 검사가 실패했다. 첫 실패 위치와 이후 검사 결과는 미확인이다."
    line = result.get("firstFailureLine")
    if checkout is None or result["failed"] != 1 or type(line) is not int or not 1 <= line <= 2**31 - 1:
        return unknown
    verifier = Path(__file__).with_name("Test-ContractFailureLine.ps1")
    try:
        check = subprocess.run(
            ["pwsh", "-NoProfile", "-NonInteractive", "-File", str(verifier), str(checkout / CONTRACT_ENTRY), str(line)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return unknown
    if check.returncode != 0:
        return unknown
    return (f"개별 계약 검사가 첫 실패에서 중단됐다. {CONTRACT_ENTRY}:{line}에서 실패 조건과 관련 예제를 확인한다. "
            "이후 검사 결과는 미확인이다.")


def classify_result(result, exit_code, checkout=None):
    counts = ("passed", "failed", "skipped")
    if not isinstance(result, dict) or result.get("checkId") != "contracts":
        return "unknown", None, "계약 검사 집계를 확인할 수 없다.", None
    if not all(type(result.get(k)) is int and result[k] >= 0 for k in counts):
        return "unknown", None, "검사 수를 확인할 수 없다.", None
    summary = {k: result[k] for k in counts}
    if result.get("status") == "failed" and result["failed"] > 0 and exit_code != 0:
        return "failed", True, failure_message(result, checkout), summary
    if result.get("status") == "passed" and exit_code == 0 and result["passed"] > 0:
        if result["failed"] == result["skipped"] == 0:
            return "passed", True, f"개별 계약 검사 {result['passed']}개를 실행해 통과했다.", summary
    return "unknown", None, "완전한 계약 검사 결과를 확인할 수 없다.", summary


def collect(pr_number, attempt, output_root):
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    hosted = os.environ.get("GITHUB_ACTIONS") == "true"
    if hosted and os.environ.get("GITHUB_SHA") != sha:
        raise ValueError("호스팅 실행의 대상 커밋과 체크아웃이 다르다.")
    start = perf_counter()
    with tempfile.TemporaryDirectory(prefix="qa-relay-contracts-") as folder:
        # ls-tree는 경로 부재를 빈 결과로, 커밋 조회 실패를 종료 오류로 구분한다.
        entry = subprocess.check_output(["git", "ls-tree", "-z", "--name-only", sha, "--", CONTRACT_ENTRY], cwd=ROOT)
        if entry:
            archive = subprocess.check_output(["git", "archive", "--format=zip", sha, "contracts"], cwd=ROOT)
            with zipfile.ZipFile(io.BytesIO(archive)) as snapshot:
                snapshot.extractall(folder)
        status, executed, message, counts = execute_suite(Path(folder))

    run_id = uuid.uuid4().hex
    event_id = f"event-{run_id}"
    evidence_id = f"ev-{run_id}"
    observed = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    observation = dict(schemaVersion=1, prNumber=pr_number, headSha=sha, checkId="contracts",
                       attempt=attempt, sequence=1, status=status, observedAt=observed)
    event = dict(observation, eventId=event_id, evidenceId=evidence_id)
    evidence = dict(observation, id=evidence_id, kind="check_result", executed=executed, message=message)
    record = dict(origin="github_actions" if hosted else "local", runId=run_id, headSha=sha,
                  platform=platform.system(), durationMs=round((perf_counter() - start) * 1000),
                  counts=counts, status=status, eventId=event_id, evidenceId=evidence_id)
    output_root.mkdir(parents=True, exist_ok=True)
    destination = output_root / run_id
    with tempfile.TemporaryDirectory(prefix=".building-", dir=output_root) as stage:
        bundle = Path(stage) / "bundle"
        (bundle / "evidence").mkdir(parents=True)
        for path, data in ((bundle / "event.json", event),
                           (bundle / "evidence" / f"{evidence_id}.json", evidence),
                           (bundle / "run.json", record)):
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        bundle.rename(destination)
    print(json.dumps(dict(artifact=str(destination), **record), ensure_ascii=True))
    return 0 if status == "passed" else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pr-number", type=int, required=True)
    parser.add_argument("--attempt", type=int, default=1)
    parser.add_argument("--output-root", type=Path, default=ROOT / ".qa-relay" / "ci")
    args = parser.parse_args()
    if min(args.pr_number, args.attempt) < 1:
        parser.error("PR 번호와 시도 번호는 양수여야 한다.")
    sys.exit(collect(args.pr_number, args.attempt, args.output_root))
