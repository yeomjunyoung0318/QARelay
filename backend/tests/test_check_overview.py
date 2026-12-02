import json
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Event
from unittest.mock import patch

from backend.src.evidence import read_evidence
from backend.src.ingest.event_store import event_from_row
from local_service import BACKEND, BackendProcessTest, check_row, example


def overview_from_board(board):
    document = dict(board)
    document["historyEventIds"] = [event["eventId"] for event in document.pop("history")]
    return document


class CheckOverviewTests(BackendProcessTest):
    def test_check_overview_contract_query_and_legacy_routes(self):
        self.start_backend(ai_enabled="0")
        board = self.board()
        expected = example("check-overview.json")
        self.assertEqual(overview_from_board(board), expected)
        matching = ("include=checks", "other=x&include=checks", "%69nclude=ch%65cks")
        fallback = ("include", "include=", "include=Checks", "other=checks", "include=other",
                    "include=checks&include=checks", "include=other&include=checks", "include=checks&include=")
        for query in matching:
            with self.subTest(query=query):
                self.assertEqual(self.response(self.board_url + "?" + query), (expected, []))
        for query in fallback:
            with self.subTest(query=query):
                self.assertEqual(self.response(self.board_url + "?" + query), (board, []))
        self.request("GET", "/api/prs/999?include=checks", status=404)
        self.request("GET", "/api/prs/invalid?include=checks", status=400)
        target = {"expectedHeadSha": board["pr"]["headSha"]}
        rerun, stamps, size = self.response_with_size(self.rerun_url + "?include=checks", "POST", body=target)
        after = self.board()
        event = self.demo["rerunEvents"][0]
        self.assertEqual((rerun, stamps), (overview_from_board(after), []))
        self.assertEqual(rerun["historyEventIds"], expected["historyEventIds"] + [event["eventId"]])
        self.assertEqual((len(rerun["historyEventIds"]), rerun["reviewState"], check_row(rerun)["evidenceId"]),
                         (9, "reviewable", event["evidenceId"]))
        self.assertEqual(self.response(self.board_url + "?include=checks"), (rerun, []))
        for query in matching:
            with self.subTest(post_query=query):
                self.assertEqual(self.request("POST", self.rerun_url + "?" + query, target), rerun)
        for query in fallback:
            with self.subTest(post_query=query):
                self.assertEqual(self.request("POST", self.rerun_url + "?" + query, {}), after)
        full, _, full_size = self.response_with_size(self.rerun_url, "POST")
        self.assertEqual(full["history"], [*board["history"], event])
        self.assertEqual(full, after)
        print(f"POST PR 42 board_bytes={full_size} overview_bytes={size} event_ids=9")

    def test_check_overview_empty_and_previous_only_ignore_same_sha_of_another_pr(self):
        other = dict(example("additional-pr/pr-43.json"), initialEvents=[], rerunEvents=[])
        folder = self.temp / "demos"
        folder.mkdir()
        (folder / "43.json").write_text(json.dumps(other), encoding="utf-8")
        stamp = "2031-01-01T00:00:00Z"
        path = "/api/prs/43"
        rerun = "/api/demo/prs/43/rerun?include=checks"
        target = {"expectedHeadSha": other["pr"]["headSha"]}
        old = self.observation("pr43-archive", prNumber=43, headSha="1" * 40)
        with (self.serving_relay(ai_enabled=False, additional_dir=folder),
              patch("backend.src.relay.utc_now", return_value=stamp)):
            empty, _ = self.response(path + "?include=checks")
            self.assertEqual(empty, overview_from_board(self.request("GET", path)))
            self.assertEqual((empty["historyEventIds"], empty["reviewedAt"], empty["reviewState"]),
                             ([], stamp, "on_hold"))
            self.assertEqual(empty["checks"], [dict(checkId="checkout-flow", required=True, status="not_run",
                                                    reason="missing_event", attempt=None, evidenceId=None, sourceUrl=None)])
            self.assertEqual(self.request("POST", rerun, target), empty)
            self.request("POST", "/api/events", old, status=201)
            prior_only, _ = self.response(path + "?include=checks")
            self.assertEqual(prior_only, dict(empty, historyEventIds=[old["eventId"]]))
            self.assertEqual(prior_only, overview_from_board(self.request("GET", path)))
            self.assertEqual(self.request("POST", rerun, target), prior_only)
            self.assertEqual(self.request("GET", self.board_url + "?include=checks"), example("check-overview.json"))

    def test_rerun_overview_collects_and_evaluates_once_per_success(self):
        path = self.rerun_url + "?include=checks"
        with (self.serving_relay(ai_enabled=False) as relay,
              patch.object(relay, "collect_events", wraps=relay.collect_events) as collect,
              patch.object(relay, "_evaluate_board", wraps=relay._evaluate_board) as evaluate):
            self.request("POST", path, {"expectedHeadSha": "a" * 40}, status=412)
            collect.assert_not_called()
            evaluate.assert_not_called()
            for attempt in ("first", "duplicate"):
                with self.subTest(attempt=attempt):
                    result = self.request("POST", path, {"expectedHeadSha": self.pr["headSha"]})
                    collect.assert_called_once_with(self.demo["rerunEvents"], "demo_rerun")
                    evaluate.assert_called_once_with(42, history_field="historyEventIds")
                    self.assertEqual((len(result["historyEventIds"]), result["reviewState"]), (9, "reviewable"))
                    collect.reset_mock()
                    evaluate.reset_mock()

    def test_check_overview_missing_and_invalid_originals_match_full_policy(self):
        self.start_backend(ai_enabled="0")
        ready = overview_from_board(self.rerun())
        self.assertEqual(ready["reviewState"], "reviewable")
        path = self.evidence_dir / "ev-unit.json"
        path.unlink()
        for reason, status in (("evidence_missing", 404), ("evidence_mismatch", 500)):
            with self.subTest(reason=reason):
                if reason == "evidence_mismatch":
                    path.write_bytes(b"{")
                self.request("GET", "/api/evidence/ev-unit", status=status)
                doc, _ = self.response(self.board_url + "?include=checks")
                self.assertEqual(doc, overview_from_board(self.board()))
                self.assertEqual((doc["reviewState"], doc["reviewedAt"], doc["historyEventIds"]),
                                 ("on_hold", ready["reviewedAt"], ready["historyEventIds"]))
                row = check_row(doc, "unit-tests")
                self.assertEqual((row["status"], row["reason"], row["evidenceId"], row["sourceUrl"]),
                                 ("unknown", reason, None, None))
        self.write_source(example("evidence/ev-unit.json"))
        self.assertEqual(self.request("GET", self.board_url + "?include=checks"), ready)

    def assert_overview_reads(self, relay, number, history_count, method):
        path = f"/api/prs/{number}" if method == "GET" else f"/api/demo/prs/{number}/rerun"
        board, _, full_size = self.response_with_size(path, method)
        target = {"expectedHeadSha": board["pr"]["headSha"]} if method == "POST" else None
        id_rows, event_rows = [], []
        connect = relay.events._connect

        def measure_row(cursor, values):
            row = sqlite3.Row(cursor, values)
            if row.keys() == ["eventId"]:
                id_rows.append(row["eventId"])
            else:
                event_rows.append(row["eventId"])
            return row

        def traced_connection():
            db = connect()
            db.row_factory = measure_row
            return db

        with (patch.object(relay.events, "_connect", new=traced_connection),
              patch("backend.src.ingest.event_store.event_from_row", wraps=event_from_row) as restore,
              patch("backend.src.relay.read_evidence", wraps=read_evidence) as original):
            overview, stamps, size = self.response_with_size(path + "?include=checks", method, body=target)
        self.assertEqual((overview, stamps), (overview_from_board(board), []))
        self.assertEqual(len(overview["historyEventIds"]), history_count)
        self.assertLess(size, full_size)
        self.assertEqual([row["status"] for row in overview["checks"]], ["passed", "passed", "failed", "skipped"])
        current_ids = [event["eventId"] for event in board["history"] if event["headSha"] == board["pr"]["headSha"]]
        self.assertEqual(id_rows, overview["historyEventIds"])
        self.assertEqual(event_rows, current_ids)
        self.assertEqual([call.args[0]["eventId"] for call in restore.call_args_list], current_ids)
        self.assertCountEqual([call.args[1] for call in original.call_args_list],
                              [row["evidenceId"] for row in overview["checks"]])
        print(f"{method} PR {number} board_bytes={full_size} overview_bytes={size} event_ids={history_count} "
              f"restored_events={restore.call_count} originals={original.call_count}")
        return board, overview, size

    def test_check_overview_large_http_body_reads_only_target_events_and_originals(self):
        fixture = BACKEND.parent / "tests/e2e/report_history_fixture.py"
        configs = self.temp / "demos"
        subprocess.run([sys.executable, str(fixture), str(self.evidence_dir), str(configs)], check=True, timeout=30)
        with self.serving_relay(ai_enabled=False, additional_dir=configs) as relay:
            for method in ("GET", "POST"):
                with self.subTest(method=method):
                    self.assert_overview_reads(relay, 49, 4, method)
                    board, overview, size = self.assert_overview_reads(relay, 48, 2052, method)
                    self.assertLessEqual(size, 48885)
            event = dict(board["history"][0], eventId="re39-previous-sha-after-open", attempt=2,
                         observedAt="2026-01-12T12:00:00Z")
            self.request("POST", "/api/events", event, status=201)
            target = {"expectedHeadSha": board["pr"]["headSha"]}
            path = "/api/demo/prs/48/rerun"
            rerun, _, full_size = self.response_with_size(path, "POST", body=target)
            self.assertEqual(rerun["history"], board["history"] + [event])
            updated = self.request("GET", "/api/prs/48?include=checks")
            self.assertEqual(updated, dict(overview, historyEventIds=overview["historyEventIds"] + [event["eventId"]]))
            self.assertEqual(updated, overview_from_board(rerun))
            compact, _, size = self.response_with_size(path + "?include=checks", "POST", body=target)
            self.assertEqual(compact, updated)
            print(f"POST PR 48 board_bytes={full_size} overview_bytes={size} event_ids=2053")
            self.assertEqual(rerun, self.request("GET", "/api/prs/48"))
            old_source = self.request("GET", "/api/evidence/ev-48-1-0-2")
            self.assertEqual((old_source["prNumber"], old_source["headSha"]), (48, event["headSha"]))

    def collect_between_overview_reads(self, relay, method, path, new, body=None):
        before_rows, proceed = Event(), Event()
        resumed_after_commit = []
        # 임시 DB의 읽기가 열린 채로 다른 HTTP 수집의 커밋까지 완료되게 한다.
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode=WAL").fetchone(), ("wal",))
        connect = relay.events._connect

        def trace(statement):
            if statement.startswith("SELECT * FROM check_events WHERE prNumber = "):
                before_rows.set()
                resumed_after_commit.append(proceed.wait(5))

        def traced_connection():
            db = connect()
            db.set_trace_callback(trace)
            return db

        with (ThreadPoolExecutor(max_workers=1) as client,
              patch.object(relay.events, "_connect", new=traced_connection)):
            pending = client.submit(self.request, method, path, body)
            try:
                self.assertTrue(before_rows.wait(5), "현재 SHA 조회가 시작되지 않았습니다.")
                self.request("POST", "/api/events", new, status=201)
            finally:
                proceed.set()
            observed = pending.result(timeout=5)
            self.assertEqual(resumed_after_commit, [True])
            return observed

    def test_check_overview_concurrent_commit_between_reads_uses_one_snapshot(self):
        path = self.board_url + "?include=checks"
        new = self.observation("after-id-read", observedAt="2026-01-12T13:00:00.123400Z")
        with self.serving_relay(ai_enabled=False) as relay:
            first = self.request("GET", path)
            self.assertEqual(self.collect_between_overview_reads(relay, "GET", path, new), first)
            updated = self.request("GET", path)
            self.assertEqual(updated, overview_from_board(self.board()))
            self.assertEqual(updated["historyEventIds"], first["historyEventIds"] + [new["eventId"]])
            self.assertEqual((first["reviewState"], updated["reviewState"], updated["reviewedAt"]),
                             ("on_hold", "reviewable", new["observedAt"]))
            self.assertEqual(check_row(updated)["sourceUrl"], "/api/evidence/" + new["evidenceId"])

    def test_rerun_overview_concurrent_event_preserves_post_collection_snapshot(self):
        path = self.rerun_url + "?include=checks"
        target = {"expectedHeadSha": self.pr["headSha"]}
        rerun = self.demo["rerunEvents"][0]
        new = self.observation("after-rerun-id-read", attempt=3, status="failed", observedAt="2026-01-12T13:00:00Z")
        with self.serving_relay(ai_enabled=False) as relay:
            first = self.collect_between_overview_reads(relay, "POST", path, new, target)
            self.assertEqual(first["historyEventIds"], [e["eventId"] for e in [*self.demo["initialEvents"], rerun]])
            self.assertEqual((first["reviewState"], first["reviewedAt"], check_row(first)["evidenceId"]),
                             ("reviewable", rerun["observedAt"], rerun["evidenceId"]))
            updated = self.request("GET", self.board_url + "?include=checks")
            self.assertEqual(updated, overview_from_board(self.board()))
            self.assertEqual(updated["historyEventIds"], [*first["historyEventIds"], new["eventId"]])
            self.assertEqual((updated["reviewState"], updated["reviewedAt"], check_row(updated)["status"],
                              check_row(updated)["evidenceId"]), ("on_hold", new["observedAt"], "failed", new["evidenceId"]))
