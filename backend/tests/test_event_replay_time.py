import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from local_service import BackendProcessTest, http_json


class EventReplayTimeTests(BackendProcessTest):
    def setUp(self):
        super().setUp()
        self.demos = self.temp / "demos"
        self.demos.mkdir()
        pr = dict(self.pr, number=44, requiredChecks=["contracts"])
        self.demo44 = dict(self.demo, pr=pr, initialEvents=[], rerunEvents=[])
        self.config = self.demos / "pr-44.json"
        self.config.write_text(json.dumps(self.demo44), encoding="utf-8")
        self.board_url = "/api/prs/44"
        self.start_backend(additional_demos_dir=self.demos)

    def contract_event(self, observed_at):
        return self.observation("pr44-contracts", prNumber=44, checkId="contracts",
                                attempt=1, observedAt=observed_at)

    def test_fractional_replay_preserves_first_event_and_source_across_restart(self):
        replay = self.contract_event("2026-12-01T19:27:49.544Z")
        first = dict(replay, observedAt="2026-12-01T19:27:49.544000Z")
        path = self.evidence_dir / (first["evidenceId"] + ".json")
        original = path.read_bytes()
        self.assertEqual(self.request("POST", "/api/events", first, status=201)["result"], "accepted")
        before = self.board()
        self.assertEqual(before["history"], [first])
        self.assertEqual((before["reviewState"], before["reviewedAt"]), ("reviewable", first["observedAt"]))
        self.assertEqual(self.request("POST", "/api/events", replay)["result"], "duplicate")

        self.stop_backend()
        self.start_backend(additional_demos_dir=self.demos)
        for event in (replay, first):
            self.assertEqual(self.request("POST", "/api/events", event),
                             {"schemaVersion": 1, "eventId": first["eventId"], "result": "duplicate"})
        self.assertEqual(self.board(), before)
        self.assertEqual(self.request("GET", before["checks"][0]["sourceUrl"]), json.loads(original))
        self.assertEqual(path.read_bytes(), original)

    def test_changed_instant_other_fields_and_occupied_position_still_conflict(self):
        first = self.contract_event("2026-12-01T19:27:49.544000Z")
        self.request("POST", "/api/events", first, status=201)
        before = self.board()
        replay = dict(first, observedAt="2026-12-01T19:27:49.544Z")
        for change in (
            {"observedAt": "2026-12-01T19:27:49.544001Z"}, {"observedAt": "2026-12-02T19:27:49.544Z"},
            {"status": "failed"}, {"evidenceId": "ev-other"}, {"evidenceId": None},
            {"prNumber": 42}, {"headSha": "a" * 40}, {"checkId": "other-check"},
            {"attempt": 2}, {"sequence": 2}, {"eventId": "other-event"},
        ):
            with self.subTest(change=change):
                self.request("POST", "/api/events", dict(replay, **change), status=409)
        self.assertEqual(self.board(), before)
        self.assertEqual(before["history"], [first])

    def test_concurrent_equivalent_whole_seconds_store_only_the_accepted_spelling(self):
        event = self.contract_event("2026-12-01T19:27:49Z")
        events = [event, dict(event, observedAt="2026-12-01T19:27:49.000000Z")]
        ready = Barrier(2, timeout=5)

        def submit(candidate):
            ready.wait()
            return http_json(self.port, "POST", "/api/events", candidate)

        with ThreadPoolExecutor(max_workers=2) as workers:
            replies = list(workers.map(submit, events))
        receipt = {"schemaVersion": 1, "eventId": event["eventId"]}
        accepted = (201, dict(receipt, result="accepted"))
        self.assertCountEqual(replies, [accepted, (200, dict(receipt, result="duplicate"))])
        winner = events[replies.index(accepted)]
        board = self.board()
        self.assertEqual(board["history"], [winner])
        self.assertEqual((board["reviewedAt"], board["reviewState"]), (winner["observedAt"], "reviewable"))

    def test_seed_and_rerun_match_an_existing_row_with_a_shorter_fraction(self):
        first = self.contract_event("2026-12-01T19:27:49.54Z")
        self.request("POST", "/api/events", first, status=201)
        before = self.board()
        configured = dict(first, observedAt="2026-12-01T19:27:49.540000Z")
        for field in ("rerunEvents", "initialEvents"):
            with self.subTest(field=field):
                self.stop_backend()
                demo = dict(self.demo44, **{field: [configured]})
                self.config.write_text(json.dumps(demo), encoding="utf-8")
                self.start_backend(additional_demos_dir=self.demos)
                self.assertEqual(self.request("POST", "/api/demo/prs/44/rerun"), before)
                self.assertEqual(self.request("POST", "/api/events", configured)["result"], "duplicate")
        self.assertEqual(before["history"], [first])
