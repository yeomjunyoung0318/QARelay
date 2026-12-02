"""같은 PR의 선언된 모듈 부재, 시작 후 집계 누락, 정상 실행을 Windows에서 확인한다."""

import argparse
from datetime import UTC, datetime
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

from ci_fixture import commit_contract_fixture, frozen_tree


MODULE = "QARelayFixtureReceipt58"
SUITE = f"""#requires -Modules {MODULE}
param([switch]$AsJson)
[IO.File]::AppendAllText($env:QA_FIXTURE_LEDGER, "entered`n")
if ($env:QA_FIXTURE_NO_COUNTS -eq '1') {{
    [Console]::Error.WriteLine('Synthetic module requirement diagnostic')
    exit 1
}}
$receipt = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'receipt.json') -Raw | ConvertFrom-Json
$passed = Test-QARelayFixtureReceipt $receipt.state
$status = if ($passed) {{ 'passed' }} else {{ 'failed' }}
@{{checkId='contracts';status=$status;passed=[int]$passed;failed=[int](-not $passed);skipped=0}} | ConvertTo-Json -Compress
if (-not $passed) {{ exit 1 }}
"""
MODULE_BODY = """function Test-QARelayFixtureReceipt([string]$State) { $State -ceq 'paid' }
Export-ModuleMember -Function Test-QARelayFixtureReceipt
"""


def collect_and_read(board, repo, env, head, attempt, *, status, entries):
    command = [sys.executable, "ops/ci/collect_contract_evidence.py", "--pr-number", "58",
               "--output-root", str(repo / "bundles")]
    run = subprocess.run(command, cwd=repo, env=env, capture_output=True, timeout=145)
    assert run.returncode == int(status != "passed"), (run.stdout, run.stderr)
    meta = json.loads(run.stdout)
    counts = {"passed": 1, "failed": 0, "skipped": 0} if status == "passed" else None
    assert (meta["headSha"], meta["attempt"], meta["counts"], meta["status"]) == (head, attempt, counts, status)
    ledger = Path(env["QA_FIXTURE_LEDGER"])
    assert (ledger.read_text().splitlines() if ledger.exists() else []) == ["entered"] * entries
    bundle = Path(meta["artifact"])
    accepted = board.invoke(bundle)
    assert accepted["publication"] == "accepted"
    review = "reviewable" if status == "passed" else "on_hold"
    row = board.board(status, review, attempt)
    details = board.get(board.board_path + "/handoff?include=checks")
    assert details["checks"] == board.get(board.board_path)["checks"]
    report = details["report"]
    assert (report["prNumber"], report["headSha"], report["reviewState"]) == (58, head, review)
    assert report["unverified"] == ([] if status == "passed" else ["contracts"])
    assert report["evidence"] == [{"id": row["evidenceId"], "sourceUrl": row["sourceUrl"]}]
    source = board.get(row["sourceUrl"])
    original = (bundle / "evidence" / (meta["evidenceId"] + ".json")).read_bytes()
    assert source == json.loads(original)
    expected_execution = {"passed": True, "unknown": None, "environment_blocked": False}[status]
    assert source["executed"] is expected_execution
    if status == "environment_blocked":
        assert MODULE in source["message"]
    return bundle, {"bodyEntriesToDate": entries, "collectorExit": run.returncode, "counts": counts,
                    "receipt": accepted["receipt"], "sourceSha256": sha256(original).hexdigest(),
                    "current": row, "report": report, "source": source}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--phase", choices=["before", "after"], required=True)
    parser.add_argument("--output", required=True, type=Path, help="새 결과 JSON 파일")
    args = parser.parse_args()
    assert platform.system() == "Windows" and not args.output.exists()
    started = datetime.now(UTC).isoformat()
    shell = subprocess.check_output(["pwsh", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"],
                                    text=True, timeout=10).strip()
    with tempfile.TemporaryDirectory(prefix="qa-relay-ci-module-") as directory:
        root = Path(directory)
        product, repo, modules = root / "product", root / "fixture", root / "modules"
        product.mkdir()
        target = frozen_tree(product, args.target, "backend", "contracts", "ops/ci")
        contracts = repo / "contracts"
        contracts.mkdir(parents=True)
        (contracts / "Test-Contracts.ps1").write_text(SUITE, encoding="utf-8", newline="\n")
        (contracts / "receipt.json").write_bytes(b'{"state":"paid"}\n')
        shutil.copytree(product / "ops/ci", repo / "ops/ci")
        head, env = commit_contract_fixture(repo, "Synthetic PR 58 receipt module requirement")
        modules.mkdir()
        env.update(PSModulePath=str(modules) + os.pathsep + env.get("PSModulePath", ""), QA_FIXTURE_NO_COUNTS="0")
        sys.path.insert(0, str(product / "ops/ci"))
        from test_import_ci_bundle import ImportBoardCase

        board = ImportBoardCase()
        board.setUp()
        try:
            board.start_backend(head, pr_number=58)
            initial = board.board("not_run", "on_hold", 0)
            first_status = "unknown" if args.phase == "before" else "environment_blocked"
            old_bundle, first = collect_and_read(board, repo, env, head, 1, status=first_status, entries=0)
            module_dir = modules / MODULE
            module_dir.mkdir()
            (module_dir / (MODULE + ".psm1")).write_text(MODULE_BODY, encoding="utf-8")
            _, missing_counts = collect_and_read(board, repo, env | {"QA_FIXTURE_NO_COUNTS": "1"}, head, 2,
                                                 status="unknown", entries=1)
            _, restored = collect_and_read(board, repo, env, head, 3, status="passed", entries=2)
            replay = board.invoke(old_bundle)
            assert (replay["publication"], replay["source"]) == ("duplicate", "reused")
            assert replay["eventId"] == first["receipt"]["eventId"]
            assert board.board("passed", "reviewable", 3) == restored["current"]
            assert board.get(first["current"]["sourceUrl"]) == first["source"]
        finally:
            board.doCleanups()
    result = {"startedAt": started, "finishedAt": datetime.now(UTC).isoformat(), "windows": platform.platform(),
              "python": platform.python_version(), "powershell": shell, "productSha": target, "fixtureSha": head,
              "phase": args.phase, "pr": 58, "requiredModule": MODULE, "initialBoard": initial,
              "missingModule": first, "startedWithoutCounts": missing_counts, "restored": restored,
              "replayedFirst": replay["receipt"], "verification": {"passed": 1, "failed": 0, "skipped": 0, "notRun": 0}}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    print(json.dumps({"output": str(args.output), "first": first_status, "history": restored["current"]["history"]}))


if __name__ == "__main__":
    main()
