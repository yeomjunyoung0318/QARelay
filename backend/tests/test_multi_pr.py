import json
import os
import shutil
import subprocess
import sys
from copy import deepcopy
from dataclasses import replace

from backend.src.ingest.event_store import EventConflict, EventStore
from backend.src.relay import Relay
from backend.src.settings import Settings
from backend.src.wire_format import InvalidDocument
from local_ai import start_demo_ai
from local_service import BACKEND, EXAMPLES, BackendProcessTest, check_row, example


class MultiPRTests(BackendProcessTest):
    def setUp(self):
        super().setUp()
        self.directory = self.temp / "demos"
        self.directory.mkdir()
        self.demo43 = example("additional-pr/pr-43.json")
        self.config = self.directory / "43.json"
        shutil.copyfile(EXAMPLES / "additional-pr/pr-43.json", self.config)
        self.settings = Settings(self.port, self.db_path, self.evidence_dir, "127.0.0.1",
                                 self.ai_port, ai_timeout=1, additional_demos_dir=self.directory)

    def write_demo(self, document, name="43.json"):
        (self.directory / name).write_text(json.dumps(document), encoding="utf-8")

    def assert_report_for_board(self, stub, board):
        number = board["pr"]["number"]
        current = {row["evidenceId"] for row in board["checks"] if row["evidenceId"]}
        reply = dict(example("summary-output.json"), summary=f"데모 PR {number}", evidenceIds=sorted(current),
                     unresolved=[], nextSteps=[f"원본 확인 [{source}]" for source in sorted(current)])
        stub.body = json.dumps(reply).encode()
        report = self.request("GET", f"/api/prs/{number}/handoff")
        self.assertEqual((report["prNumber"], report["headSha"], report["reviewState"]),
                         (number, board["pr"]["headSha"], board["reviewState"]))
        self.assertEqual(report["summaryMode"], "demo")
        self.assertEqual(report["summary"], reply)
        self.assertCountEqual(report["summary"]["evidenceIds"], current)
        self.assertCountEqual([item["id"] for item in report["evidence"]], current)
        self.assertCountEqual(report["scope"], [row["checkId"] for row in board["checks"]])
        prepared = stub.received[-1][1]
        self.assertEqual(prepared["prNumber"], number)
        self.assertCountEqual([row["evidenceId"] for row in prepared["checks"] if row["evidenceId"]], current)
        for item in report["evidence"]:
            source = self.request("GET", item["sourceUrl"])
            self.assertEqual((source["prNumber"], source["id"], source["headSha"]),
                             (number, item["id"], report["headSha"]))

    def test_same_sha_and_check_keep_boards_reruns_sources_and_citations_separate(self):
        stub = start_demo_ai(self)
        self.start_backend(additional_demos_dir=self.directory)
        self.assertEqual(self.request("GET", "/api/prs")["prs"], [self.pr, self.demo43["pr"]])
        first = self.board()
        other = self.request("GET", "/api/prs/43")
        self.assertEqual(first["pr"]["headSha"], other["pr"]["headSha"])
        self.assertEqual((first["reviewState"], other["reviewState"]), ("on_hold", "reviewable"))
        self.assertEqual((check_row(first)["status"], check_row(other)["status"]), ("environment_blocked", "passed"))
        self.assertEqual((len(first["history"]), len(other["history"])), (8, 1))
        self.assert_report_for_board(stub, first)
        self.assert_report_for_board(stub, other)

        other = self.request("POST", "/api/demo/prs/43/rerun")
        self.assertEqual((check_row(other)["status"], other["reviewState"]), ("failed", "on_hold"))
        self.assertEqual(self.board(), first)
        first = self.rerun()
        self.assertEqual(first["reviewState"], "reviewable")
        self.assertEqual(self.rerun(), first)
        self.assertEqual(self.request("POST", "/api/demo/prs/43/rerun", {}), other)
        self.assertEqual((len(first["history"]), len(other["history"])), (9, 2))
        self.assertEqual({e["prNumber"] for e in first["history"]}, {42})
        self.assertEqual({e["prNumber"] for e in other["history"]}, {43})
        self.assert_report_for_board(stub, first)
        self.assert_report_for_board(stub, other)
        self.stop_backend()
        self.start_backend(additional_demos_dir=self.directory)
        self.assertEqual(self.board(), first)
        self.assertEqual(self.request("GET", "/api/prs/43"), other)

    def test_collection_conflicts_and_foreign_evidence_cannot_change_other_pr(self):
        stub = start_demo_ai(self)
        self.start_backend(additional_demos_dir=self.directory)
        first = self.board()
        rerun43 = self.demo43["rerunEvents"][0]
        self.request("POST", "/api/events", dict(rerun43, prNumber=42), status=409)
        self.assertEqual(self.board(), first)
        self.request("POST", "/api/events", rerun43, status=201)
        self.assertEqual(self.request("POST", "/api/events", rerun43)["result"], "duplicate")
        self.request("POST", "/api/events", dict(rerun43, prNumber=42), status=409)
        unit42 = next(e for e in first["history"] if e["checkId"] == "unit-tests")
        self.request("POST", "/api/events", dict(unit42, prNumber=43, eventId="pr43-unit"), status=201)
        other = self.request("GET", "/api/prs/43")
        row = check_row(other, "unit-tests")
        self.assertEqual((row["status"], row["reason"], row["sourceUrl"]), ("unknown", "evidence_mismatch", None))
        self.assertIsNone(row["evidenceId"])
        self.assert_report_for_board(stub, other)
        stub.body = json.dumps(dict(example("summary-output.json"), evidenceIds=["ev-unit"], nextSteps=[])).encode()
        self.assertEqual(self.request("GET", "/api/prs/43/handoff")["summaryMode"], "unavailable")
        self.assertEqual(self.board(), first)

    def test_single_db_expands_and_unregistered_pr_remains_hidden(self):
        self.start_backend()
        original = self.rerun()
        self.stop_backend()
        self.start_backend(additional_demos_dir=self.directory)
        self.assertEqual(self.board(), original)
        other = self.request("POST", "/api/demo/prs/43/rerun")
        self.stop_backend()
        self.start_backend()
        self.assertEqual(self.board(), original)
        self.assertEqual(self.request("GET", "/api/prs")["prs"], [self.pr])
        for path in ("/api/prs/43", "/api/prs/43/handoff", "/api/evidence/ev-pr43-checkout-failed"):
            self.request("GET", path, status=404)
        self.request("POST", "/api/demo/prs/43/rerun", {}, status=404)
        self.request("POST", "/api/events", self.demo43["rerunEvents"][0], status=404)
        self.stop_backend()
        self.start_backend(additional_demos_dir=self.directory)
        self.assertEqual(self.request("GET", "/api/prs/43"), other)

    def test_default_first_then_numeric_order_empty_arrays_and_shallow_discovery(self):
        folder = self.temp / "additional"
        folder.mkdir()
        self.start_backend(additional_demos_dir=folder)
        self.assertEqual(self.request("GET", "/api/prs")["prs"], [self.pr])
        self.stop_backend()
        for name, number in (("a.json", 101), ("b.json", 7)):
            demo = dict(self.demo43, pr=dict(self.demo43["pr"], number=number), initialEvents=[], rerunEvents=[])
            (folder / name).write_text(json.dumps(demo), encoding="utf-8")
        (folder / "nested.json").mkdir()
        (folder / "nested.json/pr.json").write_text("invalid", encoding="utf-8")
        (folder / "notes.txt").write_text("invalid", encoding="utf-8")
        self.start_backend(additional_demos_dir=folder)
        self.assertEqual([p["number"] for p in self.request("GET", "/api/prs")["prs"]], [42, 7, 101])
        empty = self.request("POST", "/api/demo/prs/7/rerun")
        self.assertEqual((empty["reviewState"], empty["history"], check_row(empty)["reason"]),
                         ("on_hold", [], "missing_event"))

    def test_out_of_order_seeds_and_prior_sha_stay_in_their_pr_history(self):
        first = self.demo43["initialEvents"][0]
        latest = self.demo43["rerunEvents"][0]
        old_sha = dict(first, eventId="earlier-sha-43", headSha="1" * 40, attempt=8, evidenceId=None)
        history = [latest, first, old_sha]
        self.write_demo(dict(self.demo43, initialEvents=history, rerunEvents=[]))
        self.start_backend(additional_demos_dir=self.directory)
        board = self.request("GET", "/api/prs/43")
        self.assertEqual(board["history"], history)
        row = check_row(board)
        self.assertEqual((board["reviewState"], row["status"], row["evidenceId"]),
                         ("on_hold", "failed", latest["evidenceId"]))
        self.assertEqual(self.board()["history"], self.demo["initialEvents"])

    def test_invalid_configurations_fail_before_db_creation(self):
        event = self.demo43["initialEvents"][0]
        rerun = self.demo43["rerunEvents"][0]
        duplicate_pr = dict(self.demo, initialEvents=[], rerunEvents=[])
        duplicate_id = dict(event, eventId=self.demo["initialEvents"][0]["eventId"])
        for change in (
            None, {}, dict(self.demo43, schemaVersion=True), dict(self.demo43, schemaVersion=2),
            dict(self.demo43, extra=0), dict(self.demo43, initialEvents={}), dict(self.demo43, rerunEvents=""),
            dict(self.demo43, pr=dict(self.demo43["pr"], number=False)),
            dict(self.demo43, initialEvents=[dict(event, prNumber=42)]),
            dict(self.demo43, rerunEvents=[dict(rerun, prNumber=42)]),
            dict(self.demo43, initialEvents=[dict(event, status="unobserved")]), duplicate_pr,
            dict(self.demo43, initialEvents=[duplicate_id]),
            dict(self.demo43, rerunEvents=[event]),
            dict(self.demo43, rerunEvents=[dict(rerun, eventId=event["eventId"])]),
            dict(self.demo43, rerunEvents=[dict(event, eventId="same-position")]),
        ):
            with self.subTest(change=change):
                self.write_demo(change)
                with self.assertRaises(InvalidDocument):
                    Relay(self.settings)
                self.assertFalse(self.db_path.exists())

    def test_explicit_missing_directory_and_invalid_json_fail_at_entry_point(self):
        self.config.write_bytes(b"{")
        for path in (self.temp / "missing", self.config, self.directory):
            with self.subTest(path=path):
                self.assertIn("백엔드 시작 실패", self.startup_error(path))
                self.assertFalse(self.db_path.exists())

    def startup_error(self, path):
        env = dict(os.environ, QA_ADDITIONAL_DEMOS_DIR=str(path), QA_DB_PATH=str(self.db_path),
                   PYTHONIOENCODING="utf-8", QA_BACKEND_PORT=str(self.port))
        result = subprocess.run([sys.executable, str(BACKEND / "server.py")], env=env, cwd=self.temp,
                                capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 1)
        return result.stderr.decode("utf-8")

    def test_persisted_position_conflict_aborts_startup_and_keeps_both_histories(self):
        self.write_demo(dict(self.demo43, initialEvents=[], rerunEvents=[]))
        self.start_backend(additional_demos_dir=self.directory)
        occupied = dict(self.demo43["rerunEvents"][0], eventId="already-collected")
        self.request("POST", "/api/events", occupied, status=201)
        expected = [self.board()["history"], self.request("GET", "/api/prs/43")["history"]]
        self.stop_backend()
        self.write_demo(self.demo43)
        self.assertIn("같은 검사 시도와 순번", self.startup_error(self.directory))
        store = EventStore(self.db_path)
        self.assertEqual([store.history(42), store.history(43)], expected)

    def test_db_conflict_in_seed_or_pending_rerun_rolls_back_every_new_seed(self):
        for group in ("initialEvents", "rerunEvents"):
            with self.subTest(group=group):
                path = self.temp / (group + ".sqlite3")
                single = Relay(replace(self.settings, db_path=path, additional_demos_dir=None))
                future_id = self.demo43[group][0]["eventId"]
                occupied = dict(self.demo["initialEvents"][0], eventId=future_id, checkId="persisted-check")
                single.collect(occupied)
                before = single.board(42)
                config = deepcopy(self.demo43)
                config["initialEvents"].insert(0, dict(config["initialEvents"][0], eventId="new-first", checkId="extra"))
                self.write_demo(config)
                with self.assertRaises(EventConflict):
                    Relay(replace(self.settings, db_path=path))
                self.assertEqual(EventStore(path).history(43), [])
                self.assertEqual(single.board(42), before)
