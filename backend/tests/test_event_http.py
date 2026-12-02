import json
import socket
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection

from local_service import BACKEND, BackendProcessTest, check_row, example, http_json


class EventHTTPTests(BackendProcessTest):
    def test_initial_board_all_seven_states_prior_sha_and_originals(self):
        self.start_backend()
        self.assertEqual(self.request("GET", "/api/prs"), {"schemaVersion": 1, "prs": [self.pr]})
        board = self.board()
        expected = example("board.json")
        for field in ("checks", "history"):
            self.assertCountEqual(board[field], expected[field])
            expected[field] = board[field]
        self.assertEqual(board, expected)
        self.assertEqual(len({row["status"] for row in board["checks"]}), 7)
        for row in board["checks"]:
            self.assertEqual(self.request("GET", row["sourceUrl"]),
                             example(f"evidence/{row['evidenceId']}.json"))

    def test_rerun_duplicate_and_seed_survive_restart(self):
        self.start_backend()
        rerun = self.rerun()
        self.assertEqual(rerun["reviewState"], "reviewable")
        self.assertEqual(check_row(rerun)["attempt"], 2)
        self.assertEqual(check_row(rerun, "report-format")["status"], "failed")
        self.assertEqual(len(rerun["history"]), 9)
        self.assertEqual(self.request("POST", self.rerun_url, {}), rerun)
        receipt = self.request("POST", "/api/events", self.demo["rerunEvents"][0])
        self.assertEqual(receipt["result"], "duplicate")
        self.stop_backend()
        self.start_backend()
        self.assertEqual(self.board(), rerun)

    def test_latest_attempt_then_sequence_independent_of_arrival_and_time(self):
        self.start_backend()
        winner = self.observation("latest", attempt=5, sequence=2)
        stale_attempt = self.observation("attempt", attempt=4, sequence=20, status="failed",
                                         observedAt="2026-01-12T12:00:00.1Z")
        stale_sequence = self.observation("sequence", attempt=5, sequence=1, status="failed",
                                          observedAt="2026-01-12T12:00:00Z")
        old_sha = self.observation("old", headSha="1" * 40, attempt=20, observedAt="2026-01-13T12:00:00Z")
        for event in (winner, stale_attempt, stale_sequence, old_sha):
            self.assertEqual(self.request("POST", "/api/events", event, status=201)["result"], "accepted")
        board = self.board()
        self.assertEqual((board["reviewState"], check_row(board)["evidenceId"]), ("reviewable", winner["evidenceId"]))
        self.assertEqual(board["reviewedAt"], stale_attempt["observedAt"])
        self.assertEqual(len(board["history"]), 12)
        self.stop_backend()
        self.start_backend()
        self.assertEqual(board, self.board())

    def test_concurrent_replays_and_two_conflict_keys(self):
        self.start_backend()
        event = self.demo["rerunEvents"][0]
        with ThreadPoolExecutor(max_workers=4) as workers:
            futures = [workers.submit(http_json, self.port, "POST", "/api/events", event) for _ in range(12)]
            results = [future.result() for future in futures]
        self.assertEqual(results.count((201, {"schemaVersion": 1, "eventId": event["eventId"], "result": "accepted"})), 1)
        self.assertEqual(results.count((200, {"schemaVersion": 1, "eventId": event["eventId"], "result": "duplicate"})), 11)
        before = self.board()
        self.request("POST", "/api/events", dict(event, status="failed"), status=409)
        self.request("POST", "/api/events", dict(event, eventId="different-event"), status=409)
        self.assertEqual(self.board(), before)
        self.assertEqual(len(before["history"]), 9)

    def test_invalid_events_do_not_change_history_or_pr(self):
        self.start_backend()
        initial = self.board()
        base = self.demo["rerunEvents"][0]
        for change in [
            {"schemaVersion": True}, {"schemaVersion": 2}, {"attempt": False}, {"sequence": 0},
            {"prNumber": "42"}, {"headSha": "abc"}, {"observedAt": "2026-02-30T12:00:00Z"},
            {"status": "success"}, {"evidenceId": "report/summary"}, {"requiredChecks": []},
            {"sourceUrl": "/api/evidence/ev-unit"}, {"attempt": 1.5},
        ]:
            with self.subTest(change=change):
                self.request("POST", "/api/events", dict(base, **change), status=400)
        for raw in (b"", b"{", b"[]", b'{"schemaVersion":1,"schemaVersion":1}', b"\xff"):
            self.request("POST", "/api/events", raw, status=400)
        self.request("POST", "/api/events", dict(base, prNumber=999), status=404)
        self.request("GET", "/api/prs/999", status=404)
        self.request("GET", "/api/prs/x", status=400)
        self.request("GET", "/api/evidence/UPPER", status=400)
        self.request("GET", "/api/evidence/no-record", status=404)
        self.request("POST", "/api/demo/prs/999/rerun", {}, status=404)
        self.request("POST", self.rerun_url, {"number": 999}, status=400)
        self.assertEqual(self.board(), initial)

    def test_large_contract_integer_round_trips_exactly(self):
        self.start_backend()
        event = self.observation("large", attempt=10**22, sequence=10**30)
        self.request("POST", "/api/events", event, status=201)
        self.assertEqual(self.request("POST", "/api/events", event)["result"], "duplicate")
        board = self.board()
        self.assertIn(event, board["history"])
        self.assertEqual(check_row(board)["attempt"], 10**22)

    def test_conflict_rolls_back_entire_rerun_batch(self):
        initial = self.demo["initialEvents"]
        last = dict(initial[0], eventId="scheduled-check", attempt=2)
        self.use_demo_events(initial, [*self.demo["rerunEvents"], last])
        self.start_backend()
        self.request("POST", "/api/events", dict(last, eventId="other-id-for-existing-slot"), status=201)
        before = self.board()
        conflict = self.request("POST", self.rerun_url, status=409)
        self.assertEqual(self.request("POST", self.rerun_url + "?include=checks",
                                      {"expectedHeadSha": self.pr["headSha"]}, status=409), conflict)
        self.assertEqual(self.board(), before)
        self.stop_backend()
        self.entry = BACKEND / "server.py"
        self.start_backend()
        self.assertEqual(self.board(), before)

    def test_interrupted_upload_commits_only_after_complete_retry(self):
        self.start_backend()
        event = self.demo["rerunEvents"][0]
        raw = json.dumps(event).encode("utf-8")
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=3)) as conn:
            conn.request("POST", "/api/events", raw[:len(raw) // 2], {"Content-Length": str(len(raw))})
            conn.sock.shutdown(socket.SHUT_WR)
            with conn.getresponse() as response:
                self.assertEqual(response.status, 400)
                self.assertEqual(json.loads(response.read())["schemaVersion"], 1)
        self.assertEqual(len(self.board()["history"]), 8)
        self.request("POST", "/api/events", event, status=201)
        self.assertEqual(len(self.board()["history"]), 9)
