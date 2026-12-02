import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import evaluate
from src.providers.demo import create_demo_summary


class DemoEvaluationTests(unittest.TestCase):
    def setUp(self):
        _, self.request, self.expected = evaluate.load_cases()[0]
        self.output = create_demo_summary(self.request)

    def test_scores_invented_cause_and_changed_review(self):
        self.output["summary"] = self.output["summary"].replace("검토 보류", "검토 가능")
        self.output["unresolved"].append("결제 픽스처 버전이 달라 차단되었습니다. [ev-checkout-blocked]")
        result = evaluate.score(self.request, self.output, self.expected)
        self.assertEqual(result["wrongReview"], 1)
        self.assertEqual(result["unsupportedFactLines"], 2)
        self.assertEqual(result["missingFactLines"], 1)

    def test_scores_wrong_check_source_and_next_action(self):
        self.output["unresolved"][0] = self.output["unresolved"][0].replace("[ev-checkout-blocked]", "[ev-unit]")
        self.output["nextSteps"][0] = "필수 검사 checkout-flow · 다음 배포를 승인하세요. [ev-checkout-blocked]"
        self.output["evidenceIds"][-1] = "ev-previous-checkout"
        result = evaluate.score(self.request, self.output, self.expected)
        self.assertEqual(result["unsupportedFactLines"], 1)
        self.assertEqual(result["missingFactLines"], 1)
        self.assertEqual(result["wrongNextSteps"], 1)
        self.assertEqual(result["missingNextSteps"], 1)
        self.assertEqual(result["extraEvidenceIds"], 1)
        self.assertEqual(result["missingEvidenceIds"], 1)

    def test_next_step_with_wrong_or_missing_source_fails_scoring(self):
        guidance = "필수 검사 checkout-flow · 검사에 필요한 환경 조건을 확인하세요."
        cited_step = f"{guidance} [ev-checkout-blocked]"
        self.assertIn(cited_step, self.output["nextSteps"])
        self.assertFalse(any(evaluate.score(self.request, self.output, self.expected).values()))
        for replacement in (f"{guidance} [ev-unit]", guidance):
            with self.subTest(replacement=replacement):
                steps = [replacement if step == cited_step else step for step in self.output["nextSteps"]]
                result = evaluate.score(self.request, {**self.output, "nextSteps": steps}, self.expected)
                errors = {name: count for name, count in result.items() if count}
                self.assertEqual(errors, {"wrongNextSteps": 1, "missingNextSteps": 1})

    def test_wrong_or_duplicate_unresolved_line_fails_one_case(self):
        for line in ("필수 검사 unit-tests · 통과 [ev-unit]", "선택 검사 report-format · 실패 [ev-report]"):
            with self.subTest(added=line):
                responses = {name: create_demo_summary(request) for name, request, _ in evaluate.load_cases()}
                responses["reviewable-with-optional-failure"]["unresolved"].append(line)
                report = io.StringIO()
                with patch.object(evaluate, "fetch_summary", side_effect=responses.values()), redirect_stdout(report):
                    self.assertEqual(evaluate.main(), 1)
                measured = json.loads(report.getvalue().splitlines()[-1])
                self.assertEqual((measured["passed"], measured["failed"], measured["unmeasured"]), (4, 1, 0))
                self.assertEqual(measured["errors"]["unsupportedFactLines"], 1)
                self.assertEqual(measured["errors"]["missingFactLines"], 0)

    def test_extra_summary_copies_do_not_cover_missing_unresolved_line(self):
        shared = "필수 검사 checkout-flow · 환경 차단 [ev-checkout-blocked]"
        self.output["unresolved"].remove(shared)
        self.output["summary"] += f"\n{shared}\n{shared}"
        result = evaluate.score(self.request, self.output, self.expected)
        self.assertEqual(result["unsupportedFactLines"], 2)
        self.assertEqual(result["missingFactLines"], 1)

    def test_counts_each_missing_occurrence(self):
        line = "선택 검사 report-format · 실패 [ev-report]"
        self.expected["unresolved"].append(line)
        self.output["unresolved"].remove(line)
        result = evaluate.score(self.request, self.output, self.expected)
        self.assertEqual(result["unsupportedFactLines"], 0)
        self.assertEqual(result["missingFactLines"], 2)

    def test_required_failure_in_both_sections_survives_reordering(self):
        failed = "필수 검사 report-format · 실패 [ev-report]"
        report_check = next(check for check in self.request["checks"] if check["checkId"] == "report-format")
        report_check["required"] = True
        self.expected["scope"] = "필수 검사 3개, 선택 검사 4개."
        self.expected["highlights"].append(failed)
        self.expected["unresolved"].remove("선택 검사 report-format · 실패 [ev-report]")
        self.expected["unresolved"].append(failed)
        self.expected["nextSteps"].remove("선택 검사 report-format · 원본에서 실패한 항목을 확인하세요. [ev-report]")
        self.expected["nextSteps"].append("필수 검사 report-format · 원본에서 실패한 항목을 확인하세요. [ev-report]")
        output = create_demo_summary(self.request)
        output["summary"] = "\n".join(reversed(output["summary"].splitlines()))
        output["unresolved"].reverse()
        self.assertFalse(any(evaluate.score(self.request, output, self.expected).values()))

    def test_unavailable_service_yields_zero_scored_cases(self):
        report = io.StringIO()
        with patch.object(evaluate, "fetch_summary", side_effect=ConnectionRefusedError), redirect_stdout(report):
            self.assertEqual(evaluate.main(), 1)
        measured = json.loads(report.getvalue().splitlines()[-1])
        self.assertEqual(measured["scored"], 0)
        self.assertEqual(measured["unmeasured"], measured["cases"])
        self.assertEqual(measured["passed"], 0)

    def test_rejects_non_demo_mode(self):
        with self.assertRaises(ValueError):
            evaluate.score(self.request, {**self.output, "mode": "live"}, self.expected)
