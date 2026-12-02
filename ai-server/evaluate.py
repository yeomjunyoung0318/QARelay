import http.client
import json
import sys
from collections import Counter
from contextlib import closing
from pathlib import Path

from src.settings import HOST, configured_port


AI_ROOT = Path(__file__).resolve().parent


def load_cases():
    base = json.loads((AI_ROOT.parent / "contracts/examples/summary-input.json").read_text(encoding="utf-8"))
    cases = json.loads((AI_ROOT / "evaluation/cases.json").read_text(encoding="utf-8"))
    return [(case["id"], {**base, **case["overrides"]}, case["expected"]) for case in cases]


def score(request, output, expected):
    if output["mode"] != "demo" or output["schemaVersion"] != 1:
        raise ValueError("데모 v1 응답이 필요합니다.")
    summary = output["summary"].splitlines()
    unresolved = output["unresolved"]
    steps = output["nextSteps"]
    ids = output["evidenceIds"]
    for items in (unresolved, steps, ids):
        if not isinstance(items, list) or not all(isinstance(item, str) for item in items):
            raise ValueError("응답에 문자열 배열이 필요합니다.")

    review = f"백엔드 판정 · {expected['review']}"
    expected_summary = [
        f"데모 요약 · PR #{request['prNumber']} · SHA {request['headSha']} · {request['reviewedAt']}",
        review, expected["scope"], *expected["highlights"],
    ]
    extra_fact_lines = missing_fact_lines = 0
    for actual_lines, expected_lines in ((summary, expected_summary), (unresolved, expected["unresolved"])):
        actual_counts = Counter(actual_lines)
        expected_counts = Counter(expected_lines)
        extra_fact_lines += (actual_counts - expected_counts).total()
        missing_fact_lines += (expected_counts - actual_counts).total()
    review_lines = [line for line in summary + unresolved + steps if line.startswith("백엔드 판정")]
    return {
        "unsupportedFactLines": extra_fact_lines,
        "missingFactLines": missing_fact_lines,
        "wrongReview": int(review_lines != [review]),
        "wrongNextSteps": (Counter(steps) - Counter(expected["nextSteps"])).total(),
        "missingNextSteps": (Counter(expected["nextSteps"]) - Counter(steps)).total(),
        "extraEvidenceIds": (Counter(ids) - Counter(expected["evidenceIds"])).total(),
        "missingEvidenceIds": (Counter(expected["evidenceIds"]) - Counter(ids)).total(),
    }


def fetch_summary(port, request):
    body = json.dumps(request, ensure_ascii=False).encode("utf-8")
    with closing(http.client.HTTPConnection(HOST, port, timeout=3)) as connection:
        connection.request("POST", "/v1/summaries", body, {"Content-Type": "application/json; charset=utf-8"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError(f"HTTP {response.status}")
        return json.loads(response.read().decode("utf-8"))


def main():
    port = configured_port()
    cases = load_cases()
    totals = Counter()
    passed = failed = unmeasured = scored = 0
    fact_lines = expected_ids = expected_steps = 0
    for case_id, request, expected in cases:
        try:
            output = fetch_summary(port, request)
            metrics = score(request, output, expected)
        except (OSError, http.client.HTTPException) as error:
            unmeasured += 1
            print(f"{case_id} UNMEASURED ({type(error).__name__})")
            continue
        except (ValueError, TypeError, KeyError, AttributeError) as error:
            failed += 1
            print(f"{case_id} FAIL ({type(error).__name__})")
            continue
        scored += 1
        fact_lines += len(output["summary"].splitlines()) + len(output["unresolved"])
        expected_ids += len(expected["evidenceIds"])
        expected_steps += len(expected["nextSteps"])
        totals.update(metrics)
        if any(metrics.values()):
            failed += 1
            print(f"{case_id} FAIL {json.dumps(metrics)}")
        else:
            passed += 1
            print(f"{case_id} PASS")
    print(json.dumps({
        "mode": "demo", "cases": len(cases), "scored": scored, "passed": passed,
        "failed": failed, "unmeasured": unmeasured, "factLines": fact_lines, "expectedEvidenceIds": expected_ids,
        "expectedNextSteps": expected_steps, "errors": dict(totals),
    }))
    return int(passed != len(cases))


if __name__ == "__main__":
    sys.exit(main())
