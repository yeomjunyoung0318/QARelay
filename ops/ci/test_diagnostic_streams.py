"""합성 계약 진입점을 한 번씩 실행해 성공 출력의 경계와 종료 코드를 확인한다."""

import json
from pathlib import Path
import shutil
import tempfile
import unittest

from collect_contract_evidence import CONTRACT_ENTRY, execute_suite, run_suite_summary


PASSED = '{"checkId":"contracts","status":"passed","passed":3,"failed":0,"skipped":0}'
FAILED = '{"checkId":"contracts","status":"failed","passed":2,"failed":1,"skipped":0}'
NOTE = "https://example.invalid/diagnostic"
SHELL = shutil.which("pwsh")


@unittest.skipUnless(SHELL, "PowerShell runtime unavailable")
class DiagnosticStreamsTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.checkout = Path(folder.name)
        self.entry = self.checkout / CONTRACT_ENTRY
        self.entry.parent.mkdir()
        self.ledger = self.entry.with_name("entries.txt")
        self.invocations = 0

    def prepare(self, body):
        self.entry.write_text(
            "[CmdletBinding()]param([switch]$AsJson)\n"
            "if (-not $AsJson) { throw 'Missing -AsJson' }\n"
            "Add-Content -LiteralPath (Join-Path $PSScriptRoot 'entries.txt') -Value entered\n" + body,
            encoding="utf-8",
        )

    def check_result(self, body, status, executed, counts):
        self.prepare(body)
        actual, ran, message, observed = execute_suite(self.checkout)
        self.invocations += 1
        self.assertEqual(self.ledger.read_text(encoding="utf-8").splitlines(), ["entered"] * self.invocations)
        self.assertEqual((actual, ran, observed), (status, executed, counts))
        self.assertNotIn(NOTE, message)
        self.assertNotIn("checkId", message)

    def test_one_multiline_summary_surrounded_by_diagnostics(self):
        body = f"""Write-Warning '{FAILED}'
Write-Host '{NOTE}'
[Console]::Out.WriteLine('{NOTE}')
'{PASSED}' | ConvertFrom-Json | ConvertTo-Json
Write-Information '{FAILED}' -InformationAction Continue
Write-Verbose '{NOTE}' -Verbose
Write-Debug '{NOTE}' -Debug
Write-Error '{NOTE}' -ErrorAction Continue
"""
        self.check_result(body, "passed", True, dict(passed=3, failed=0, skipped=0))

    def test_diagnostic_only_json_is_not_a_result(self):
        for body in (f"Write-Host '{PASSED}'", f"Write-Warning '{PASSED}'",
                     f"Write-Information '{PASSED}' -InformationAction Continue",
                     f"'{PASSED}' | Out-Default",
                     f"[Console]::Out.WriteLine('{PASSED}')", f"[Console]::Error.WriteLine('{PASSED}')"):
            with self.subTest(command=body.split("'")[0]):
                self.check_result(body, "unknown", None, None)

    def test_get_content_lines_form_one_document(self):
        result_path = self.entry.with_name("result.json")
        result_path.write_text(json.dumps(json.loads(PASSED), indent=2), encoding="utf-8")
        body = "Get-Content -LiteralPath (Join-Path $PSScriptRoot 'result.json')"
        counts = dict(passed=3, failed=0, skipped=0)
        self.check_result(body, "passed", True, counts)
        self.check_result(f"Write-Warning '{FAILED}'\n{body}\nWrite-Host '{NOTE}'", "passed", True, counts)

    def test_ambiguous_success_stream_is_unknown(self):
        cases = (f"'{PASSED}'\n'{PASSED}'", f"'{PASSED}'\n'{NOTE}'", f"'{NOTE}'\n'{PASSED}'",
                 f"'{PASSED} {PASSED}'", f"@{{ extra = 1 }}\n'{PASSED}'")
        for body in cases:
            with self.subTest(body=body):
                self.check_result(body, "unknown", None, None)

    def test_summary_must_agree_with_script_exit(self):
        (self.entry.parent / "child.ps1").write_text("exit 17", encoding="utf-8")
        counts = dict(passed=3, failed=0, skipped=0)
        ordinary_return = f"""& (Join-Path $PSScriptRoot 'child.ps1')
$PSCmdlet.WriteError([System.Management.Automation.ErrorRecord]::new([Exception]::new('{NOTE}'),
    'diagnostic', 'NotSpecified', $null))
'{PASSED}'
"""
        self.check_result(ordinary_return, "passed", True, counts)
        self.check_result(f"'{PASSED}'\nexit 17", "unknown", None, counts)
        self.check_result(f"'{PASSED}'\nthrow 'stopped'", "unknown", None, counts)
        self.check_result(f"'{FAILED}'\nexit 0", "unknown", None, dict(passed=2, failed=1, skipped=0))

    def test_explicit_nonzero_exit_survives_diagnostics(self):
        self.prepare(f"'{FAILED}'\nWrite-Host '{NOTE}'\nexit 17")
        exit_code, output, start_error = run_suite_summary(SHELL, self.checkout)
        self.assertEqual((exit_code, json.loads(output), start_error), (17, json.loads(FAILED), None))
        self.assertEqual(self.ledger.read_text(encoding="utf-8").splitlines(), ["entered"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
