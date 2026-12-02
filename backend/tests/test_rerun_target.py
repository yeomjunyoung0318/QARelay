import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch

from local_service import BackendProcessTest, check_row, example, http_json


class RerunTargetTests(BackendProcessTest):
    def pr50_event(self, name, sha, check, clock, **changes):
        return self.observation(f"pr50-{name}", prNumber=50, headSha=sha, checkId=check,
                                observedAt=f"2026-01-12T{clock}:00Z", **changes)

    def start_pr50(self, rerun, checks):
        folder = self.temp / "demos"
        folder.mkdir(exist_ok=True)
        pr = dict(self.pr, number=50, headSha=rerun["headSha"], requiredChecks=checks)
        demo = dict(self.demo, pr=pr, initialEvents=[], rerunEvents=[rerun])
        (folder / "50.json").write_text(json.dumps(demo), encoding="utf-8")
        self.start_backend(ai_enabled="0", additional_demos_dir=folder)

    def simultaneous_reruns(self, path, shas):
        gate = Barrier(len(shas), timeout=5)

        def rerun(sha):
            gate.wait()
            return http_json(self.port, "POST", path, {"expectedHeadSha": sha})

        with ThreadPoolExecutor(max_workers=len(shas)) as clients:
            return list(clients.map(rerun, shas))

    def original_files(self):
        return {path.name: path.read_bytes() for path in self.evidence_dir.glob("*.json")}

    def test_pr50_target_change_rejects_old_requests_and_collects_only_one_b_event(self):
        board_url = "/api/prs/50"
        rerun_url = "/api/demo/prs/50/rerun"
        a_sha, b_sha = self.pr["headSha"], "b" * 40
        a_pass = self.pr50_event("a-contracts", a_sha, "contracts", "10:00", attempt=1)
        a_late = self.pr50_event("a-late", a_sha, "contracts", "11:00", attempt=2)
        b_contracts = self.pr50_event("b-contracts", b_sha, "contracts", "10:10", attempt=1)
        b_unit = self.pr50_event("b-unit", b_sha, "unit-tests", "10:20", attempt=1)
        b_rerun = self.pr50_event("b-rerun-unit", b_sha, "unit-tests", "10:30", attempt=2, status="failed")

        self.start_pr50(a_pass, ["contracts"])
        displayed_a = self.request("GET", board_url)["pr"]["headSha"]
        old_request = {"expectedHeadSha": displayed_a}
        first = self.request("POST", rerun_url, old_request)
        self.assertEqual((first["history"], first["reviewState"]), ([a_pass], "reviewable"))
        self.stop_backend()
        self.start_pr50(b_rerun, ["contracts", "unit-tests"])
        reopened = self.request("GET", board_url)
        self.assertEqual((reopened["pr"]["headSha"], reopened["history"], reopened["reviewState"]),
                         (b_sha, [a_pass], "on_hold"))
        for event in (b_contracts, a_late, b_unit):
            self.request("POST", "/api/events", event, status=201)
        before = self.request("GET", board_url)
        self.assertEqual((before["reviewState"], before["reviewedAt"], before["history"]),
                         ("reviewable", b_unit["observedAt"], [a_pass, b_contracts, a_late, b_unit]))
        self.assertEqual([row["evidenceId"] for row in before["checks"]],
                         [b_contracts["evidenceId"], b_unit["evidenceId"]])
        other_pr = self.board()
        self.assertEqual(other_pr["pr"]["headSha"], displayed_a)
        originals = self.original_files()
        stale_error = self.request("POST", rerun_url, old_request, status=412)
        self.assertIsInstance(stale_error["error"], str)
        self.assertEqual(self.simultaneous_reruns(rerun_url, [displayed_a] * 4), [(412, stale_error)] * 4)
        self.assertEqual(self.request("GET", board_url), before)
        self.assertEqual(self.original_files(), originals)

        current_sha = before["pr"]["headSha"]
        mixed = self.simultaneous_reruns(rerun_url, [displayed_a, current_sha, displayed_a, current_sha])
        after = self.request("GET", board_url)
        self.assertEqual(mixed, [(412, stale_error), (200, after), (412, stale_error), (200, after)])
        self.assertEqual((after["reviewState"], after["reviewedAt"], after["history"]),
                         ("on_hold", b_rerun["observedAt"], [*before["history"], b_rerun]))
        unit = check_row(after, "unit-tests")
        self.assertEqual((unit["status"], unit["evidenceId"]), ("failed", b_rerun["evidenceId"]))
        self.assertEqual(self.request("GET", unit["sourceUrl"])["headSha"], current_sha)
        self.assertEqual(self.request("GET", "/api/evidence/" + a_pass["evidenceId"])["headSha"], displayed_a)
        self.assertEqual(self.request("POST", rerun_url, {"expectedHeadSha": current_sha}), after)
        self.assertEqual(self.board(), other_pr)

    def test_rejected_requests_do_not_call_collection(self):
        valid = example("demo-rerun-request.json")
        sha = valid["expectedHeadSha"]
        duplicate_key = f'{{"expectedHeadSha":"{sha}","expectedHeadSha":"{sha}"}}'.encode()
        invalid_shas = (None, False, 7, [], {}, "", "abcd", "a" * 41, "A" * 40, "g" * 40,
                        sha + "\n")
        invalid = [b"{", b"null", [], "text", True, {"prNumber": 42}, dict(valid, extra=True),
                   dict(valid, prNumber=43), duplicate_key]
        invalid.extend({"expectedHeadSha": value} for value in invalid_shas)
        with (
            self.serving_relay(ai_enabled=False) as relay,
            patch.object(relay, "collect_events", wraps=relay.collect_events) as collect,
        ):
            before = self.board()
            prior_sha = before["history"][0]["headSha"]
            for suffix in ("", "?include=checks"):
                path = self.rerun_url + suffix
                for body in invalid:
                    with self.subTest(suffix=suffix, body=body):
                        self.request("POST", path, body, status=400)
                stale = self.request("POST", path, {"expectedHeadSha": prior_sha}, status=412)
                self.assertEqual(self.simultaneous_reruns(path, [prior_sha] * 4), [(412, stale)] * 4)
                missing = "/api/demo/prs/999/rerun" + suffix
                for body in (None, {}, valid, {"expectedHeadSha": prior_sha}):
                    self.request("POST", missing, body, status=404)
                self.request("POST", missing, {"expectedHeadSha": None}, status=400)
            collect.assert_not_called()
            self.assertEqual(self.board(), before)
            updated = self.request("POST", self.rerun_url, valid)
            collect.assert_called_once_with(self.demo["rerunEvents"], "demo_rerun")
            self.assertEqual(updated["history"], [*before["history"], *self.demo["rerunEvents"]])

    def test_legacy_empty_post_object_and_python_call_return_the_current_board(self):
        with self.serving_relay(ai_enabled=False) as relay:
            board = self.request("POST", self.rerun_url)
            self.assertEqual(board["history"], [*self.demo["initialEvents"], *self.demo["rerunEvents"]])
            self.assertEqual(board["reviewState"], "reviewable")
            self.assertEqual(self.request("POST", self.rerun_url, {}), board)
            self.assertEqual(relay.rerun(self.pr["number"]), board)
            self.assertEqual(self.board(), board)
