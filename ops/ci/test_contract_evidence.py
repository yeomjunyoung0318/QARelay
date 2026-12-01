import shutil
from pathlib import Path
import tempfile
import unittest

from collect_contract_evidence import ROOT, classify_result, execute_suite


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
