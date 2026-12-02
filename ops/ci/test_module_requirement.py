"""PowerShell 진입 전 필수 모듈 차단과 본문 진입 후 실패를 실제 -File 수집으로 구분한다."""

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
import unittest
from unittest.mock import patch

import collect_contract_evidence as collector
from test_contract_evidence import collector_checkout
from test_import_ci_bundle import ImportBoardCase, read


MODULE = "QARelayFixtureReceipt58"
EXTRA = "QARelayFixtureExtra58"
MISSING = "ScriptRequiresMissingModules"
ENTER = '[IO.File]::AppendAllText($env:QA_MODULE_LEDGER, "body`n")'
CHECK = """Write-Host 'synthetic diagnostic only'
$passed = Test-FixtureReceipt $env:QA_MODULE_STATE
$status = if ($passed) { 'passed' } else { 'failed' }
@{checkId='contracts';status=$status;passed=[int]$passed;failed=[int](-not $passed);skipped=0} | ConvertTo-Json
if (-not $passed) { exit 17 }
"""
OBSERVATIONS = {}


@unittest.skipUnless(shutil.which("pwsh"), "PowerShell runtime unavailable")
class ModuleRequirementTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="qa-relay-module-test-")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.entry = self.root / collector.CONTRACT_ENTRY
        self.entry.parent.mkdir()
        self.modules = self.root / "modules"
        self.modules.mkdir()
        self.ledger = self.root / "entries.txt"
        self.env = {"PSModulePath": str(self.modules) + os.pathsep + os.environ.get("PSModulePath", ""),
                    "QA_MODULE_LEDGER": str(self.ledger), "QA_MODULE_STATE": "paid"}

    def provide_module(self):
        folder = self.modules / MODULE
        folder.mkdir()
        (folder / (MODULE + ".psm1")).write_text(
            '[IO.File]::AppendAllText($env:QA_MODULE_LEDGER, "module`n")\n'
            "function Test-FixtureReceipt([string]$state) { $state -ceq 'paid' }\n"
            "Export-ModuleMember -Function Test-FixtureReceipt\n", encoding="utf-8")

    def observe(self, name, requires, body, expected, exit_code, entries, startup=(None,)):
        self.ledger.unlink(missing_ok=True)
        self.entry.write_text(f"#requires -Modules {requires}\nparam([switch]$AsJson)\n{ENTER}\n{body}\n",
                              encoding="utf-8")
        calls = []
        run_file = collector.run_contract_file

        def capture(*args):
            result = run_file(*args)
            calls.append(result)
            return result

        with patch.dict(os.environ, self.env), patch.object(collector, "run_contract_file", side_effect=capture):
            status, executed, message, counts = collector.execute_suite(self.root)
        self.assertEqual(len(calls), 1)
        code, success, start_error = calls[0]
        ledger = self.ledger.read_text(encoding="utf-8").splitlines() if self.ledger.exists() else []
        self.assertEqual((code, ledger, status, executed, counts), (exit_code, entries, *expected))
        self.assertIn(start_error, startup)
        self.assertNotIn(str(self.root), message)
        self.assertNotIn("synthetic-private", message)
        if counts is None:
            self.assertFalse(success.strip())
        else:
            self.assertEqual(json.loads(success), dict(checkId="contracts", status=status, **counts))
        OBSERVATIONS[name] = dict(fileExit=code, fileCalls=len(calls), moduleInitializations=ledger.count("module"),
                                  bodyEntries=ledger.count("body"), startErrorId=start_error, successBytes=len(success),
                                  status=status, executed=executed, counts=counts, message=message)
        return message

    def test_single_requirement_and_text_inside_the_body(self):
        message = self.observe("single", MODULE, "@'\n#requires -Modules synthetic-private\n'@",
                               ("environment_blocked", False, None), 1, [], (MISSING,))
        for field in (MODULE, "같은 커밋", "다시 실행"):
            self.assertIn(field, message)

    def test_partial_requirement_with_version_and_initialized_module(self):
        self.provide_module()
        requirement = f"{MODULE}, @{{ModuleName='{EXTRA}';RequiredVersion='2.0'}}"
        message = self.observe("mixed", requirement, CHECK, ("environment_blocked", False, None), 1, ["module"],
                               (MISSING,))
        for field in (MODULE, EXTRA, "RequiredVersion=2.0", "모듈 선언"):
            self.assertIn(field, message)

    def test_module_reference_path_is_not_in_evidence(self):
        self.observe("pathReference", "'./synthetic-private/receipt.psd1'", CHECK,
                     ("environment_blocked", False, None), 1, [], (MISSING,))

    def test_multiple_declarations_and_evidence_message_limit(self):
        names = [f"QARelayFixtureGroup58_{n}" for n in range(8)]
        requires = ", ".join(names) + "\n#requires -Version 7.5"
        message = self.observe("combinedRequirements", requires, CHECK, ("environment_blocked", False, None),
                               1, [], (MISSING,))
        self.assertIn(", ".join(names), message)
        long_names = [name + "x" * 150 for name in names * 3]
        bounded = collector.module_block_message(long_names, len(long_names))
        self.assertLessEqual(len(bounded), 2048)
        self.assertIn(long_names[0], bounded)
        self.assertIn("…", bounded)
        self.assertIn("같은 커밋", bounded)

    def test_available_module_preserves_counts_and_single_execution(self):
        self.provide_module()
        entries = ["module", "body"]
        self.observe("passed", MODULE, CHECK, ("passed", True, dict(passed=1, failed=0, skipped=0)), 0, entries)
        self.env["QA_MODULE_STATE"] = "void"
        self.observe("failed", MODULE, CHECK, ("failed", True, dict(passed=0, failed=1, skipped=0)), 17, entries)
        self.observe("missingCounts", MODULE, "Write-Warning 'synthetic-private'\nexit 1",
                     ("unknown", None, None), 1, entries)

    def test_same_named_child_and_body_import_do_not_block_the_entry(self):
        self.provide_module()
        child = self.entry.parent / "child" / self.entry.name
        child.parent.mkdir()
        child.write_text(f"#requires -Modules {EXTRA}\n{ENTER}\n", encoding="utf-8")
        for name, body in (("sameNamedChild", "& (Join-Path $PSScriptRoot 'child/Test-Contracts.ps1')"),
                           ("bodyImport", f"Import-Module {EXTRA}")):
            with self.subTest(name=name):
                self.observe(name, MODULE, "$ErrorActionPreference='Stop'\n" + body,
                             ("unknown", None, None), 1, ["module", "body"])

    def test_invalid_syntax_with_missing_module(self):
        self.observe("syntaxError", MODULE, "if (", ("unknown", None, None), 1, [], (None, MISSING))

    def test_error_data_from_the_body_is_not_an_engine_start_error(self):
        self.provide_module()
        body = """[System.Management.Automation.ErrorRecord]::new([Exception]::new('synthetic-private'),
    'ScriptRequiresMissingModules', 'ResourceUnavailable', 'Test-Contracts.ps1')
exit 1"""
        self.observe("errorData", MODULE, body, ("unknown", None, None), 1, ["module", "body"])


@unittest.skipUnless(shutil.which("pwsh"), "PowerShell runtime unavailable")
class ModuleBundleTests(ImportBoardCase):
    def test_single_file_collector_replay_and_hosted_argv(self):
        with collector_checkout() as (repo, git, run_collector):
            entry = repo / collector.CONTRACT_ENTRY
            entry.parent.mkdir()
            entry.write_text(f"#requires -Modules {MODULE}\nparam([switch]$AsJson)\n{ENTER}\n", encoding="utf-8")
            git("add", "--", "contracts")
            git("commit", "-qm", "Synthetic module requirement and collector replay")
            sha = git("rev-parse", "HEAD").decode().strip()
            entry.write_text(ENTER, encoding="utf-8")
            ledger = self.folder / "entries.txt"
            env = {"QA_MODULE_LEDGER": str(ledger)}
            call = run_collector(58, self.folder / "bundles", **env)
            self.assertEqual(call.returncode, 1, call.stderr)
            record = json.loads(call.stdout)
            self.assertEqual((record["origin"], record["headSha"], record["attempt"], record["counts"]),
                             ("local", sha, 1, None))
            bundle = Path(record["artifact"])
            source_path = bundle / "evidence" / (record["evidenceId"] + ".json")
            original = source_path.read_bytes()
            self.start_backend(sha, pr_number=58)
            first = self.invoke(bundle)
            second = self.invoke(bundle)
            self.assertEqual((first["publication"], second["publication"], second["source"]),
                             ("accepted", "duplicate", "reused"))
            self.assertEqual(first["eventId"], second["eventId"])
            row = self.board("environment_blocked", "on_hold", 1)
            source = self.get(row["sourceUrl"])
            self.assertEqual((source, source["executed"], source_path.read_bytes()), (json.loads(original), False, original))
            self.assertIn(MODULE, source["message"])

            argv = ["ops/ci/collect_contract_evidence.py", "--pr-number", "58", "--attempt", "9",
                    "--output-root", "ci-artifacts"]
            hosted = subprocess.run([sys.executable, *argv], cwd=repo, capture_output=True, timeout=25,
                                    env=os.environ | env | {"GITHUB_ACTIONS": "true", "GITHUB_SHA": sha})
            self.assertEqual(hosted.returncode, 1, hosted.stderr)
            hosted_record = json.loads(hosted.stdout)
            hosted_bundle = repo / hosted_record["artifact"]
            event = read(hosted_bundle / "event.json")
            hosted_source = read(hosted_bundle / "evidence" / (event["evidenceId"] + ".json"))
            self.assertEqual((hosted_record["origin"], event["headSha"], event["attempt"], event["status"],
                              hosted_record["counts"], hosted_source["executed"]),
                             ("github_actions", sha, 9, "environment_blocked", None, False))
            self.assertFalse(ledger.exists())
            OBSERVATIONS["singleFileCli"] = {
                "fixtureSha": sha, "pr": 58, "localAttempt": record["attempt"], "hostedArgv": argv,
                "hostedAttempt": event["attempt"], "localExit": call.returncode, "hostedSimulationExit": hosted.returncode,
                "bodyEntries": 0, "board": row, "source": source, "sourceSha256": sha256(original).hexdigest(),
                "firstReceipt": first["receipt"], "replayedReceipt": second["receipt"],
            }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", type=Path, help="집중 회귀 결과를 쓸 새 JSON 파일")
    args = parser.parse_args()
    started = datetime.now(UTC).isoformat()
    suite = unittest.defaultTestLoader.loadTestsFromModule(sys.modules[__name__])
    planned = suite.countTestCases()
    outcome = unittest.TextTestRunner(verbosity=2).run(suite)
    if args.record:
        failed = len(outcome.errors) + len(outcome.failures)
        result = {"startedAt": started, "finishedAt": datetime.now(UTC).isoformat(), "windows": platform.platform(),
                  "python": platform.python_version(), "powershell": subprocess.check_output(
                      ["pwsh", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], text=True).strip(),
                  "collectorCommit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=collector.ROOT,
                                                            text=True).strip(), "observations": OBSERVATIONS,
                  "verification": {"passed": outcome.testsRun - failed - len(outcome.skipped), "failed": failed,
                                   "skipped": len(outcome.skipped), "notRun": planned - outcome.testsRun}}
        with args.record.open("x", encoding="utf-8", newline="\n") as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
    sys.exit(not outcome.wasSuccessful())
