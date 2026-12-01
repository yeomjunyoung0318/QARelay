import json
from unittest.mock import patch

from backend.src.ingest.event_store import event_from_row
from local_service import BackendProcessTest


class ReportHistoryTests(BackendProcessTest):
    def setUp(self):
        super().setUp()
        pr = dict(self.pr, number=48, requiredChecks=["checkout-flow"])
        self.archived_source = self.observation("pr48-archived", prNumber=48, checkId="archive-0",
                                                headSha=f"{1:040x}", attempt=1, sequence=2)
        self.archived = [
            dict(self.archived_source, eventId=f"event-48-{revision}-{check}-{seq}",
                 headSha=f"{revision:040x}", checkId=f"archive-{check}", sequence=seq, evidenceId=None)
            for revision in range(1, 129) for check in range(8) for seq in (1, 2)
        ]
        self.archived[1] = self.archived_source
        winner = self.observation("pr48-winner", prNumber=48, attempt=10, sequence=2)
        skipped = self.observation("pr48-skipped", prNumber=48, checkId="z-optional",
                                   status="skipped", executed=False)
        self.late = self.observation("pr48-late", prNumber=48, attempt=9, sequence=99, status="failed",
                                     observedAt="2026-01-12T12:00:00.125000Z")
        missing = dict(skipped, eventId="event-pr48-missing", checkId="a-optional", evidenceId="ev-absent",
                       observedAt="2026-01-12T12:00:00.125Z")
        self.current = [winner, skipped, self.late, missing]
        self.demos = self.temp / "demos"
        self.demos.mkdir()
        config = dict(self.demo, pr=pr, initialEvents=self.archived + self.current, rerunEvents=[])
        (self.demos / "48.json").write_text(json.dumps(config), encoding="utf-8")

    def test_report_history_restores_four_rows_while_full_board_returns_2052(self):
        restored = []

        def restore(row):
            restored.append(row["eventId"])
            return event_from_row(row)

        with (
            self.serving_relay(ai_enabled=False, additional_dir=self.demos),
            patch("backend.src.ingest.event_store.event_from_row", new=restore),
        ):
            path = "/api/prs/48"
            # Windows 루프백에서 전체 이력 본문(약 470 KiB)을 수신할 여유를 둔다.
            board, stamps = self.response(path, receive_buffer_bytes=1024 * 1024)
            self.assertEqual(stamps, [])
            self.assertEqual(len(board["history"]), 2052)
            self.assertEqual(board["history"], self.archived + self.current)
            self.assertEqual(restored, [event["eventId"] for event in board["history"]])
            self.assertEqual(board["reviewedAt"], self.late["observedAt"])
            winner, skipped, _, missing = self.current
            self.assertEqual([row["checkId"] for row in board["checks"]],
                             [winner["checkId"], skipped["checkId"], missing["checkId"]])
            self.assertEqual([row["status"] for row in board["checks"]], ["passed", "skipped", "unknown"])
            self.assertEqual(board["checks"][-1]["reason"], "evidence_missing")

            reports = []
            for query in ("", "?include=checks"):
                restored.clear()
                doc, stamps = self.response(path + "/handoff" + query)
                report = doc["report"] if query else doc
                reports.append(report)
                with self.subTest(query=query):
                    self.assertEqual(len(restored), 4)
                    self.assertEqual(restored, [event["eventId"] for event in self.current])
                    self.assertEqual(stamps, [board["reviewedAt"]])
                    if query:
                        self.assertEqual(doc["checks"], board["checks"])
                    self.assertEqual((report["prNumber"], report["headSha"], report["reviewState"], report["summaryMode"]),
                                     (48, self.pr["headSha"], "reviewable", "unavailable"))
                    self.assertEqual(report["scope"], [row["checkId"] for row in board["checks"]])
                    self.assertEqual(report["unverified"], [skipped["checkId"], missing["checkId"]])
                    self.assertEqual([item["id"] for item in report["evidence"]],
                                     [winner["evidenceId"], skipped["evidenceId"]])
            self.assertEqual(reports[0], dict(reports[1], generatedAt=reports[0]["generatedAt"]))
            rerun, stamps = self.response("/api/demo/prs/48/rerun", method="POST", receive_buffer_bytes=1024 * 1024)
            self.assertEqual((rerun, stamps), (board, []))
            source = self.request("GET", "/api/evidence/" + self.archived_source["evidenceId"])
            self.assertEqual((source["prNumber"], source["headSha"], source["id"]),
                             (48, self.archived_source["headSha"], self.archived_source["evidenceId"]))
