from local_ai import start_demo_ai
from local_service import BackendProcessTest, check_row, example


class SummaryCheckStatusTests(BackendProcessTest):
    def test_seven_check_statuses_and_mismatches_in_each_report_section(self):
        stub = start_demo_ai(self)
        self.start_backend(timeout_ms=1000)
        board = self.board()
        self.assertEqual((board["reviewState"], board["reviewedAt"]), ("on_hold", "2026-01-12T10:06:00Z"))
        links = [{"id": row["evidenceId"], "sourceUrl": row["sourceUrl"]} for row in board["checks"]]
        self.assertEqual(len(links), 7)
        for row in board["checks"]:
            source = self.request("GET", row["sourceUrl"])
            self.assertEqual((source["prNumber"], source["headSha"], source["id"], source["checkId"], source["status"]),
                             (self.pr["number"], self.pr["headSha"], row["evidenceId"], row["checkId"], row["status"]))
            if row["checkId"] == "checkout-flow":
                self.assertEqual((source["status"], source["executed"]), ("environment_blocked", False))

        valid = dict(example("summary-output.json"), evidenceIds=[link["id"] for link in links],
                     summary=("\t필수 검사 unit-tests · 통과 [ev-unit][ev-unit]  \r\n"
                              "필수 검사 checkout-flow · 환경 차단 [ev-checkout-blocked]\n선택 검사 report-format · 실패"),
                     unresolved=["선택 검사 accessibility · 건너뜀 [ev-keyboard]\r\n선택 검사 browser-compat · 미실행"],
                     nextSteps=["선택 검사 visual · 결과 대기 중 [ev-visual] [ev-visual]",
                                "선택 검사 coverage · 결과를 알 수 없음 [ev-coverage]",
                                "필수 검사 checkout-flow · 원본에서 실패한 항목을 확인하세요. [ev-checkout-blocked]",
                                "필수 검사 checkout-flow · 기록상 미실행. 실행 근거가 없어 결과를 알 수 없음",
                                "필수 검사 checkout-flow · 통과 [ev-checkout-blocked] 여부를 확인하세요.",
                                "선택 검사 visual · [ev-visual] 미실행"])
        wrong_statements = (
            ("summary", "필수 검사 checkout-flow · 통과 [ev-checkout-blocked]"),
            ("unresolved", "필수 검사 unit-tests · 환경 차단"),
            ("nextSteps", "선택 검사 visual · 실패 [ev-visual][ev-visual]"),
            ("summary", "선택 검사 coverage · 건너뜀 [ev-coverage]"),
            ("unresolved", "선택 검사 accessibility · 미실행 [ev-keyboard]"),
            ("nextSteps", "선택 검사 browser-compat · 결과 대기 중 [ev-browser] [ev-browser]"),
            ("summary", "선택 검사 report-format · 결과를 알 수 없음 [ev-report]"),
            ("unresolved", "선택 검사 not-in-scope · 통과"),
        )
        for query in ("", "?include=checks"):
            baseline = self.fetch_stub_report(stub, board, query, valid)
            self.assertEqual((baseline["summaryMode"], baseline["summary"]), ("demo", valid))
            self.assertEqual((baseline["prNumber"], baseline["headSha"], baseline["reviewState"]),
                             (self.pr["number"], self.pr["headSha"], board["reviewState"]))
            self.assertCountEqual(baseline["evidence"], links)
            for field, statement in wrong_statements:
                with self.subTest(query=query, field=field, statement=statement):
                    text = f"이번 회차의 관찰\r\n  {statement}  \n일반 안내"
                    value = text if field == "summary" else ["현재 원본을 확인하세요.", text]
                    report = self.fetch_stub_report(stub, board, query, dict(valid, **{field: value}))
                    self.assertEqual(report["summaryMode"], "unavailable")
                    self.assertEqual(report, dict(baseline, generatedAt=report["generatedAt"],
                                                  summaryMode="unavailable", summary=None))
            stub.header_delay = 0.06
            restored = self.fetch_stub_report(stub, board, query, valid)
            self.assertEqual(restored, dict(baseline, generatedAt=restored["generatedAt"]))
            stub.header_delay = 0
        self.assertEqual(len(stub.received), 20)
        self.assertEqual(self.board(), board)

    def test_uncited_check_status_uses_each_new_observation_even_without_evidence(self):
        stub = start_demo_ai(self)
        self.start_backend()
        passed = dict(example("summary-output.json"), summary="필수 검사 checkout-flow · 통과",
                      unresolved=[], nextSteps=["같은 SHA의 원본을 확인하세요."], evidenceIds=[])
        unknown = dict(passed, summary="필수 검사 checkout-flow · 결과를 알 수 없음")
        before = self.board()
        for query in ("", "?include=checks"):
            report = self.fetch_stub_report(stub, before, query, passed)
            self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))

        after = self.rerun()
        self.assertEqual((after["pr"]["headSha"], after["reviewState"], check_row(after)["status"]),
                         (before["pr"]["headSha"], "reviewable", "passed"))
        for query in ("", "?include=checks"):
            report = self.fetch_stub_report(stub, after, query, passed)
            self.assertEqual((report["summaryMode"], report["summary"]), ("demo", passed))

        event = dict(self.demo["rerunEvents"][0], eventId="event-checkout-without-source", attempt=3,
                     evidenceId=None, observedAt="2026-01-12T12:00:00Z")
        self.request("POST", "/api/events", event, status=201)
        missing = self.board()
        row = check_row(missing)
        self.assertEqual((row["status"], row["evidenceId"], missing["reviewState"], missing["reviewedAt"]),
                         ("unknown", None, "on_hold", event["observedAt"]))
        for query in ("", "?include=checks"):
            report = self.fetch_stub_report(stub, missing, query, passed)
            restored = self.fetch_stub_report(stub, missing, query, unknown)
            self.assertEqual((restored["summaryMode"], restored["summary"]), ("demo", unknown))
            self.assertEqual(report, dict(restored, generatedAt=report["generatedAt"],
                                          summaryMode="unavailable", summary=None))
            self.assertEqual(len(report["evidence"]), 6)
        self.assertEqual(len(stub.received), 8)
