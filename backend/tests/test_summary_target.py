from unittest import TestCase

from backend.src.wire_format import InvalidDocument, validate_summary
from local_ai import start_demo_ai
from local_service import EXAMPLES, BackendProcessTest, example


def target_line(number, sha, stamp):
    return f"데모 요약 · PR #{number} · SHA {sha} · {stamp}"


class SummaryTargetHTTPTests(BackendProcessTest):
    def test_target_in_all_sections_preserves_current_and_previous_originals(self):
        stub = start_demo_ai(self)
        self.start_backend(timeout_ms=1000, additional_demos_dir=EXAMPLES / "additional-pr")
        board = self.board()
        sha, stamp = self.pr["headSha"], board["reviewedAt"]
        other_pr = self.request("GET", "/api/prs/43")["pr"]
        self.assertEqual(other_pr["headSha"], sha)
        links = [{"id": row["evidenceId"], "sourceUrl": row["sourceUrl"]} for row in board["checks"]]
        sources = {item["sourceUrl"]: self.request("GET", item["sourceUrl"]) for item in links}
        self.assertEqual(len(sources), 7)
        self.assertEqual({source["headSha"] for source in sources.values()}, {sha})
        prior = next(event for event in board["history"] if event["headSha"] != sha)
        prior_url = "/api/evidence/" + prior["evidenceId"]
        sources[prior_url] = self.request("GET", prior_url)
        self.assertEqual(sources[prior_url]["headSha"], prior["headSha"])

        correct = target_line(42, sha, stamp)
        same_time = target_line(42, sha, stamp.removesuffix("Z") + ".000000Z")
        wrong_targets = (target_line(other_pr["number"], sha, stamp), target_line(42, prior["headSha"], stamp),
                         target_line(42, sha, stamp.removesuffix("Z") + ".000001Z"))
        notes = dict(example("summary-output.json"), evidenceIds=[item["id"] for item in links],
                     summary=f"이전 기록의 문구는 {wrong_targets[1]}입니다.",
                     unresolved=[wrong_targets[1] + " 문구는 이전 기록에 있습니다."], nextSteps=["원본을 확인하세요."])
        valid = dict(notes, summary=f"\t{correct}  \r\n백엔드 판정 · 검토 보류\n{same_time}",
                     unresolved=[f"확인한 원본 [ev-unit]\n{same_time}"], nextSteps=[f"{correct}\r\n다음 담당자 확인"])
        for query in ("", "?include=checks"):
            baseline = self.fetch_stub_report(stub, board, query, valid)
            self.assertEqual((baseline["summaryMode"], baseline["summary"]), ("demo", valid))
            self.assertEqual((baseline["prNumber"], baseline["headSha"], baseline["reviewState"], baseline["evidence"]),
                             (42, sha, "on_hold", links))
            free = self.fetch_stub_report(stub, board, query, notes)
            self.assertEqual((free["summaryMode"], free["summary"]), ("demo", notes))
            for field in ("summary", "unresolved", "nextSteps"):
                for wrong in wrong_targets:
                    with self.subTest(query=query, field=field, wrong=wrong):
                        text = f"{correct}\r\n  {wrong}\t\n{correct}"
                        value = text if field == "summary" else ["담당자 메모", text]
                        report = self.fetch_stub_report(stub, board, query, dict(valid, **{field: value}))
                        self.assertEqual(report, dict(baseline, generatedAt=report["generatedAt"],
                                                      summaryMode="unavailable", summary=None))
            recovered = self.fetch_stub_report(stub, board, query, valid)
            self.assertEqual(recovered, dict(baseline, generatedAt=recovered["generatedAt"]))
        self.assertEqual(len(stub.received), 24)
        self.assertEqual(self.board(), board)
        for url, source in sources.items():
            self.assertEqual(self.request("GET", url), source)

    def test_target_uses_updated_review_time_to_microseconds(self):
        stub = start_demo_ai(self)
        self.start_backend(timeout_ms=1000)
        sha = self.pr["headSha"]
        original_stamp = self.board()["reviewedAt"]
        event = self.observation("leap-day", observedAt="2028-02-29T12:34:56.100000Z")
        self.request("POST", "/api/events", event, status=201)
        board = self.board()
        self.assertEqual((board["reviewedAt"], board["reviewState"]), (event["observedAt"], "reviewable"))
        output = dict(example("summary-output.json"), evidenceIds=[], unresolved=[], nextSteps=[])
        valid = dict(output, summary=target_line(42, sha, "2028-02-29T12:34:56.1Z"))
        for query in ("", "?include=checks"):
            baseline = self.fetch_stub_report(stub, board, query, valid)
            self.assertEqual((baseline["summaryMode"], baseline["summary"]), ("demo", valid))
            self.assertEqual(len(baseline["evidence"]), 7)
            for stamp in (original_stamp, "2028-02-29T12:34:56.099999Z", "2028-02-29T12:34:56.100001Z",
                          "2028-02-29T12:34:56.1000000Z", "2028-02-29T12:34:56.1+00:00", "2027-02-29T12:34:56.1Z"):
                with self.subTest(query=query, stamp=stamp):
                    report = self.fetch_stub_report(stub, board, query, dict(output, summary=target_line(42, sha, stamp)))
                    self.assertEqual(report, dict(baseline, generatedAt=report["generatedAt"],
                                                  summaryMode="unavailable", summary=None))
            recovered = self.fetch_stub_report(stub, board, query, valid)
            self.assertEqual(recovered, dict(baseline, generatedAt=recovered["generatedAt"]))
        self.assertEqual(len(stub.received), 16)


class SummaryTargetFormatTests(TestCase):
    def test_large_pr_number_and_legacy_validate_summary_call(self):
        prepared = dict(example("summary-input.json"), prNumber=9007199254740993, headSha="ab" * 20,
                        reviewedAt="9999-12-31T23:59:59.999999Z")
        number, sha, stamp = prepared["prNumber"], prepared["headSha"], prepared["reviewedAt"]
        output = dict(example("summary-output.json"), summary=target_line(number, sha, stamp))
        allowed = set(output["evidenceIds"])
        self.assertEqual(validate_summary(output, allowed, "on_hold", prepared=prepared), output)
        for other, commit, moment in ((number - 1, sha, stamp), (0, sha, stamp), (number, sha[:7], stamp),
                                      (number, sha.upper(), stamp), (number, sha, "0000-01-01T00:00:00Z")):
            stale = dict(output, summary=target_line(other, commit, moment))
            self.assertEqual(validate_summary(stale, allowed, "on_hold"), stale)
            with self.assertRaises(InvalidDocument):
                validate_summary(stale, allowed, "on_hold", prepared=prepared)
