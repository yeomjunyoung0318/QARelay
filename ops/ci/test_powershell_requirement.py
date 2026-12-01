"""PR 53의 PowerShell 버전 차단과 본문 실행 결과를 실제 수집기와 보드에서 대조한다."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import unittest

from collect_contract_evidence import CONTRACT_ENTRY
from test_import_ci_bundle import ImportBoardCase, ROOT, now, read, write


COLLECTOR = Path("ops/ci/collect_contract_evidence.py")
BODY = """param([switch]$AsJson)
[IO.File]::AppendAllText($env:QA_REQUIREMENT_MARKER, "entered`n")
if ($env:QA_REQUIREMENT_NO_COUNTS -eq '1') {
    [Console]::Error.WriteLine('synthetic-only ScriptRequiresUnmatchedPSVersion #requires -Version 99.0')
    exit 17
}
'{"checkId":"contracts","status":"passed","passed":1,"failed":0,"skipped":0}'
"""


class PowerShellRequirement(ImportBoardCase):
    record = None

    def setUp(self):
        super().setUp()
        self.actual = subprocess.check_output(
            ["pwsh", "-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"],
            text=True, timeout=8).strip()
        self.repo = self.folder / "fixture"
        self.repo.mkdir()
        self.marker = self.folder / "body-entries.txt"
        self.env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GITHUB_ACTIONS="false",
                        GIT_AUTHOR_NAME="QA Fixture", GIT_AUTHOR_EMAIL="fixture@example.invalid",
                        GIT_COMMITTER_NAME="QA Fixture", GIT_COMMITTER_EMAIL="fixture@example.invalid",
                        GIT_AUTHOR_DATE="2000-01-01T00:00:00Z", GIT_COMMITTER_DATE="2000-01-01T00:00:00Z",
                        QA_REQUIREMENT_MARKER=str(self.marker), QA_REQUIREMENT_NO_COUNTS="0", PYTHONUTF8="1")
        self.git("init", "-q", "--template=", "--object-format=sha1")
        self.git("config", "core.autocrlf", "false")
        self.entry = self.repo / CONTRACT_ENTRY
        self.entry.parent.mkdir()
        (self.repo / COLLECTOR).parent.mkdir(parents=True)
        # 한 파일만 복사한 기존 로컬 수집기 사용 방식으로 실행한다.
        shutil.copyfile(ROOT / COLLECTOR, self.repo / COLLECTOR)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env, text=True, timeout=10).strip()

    def commit_suite(self, required, body=BODY):
        self.entry.write_bytes((f"#requires -Version {required}\n" + body).encode("utf-8"))
        self.git("add", "--", CONTRACT_ENTRY)
        self.git("commit", "-qm", "Synthetic PR 53 contract")
        return self.git("rev-parse", "HEAD")

    def collect(self, code, **env):
        call = subprocess.run([sys.executable, str(COLLECTOR), "--pr-number", "53", "--output-root",
                               str(self.folder / "bundles")], cwd=self.repo, env={**self.env, **env},
                              capture_output=True, timeout=25)
        self.assertEqual(call.returncode, code, call.stderr)
        reply = json.loads(call.stdout)
        bundle = Path(reply["artifact"])
        run = read(bundle / "run.json")
        event = read(bundle / "event.json")
        self.assertEqual(reply, dict(run, artifact=str(bundle), attempt=event["attempt"]))
        original = bundle / "evidence" / (event["evidenceId"] + ".json")
        return bundle, run, event, original

    def test_blocked_version_reaches_board_and_report(self):
        started = now()
        major, minor = map(int, self.actual.split(".")[:2])
        required = f"{major}.{minor + 1}"
        head = self.commit_suite(required)
        # 작업본에는 요구 선언을 없애도 수집 대상은 이미 커밋한 진입점이다.
        self.entry.write_bytes(BODY.encode("utf-8"))
        self.start_backend(head, pr_number=53)
        initial = self.board("not_run", "on_hold", 0)
        bundle, run, event, original = self.collect(1)
        self.assertFalse(self.marker.exists(), "버전 차단된 검사 본문이 실행됨")
        self.assertEqual((run["headSha"], run["status"], run["counts"]), (head, "environment_blocked", None))
        self.assertEqual((event["prNumber"], event["headSha"], event["status"]), (53, head, "environment_blocked"))
        accepted = self.invoke(bundle)
        self.assertEqual((accepted["publication"], accepted["source"]), ("accepted", "installed"))
        current = self.board("environment_blocked", "on_hold", 1)
        self.assertEqual(self.get(self.board_path)["history"], [event])
        self.assertEqual((current["headSha"], current["evidenceId"], current["sourceUrl"]),
                         (head, event["evidenceId"], "/api/evidence/" + event["evidenceId"]))
        source = self.get(current["sourceUrl"])
        self.assertEqual(source, read(original))
        self.assertEqual((source["headSha"], source["id"], source["status"], source["executed"]),
                         (head, event["evidenceId"], "environment_blocked", False))
        for text in (required, self.actual, "같은 커밋", "다시 실행"):
            self.assertIn(text, source["message"])
        report = self.get(self.board_path + "/handoff?include=checks")
        self.assertEqual(report["checks"], self.get(self.board_path)["checks"])
        handoff = report["report"]
        self.assertEqual((handoff["prNumber"], handoff["headSha"], handoff["reviewState"], handoff["unverified"]),
                         (53, head, "on_hold", ["contracts"]))
        self.assertEqual(handoff["evidence"], [{"id": source["id"], "sourceUrl": current["sourceUrl"]}])
        duplicate = self.invoke(bundle)
        self.assertEqual((duplicate["publication"], duplicate["source"]), ("duplicate", "reused"))
        self.assertEqual(duplicate["eventId"], accepted["eventId"])
        self.assertEqual(self.board("environment_blocked", "on_hold", 1), current)
        self.assertEqual(self.get(self.board_path)["history"], [event])
        self.assertEqual([p.name for p in self.sources.iterdir()], [original.name])
        self.assertEqual(original.read_bytes(), (self.sources / original.name).read_bytes())
        if self.record:
            shutil.copytree(bundle, self.record / "bundle")
            product = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
            write(self.record / "result.json", {
                "origin": "로컬 합성 (synthetic local)", "startedAt": started, "finishedAt": now(),
                "productCommit": product, "fixtureCommit": head, "platform": platform.platform(),
                "python": platform.python_version(), "powerShellVersion": self.actual, "requiredVersion": required,
                "bodyEntries": 0, "collectorExitCode": 1, "initialBoard": initial, "accepted": accepted,
                "board": current, "handoff": report, "source": source, "duplicate": duplicate, "history": [event],
                "sourceSha256": sha256(original.read_bytes()).hexdigest(),
            })

    def test_supported_requirement_and_body_without_counts(self):
        required = ".".join(self.actual.split(".")[:2])
        head = self.commit_suite(required)
        _, passed, _, source = self.collect(0)
        self.assertEqual(self.marker.read_text().splitlines(), ["entered"])
        passed_source = read(source)
        self.assertEqual((passed["status"], passed["counts"], passed_source["executed"]),
                         ("passed", {"passed": 1, "failed": 0, "skipped": 0}, True))
        _, unknown, _, source = self.collect(1, QA_REQUIREMENT_NO_COUNTS="1")
        self.assertEqual(self.marker.read_text().splitlines(), ["entered", "entered"])
        evidence = read(source)
        self.assertEqual((unknown["status"], unknown["counts"], evidence["executed"]), ("unknown", None, None))
        self.assertNotIn("synthetic-only", evidence["message"])
        self.assertNotIn("ScriptRequires", evidence["message"])
        if self.record:
            write(self.record / "controls.json", {
                "fixtureCommit": head, "powerShellVersion": self.actual, "requiredVersion": required,
                "passed": {"collectorExitCode": 0, "bodyEntries": 1, "run": passed, "source": passed_source},
                "missingCounts": {"collectorExitCode": 1, "bodyEntries": 1, "run": unknown, "source": evidence},
            })

    def test_invalid_syntax_does_not_confirm_a_version_block(self):
        major, minor = map(int, self.actual.split(".")[:2])
        self.commit_suite(f"{major}.{minor + 1}", "if (\n")
        _, run, _, source = self.collect(1)
        self.assertFalse(self.marker.exists())
        self.assertEqual((run["status"], run["counts"], read(source)["executed"]), ("unknown", None, None))

    def test_local_workflow_step_keeps_nonpassing_artifact(self):
        workflow = ROOT / ".github/workflows/qa-relay-contracts.yml"
        lines = [line.strip() for line in workflow.read_text(encoding="utf-8").splitlines()]
        step = ("python ops/ci/collect_contract_evidence.py --pr-number $env:QA_PR_NUMBER "
                "--attempt $env:QA_ATTEMPT --output-root ci-artifacts")
        for field in ("shell: pwsh", "QA_PR_NUMBER: ${{ inputs.pr_number }}", "QA_ATTEMPT: ${{ inputs.attempt }}",
                      "run: " + step, "if: always()", "path: ci-artifacts/"):
            self.assertIn(field, lines)
        major, minor = map(int, self.actual.split(".")[:2])
        head = self.commit_suite(f"{major}.{minor + 1}")
        # 워크플로의 python은 이 테스트를 구동한 런타임으로 한정한다. 변경은 자식 환경에만 적용한다.
        env = {**self.env, "GITHUB_ACTIONS": "true", "GITHUB_SHA": head, "QA_PR_NUMBER": "53", "QA_ATTEMPT": "9",
               "PATH": str(Path(sys.executable).parent) + os.pathsep + self.env["PATH"]}
        call = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", step + "\nexit $LASTEXITCODE"],
                              cwd=self.repo, env=env, capture_output=True, timeout=25)
        self.assertEqual(call.returncode, 1, call.stderr)
        self.assertFalse(self.marker.exists())
        reply = json.loads(call.stdout)
        bundle = self.repo / reply["artifact"]
        self.assertEqual(bundle.parent, self.repo / "ci-artifacts")
        run = read(bundle / "run.json")
        event = read(bundle / "event.json")
        self.assertEqual((run["origin"], run["headSha"], run["status"], run["counts"]),
                         ("github_actions", head, "environment_blocked", None))
        self.assertEqual((event["prNumber"], event["attempt"]), (53, 9))
        self.assertIs(read(bundle / "evidence" / (event["evidenceId"] + ".json"))["executed"], False)
        if self.record:
            write(self.record / "local-workflow.json", {
                "origin": "로컬 합성 (synthetic local)", "python": platform.python_version(),
                "command": step, "exitCode": call.returncode,
                "workflowBlob": subprocess.check_output(["git", "hash-object", str(workflow)], cwd=ROOT, text=True).strip(),
                "prNumber": event["prNumber"], "attempt": event["attempt"], "run": run, "bodyEntries": 0,
            })


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", type=Path, help="수집기 묶음과 실제 HTTP 증빙을 보존할 새 폴더")
    args = parser.parse_args()
    if args.record:
        args.record.mkdir(parents=True, exist_ok=False)
        PowerShellRequirement.record = args.record.resolve()
    unittest.main(argv=[sys.argv[0]], verbosity=2)
