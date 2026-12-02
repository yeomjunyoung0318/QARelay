"""계약 검사를 지정 커밋에서 실행해 이벤트와 개별 검사 증빙을 함께 보관한다."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import platform
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from time import perf_counter
import uuid
import zipfile


ROOT = Path(__file__).resolve().parents[2]
CONTRACT_ENTRY = "contracts/Test-Contracts.ps1"
CHECK_ID = "contracts"
ATTEMPT_DB = ".qa-relay-attempts.sqlite3"


class AttemptReservationError(Exception):
    pass


def published_maximum(output_root, pr_number, sha, check_id):
    highest = 0
    for folder in output_root.iterdir():
        if folder.name.startswith(".building-") or folder.is_symlink() or folder.is_junction() or not folder.is_dir():
            continue
        if not (folder / "run.json").is_file():
            continue
        path = folder / "event.json"
        try:
            if path.is_symlink():
                raise ValueError("일반 이벤트 파일이 필요합니다.")
            event = json.loads(path.read_bytes())
            if not isinstance(event, dict) or type(event.get("prNumber")) is not int:
                raise ValueError("PR 번호가 없습니다.")
            if (event["prNumber"], event["headSha"], event["checkId"]) != (pr_number, sha, check_id):
                continue
            attempt = event["attempt"]
            if type(attempt) is not int or attempt < 1:
                raise ValueError("양의 검사 회차가 필요합니다.")
            highest = max(highest, attempt)
        except (OSError, ValueError, KeyError) as error:
            raise AttemptReservationError(f"기존 묶음의 회차를 확인할 수 없습니다 ({path}, {error}).") from error
    return highest


def reserve_local_attempt(output_root, pr_number, sha, check_id, requested):
    if requested is not None and (type(requested) is not int or requested < 1):
        raise AttemptReservationError("지정한 검사 회차는 양의 정수여야 합니다.")
    scope = (str(pr_number), sha, check_id)
    try:
        output_root.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(output_root / ATTEMPT_DB, timeout=30)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            # v1 정수에는 64비트 상한이 없어 정확한 십진 문자열로 보관한다.
            db.execute("""CREATE TABLE IF NOT EXISTS attempts (
                pr TEXT, sha TEXT, check_id TEXT, highest TEXT NOT NULL, PRIMARY KEY (pr, sha, check_id)
            ) WITHOUT ROWID""")
            row = db.execute("SELECT highest FROM attempts WHERE pr=? AND sha=? AND check_id=?", scope).fetchone()
            highest = int(row[0]) if row else 0
            if row and highest < 1:
                raise ValueError("기존 예약 번호가 양수가 아닙니다.")
            selected = requested
            if selected is None:
                selected = max(highest, published_maximum(output_root, pr_number, sha, check_id)) + 1
            if selected > highest:
                db.execute("""INSERT INTO attempts (pr, sha, check_id, highest) VALUES (?, ?, ?, ?)
                    ON CONFLICT (pr, sha, check_id) DO UPDATE SET highest=excluded.highest""", (*scope, str(selected)))
            return selected
    except (OSError, sqlite3.Error, ValueError) as error:
        raise AttemptReservationError(f"로컬 검사 회차를 예약하지 못했습니다 ({error}).") from error


def summary_fields(pairs):
    fields = {}
    for key, value in pairs:
        # 한 집계가 여러 행 번호를 제시하면 마지막 값도 위치의 근거가 될 수 없다.
        fields[key] = None if key == "firstFailureLine" and key in fields else value
    return fields


# -File의 실제 종료 코드를 유지하면서 콘솔 호스트가 성공 출력을 표시하기 직전에만 보관한다.
# PowerShell은 오류 레코드도 Out-Default에 준다. 다른 형식의 성공 출력은 JSON으로 대신 변환하지 않는다.
SUITE_OUTPUT_CONFIGURATION = r"""
@{
    SchemaVersion = '2.0.0.0'
    SessionType = 'Default'
    FunctionDefinitions = @(@{
        Name = 'Out-Default'
        ScriptBlock = {
            [CmdletBinding()]
            param([Parameter(ValueFromPipeline)] [AllowNull()] $InputObject, [switch]$Transcript)
            process {
                if ($MyInvocation.ScriptName) {
                    Microsoft.PowerShell.Core\Out-Default @PSBoundParameters
                } elseif ($InputObject -is [System.Management.Automation.ErrorRecord]) {
                    $id = $InputObject.FullyQualifiedErrorId
                    $site = $InputObject.InvocationInfo
                    $origin = $global:Error[0]
                    if ($id -cin 'ScriptRequiresMissingModules', 'ScriptRequiresUnmatchedPSVersion' -and
                        $origin -is [System.Management.Automation.ScriptRequiresException] -and
                        [object]::ReferenceEquals($origin.ErrorRecord, $InputObject) -and
                        $InputObject.CategoryInfo.Category -eq 'ResourceUnavailable' -and
                        $InputObject.TargetObject -ceq $env:QA_RELAY_SUITE_ENTRY_NAME -and
                        -not $site.ScriptLineNumber -and -not $site.ScriptName -and -not $InputObject.ScriptStackTrace) {
                        [IO.File]::WriteAllText($env:QA_RELAY_SUITE_START_ERROR, $id)
                    }
                } else {
                    $line = if ($InputObject -is [string]) { $InputObject } else { 'invalid success output' }
                    [IO.File]::AppendAllText($env:QA_RELAY_SUITE_SUMMARY, $line + [Environment]::NewLine)
                }
            }
        }
    })
}
"""


def run_contract_file(shell, checkout):
    with tempfile.TemporaryDirectory(prefix="qa-relay-suite-result-") as folder:
        configuration = Path(folder) / "capture.pssc"
        configuration.write_text(SUITE_OUTPUT_CONFIGURATION, encoding="utf-8")
        summary = Path(folder) / "summary.json"
        start_error = Path(folder) / "start-error"
        entry = checkout / CONTRACT_ENTRY
        run = subprocess.run(
            [shell, "-NoProfile", "-NonInteractive", "-ConfigurationFile", str(configuration),
             "-File", str(entry), "-AsJson"], cwd=checkout,
            env={**os.environ, "QA_RELAY_SUITE_SUMMARY": str(summary), "QA_RELAY_SUITE_ENTRY_NAME": entry.name,
                 "QA_RELAY_SUITE_START_ERROR": str(start_error)},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120,
        )
        output = summary.read_bytes() if summary.exists() else b""
        return run.returncode, output, start_error.read_text(encoding="ascii") if start_error.exists() else None


def run_suite_summary(shell, checkout):
    """기존 호출자에게 -File의 종료 코드와 성공 출력 두 값을 돌려준다."""
    exit_code, output, _ = run_contract_file(shell, checkout)
    return exit_code, output


# 엔진이 진입 전에 거부했을 때만 보관한 소스를 구문 분석한다. 선언된 모듈을 다시 불러오지 않는다.
REQUIREMENT_METADATA = r"""
using namespace System.Management.Automation.Language
$ErrorActionPreference = 'Stop'
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput())
$tokens = $issues = $null
$tree = [Parser]::ParseInput($reader.ReadToEnd(), [ref]$tokens, [ref]$issues)
$required = $tree.ScriptRequirements
if ($issues.Count -or $null -eq $required) { exit 0 }
$labels = @(foreach ($module in $required.RequiredModules) {
    $name = $module.Name
    if ($name -notmatch '\A[\p{L}\p{Nd}][\p{L}\p{Nd}_.-]*\z' -or $name -match '\.(ps1|psm1|psd1|dll)$') { continue }
    $constraints = @(
        if ($module.RequiredVersion) { "RequiredVersion=$($module.RequiredVersion)" }
        if ($module.Version) { "ModuleVersion=$($module.Version)" }
        if ($module.MaximumVersion -match '\A[0-9.*]{1,64}\z') { "MaximumVersion=$($module.MaximumVersion)" }
        if ($module.Guid) { "GUID=$($module.Guid)" }
    )
    if ($constraints.Count) { "$name ($($constraints -join ', '))" } else { $name }
})
@{ required = [string]$required.RequiredPSVersion; actual = $PSVersionTable.PSVersion.ToString()
   moduleCount = $required.RequiredModules.Count; modules = $labels } | ConvertTo-Json -Compress
"""


def module_block_message(names, total):
    prefix = "PowerShell이 필수 모듈 요구사항을 충족하지 못해 계약 검사 본문을 시작하지 못했다. 진입점의 모듈 선언"
    resume = "을 확인하고, 조건을 갖춘 환경에서 같은 커밋의 수집기를 다시 실행한다."
    # Evidence.message의 2048자 안에서 개별 이름·버전 조건과 재개 안내를 온전히 남긴다.
    remaining = 2048 - len(prefix + "(, …)" + resume)
    shown = []
    for name in names:
        size = len(name) + (2 if shown else 0)
        if size <= remaining:
            shown.append(name)
            remaining -= size
    if not shown:
        return prefix + resume
    detail = ", ".join(shown) + (", …" if len(shown) < total else "")
    return f"{prefix}({detail}){resume}"


def requirement_block_message(shell, source, start_error):
    try:
        metadata = subprocess.run(
            [shell, "-NoProfile", "-NonInteractive", "-Command", REQUIREMENT_METADATA], input=source,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=8,
        )
        declared = json.loads(metadata.stdout)
        if start_error == "ScriptRequiresUnmatchedPSVersion" and declared["required"]:
            return (f"계약 검사 본문을 시작하지 못했다. 필요한 PowerShell 버전은 {declared['required']} 이상이고 "
                    f"실행 환경은 {declared['actual']}이다. 요구 버전을 충족하는 환경에서 같은 커밋의 수집기를 다시 실행한다.")
        if start_error == "ScriptRequiresMissingModules" and declared["moduleCount"]:
            return module_block_message(declared["modules"], declared["moduleCount"])
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        return None


def execute_suite(checkout):
    entry = checkout / CONTRACT_ENTRY
    if not entry.is_file():
        return "not_run", False, "대상 커밋에 계약 검사 진입점이 없다.", None
    shell = shutil.which("pwsh")
    if not shell:
        return "environment_blocked", False, "PowerShell 7.5 이상을 찾을 수 없다.", None
    # 본문이 실행 중 파일을 바꾸더라도 진단은 시작할 때의 진입점에만 근거한다.
    try:
        source = entry.read_bytes()
    except OSError:
        source = None
    try:
        exit_code, output, start_error = run_contract_file(shell, checkout)
    except subprocess.TimeoutExpired:
        return "unknown", None, "제한 시간 안에 개별 검사 결과를 받지 못했다.", None
    try:
        result = json.loads(output, object_pairs_hook=summary_fields)
    except (ValueError, UnicodeError):
        if exit_code == 1 and not output.strip() and start_error and source is not None:
            message = requirement_block_message(shell, source, start_error)
            if message:
                return "environment_blocked", False, message, None
        return "unknown", None, "개별 검사 집계가 반환되지 않았다.", None
    return classify_result(result, exit_code, checkout)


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
    if not isinstance(result, dict) or result.get("checkId") != CHECK_ID:
        return "unknown", None, "계약 검사 집계를 확인할 수 없다.", None
    if not all(type(result.get(k)) is int and result[k] >= 0 for k in counts):
        return "unknown", None, "검사 수를 확인할 수 없다.", None
    summary = {k: result[k] for k in counts}
    if result.get("status") == "failed" and result["failed"] > 0 and exit_code != 0:
        return "failed", True, failure_message(result, checkout), summary
    if (result.get("status") == "passed" and exit_code == 0
            and result["passed"] > 0 and result["failed"] == 0):
        if result["skipped"] == 0:
            return "passed", True, f"개별 계약 검사 {result['passed']}개를 실행해 통과했다.", summary
        message = (f"개별 계약 검사 집계는 통과 {result['passed']}개, 실패 0개, 스킵 {result['skipped']}개다. "
                   "건너뛴 검사를 포함해 같은 커밋에서 수집기를 다시 실행한다.")
        return "unknown", None, message, summary
    if (result.get("status") == "skipped" and exit_code == 0
            and result["passed"] == result["failed"] == 0 and result["skipped"] > 0):
        return "skipped", False, f"개별 계약 검사 {result['skipped']}개를 모두 건너뛰어 실행한 검사가 없다.", summary
    return "unknown", None, "완전한 계약 검사 결과를 확인할 수 없다.", summary


def collect(pr_number, attempt, output_root):
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    hosted = os.environ.get("GITHUB_ACTIONS") == "true"
    if hosted and os.environ.get("GITHUB_SHA") != sha:
        raise ValueError("호스팅 실행의 대상 커밋과 체크아웃이 다르다.")
    start = perf_counter()
    # ls-tree는 경로 부재를 빈 결과로, 커밋 조회 실패를 종료 오류로 구분한다.
    entry = subprocess.check_output(["git", "ls-tree", "-z", "--name-only", sha, "--", CONTRACT_ENTRY], cwd=ROOT)
    if hosted:
        attempt = 1 if attempt is None else attempt
    else:
        attempt = reserve_local_attempt(output_root, pr_number, sha, CHECK_ID, attempt)
    with tempfile.TemporaryDirectory(prefix="qa-relay-contracts-") as folder:
        if entry:
            archive = subprocess.check_output(["git", "archive", "--format=zip", sha, "contracts"], cwd=ROOT)
            with zipfile.ZipFile(io.BytesIO(archive)) as snapshot:
                snapshot.extractall(folder)
        status, executed, message, counts = execute_suite(Path(folder))

    run_id = uuid.uuid4().hex
    event_id = f"event-{run_id}"
    evidence_id = f"ev-{run_id}"
    observed = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    observation = dict(schemaVersion=1, prNumber=pr_number, headSha=sha, checkId=CHECK_ID,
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
    print(json.dumps(dict(artifact=str(destination), attempt=attempt, **record), ensure_ascii=True))
    return 0 if status == "passed" else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pr-number", type=int, required=True)
    parser.add_argument("--attempt", type=int, help="소스가 정한 양의 회차. 생략하면 로컬 출력 폴더에서 다음 회차를 예약합니다.")
    parser.add_argument("--output-root", type=Path, default=ROOT / ".qa-relay" / "ci")
    args = parser.parse_args()
    if args.pr_number < 1 or (args.attempt is not None and args.attempt < 1):
        parser.error("PR 번호와 시도 번호는 양수여야 한다.")
    try:
        sys.exit(collect(args.pr_number, args.attempt, args.output_root))
    except AttemptReservationError as error:
        sys.exit(str(error))
