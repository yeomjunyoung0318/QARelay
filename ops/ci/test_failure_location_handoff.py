"""독립 Git 예제의 첫 계약 실패를 PR 47의 실제 로컬 보드와 HTTP 원본에서 확인한다."""

import argparse
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import time
import unittest
import zipfile

from collect_contract_evidence import CONTRACT_ENTRY
from test_import_ci_bundle import ImportBoardCase, ROOT, now, read, write


BOARD_FILE = "contracts/examples/board.json"
COLLECTOR = "ops/ci/collect_contract_evidence.py"
LINE_VERIFIER = "ops/ci/Test-ContractFailureLine.ps1"


class FailureLocationHandoff(ImportBoardCase):
    target = "HEAD"
    record = None

    def git(self, root, *args):
        return subprocess.check_output(["git", *args], cwd=root, env=self.env, timeout=15)

    def revision(self, root, rev="HEAD"):
        return self.git(root, "rev-parse", "--verify", rev).decode("ascii").strip()

    def collect(self, fixture, output, expected_code):
        result = subprocess.run([sys.executable, COLLECTOR, "--pr-number", "47", "--attempt", "1",
                                 "--output-root", str(output)], cwd=fixture, env=self.env,
                                capture_output=True, timeout=150)
        self.assertEqual(result.returncode, expected_code, result.stderr)
        output_record = json.loads(result.stdout)
        bundle = Path(output_record["artifact"])
        self.assertEqual(bundle.parent, output)
        run = read(bundle / "run.json")
        self.assertEqual(output_record, dict(run, artifact=str(bundle), attempt=1))
        return bundle, run

    def test_failed_contract_receipt_and_http_original(self):
        started_at, started = now(), time.perf_counter()
        inherited = {name: value for name, value in os.environ.items() if not name.upper().startswith("GIT_")}
        self.env = {**inherited, "GITHUB_ACTIONS": "false", "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1",
                    "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_AUTHOR_NAME": "QA Relay Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
                    "GIT_COMMITTER_NAME": "QA Relay Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
                    "GIT_AUTHOR_DATE": "2000-01-01T00:00:00Z", "GIT_COMMITTER_DATE": "2000-01-01T00:00:00Z"}
        product_sha = self.revision(ROOT, self.target + "^{commit}")
        fixture = self.folder / "fixture"
        fixture.mkdir()
        self.git(fixture, "init", "--quiet", "--template=", "--object-format=sha1")
        git_dir = self.git(fixture, "rev-parse", "--absolute-git-dir").decode("utf-8").strip()
        self.assertEqual(Path(git_dir).resolve(), (fixture / ".git").resolve())
        self.git(fixture, "config", "core.autocrlf", "false")
        archive = self.git(ROOT, "archive", "--format=zip", product_sha, "contracts")
        with zipfile.ZipFile(io.BytesIO(archive)) as snapshot:
            snapshot.extractall(fixture)
        self.git(fixture, "add", "--", "contracts")
        self.git(fixture, "commit", "-qm", "Synthetic PR 47 contract baseline")
        baseline = self.revision(fixture)
        self.assertEqual(self.revision(fixture, "HEAD:contracts"), self.revision(ROOT, product_sha + ":contracts"))
        # 수집기 파일은 임시 저장소에 커밋하지 않아 검사 대상 SHA에는 계약만 들어간다.
        (fixture / COLLECTOR).parent.mkdir(parents=True)
        for tool in (COLLECTOR, LINE_VERIFIER):
            shutil.copyfile(ROOT / tool, fixture / tool)
        healthy_bundle, healthy = self.collect(fixture, self.folder / "healthy", 0)
        healthy_source = read(healthy_bundle / "evidence" / (healthy["evidenceId"] + ".json"))
        self.assertEqual((healthy["headSha"], healthy["status"], healthy_source["executed"]), (baseline, "passed", True))
        self.assertGreater(healthy["counts"]["passed"], 0)
        self.assertEqual((healthy["counts"]["failed"], healthy["counts"]["skipped"]), (0, 0))
        self.assertEqual(healthy_source["message"], f"개별 계약 검사 {healthy['counts']['passed']}개를 실행해 통과했다.")

        board_file = fixture / BOARD_FILE
        original = board_file.read_bytes()
        field = b'"reviewState": "on_hold"'
        self.assertEqual(original.count(field), 1)
        board_file.write_bytes(original.replace(field, b'"reviewState": "reviewable"'))
        self.assertEqual(read(board_file), dict(json.loads(original), reviewState="reviewable"))
        self.git(fixture, "add", "--", BOARD_FILE)
        self.git(fixture, "commit", "-qm", "Synthetic PR 47 initial review mismatch")
        fixture_sha = self.revision(fixture)
        self.assertEqual(self.git(fixture, "diff", "--numstat", baseline, fixture_sha).decode().strip(), "1\t1\t" + BOARD_FILE)
        script_blob = self.revision(fixture, "HEAD:" + CONTRACT_ENTRY)
        self.assertEqual(script_blob, self.revision(ROOT, product_sha + ":" + CONTRACT_ENTRY))
        self.start_backend(fixture_sha, pr_number=47)
        initial = self.board("not_run", "on_hold", 0)
        self.assertEqual(initial["headSha"], fixture_sha)

        direct = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-File", CONTRACT_ENTRY, "-AsJson"],
                                cwd=fixture, env=self.env, capture_output=True, timeout=125)
        self.assertEqual(direct.returncode, 1)
        summary = json.loads(direct.stdout)
        lines = (fixture / CONTRACT_ENTRY).read_text(encoding="utf-8-sig").splitlines()
        expected = [n for n, text in enumerate(lines, 1) if text.lstrip().startswith("Confirm-Check 'initial review held' ")]
        self.assertEqual(expected, [summary["firstFailureLine"]])
        self.assertEqual(summary["status"], "failed")
        self.assertEqual(summary["failed"], 1)
        self.assertGreater(summary["passed"], 0)
        bundle, failed = self.collect(fixture, self.folder / "failed", 1)
        self.assertEqual((failed["origin"], failed["headSha"], failed["status"]), ("local", fixture_sha, "failed"))
        self.assertEqual(failed["counts"], {key: summary[key] for key in ("passed", "failed", "skipped")})
        self.assertLess(failed["counts"]["passed"], healthy["counts"]["passed"])
        event = read(bundle / "event.json")
        receipt = self.invoke(bundle)
        self.assertEqual((receipt["source"], receipt["publication"]), ("installed", "accepted"))
        self.assertEqual(receipt["receipt"], {"schemaVersion": 1, "eventId": event["eventId"], "result": "accepted"})
        row = self.board("failed", "on_hold", 1)
        self.assertEqual(self.get(self.board_path)["history"], [event])
        self.assertEqual((row["headSha"], row["evidenceId"], row["sourceUrl"]),
                         (fixture_sha, failed["evidenceId"], "/api/evidence/" + failed["evidenceId"]))
        source = self.get(row["sourceUrl"])
        evidence_file = bundle / "evidence" / (failed["evidenceId"] + ".json")
        self.assertEqual(source, read(evidence_file))
        self.assertEqual(evidence_file.read_bytes(), (self.sources / evidence_file.name).read_bytes())
        self.assertEqual((source["prNumber"], source["headSha"], source["checkId"], source["executed"], source["status"]),
                         (47, fixture_sha, "contracts", True, "failed"))
        location = f"{CONTRACT_ENTRY}:{expected[0]}"
        self.assertIn(location + "에서", source["message"])
        self.assertIn("이후 검사 결과는 미확인", source["message"])
        self.assertNotIn("initial review held", source["message"])
        self.assertNotIn(str(fixture), source["message"])
        report = self.get(self.board_path + "/handoff")
        self.assertEqual((report["prNumber"], report["headSha"], report["reviewState"], report["scope"]),
                         (47, fixture_sha, "on_hold", ["contracts"]))
        self.assertEqual(report["evidence"], [{"id": source["id"], "sourceUrl": row["sourceUrl"]}])

        if self.record:
            shutil.copytree(bundle, self.record / "bundle")
            write(self.record / "result.json", {
                "origin": "로컬 합성 (synthetic local)", "productCommit": product_sha, "fixtureBaseCommit": baseline,
                "fixtureCommit": fixture_sha, "fixtureChange": {"file": BOARD_FILE, "field": "reviewState",
                    "from": "on_hold", "to": "reviewable", "addedLines": 1, "removedLines": 1},
                "scriptBlob": script_blob, "startedAt": started_at, "finishedAt": now(),
                "elapsedMs": round((time.perf_counter() - started) * 1000, 1), "platform": platform.platform(),
                "python": platform.python_version(), "powershell": subprocess.check_output(
                    ["pwsh", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], text=True).strip(),
                "healthy": {"exitCode": 0, "counts": healthy["counts"], "message": healthy_source["message"]},
                "suite": {"exitCode": direct.returncode, "firstFailureLine": summary["firstFailureLine"], "counts": failed["counts"]},
                "collectorExit": 1, "initialBoard": initial, "import": receipt, "currentBoard": row,
                "handoffEvidence": report["evidence"], "sourceResponse": source, "sourceSha256": sha256(evidence_file.read_bytes()).hexdigest(),
                "checks": {"passed": 1, "failed": 0, "skipped": 0, "notRun": 0},
            })


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", default="HEAD", help="공통 계약을 가져올 로컬 Git 커밋")
    parser.add_argument("--record", type=Path, help="실제 HTTP 결과·수집기 묶음을 보존할 새 디렉터리")
    args = parser.parse_args()
    if args.target != "HEAD" and not re.fullmatch(r"[a-f0-9]{7,40}", args.target):
        parser.error("--target에는 HEAD 또는 커밋 SHA가 필요합니다.")
    FailureLocationHandoff.target = args.target
    if args.record:
        args.record.mkdir(parents=True, exist_ok=False)
        FailureLocationHandoff.record = args.record.resolve()
    unittest.main(argv=[sys.argv[0]], verbosity=2)
