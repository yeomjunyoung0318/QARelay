import json
import sqlite3
import tracemalloc
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Event
from unittest.mock import patch

from backend.src.ingest.event_store import EventStore, event_from_row
from backend.src.relay import Relay
from backend.src.settings import Settings
from local_service import BackendProcessTest


CHECKS = ("unit-tests", "checkout-flow", "z-report", "a-keyboard")
FINAL_STATUSES = ("passed", "passed", "failed", "skipped")
FINAL_TIME = "2026-01-12T12:00:00Z"
LATER_TIME = "2026-01-12T12:01:00.123400Z"


def receipt_index_columns(db):
    return [row[2] for row in db.execute("PRAGMA index_info(check_events_by_pr_sha)")]


class ReportAttemptsTests(BackendProcessTest):
    def setUp(self):
        super().setUp()
        self.folder = self.temp / "demos"
        self.folder.mkdir()
        self.initial = {}
        self.finals = {}
        self.reruns = self.numeric_rerun_events()
        for number in (54, 55):
            pr = dict(self.pr, number=number, requiredChecks=list(CHECKS[:2]))
            winners = [
                self.observation(f"pr{number}-{check}", prNumber=number, checkId=check, attempt=513,
                                 status=status, executed=status != "skipped", observedAt=FINAL_TIME)
                for check, status in zip(CHECKS, FINAL_STATUSES)
            ]
            self.finals[number] = winners
            events = winners
            if number == 54:
                events = [
                    dict(winner, eventId=f"pending-{attempt}-{winner['checkId']}", evidenceId=None,
                         attempt=attempt, status="pending")
                    for attempt in range(1, 513) for winner in winners
                ]
                events[-4]["observedAt"] = LATER_TIME
                events[-3]["observedAt"] = "2026-01-12T12:01:00.1234Z"
                events.extend(reversed(winners))
            self.initial[number] = events
            config = dict(self.demo, pr=pr, initialEvents=events, rerunEvents=self.reruns if number == 54 else [])
            (self.folder / f"{number}.json").write_text(json.dumps(config), encoding="utf-8")

    def numeric_rerun_events(self):
        # 더 작은 숫자를 나중에 수신해도 최신 시도·순번과 그 원본을 유지해야 한다.
        events = []
        for check, rank in ((CHECKS[0], 10**30), ("new-optional", 10)):
            winner = self.observation(f"winner-{check}", prNumber=54, checkId=check, attempt=rank,
                                      sequence=rank, status="failed", observedAt=FINAL_TIME)
            events.extend([
                winner,
                dict(winner, eventId=f"smaller-sequence-{check}", sequence=rank - 1, evidenceId=None),
                dict(winner, eventId=f"smaller-attempt-{check}", attempt=rank - 1, sequence=rank + 1, evidenceId=None),
            ])
        return events

    def test_report_attempts_python_peak_after_seed(self):
        relay = Relay(Settings(self.port, self.db_path, self.evidence_dir, "127.0.0.1", self.ai_port,
                               ai_timeout=1, ai_enabled=False, additional_demos_dir=self.folder))
        for detailed in (False, True):
            with self.subTest(detailed=detailed):
                tracemalloc.start()
                try:
                    document, stamp = relay.handoff_with_reviewed_at(54, include_checks=detailed)
                    _, peak = tracemalloc.get_traced_memory()
                finally:
                    tracemalloc.stop()
                print(f"PR 54 include_checks={detailed} tracemalloc_peak_bytes={peak}")
                self.assertLessEqual(peak, 1_240_199 // 4)
                report = document["report"] if detailed else document
                self.assertEqual((report["scope"], stamp), (list(CHECKS), LATER_TIME))

    def test_report_attempts_http_history_order_and_restart(self):
        self.start_backend(ai_enabled="0", additional_demos_dir=self.folder)
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertEqual(receipt_index_columns(db), ["prNumber", "headSha"])
        for number in (54, 55):
            path = f"/api/prs/{number}"
            board, _ = self.response(path)
            self.assertEqual(board["history"], self.initial[number])
            self.assertEqual([row["status"] for row in board["checks"]], list(FINAL_STATUSES))
            for query in ("", "?include=checks"):
                with self.subTest(pr=number, query=query):
                    document, stamps = self.response(path + "/handoff" + query)
                    report = document["report"] if query else document
                    if query:
                        self.assertEqual(document["checks"], board["checks"])
                    self.assertEqual(stamps, [LATER_TIME if number == 54 else FINAL_TIME])
                    self.assertEqual(report["scope"], list(CHECKS))
                    self.assertEqual((report["prNumber"], report["headSha"], report["reviewState"]),
                                     (number, self.pr["headSha"], "reviewable"))
                    self.assertEqual((report["summaryMode"], report["summary"]), ("unavailable", None))
                    self.assertEqual([item["id"] for item in report["evidence"]],
                                     [event["evidenceId"] for event in self.finals[number]])

        rerun, _ = self.response("/api/demo/prs/54/rerun", method="POST")
        self.assertEqual(rerun["history"], self.initial[54] + self.reruns)
        self.stop_backend()
        self.start_backend(ai_enabled="0", additional_demos_dir=self.folder)
        self.assertEqual(self.response("/api/prs/54")[0], rerun)
        self.assertEqual(self.response("/api/demo/prs/54/rerun", method="POST")[0], rerun)
        document, stamps = self.response("/api/prs/54/handoff?include=checks")
        self.assertEqual(document["checks"], rerun["checks"])
        self.assertEqual((document["report"]["reviewState"], stamps), ("on_hold", [LATER_TIME]))
        rows = {row["checkId"]: row for row in document["checks"]}
        for check, rank in ((CHECKS[0], 10**30), ("new-optional", 10)):
            self.assertEqual((rows[check]["attempt"], rows[check]["evidenceId"]), (rank, f"ev-winner-{check}"))

    def test_pre_index_database_keeps_receipt_order_and_both_conflict_keys(self):
        archived = self.observation("pr54-old", prNumber=54, headSha="1" * 40)
        first, *later = self.initial[54]
        received = [first, *self.initial[55], archived, *later]
        self.db_path.parent.mkdir()
        with closing(sqlite3.connect(self.db_path)) as db, db:
            # 이전 버전의 테이블과 고유 제약만 가진 DB에 설정 밖의 관찰도 들어 있다.
            db.execute("""CREATE TABLE check_events (
                eventId TEXT PRIMARY KEY NOT NULL, prNumber TEXT NOT NULL, headSha TEXT NOT NULL,
                checkId TEXT NOT NULL, attempt TEXT NOT NULL, sequence TEXT NOT NULL,
                status TEXT NOT NULL, observedAt TEXT NOT NULL, evidenceId TEXT,
                UNIQUE (prNumber, headSha, checkId, attempt, sequence))""")
            self.assertEqual(receipt_index_columns(db), [])
        EventStore(self.db_path).collect(received)
        schema_versions = []
        for _ in range(2):
            self.start_backend(ai_enabled="0", additional_demos_dir=self.folder)
            with closing(sqlite3.connect(self.db_path)) as db:
                self.assertEqual(receipt_index_columns(db), ["prNumber", "headSha"])
                unique_keys = db.execute("""SELECT origin FROM pragma_index_list('check_events')
                                            WHERE "unique" = 1 ORDER BY origin""").fetchall()
                self.assertEqual(unique_keys, [("pk",), ("u",)])
                schema_versions.append(db.execute("PRAGMA schema_version").fetchone()[0])
                stored = db.execute("SELECT rowid, eventId FROM check_events WHERE prNumber IN ('54','55') ORDER BY rowid")
                self.assertEqual(list(stored), list(enumerate((event["eventId"] for event in received), 1)))
            board, _ = self.response("/api/prs/54")
            self.assertEqual(board["history"], [first, archived, *later])
            detail, stamps = self.response("/api/prs/54/handoff?include=checks")
            self.assertEqual((detail["checks"], stamps), (board["checks"], [LATER_TIME]))
            report = detail["report"]
            self.assertEqual((report["prNumber"], report["headSha"], report["reviewState"]),
                             (54, self.pr["headSha"], "reviewable"))
            self.assertEqual([item["id"] for item in report["evidence"]],
                             [event["evidenceId"] for event in self.finals[54]])
            source = self.request("GET", "/api/evidence/" + archived["evidenceId"])
            self.assertEqual((source["prNumber"], source["headSha"]), (54, archived["headSha"]))
            self.assertEqual(self.request("POST", "/api/events", archived)["result"], "duplicate")
            self.request("POST", "/api/events", dict(archived, status="failed"), status=409)
            self.request("POST", "/api/events", dict(archived, eventId="other-id"), status=409)
            self.stop_backend()
        self.assertEqual(schema_versions[0], schema_versions[1])

    def test_report_attempts_in_flight_use_one_snapshot(self):
        reading, inserting = Event(), Event()
        new = self.observation("during-read", prNumber=54, checkId=CHECKS[0], attempt=514, status="failed",
                               observedAt="2026-01-12T14:00:00Z")
        path = "/api/prs/54/handoff?include=checks"

        def restore(row):
            if row["eventId"] == self.initial[54][0]["eventId"]:
                reading.set()
                self.assertTrue(inserting.wait(5), "동시 INSERT가 시작되지 않았습니다.")
            return event_from_row(row)

        def trace(statement):
            if statement.lstrip().startswith("INSERT INTO check_events"):
                inserting.set()

        with self.serving_relay(ai_enabled=False, additional_dir=self.folder) as relay:
            connect = relay.events._connect

            def traced_connection():
                db = connect()
                db.set_trace_callback(trace)
                return db

            with (ThreadPoolExecutor(max_workers=1) as client,
                  patch.object(relay.events, "_connect", new=traced_connection),
                  patch("backend.src.ingest.event_store.event_from_row", new=restore)):
                pending = client.submit(self.response, path)
                self.assertTrue(reading.wait(5), "보고서가 첫 행을 읽지 않았습니다.")
                self.request("POST", "/api/events", new, status=201)
                first, old_stamp = pending.result(timeout=5)
            updated, new_stamp = self.response(path)
            self.assertEqual(relay.events.history(55, head_sha=self.pr["headSha"]), self.initial[55])
        self.assertEqual((first["report"]["reviewState"], first["checks"][0]["evidenceId"], old_stamp),
                         ("reviewable", self.finals[54][0]["evidenceId"], [LATER_TIME]))
        self.assertEqual((updated["report"]["reviewState"], updated["checks"][0]["evidenceId"], new_stamp),
                         ("on_hold", new["evidenceId"], [new["observedAt"]]))
