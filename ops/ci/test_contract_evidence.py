import json
import os
from pathlib import Path
import shutil
import subprocess
from subprocess import CompletedProcess
import sys
import tempfile
import unittest
from unittest.mock import patch

from collect_contract_evidence import ATTEMPT_DB, CONTRACT_ENTRY, ROOT, classify_result, collect, execute_suite


class EvidenceTests(unittest.TestCase):
    def test_exit_zero_requires_individual_execution(self):
        valid = dict(checkId="contracts", status="passed", passed=3, failed=0, skipped=0)
        self.assertEqual(classify_result(valid, 0)[:2], ("passed", True))
        for change in ({"passed": 0}, {"failed": 1}, {"skipped": 1}, {"passed": True}):
            with self.subTest(change=change):
                self.assertEqual(classify_result(valid | change, 0)[0], "unknown")
        self.assertEqual(classify_result({}, 0)[0], "unknown")
        self.assertEqual(classify_result(valid, 1)[0], "unknown")

    def test_known_failure_needs_failed_assertion(self):
        summary = dict(checkId="contracts", status="failed", passed=2, failed=1, skipped=0)
        self.assertEqual(classify_result(summary, 1)[:2], ("failed", True))
        self.assertEqual(classify_result(summary | {"failed": 0}, 1)[0], "unknown")

    def test_legacy_or_mistyped_line_keeps_confirmed_failure(self):
        summary = dict(checkId="contracts", status="failed", passed=2, failed=1, skipped=0,
                       failedChecks=["합성 자유 문장"], firstFailurePath="example/other.ps1")
        invalid_lines = (False, True, "107", 1.5, None, 0, -1, 2**40, [3, 4])
        for fields in [{}] + [{"firstFailureLine": value} for value in invalid_lines]:
            with self.subTest(fields=fields):
                with patch("collect_contract_evidence.subprocess.run") as verifier:
                    state, executed, message, counts = classify_result(summary | fields, 1, ROOT)
                verifier.assert_not_called()
                self.assertEqual((state, executed, counts), ("failed", True, {"passed": 2, "failed": 1, "skipped": 0}))
                self.assertIn("미확인", message)
                self.assertNotIn(CONTRACT_ENTRY, message)
                self.assertNotIn("합성 자유 문장", message)
                self.assertNotIn("other.ps1", message)

    def test_duplicate_line_fields_and_free_text_do_not_supply_a_location(self):
        data = (b'{"checkId":"contracts","status":"failed","passed":2,"failed":1,"skipped":0,'
                b'"firstFailureLine":47,"firstFailureLine":48,"failedChecks":["synthetic free text"]}')
        with patch("collect_contract_evidence.shutil.which", return_value="pwsh"), patch(
            "collect_contract_evidence.subprocess.run",
            return_value=CompletedProcess([], 1, stdout=data, stderr=b"synthetic stderr"),
        ) as command:
            state, ran, message, _ = execute_suite(ROOT)
        command.assert_called_once()
        self.assertEqual((state, ran), ("failed", True))
        self.assertNotIn(CONTRACT_ENTRY, message)
        self.assertNotIn("synthetic", message)

    @unittest.skipUnless(shutil.which("pwsh"), "PowerShell runtime unavailable")
    def test_only_one_actual_call_on_the_snapshot_line_is_a_location(self):
        lines = ["function Confirm-Check($Name, $Condition) {}",
                 "# Confirm-Check '주석' $false", "@'", "Confirm-Check '문자열' $false", "'@",
                 "Confirm-Check 'a' $true; Confirm-Check 'b' $false",
                 "Confirm-Check-Other 'a' $false", "Confirm-Check '고정 상대 경로' $false"]
        summary = dict(checkId="contracts", status="failed", passed=2, failed=1, skipped=0,
                       failedChecks=["원본에 복사하지 않는 자유 문장"])
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            script = root / CONTRACT_ENTRY
            script.parent.mkdir()
            script.write_text("\n".join(lines) + "\n", encoding="utf-8")
            for line in (1, 2, 4, 6, 7, 9):
                with self.subTest(line=line):
                    state, ran, message, _ = classify_result(summary | {"firstFailureLine": line}, 1, root)
                    self.assertEqual((state, ran), ("failed", True))
                    self.assertNotIn(CONTRACT_ENTRY, message)
            known = summary | {"firstFailureLine": 8}
            state, ran, message, _ = classify_result(known, 1, root)
            self.assertEqual((state, ran), ("failed", True))
            self.assertIn(CONTRACT_ENTRY + ":8", message)
            self.assertIn("이후 검사 결과는 미확인", message)
            self.assertNotIn("자유 문장", message)
            self.assertNotIn("고정 상대 경로", message)
            self.assertNotIn(CONTRACT_ENTRY, classify_result(known | {"failed": 2}, 1, root)[2])
            self.assertEqual(classify_result(known, 0, root)[0], "unknown")

    def test_missing_verifier_does_not_erase_a_failure(self):
        summary = dict(checkId="contracts", status="failed", passed=0, failed=1, skipped=0, firstFailureLine=10)
        with patch("collect_contract_evidence.subprocess.run", side_effect=OSError):
            state, ran, message, _ = classify_result(summary, 1, ROOT)
        self.assertEqual((state, ran), ("failed", True))
        self.assertNotIn(CONTRACT_ENTRY, message)

    def test_missing_runtime_keeps_environment_blocked(self):
        with patch("collect_contract_evidence.shutil.which", return_value=None):
            self.assertEqual(execute_suite(ROOT)[:2], ("environment_blocked", False))

    def test_unexpected_process_exit_does_not_identify_a_version_block(self):
        stopped = CompletedProcess([], 17, stdout=b"", stderr=b"ScriptRequiresUnmatchedPSVersion")
        with patch("collect_contract_evidence.shutil.which", return_value="pwsh"), \
                patch("collect_contract_evidence.subprocess.run", return_value=stopped), \
                patch("collect_contract_evidence.version_block_message") as probe:
            state, executed, _, counts = execute_suite(ROOT)
        probe.assert_not_called()
        self.assertEqual((state, executed, counts), ("unknown", None, None))

    def test_missing_entry_cli_publishes_one_not_run_bundle_per_commit(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory)
            env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
            env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GITHUB_ACTIONS="false",
                       GIT_AUTHOR_NAME="QA Fixture", GIT_AUTHOR_EMAIL="qa@example.invalid",
                       GIT_COMMITTER_NAME="QA Fixture", GIT_COMMITTER_EMAIL="qa@example.invalid")
            def git(*args):
                return subprocess.check_output(["git", *args], cwd=fixture, env=env, timeout=10)

            git("init", "-q", "--template=", "--object-format=sha1")
            script = fixture / "ops/ci/collect_contract_evidence.py"
            script.parent.mkdir(parents=True)
            shutil.copyfile(ROOT / "ops/ci/collect_contract_evidence.py", script)
            for relative in ("README.md", "contracts/README.md"):
                with self.subTest(relative=relative):
                    file = fixture / relative
                    file.parent.mkdir(exist_ok=True)
                    file.write_text("Synthetic fixture.\n", encoding="utf-8")
                    git("add", "--", relative)
                    git("commit", "-qm", relative)
                    sha = git("rev-parse", "HEAD").decode().strip()
                    output = fixture / "bundles" / sha
                    result = subprocess.run([sys.executable, str(script), "--pr-number", "51", "--output-root", str(output)],
                                            cwd=fixture, env=env, capture_output=True, timeout=20)
                    self.assertEqual(result.returncode, 1, result.stderr)
                    record = json.loads(result.stdout)
                    self.assertEqual((record["status"], record["headSha"], record["counts"]), ("not_run", sha, None))
                    bundle = Path(record["artifact"])
                    self.assertCountEqual(output.iterdir(), [bundle, output / ATTEMPT_DB])
                    event = json.loads((bundle / "event.json").read_bytes())
                    source = json.loads((bundle / "evidence" / (event["evidenceId"] + ".json")).read_bytes())
                    self.assertEqual((event["status"], event["headSha"], source["headSha"]), ("not_run", sha, sha))
                    self.assertIs(source["executed"], False)

    def test_git_read_failure_does_not_publish_a_missing_check(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "bundles"
            failure = subprocess.CalledProcessError(128, "git ls-tree")
            with patch("collect_contract_evidence.subprocess.check_output", side_effect=["2" * 40, failure]), \
                    patch.dict(os.environ, GITHUB_ACTIONS="false"), self.assertRaises(subprocess.CalledProcessError):
                collect(51, 1, output)
            self.assertFalse(output.exists())

    @unittest.skipUnless(shutil.which("pwsh"), "PowerShell runtime unavailable")
    def test_missing_suite_and_broken_fixture(self):
        with tempfile.TemporaryDirectory() as directory:
            copy = Path(directory)
            self.assertEqual(execute_suite(copy)[:2], ("not_run", False))
            shutil.copytree(ROOT / "contracts", copy / "contracts")
            sample = copy / "contracts" / "examples" / "board.json"
            sample.write_text("{}", encoding="utf-8")
            outcome, executed, _, counts = execute_suite(copy)
            self.assertEqual((outcome, executed, counts["failed"]), ("failed", True, 1))


if __name__ == "__main__":
    unittest.main()
