"""합성 PR 57에서 전부 또는 일부를 스킵한 계약 검사와 다음 회차의 원본을 확인한다."""

import argparse
from datetime import UTC, datetime
import json
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

from ci_fixture import commit_contract_fixture, frozen_tree


COLLECTOR = Path("ops/ci/collect_contract_evidence.py")
NAMES = ["version", "check", "state"]
SUITE = """param([switch]$AsJson)
$ErrorActionPreference = 'Stop'
$sample = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'sample.json') | ConvertFrom-Json
$cases = [ordered]@{
    version = { $sample.schemaVersion -eq 1 }
    check = { $sample.checkId -ceq 'contracts' }
    state = { $sample.status -ceq 'passed' }
}
$ran = @()
$counts = [ordered]@{ checkId = 'contracts'; status = 'skipped'; passed = 0; failed = 0; skipped = 0 }
foreach ($name in $cases.Keys) {
    if (SKIP_CONDITION) { $counts.skipped++; continue }
    $ran += $name
    if (& $cases[$name]) { $counts.passed++ } else { $counts.failed++ }
}
if ($counts.failed -gt 0) { $counts.status = 'failed' }
elseif ($counts.passed -gt 0) { $counts.status = 'passed' }
@{ executedCases = $ran; summary = $counts } | ConvertTo-Json -Compress |
    Add-Content -LiteralPath $env:QA_FIXTURE_LEDGER -Encoding utf8
if ($AsJson) { $counts | ConvertTo-Json -Compress }
if ($counts.failed -gt 0) { exit 1 }
exit 0
"""


def prepare_fixture(product, repo, partial):
    contracts = repo / "contracts"
    contracts.mkdir(parents=True)
    skip = "$env:QA_FIXTURE_SELECTION -ceq 'none'"
    if partial:
        skip += " -or ($env:QA_FIXTURE_SELECTION -ceq 'partial' -and $name -ceq 'state')"
    (contracts / "Test-Contracts.ps1").write_text(SUITE.replace("SKIP_CONDITION", skip), encoding="utf-8", newline="\n")
    (contracts / "sample.json").write_bytes(b'{"schemaVersion":1,"checkId":"contracts","status":"passed"}\n')
    (repo / COLLECTOR).parent.mkdir(parents=True)
    shutil.copyfile(product / COLLECTOR, repo / COLLECTOR)
    return commit_contract_fixture(repo, "Synthetic PR 57 contract selection")


def observe(board, repo, env, head, *, selected, expected_status, attempt):
    cmd = [sys.executable, str(COLLECTOR), "--pr-number", "57", "--output-root", str(repo / "bundles")]
    call = subprocess.run(cmd, cwd=repo, env={**env, "QA_FIXTURE_SELECTION": selected},
                          capture_output=True, timeout=145)
    assert call.returncode == (0 if selected == "all" else 1), (call.stdout, call.stderr)
    observation = json.loads(call.stdout)
    ledger = Path(env["QA_FIXTURE_LEDGER"]).read_text(encoding="utf-8-sig").splitlines()
    assert len(ledger) == attempt, "회차마다 검사 진입점을 한 번 실행해야 합니다."
    suite = json.loads(ledger[-1])
    ran = {"none": [], "partial": ["version", "check"], "all": NAMES}[selected]
    counts = dict(passed=len(ran), failed=0, skipped=len(NAMES) - len(ran))
    assert suite == dict(executedCases=ran, summary=dict(checkId="contracts", status="passed" if ran else "skipped", **counts))
    assert (observation["headSha"], observation["attempt"], observation["counts"], observation["status"]) == (
        head, attempt, counts, expected_status)
    bundle = Path(observation["artifact"])
    accepted = board.invoke(bundle)
    assert accepted["publication"] == "accepted"
    current = board.board(expected_status, "reviewable" if selected == "all" else "on_hold", attempt)
    detail = board.get(board.board_path + "/handoff?include=checks")
    report = detail["report"]
    assert report["prNumber"] == 57 and report["headSha"] == head and report["reviewState"] == current["review"]
    assert report["unverified"] == ([] if selected == "all" else ["contracts"])
    assert detail["checks"][0]["status"] == expected_status and current["evidenceId"] == observation["evidenceId"]
    source = board.get(current["sourceUrl"])
    expected_execution = {"unknown": None, "skipped": False, "passed": True}[expected_status]
    assert source["executed"] is expected_execution and source["status"] == expected_status
    assert source == json.loads((bundle / "evidence" / (observation["evidenceId"] + ".json")).read_bytes())
    return bundle, dict(attempt=attempt, suite=suite, collectorExit=call.returncode, counts=counts,
                        receipt=accepted["receipt"], board=current, report=report, source=source)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--phase", choices=["before", "after"], required=True)
    parser.add_argument("--partial", action="store_true", help="전부 스킵 뒤 두 개 통과·한 개 스킵한 회차도 인수한다.")
    parser.add_argument("--output", type=Path, required=True, help="새 결과 JSON 파일")
    args = parser.parse_args()
    assert platform.system() == "Windows" and not args.output.exists()
    started = datetime.now(UTC).isoformat()
    powershell = subprocess.check_output(["pwsh", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"],
                                         text=True, timeout=10).strip()
    with tempfile.TemporaryDirectory(prefix="qa-relay-ci-skipped-") as temp:
        product, repo = Path(temp) / "product", Path(temp) / "fixture"
        product.mkdir()
        product_sha = frozen_tree(product, args.target, "backend", "contracts", "ops/ci")
        head, env = prepare_fixture(product, repo, args.partial)
        sys.path.insert(0, str(product / "ops/ci"))
        from test_import_ci_bundle import ImportBoardCase

        board = ImportBoardCase()
        board.setUp()
        try:
            board.start_backend(head, pr_number=57)
            first_status = "unknown" if args.phase == "before" and not args.partial else "skipped"
            first_bundle, first = observe(board, repo, env, head, selected="none", expected_status=first_status, attempt=1)
            attempts = [first]
            replay_bundle, prior = first_bundle, first
            if args.partial:
                replay_bundle, prior = observe(board, repo, env, head, selected="partial", expected_status="unknown", attempt=2)
                message = prior["source"]["message"]
                if args.phase == "before":
                    assert message == "완전한 계약 검사 결과를 확인할 수 없다."
                else:
                    assert all(part in message for part in ("통과 2개", "실패 0개", "스킵 1개"))
                    assert "다시 실행" in message and "같은" in message
                attempts.append(prior)
            _, recovered = observe(board, repo, env, head, selected="all", expected_status="passed", attempt=len(attempts) + 1)
            attempts.append(recovered)
            repeated = board.invoke(replay_bundle)
            assert (repeated["publication"], repeated["source"]) == ("duplicate", "reused")
            assert repeated["eventId"] == prior["receipt"]["eventId"]
            final = board.board("passed", "reviewable", len(attempts))
            assert final["evidenceId"] == recovered["source"]["id"]
            for observation in attempts:
                assert board.get(observation["board"]["sourceUrl"]) == observation["source"]
        finally:
            board.doCleanups()
    record = dict(startedAt=started, finishedAt=datetime.now(UTC).isoformat(), platform=platform.platform(),
                  python=platform.python_version(), powershell=powershell, productSha=product_sha, fixtureSha=head,
                  phase=args.phase, pr=57, attempts=attempts, repeated=repeated["receipt"], final=final,
                  verification=dict(passed=1, failed=0, skipped=0, notRun=0))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(record, output, indent=2, ensure_ascii=False)
        output.write("\n")
    status_by_attempt = [item["source"]["status"] for item in attempts]
    print(json.dumps(dict(output=str(args.output), first=status_by_attempt[0], second=status_by_attempt[1],
                          statuses=status_by_attempt, history=final["history"])))


if __name__ == "__main__":
    main()
