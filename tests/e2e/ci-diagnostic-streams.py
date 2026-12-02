"""합성 PR의 PowerShell 진단 메시지와 실제 개별 검사 집계를 로컬 수집·보드에서 대조한다."""

import argparse
from datetime import UTC, datetime
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[2]
ENTRY = Path("contracts/Test-Contracts.ps1")
COLLECTOR = Path("ops/ci/collect_contract_evidence.py")


def frozen_tree(destination, target, *paths):
    if not re.fullmatch("[0-9a-f]{7,40}", target):
        raise ValueError("검증할 커밋 SHA가 필요합니다.")
    sha = subprocess.check_output(["git", "rev-parse", "--verify", target + "^{commit}"], cwd=ROOT, text=True).strip()
    archive = destination / "tree.zip"
    subprocess.run(["git", "archive", "--format=zip", "-o", str(archive), sha, *paths], cwd=ROOT, check=True)
    with ZipFile(archive) as snapshot:
        snapshot.extractall(destination)
    return sha


def prepare_fixture(repo, product, target):
    fixture_base = frozen_tree(repo, target, "contracts")
    shutil.copytree(product / "ops/ci", repo / "ops/ci")
    entry = repo / ENTRY
    contents = entry.read_text(encoding="utf-8-sig")
    end_checks = "    return [ordered]@{ events = "
    report = "if ($AsJson) {"
    assert contents.count(end_checks) == contents.count(report) == 1
    extra_check = "    Confirm-Check 'synthetic runtime condition' ($env:QA_FIXTURE_OUTCOME -ne 'failed')"
    diagnostics = """if ($AsJson) {
    Write-Warning '합성 계약 검사 진행 안내'
    Write-Host '합성 검사 집계 준비 완료'
    $result | ConvertTo-Json -Depth 4 -Compress | Add-Content -LiteralPath $env:QA_FIXTURE_LEDGER -Encoding utf8
"""
    contents = contents.replace(end_checks, extra_check + "\n" + end_checks).replace(report, diagnostics)
    entry.write_text(contents, encoding="utf-8", newline="\n")
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GITHUB_ACTIONS="false",
               GIT_AUTHOR_NAME="QA Fixture", GIT_AUTHOR_EMAIL="fixture@example.invalid",
               GIT_COMMITTER_NAME="QA Fixture", GIT_COMMITTER_EMAIL="fixture@example.invalid",
               GIT_AUTHOR_DATE="2000-01-01T00:00:00Z", GIT_COMMITTER_DATE="2000-01-01T00:00:00Z",
               PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1", QA_FIXTURE_LEDGER=str(repo / "observations.jsonl"))
    for args in (["init", "-q", "--template=", "--object-format=sha1"], ["config", "core.autocrlf", "false"],
                 ["add", "--", "contracts"], ["commit", "-qm", "Synthetic PR 56 contract diagnostics"]):
        subprocess.run(["git", *args], cwd=repo, env=env, check=True)
    fixture_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, env=env, text=True).strip()
    failure_line = contents.splitlines().index(extra_check) + 1
    return fixture_base, fixture_sha, failure_line, env


def inspect_attempt(board, repo, env, outcome, attempt, phase, failure_line):
    run = subprocess.run([sys.executable, str(COLLECTOR), "--pr-number", "56", "--output-root", str(repo / "bundles")],
                         cwd=repo, env={**env, "QA_FIXTURE_OUTCOME": outcome}, capture_output=True, timeout=145)
    meta = json.loads(run.stdout)
    rows = Path(env["QA_FIXTURE_LEDGER"]).read_text(encoding="utf-8-sig").splitlines()
    assert len(rows) == attempt, "한 회차에서 검사 본문을 한 번 실행해야 합니다."
    actual = json.loads(rows[-1])
    assert actual["status"] == outcome and actual["passed"] > 0 and actual["skipped"] == 0
    assert actual["failed"] == int(outcome == "failed")
    if outcome == "failed":
        assert actual["firstFailureLine"] == failure_line
    expected_state = "unknown" if phase == "before" else outcome
    expected_counts = None if phase == "before" else {key: actual[key] for key in ("passed", "failed", "skipped")}
    assert (run.returncode, meta["attempt"], meta["status"], meta["counts"]) == (
        int(expected_state != "passed"), attempt, expected_state, expected_counts)
    bundle = Path(meta["artifact"])
    assert board.invoke(bundle)["publication"] == "accepted"
    review = "reviewable" if expected_state == "passed" else "on_hold"
    observed = board.board(expected_state, review, attempt)
    source = board.get(observed["sourceUrl"])
    assert source["executed"] is (None if phase == "before" else True)
    assert source["status"] == expected_state and source["headSha"] == meta["headSha"]
    assert source["id"] == meta["evidenceId"] and source["attempt"] == attempt
    if outcome == "failed" and phase == "after":
        assert f"{ENTRY.as_posix()}:{failure_line}" in source["message"]
    assert "합성 계약 검사 진행 안내" not in source["message"] and "합성 검사 집계 준비 완료" not in source["message"]
    return {"attempt": attempt, "suite": actual, "collectorExit": run.returncode, "collectorCounts": meta["counts"],
            "publication": "accepted", "history": attempt, "board": observed, "source": source}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--fixture-target")
    parser.add_argument("--phase", required=True, choices=["before", "after"])
    args = parser.parse_args()
    assert platform.system() == "Windows"
    started = datetime.now(UTC).isoformat()
    with tempfile.TemporaryDirectory(prefix="qa-relay-diagnostic-streams-") as temp:
        product, repo = Path(temp) / "product", Path(temp) / "fixture"
        product.mkdir()
        repo.mkdir()
        product_sha = frozen_tree(product, args.target, "backend", "contracts", "ops/ci")
        fixture_base, fixture_sha, failure_line, env = prepare_fixture(repo, product, args.fixture_target or args.target)
        sys.path.insert(0, str(product / "ops/ci"))
        from test_import_ci_bundle import ImportBoardCase

        board = ImportBoardCase()
        board.setUp()
        try:
            board.start_backend(fixture_sha, pr_number=56)
            attempts = [inspect_attempt(board, repo, env, outcome, index, args.phase, failure_line)
                        for index, outcome in enumerate(["passed", "failed"], 1)]
        finally:
            board.doCleanups()
    record = {"startedAt": started, "finishedAt": datetime.now(UTC).isoformat(), "platform": platform.version(),
              "python": platform.python_version(), "phase": args.phase, "productSha": product_sha,
              "fixtureBase": fixture_base, "fixtureSha": fixture_sha, "pr": 56, "attempts": attempts}
    parent = ROOT / ".qa-relay/measurements"
    parent.mkdir(parents=True, exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix="ci-diagnostics-", dir=parent)) / "result.json"
    output.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(output), "attempts": [a["board"]["status"] for a in attempts]}))


if __name__ == "__main__":
    main()
