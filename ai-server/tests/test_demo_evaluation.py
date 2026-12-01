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
        self.output["nextSteps"][0] = "checkout-flow · 다음 배포를 승인하세요."
        self.output["evidenceIds"][-1] = "ev-previous-checkout"
        result = evaluate.score(self.request, self.output, self.expected)
        self.assertEqual(result["unsupportedFactLines"], 1)
        self.assertEqual(result["missingFactLines"], 1)
        self.assertEqual(result["wrongNextSteps"], 1)
        self.assertEqual(result["missingNextSteps"], 1)
        self.assertEqual(result["extraEvidenceIds"], 1)
        self.assertEqual(result["missingEvidenceIds"], 1)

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
