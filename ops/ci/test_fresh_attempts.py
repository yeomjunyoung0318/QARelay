"""작은 PowerShell 검사를 실제로 겹쳐 실행해 회차 예약·중단·구버전 호환을 확인한다."""

import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time
import unittest

from collect_contract_evidence import ATTEMPT_DB, reserve_local_attempt
from test_import_ci_bundle import BEFORE, ImportBoardCase, ROOT, read, write


COLLECTOR = Path("ops/ci/collect_contract_evidence.py")
FIXTURE_CHECK = """param([switch]$AsJson)
$ErrorActionPreference = 'Stop'
if ($env:QA_FIXTURE_STARTED) {
    [IO.File]::WriteAllText($env:QA_FIXTURE_STARTED, 'started')
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not [IO.File]::Exists($env:QA_FIXTURE_RELEASE)) {
        if ($timer.Elapsed.TotalSeconds -gt 30) { throw 'fixture timed out' }
        Start-Sleep -Milliseconds 40
    }
}
$value = Get-Content -Raw (Join-Path $PSScriptRoot 'value.json') | ConvertFrom-Json
$passed = $value -eq [int]$env:QA_FIXTURE_EXPECTED
$status = if ($passed) { 'passed' } else { 'failed' }
@{ checkId='contracts'; status=$status; passed=[int]$passed; failed=[int](-not $passed); skipped=0 } | ConvertTo-Json -Compress
exit ([int](-not $passed))
"""


class FreshAttemptTests(ImportBoardCase):
    def setUp(self):
        super().setUp()
        self.repo = self.folder / "fixture"
        self.repo.mkdir()
        self.output = self.folder / "bundles"
        child_temp = self.folder / "child-temp"
        child_temp.mkdir()
        self.env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("GIT_", "QA_FIXTURE_"))}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GITHUB_ACTIONS="false",
                        GIT_AUTHOR_NAME="QA Relay Fixture", GIT_COMMITTER_NAME="QA Relay Fixture",
                        GIT_AUTHOR_EMAIL="fixture@example.invalid", GIT_COMMITTER_EMAIL="fixture@example.invalid",
                        GIT_AUTHOR_DATE="2000-01-01T00:00:00Z", GIT_COMMITTER_DATE="2000-01-01T00:00:00Z",
                        TMP=str(child_temp), TEMP=str(child_temp), TMPDIR=str(child_temp),
                        PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1", QA_FIXTURE_EXPECTED="7")
        self.git("init", "--quiet", "--template=", "--object-format=sha1")
        self.git("config", "core.autocrlf", "false")
        checks = self.repo / "contracts"
        checks.mkdir()
        (checks / "Test-Contracts.ps1").write_bytes(FIXTURE_CHECK.encode())
        (checks / "value.json").write_bytes(b"7\n")
        self.git("add", "--", "contracts")
        self.git("commit", "-qm", "Synthetic one-assertion contract")
        self.head = self.git("rev-parse", "HEAD")
        (self.repo / COLLECTOR).parent.mkdir(parents=True)
        shutil.copyfile(ROOT / COLLECTOR, self.repo / COLLECTOR)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env, text=True, timeout=10).strip()

    def launch(self, *args, pr=52, output=None, **overrides):
        proc = subprocess.Popen([sys.executable, str(COLLECTOR), "--pr-number", str(pr), "--output-root",
                                 str(output or self.output), *args], cwd=self.repo, env={**self.env, **overrides},
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=os.name != "nt")
        self.addCleanup(self.stop_collector, proc)
        return proc

    @staticmethod
    def stop_collector(proc):
        if proc.poll() is None:
            if os.name == "nt":
                subprocess.run(["taskkill.exe", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, timeout=8)
            else:
                os.killpg(proc.pid, signal.SIGKILL)
        proc.communicate(timeout=5)

    def finish(self, proc, code=0):
        out, err = proc.communicate(timeout=30)
        self.assertEqual(proc.returncode, code, (out, err))
        record = json.loads(out)
        bundle = Path(record["artifact"])
        event = read(bundle / "event.json")
        source = read(bundle / "evidence" / (record["evidenceId"] + ".json"))
        self.assertEqual(record, dict(read(bundle / "run.json"), artifact=str(bundle), attempt=event["attempt"]))
        self.assertEqual((source["attempt"], source["id"], source["observedAt"]),
                         (event["attempt"], event["evidenceId"], event["observedAt"]))
        return record, event

    def held_collector(self, *args):
        marker, release = self.folder / "started", self.folder / "release"
        proc = self.launch(*args, QA_FIXTURE_STARTED=str(marker), QA_FIXTURE_RELEASE=str(release))
        deadline = time.monotonic() + 12
        while not marker.exists():
            if proc.poll() is not None or time.monotonic() >= deadline:
                self.fail("예약 뒤 합성 검사가 시작하지 않았습니다.")
            time.sleep(0.04)
        return proc, release

    def test_older_success_finishes_and_arrives_after_newer_failure(self):
        self.start_backend(self.head, pr_number=52)
        slow, release = self.held_collector()
        self.board("not_run", "on_hold", 0)
        self.assertEqual(list(self.output.glob("*/run.json")), [])
        self.assertEqual(list(self.sources.iterdir()), [])
        second, later_event = self.finish(self.launch(QA_FIXTURE_EXPECTED="8"), code=1)
        newer = self.invoke(Path(second["artifact"]))
        first_row = self.board("failed", "on_hold", 1)
        release.touch()
        first, older_event = self.finish(slow)
        older = self.invoke(Path(first["artifact"]))
        final_row = self.board("failed", "on_hold", 2)
        self.assertEqual((first["attempt"], second["attempt"]), (1, 2))
        self.assertGreater(older_event["observedAt"], later_event["observedAt"])
        self.assertEqual([newer["publication"], older["publication"]], ["accepted", "accepted"])
        self.assertEqual([row["evidenceId"] for row in (first_row, final_row)], [second["evidenceId"]] * 2)
        self.assertEqual(final_row["attempt"], 2)
        self.assertCountEqual(self.get(self.board_path)["history"], [later_event, older_event])
        for event in (older_event, later_event):
            source = self.get("/api/evidence/" + event["evidenceId"])
            self.assertEqual((source["attempt"], source["status"]), (event["attempt"], event["status"]))
        self.observations.update(fixtureSha=self.head, completionOrder=[later_event, older_event],
                                 receipts=[newer, older], board=final_row)

    def test_interrupted_reservation_leaves_no_publishable_result(self):
        self.start_backend(self.head, pr_number=52)
        interrupted, _ = self.held_collector()
        self.stop_collector(interrupted)
        self.assertNotEqual(interrupted.returncode, 0)
        self.assertTrue((self.output / ATTEMPT_DB).is_file())
        self.assertEqual(list(self.output.glob("*/event.json")), [])
        self.assertEqual(list(self.sources.iterdir()), [])
        empty = self.board("not_run", "on_hold", 0)
        resumed, event = self.finish(self.launch())
        self.assertEqual(event["attempt"], 2)
        receipt = self.invoke(Path(resumed["artifact"]))
        self.assertEqual(receipt["publication"], "accepted")
        self.assertEqual(self.get(self.board_path)["history"], [event])
        self.observations.update(interruptedExit=interrupted.returncode, originalsBeforeResume=0, beforeResume=empty,
                                 resumed=event, receipt=receipt, after=self.board("passed", "reviewable", 1))

    def test_explicit_reservation_and_existing_api_conflict(self):
        self.start_backend(self.head, pr_number=52)
        slow, release = self.held_collector("--attempt", "12")
        auto, _ = self.finish(self.launch())
        release.touch()
        explicit, _ = self.finish(slow)
        self.assertEqual((explicit["attempt"], auto["attempt"]), (12, 13))
        selected = Path(explicit["artifact"])
        accepted = self.invoke(selected)
        reused, _ = self.finish(self.launch("--attempt", "12"))
        conflict = self.invoke(Path(reused["artifact"]), code=4)
        self.assertIn("HTTP 409", conflict["error"])
        duplicate = self.invoke(selected)
        self.assertEqual((accepted["publication"], duplicate["publication"]), ("accepted", "duplicate"))
        self.assertEqual(self.board("passed", "reviewable", 1)["evidenceId"], explicit["evidenceId"])
        self.assertEqual(self.invoke(Path(auto["artifact"]))["publication"], "accepted")
        self.observations.update(explicit=12, simultaneousAuto=13, conflict=conflict, replay=duplicate,
                                 final=self.board("passed", "reviewable", 2))

    def test_processes_sharing_a_new_output_root(self):
        processes = [self.launch() for _ in range(3)]
        events = [self.finish(proc)[1] for proc in processes]
        self.assertCountEqual([event["attempt"] for event in events], [1, 2, 3])
        self.assertEqual(len({event["eventId"] for event in events}), 3)
        self.observations.update(attemptsInLaunchOrder=[event["attempt"] for event in events], fixtureSha=self.head)

    def test_prior_publications_and_scope(self):
        legacy = self.output / "renamed-legacy"
        original = read(BEFORE / "event.json")
        source = Path("evidence", original["evidenceId"] + ".json")
        (legacy / "evidence").mkdir(parents=True)
        paths = [Path("run.json"), Path("event.json"), source]
        for path in paths:
            shutil.copyfile(BEFORE / path, legacy / path)
        scope = (self.output, original["prNumber"], original["headSha"])
        self.assertEqual(reserve_local_attempt(*scope, "contracts", None), 2)
        # 이미 예약을 사용하던 출력 루트에 나중에 옮겨온 번호도 보존한다.
        later = self.output / "moved-later"
        (later / "evidence").mkdir(parents=True)
        run_id = "0" * 31 + "1"
        event_id, source_id = "event-" + run_id, "ev-" + run_id
        write(later / "run.json", dict(read(legacy / "run.json"), runId=run_id, eventId=event_id, evidenceId=source_id))
        write(later / "event.json", dict(original, eventId=event_id, evidenceId=source_id, attempt=19))
        write(later / "evidence" / (source_id + ".json"), dict(read(legacy / source), id=source_id, attempt=19))
        self.assertEqual(reserve_local_attempt(*scope, "contracts", None), 20)
        self.assertEqual(reserve_local_attempt(*scope, "separate-check", None), 1)
        for path in paths:
            self.assertEqual((legacy / path).read_bytes(), (BEFORE / path).read_bytes())
        first, _ = self.finish(self.launch())
        other_pr, _ = self.finish(self.launch(pr=53))
        other_root, _ = self.finish(self.launch(output=self.folder / "separate"))
        self.git("commit", "--allow-empty", "-qm", "Different synthetic target")
        other_sha, _ = self.finish(self.launch())
        self.assertNotEqual(first["headSha"], other_sha["headSha"])
        independent = [item["attempt"] for item in (first, other_pr, other_root, other_sha)]
        self.assertEqual(independent, [1] * 4)
        big = 2**70
        self.assertEqual(reserve_local_attempt(*scope, "contracts", big), big)
        self.assertEqual(reserve_local_attempt(*scope, "contracts", 3), 3)
        self.assertEqual(reserve_local_attempt(*scope, "contracts", None), big + 1)
        self.observations.update(legacyAttempt=1, defaultAfterLegacy=2, movedAttempt=19, defaultAfterMove=20,
                                 independentFirsts=independent, originalDocumentsByteIdentical=len(paths),
                                 lowerExplicit=3, nextAfterLargeExplicit=big + 1)

    def test_hosted_inputs_remain_owned_by_workflow(self):
        hosted = dict(GITHUB_ACTIONS="true", GITHUB_SHA=self.head)
        explicit, _ = self.finish(self.launch("--attempt", "9", **hosted))
        default, _ = self.finish(self.launch(**hosted))
        self.assertEqual([r["origin"] for r in (explicit, default)], ["github_actions"] * 2)
        self.assertFalse((self.output / ATTEMPT_DB).exists())
        local, _ = self.finish(self.launch())
        attempts = [r["attempt"] for r in (explicit, default, local)]
        self.assertEqual(attempts, [9, 1, 10])
        wrong = self.folder / "wrong-sha"
        proc = self.launch(output=wrong, GITHUB_ACTIONS="true", GITHUB_SHA="0" * 40)
        out, err = proc.communicate(timeout=8)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("호스팅 실행", err.decode("utf-8"))
        self.assertFalse(wrong.exists())
        self.observations.update(hostedExplicitDefaultThenLocal=attempts, wrongShaExit=proc.returncode)

    def test_unreadable_history_and_invalid_input_stop_before_check(self):
        marker = self.folder / "unexpected-start"
        damaged = self.folder / "damaged"
        damaged.mkdir()
        (damaged / ATTEMPT_DB).write_bytes(b"not a database")
        incomplete = self.folder / "old" / "legacy"
        incomplete.mkdir(parents=True)
        write(incomplete / "run.json", read(BEFORE / "run.json"))
        (incomplete / "event.json").write_bytes(b"{")
        for folder, args, code in ((damaged, [], 1), (incomplete.parent, [], 1),
                                   (self.output, ["--attempt", "0"], 2)):
            with self.subTest(args=args, folder=folder.name):
                proc = self.launch(*args, output=folder, QA_FIXTURE_STARTED=str(marker))
                out, err = proc.communicate(timeout=8)
                self.assertEqual((proc.returncode, out), (code, b""), err)
                self.assertTrue(err.strip())
                self.assertFalse(marker.exists())
        self.assertEqual((incomplete / "event.json").read_bytes(), b"{")
        self.observations.update(exitCodes=[1, 1, 2], checkStarted=False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
