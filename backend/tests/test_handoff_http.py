import json
import time
from datetime import UTC, datetime

from backend.src.wire_format import validate_summary
from local_ai import running_ai_process, start_demo_ai
from local_service import BackendProcessTest, check_row, example


class HandoffHTTPTests(BackendProcessTest):
    def assert_unavailable(self, handoff):
        expected = example("handoff.json")
        self.assertEqual((handoff["summaryMode"], handoff["summary"]), ("unavailable", None))
        for field in ("reviewState", "prNumber", "headSha"):
            self.assertEqual(handoff[field], expected[field], field)
        for field in ("scope", "unverified", "evidence"):
            self.assertCountEqual(handoff[field], expected[field], field)

    def fetch_stub_report(self, stub, board, query, output):
        stub.body = json.dumps(output).encode("utf-8")
        before = len(stub.received)
        document, reviewed_at = self.response(self.board_url + "/handoff" + query)
        self.assertEqual((len(stub.received), stub.connections), (before + 1, before + 1))
        path, prepared = stub.received[-1]
        self.assertEqual(path, "/v1/summaries")
        self.assertEqual((prepared["prNumber"], prepared["headSha"], prepared["reviewState"], prepared["reviewedAt"]),
                         (board["pr"]["number"], board["pr"]["headSha"], board["reviewState"], board["reviewedAt"]))
        self.assertCountEqual([(row["checkId"], row["evidenceId"]) for row in prepared["checks"]],
                              [(row["checkId"], row["evidenceId"]) for row in board["checks"]])
        self.assertEqual(reviewed_at, [board["reviewedAt"]])
        if query:
            self.assertEqual(document["checks"], board["checks"])
            return document["report"]
        return document

    def test_demo_summary_only_receives_contract_projection(self):
        stub = start_demo_ai(self)
        self.start_backend()
        source = example("evidence/ev-unit.json")
        source["message"] = "합성 원본 전용 문구와 https://example.invalid/demo 안내"
        self.write_source(source)
        before = datetime.now(UTC)
        report = self.handoff()
        self.assertEqual(len(stub.received), 1)
        self.assertEqual(stub.traceparents, [[]])
        path, received = stub.received[0]
        expected = example("summary-input.json")
        self.assertEqual(path, "/v1/summaries")
        self.assertCountEqual(received["checks"], expected["checks"])
        self.assertEqual(received, dict(expected, checks=received["checks"]))
        generated = datetime.fromisoformat(report["generatedAt"])
        self.assertLessEqual(before, generated)
        self.assertLessEqual(generated, datetime.now(UTC))
        expected_report = example("handoff.json")
        for field in ("scope", "unverified", "evidence"):
            self.assertCountEqual(report[field], expected_report[field])
            expected_report[field] = report[field]
        self.assertEqual(report, dict(expected_report, generatedAt=report["generatedAt"]))
        self.assertEqual(self.request("GET", "/api/evidence/ev-unit")["message"], source["message"])

    def test_connection_refusal_preserves_policy_and_links_even_after_rerun(self):
        self.start_backend()
        self.assert_unavailable(self.handoff())
        board = self.rerun()
        report = self.handoff()
        self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))
        self.assertEqual((report["reviewState"], board["reviewState"]), ("reviewable", "reviewable"))
        self.assertEqual({item["id"] for item in report["evidence"]}, {row["evidenceId"] for row in board["checks"]})
        for item in report["evidence"]:
            self.assertEqual(self.request("GET", item["sourceUrl"])["id"], item["id"])

    def test_invalid_citations_and_response_format_leave_report_usable(self):
        stub = start_demo_ai(self)
        self.start_backend()
        valid = example("summary-output.json")
        for change in [
            {"evidenceIds": ["ev-previous-checkout"]}, {"evidenceIds": ["ev-unlisted"]},
            {"evidenceIds": ["ev-unit", "ev-unit"]}, {"evidenceIds": [None]},
            {"schemaVersion": True}, {"mode": "other"}, {"reviewState": "reviewable"},
            {"summary": ""}, {"nextSteps": [""]}, {"unresolved": {}},
        ]:
            with self.subTest(change=change):
                stub.body = json.dumps(dict(valid, **change)).encode("utf-8")
                self.assert_unavailable(self.handoff())
        stub.body = b"invalid json"
        self.assert_unavailable(self.handoff())
        stub.body = json.dumps(valid).encode("utf-8")
        stub.missing_bytes = 12
        self.assert_unavailable(self.handoff())
        stub.missing_bytes = 0
        stub.status = 503
        self.assert_unavailable(self.handoff())

    def test_summary_citations_in_each_section_and_next_request_recovery(self):
        stub = start_demo_ai(self)
        self.start_backend()
        board = self.board()
        current_ids = [row["evidenceId"] for row in board["checks"]]
        self.assertIn("ev-visual", current_ids)
        previous = self.request("GET", "/api/evidence/ev-previous-checkout")
        self.assertEqual(previous["prNumber"], self.pr["number"])
        self.assertNotEqual(previous["headSha"], self.pr["headSha"])
        self.assertNotIn(previous["id"], current_ids)
        legacy = example("summary-output.json")
        repeated = dict(legacy, summary="단위 검사 통과 [ev-unit]. 원본 [ev-unit].",
                        unresolved=["보고서 검사 실패 [ev-report]."],
                        nextSteps=["단위 검사 원본 확인 [ev-unit]."], evidenceIds=["ev-unit", "ev-report"])

        for query in ("", "?include=checks"):
            for field in ("summary", "unresolved", "nextSteps"):
                for citation in (previous["id"], "ev-visual", " ev-unit "):
                    with self.subTest(query=query, field=field, citation=citation):
                        declared = [item for item in current_ids if item != citation]
                        lines = ["단위 검사 통과 [ev-unit].", f"원본 확인 [{citation}]."]
                        value = " ".join(lines) if field == "summary" else lines
                        output = dict(legacy, evidenceIds=declared, **{field: value})
                        self.assert_unavailable(self.fetch_stub_report(stub, board, query, output))
            for output in (repeated, legacy):
                with self.subTest(query=query, summary=output["summary"]):
                    report = self.fetch_stub_report(stub, board, query, output)
                    self.assertEqual((report["summaryMode"], report["summary"]), ("demo", output))

        for item in example("handoff.json")["evidence"]:
            source = self.request("GET", item["sourceUrl"])
            self.assertEqual((source["id"], source["prNumber"], source["headSha"]),
                             (item["id"], self.pr["number"], self.pr["headSha"]))

    def test_check_line_citations_in_all_sections_of_both_reports(self):
        stub = start_demo_ai(self)
        self.start_backend()
        board = self.board()
        unit = check_row(board, "unit-tests")
        checkout = check_row(board, "checkout-flow")
        self.assertEqual((unit["status"], unit["evidenceId"]), ("passed", "ev-unit"))
        self.assertEqual((checkout["status"], checkout["evidenceId"]), ("environment_blocked", "ev-checkout-blocked"))
        evidence = [{"id": row["evidenceId"], "sourceUrl": row["sourceUrl"]} for row in board["checks"]]
        self.assertEqual(len(evidence), 7)
        for row in board["checks"]:
            source = self.request("GET", row["sourceUrl"])
            self.assertEqual((source["checkId"], source["id"], source["headSha"]),
                             (row["checkId"], row["evidenceId"], self.pr["headSha"]))

        legacy = example("summary-output.json")
        general = "메모에 나온 필수 검사 unit-tests · 원본 [ev-unit]과 [ev-checkout-blocked]를 함께 확인."
        correct = dict(legacy, evidenceIds=[item["id"] for item in evidence],
                       summary=f"\t필수 검사 unit-tests · 통과 [ev-unit] [ev-unit]  \r\n{general}",
                       unresolved=["다시 볼 항목\n  선택 검사 report-format · 실패 [ev-report]  "],
                       nextSteps=["필수 검사 unit-tests · 확인 [ev-unit]\r\n선택 검사 not-in-scope · 인용 없음"])
        cases = (
            ("summary", "필수 검사 unit-tests · 통과 [ev-checkout-blocked]"),
            ("unresolved", "선택 검사 report-format · 확인 [ev-report] [ev-unit]"),
            ("nextSteps", "필수\t검사   unit-tests  ·  확인 [ev-checkout-blocked]"),
            ("summary", "선택 검사 not-in-scope · 확인 [ev-unit]"),
        )
        for query in ("", "?include=checks"):
            baseline = self.fetch_stub_report(stub, board, query, legacy)
            self.assertEqual((baseline["summaryMode"], baseline["summary"]), ("demo", legacy))
            self.assertCountEqual(baseline["evidence"], evidence)
            for field, line in cases:
                with self.subTest(query=query, field=field, line=line):
                    text = f"{general}\r\n\t{line}  \n일반 설명 [ev-report]."
                    value = text if field == "summary" else [general, text]
                    report = self.fetch_stub_report(stub, board, query, dict(correct, **{field: value}))
                    self.assert_unavailable(report)
                    self.assertEqual(report, dict(baseline, generatedAt=report["generatedAt"],
                                                  summaryMode="unavailable", summary=None))
            restored = self.fetch_stub_report(stub, board, query, correct)
            self.assertEqual(restored, dict(baseline, generatedAt=restored["generatedAt"], summary=correct))
        self.assertEqual(len(stub.received), 12)

    def test_check_line_citation_when_a_check_loses_its_evidence(self):
        stub = start_demo_ai(self)
        self.start_backend()
        board = self.board()
        legacy = example("summary-output.json")
        initial = dict(legacy, summary="선택 검사 visual · 대기 [ev-visual]", evidenceIds=["ev-visual"])
        for query in ("", "?include=checks"):
            report = self.fetch_stub_report(stub, board, query, initial)
            self.assertEqual((report["summaryMode"], report["summary"]), ("demo", initial))

        event = next(event for event in self.demo["initialEvents"] if event["checkId"] == "visual")
        self.request("POST", "/api/events", dict(event, eventId="event-visual-no-original", attempt=2,
                                                evidenceId=None), status=201)
        updated = self.board()
        self.assertEqual(updated["pr"]["headSha"], board["pr"]["headSha"])
        self.assertIsNone(check_row(updated, "visual")["evidenceId"])
        uncited = dict(legacy, nextSteps=["선택 검사 visual · 현재 원본 없음"])
        for query in ("", "?include=checks"):
            with self.subTest(query=query):
                wrong = dict(legacy, nextSteps=["선택 검사 visual · 원본 [ev-unit]"])
                report = self.fetch_stub_report(stub, updated, query, wrong)
                restored = self.fetch_stub_report(stub, updated, query, uncited)
                self.assertEqual((restored["summaryMode"], restored["summary"]), ("demo", uncited))
                self.assertEqual(report, dict(restored, generatedAt=report["generatedAt"],
                                              summaryMode="unavailable", summary=None))
                self.assertCountEqual([item["id"] for item in report["evidence"]],
                                      [row["evidenceId"] for row in updated["checks"] if row["evidenceId"]])
                self.assertEqual(len(report["evidence"]), 6)
        self.assertEqual(len(stub.received), 6)

    def test_check_line_citation_legacy_python_arguments(self):
        summary = dict(example("summary-output.json"), summary="필수 검사 unit-tests · 통과 [ev-unit]")
        self.assertEqual(validate_summary(summary, set(summary["evidenceIds"]), "on_hold"), summary)

    def test_summary_review_statements_on_hold_then_reviewable_in_both_reports(self):
        stub = start_demo_ai(self)
        self.start_backend()
        held = "백엔드 판정 · 검토 보류"
        ready = "백엔드 판정 · 검토 가능"
        for state, correct, opposite in (("on_hold", held, ready), ("reviewable", ready, held)):
            board = self.board() if state == "on_hold" else self.rerun()
            self.assertEqual(board["reviewState"], state)
            evidence = [{"id": row["evidenceId"], "sourceUrl": row["sourceUrl"]} for row in board["checks"]]
            self.assertEqual(len(evidence), 7)
            for item in evidence:
                source = self.request("GET", item["sourceUrl"])
                self.assertEqual((source["id"], source["prNumber"], source["headSha"]),
                                 (item["id"], self.pr["number"], self.pr["headSha"]))

            notes = dict(example("summary-output.json"), evidenceIds=[item["id"] for item in evidence],
                         summary=f"담당자 메모에 {opposite} 문구가 있습니다. [ev-unit]",
                         unresolved=["선택 검사 확인 [ev-report]."], nextSteps=["원본을 확인하세요."])
            matching = dict(notes, summary=f"검사 원본 [ev-unit]\r\n  {correct}  \r\n{correct}",
                            unresolved=[f"선택 검사 [ev-report]\n\t{correct}"],
                            nextSteps=[f"{correct}\r\n원본을 확인하세요."])
            for query in ("", "?include=checks"):
                baseline = self.fetch_stub_report(stub, board, query, notes)
                self.assertEqual((baseline["summaryMode"], baseline["summary"]), ("demo", notes))
                self.assertEqual((baseline["prNumber"], baseline["headSha"], baseline["reviewState"]),
                                 (self.pr["number"], self.pr["headSha"], state))
                self.assertCountEqual(baseline["evidence"], evidence)
                for field, statement in (("summary", opposite), ("unresolved", opposite), ("nextSteps", opposite),
                                         ("summary", correct + " 예정 [ev-unit]")):
                    with self.subTest(state=state, query=query, field=field, statement=statement):
                        text = f"{correct}\n검사 원본 [ev-unit]\r\n\t{statement}  \r\n"
                        value = text if field == "summary" else ["원본 확인 [ev-report].", text]
                        report = self.fetch_stub_report(stub, board, query, dict(matching, **{field: value}))
                        self.assertEqual(report, dict(baseline, generatedAt=report["generatedAt"],
                                                      summaryMode="unavailable", summary=None))
                restored = self.fetch_stub_report(stub, board, query, matching)
                self.assertEqual(restored, dict(baseline, generatedAt=restored["generatedAt"], summary=matching))
        self.assertEqual((stub.connections, len(stub.received)), (24, 24))

    def test_summary_citations_from_the_local_demo_in_both_report_formats(self):
        self.refused_socket.close()
        with running_ai_process(self):
            self.start_backend(timeout_ms=1000)
            plain = self.handoff()
            detailed = self.request("GET", self.board_url + "/handoff?include=checks")
        self.assertEqual(plain["summaryMode"], "demo")
        self.assertEqual(detailed["report"], dict(plain, generatedAt=detailed["report"]["generatedAt"]))
        self.assertCountEqual(plain["summary"]["evidenceIds"], [item["id"] for item in plain["evidence"]])
        self.assertIn("[ev-unit]", plain["summary"]["summary"])

    def test_timeout_covers_initial_silence_and_slow_stream(self):
        stub = start_demo_ai(self)
        self.start_backend(timeout_ms=150)
        for header_delay, chunk_delay in [(1.5, 0), (0, 0.05)]:
            with self.subTest(header_delay=header_delay, chunk_delay=chunk_delay):
                stub.header_delay, stub.chunk_delay = header_delay, chunk_delay
                start = time.monotonic()
                self.assert_unavailable(self.handoff())
                self.assertLess(time.monotonic() - start, 1)
                self.assertEqual(self.board()["reviewState"], "on_hold")

    def test_detailed_handoff_only_for_one_checks_value_on_the_report_route(self):
        self.start_backend(ai_enabled="0")
        path = self.board_url + "/handoff"
        plain = self.handoff()
        board = self.board()
        for query in ("unknown=checks", "include", "include=", "include=other", "include=Checks",
                      "include=checks&include=checks", "include=other&include=checks",
                      "include=checks&include=", "include&include=checks"):
            with self.subTest(query=query):
                doc = self.request("GET", path + "?" + query)
                self.assertEqual(doc, dict(plain, generatedAt=doc["generatedAt"]))
        for query in ("include=checks", "other=x&include=checks&other=y", "%69nclude=ch%65cks"):
            with self.subTest(query=query):
                doc = self.request("GET", path + "?" + query)
                self.assertEqual(set(doc), {"schemaVersion", "report", "checks"})
                self.assertEqual(doc["schemaVersion"], 1)
                self.assertEqual(doc["report"], dict(plain, generatedAt=doc["report"]["generatedAt"]))
                self.assertEqual(doc["checks"], board["checks"])
        for resource in ("/health", "/api/prs", "/api/evidence/ev-unit"):
            with self.subTest(resource=resource):
                self.assertEqual(self.request("GET", resource + "?include=checks"), self.request("GET", resource))
        self.assertEqual(self.request("POST", self.rerun_url + "?include=checks"), self.rerun())
        self.request("POST", path + "?include=checks", status=404)
        self.request("GET", "/api/prs/unknown/handoff?include=checks", status=400)
        self.request("GET", "/api/prs/999/handoff?include=checks", status=404)

    def test_detailed_handoff_pr46_failed_checks_and_a_missing_original_with_ai_disabled(self):
        expected = example("handoff-with-checks.json")
        report = expected["report"]
        rows = expected["checks"]
        pr = dict(self.pr, number=report["prNumber"], headSha=report["headSha"],
                  requiredChecks=[row["checkId"] for row in rows if row["required"]])
        events = [
            self.observation(f"pr46-{row['checkId']}", prNumber=pr["number"], headSha=pr["headSha"],
                             checkId=row["checkId"], attempt=row["attempt"], status=row["status"],
                             evidenceId=row["evidenceId"], observedAt=f"2026-01-12T09:{index:02d}:00Z")
            for index, row in enumerate(rows)
        ]
        folder = self.temp / "demos"
        folder.mkdir()
        (folder / "46.json").write_text(json.dumps(dict(self.demo, pr=pr, initialEvents=events, rerunEvents=[])),
                                        encoding="utf-8")
        stub = start_demo_ai(self)
        self.start_backend(ai_enabled="0", additional_demos_dir=folder)
        path = "/api/prs/46/handoff?include=checks"
        doc = self.request("GET", path)
        self.assertCountEqual(doc["checks"], rows)
        for field in ("scope", "unverified", "evidence"):
            self.assertCountEqual(doc["report"][field], report[field])
            report[field] = doc["report"][field]
        self.assertEqual(doc["report"], dict(report, generatedAt=doc["report"]["generatedAt"]))
        for row in doc["checks"]:
            source = self.request("GET", row["sourceUrl"])
            self.assertEqual((source["prNumber"], source["headSha"], source["checkId"], source["id"], source["status"]),
                             (pr["number"], pr["headSha"], row["checkId"], row["evidenceId"], row["status"]))

        checkout = next(event for event in events if event["checkId"] == "checkout-flow")
        missing = dict(checkout, eventId="event-missing-original", evidenceId="ev-missing-original", attempt=2)
        self.request("POST", "/api/events", missing, status=201)
        updated = self.request("GET", path)
        self.assertIn({"checkId": checkout["checkId"], "required": True, "status": "unknown",
                       "reason": "evidence_missing", "attempt": 2, "evidenceId": None, "sourceUrl": None},
                      updated["checks"])
        self.assertCountEqual(updated["report"]["scope"], report["scope"])
        self.assertEqual(updated["report"]["unverified"], [checkout["checkId"]])
        remaining = [item for item in report["evidence"] if item["id"] != checkout["evidenceId"]]
        self.assertCountEqual(updated["report"]["evidence"], remaining)
        self.assertEqual((updated["report"]["reviewState"], updated["report"]["summary"]), ("on_hold", None))
        self.assertEqual((stub.connections, len(stub.received)), (0, 0))
