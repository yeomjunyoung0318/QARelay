"""현재 커밋의 두 계약 실행과 재전송, 작은 동시성 회귀를 Windows 루프백에서 기록한다."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import time
import unittest

import test_fresh_attempts
from test_import_ci_bundle import ImportBoardCase, Measurements, ROOT, now, read, write


def head():
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True, timeout=10).strip()


class FreshAttemptHandoff(ImportBoardCase):
    record = None
    target = None

    def collect(self, name, expected_attempt, target):
        command = [sys.executable, str(ROOT / test_fresh_attempts.COLLECTOR), "--pr-number", "52",
                   "--output-root", "bundles"]
        run = subprocess.run(command, cwd=self.folder, env={**os.environ, "GITHUB_ACTIONS": "false"},
                             capture_output=True, timeout=150)
        self.assertEqual(run.returncode, 0, (run.stdout, run.stderr))
        stdout = json.loads(run.stdout)
        relative = Path(stdout["artifact"])
        self.assertEqual(relative, Path("bundles", stdout["runId"]))
        bundle = self.folder / relative
        event = read(bundle / "event.json")
        original = Path("evidence", event["evidenceId"] + ".json")
        files = (Path("run.json"), Path("event.json"), original)
        expected_bytes = {path: (bundle / path).read_bytes() for path in files}
        self.assertCountEqual([p.relative_to(bundle) for p in bundle.rglob("*") if p.is_file()], files)
        self.assertEqual(stdout, dict(read(bundle / "run.json"), artifact=str(relative), attempt=expected_attempt))
        self.assertEqual((stdout["origin"], stdout["headSha"], stdout["status"]), ("local", target, "passed"))
        self.assertGreater(stdout["counts"]["passed"], 0)
        self.assertEqual((stdout["counts"]["failed"], stdout["counts"]["skipped"]), (0, 0))
        self.assertEqual((event["prNumber"], event["headSha"], event["checkId"], event["attempt"], event["sequence"]),
                         (52, target, "contracts", expected_attempt, 1))
        if self.record:
            (self.record / ("collector-" + name + ".json")).write_bytes(run.stdout)
            shutil.copytree(bundle, self.record / relative)
        return bundle, event, expected_bytes

    def test_two_contract_runs_and_replays(self):
        target = head()
        if self.target:
            self.assertEqual(target, self.target)
        self.start_backend(target, trace_dir=self.folder / "traces", pr_number=52)
        empty = self.board("not_run", "on_hold", 0)
        runs, events, publications = [], [], []
        for number, name in enumerate(("first", "fresh"), 1):
            bundle, event, saved_bytes = self.collect(name, number, target)
            self.assertEqual(len(self.get(self.board_path)["history"]), number - 1)
            self.assertFalse((self.sources / (event["evidenceId"] + ".json")).exists())
            accepted = self.invoke(bundle)
            current = self.board("passed", "reviewable", number)
            self.assertEqual((current["attempt"], current["evidenceId"]), (number, event["evidenceId"]))
            self.assertEqual((accepted["source"], accepted["publication"]), ("installed", "accepted"))
            duplicate = self.invoke(bundle)
            self.assertEqual((duplicate["source"], duplicate["publication"]), ("reused", "duplicate"))
            self.assertEqual(accepted["receipt"]["eventId"], event["eventId"])
            self.assertEqual(duplicate["receipt"]["eventId"], event["eventId"])
            self.assertEqual(self.board("passed", "reviewable", number), current)
            events.append(event)
            self.assertCountEqual(self.get(self.board_path)["history"], events)
            publications.append({"collection": name, "accepted": accepted, "replayed": duplicate, "board": current})
            runs.append((bundle, saved_bytes))

        self.assertEqual(len({event["evidenceId"] for event in events}), 2)
        first_again = self.invoke(runs[0][0])
        self.assertEqual(first_again["receipt"], publications[0]["replayed"]["receipt"])
        self.assertEqual(self.board("passed", "reviewable", 2), current)
        board = self.get(self.board_path)
        self.assertCountEqual(board["history"], events)
        self.assertEqual(len(list(self.sources.iterdir())), 2)
        sources = []
        for event, (bundle, saved_bytes) in zip(events, runs):
            for path, data in saved_bytes.items():
                self.assertEqual((bundle / path).read_bytes(), data)
            original = Path("evidence", event["evidenceId"] + ".json")
            installed = (self.sources / original.name).read_bytes()
            self.assertEqual(installed, saved_bytes[original])
            result = self.get("/api/evidence/" + event["evidenceId"])
            self.assertEqual(result, json.loads(installed))
            self.assertEqual((result["prNumber"], result["headSha"], result["attempt"]),
                             (52, target, event["attempt"]))
            sources.append({"bundle": bundle.name, "sha256": sha256(installed).hexdigest(), "sourceResponse": result})
        codes = self.post_statuses()
        self.assertEqual(codes, [201, 200, 201, 200, 200])
        self.observations.update(trustedPr={"number": 52, "headSha": target, "requiredChecks": ["contracts"]},
                                 endpoint=f"http://127.0.0.1:{self.port}{self.board_path}", before=empty,
                                 runs=publications, replayFirstAfterSecond=first_again, postStatuses=codes,
                                 final=current, history=board["history"], originals=sources)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", help="검사할 현재 체크아웃의 전체 SHA")
    parser.add_argument("--record", type=Path, help="묶음과 증빙을 보관할 새 디렉터리")
    args = parser.parse_args()
    target = head()
    if args.target and args.target != target:
        parser.error("현재 체크아웃이 지정한 대상 SHA와 다릅니다.")
    if args.record:
        args.record.mkdir(parents=True, exist_ok=False)
    FreshAttemptHandoff.record, FreshAttemptHandoff.target = args.record, target
    started_at, start = now(), time.perf_counter()
    suite = unittest.TestSuite(unittest.defaultTestLoader.loadTestsFromTestCase(case)
                               for case in (FreshAttemptHandoff, test_fresh_attempts.FreshAttemptTests))
    planned = suite.countTestCases()
    result = unittest.TextTestRunner(verbosity=2, resultclass=Measurements).run(suite)
    if args.record:
        phases = {status: sum(r["status"] == status for r in result.records) for status in ("passed", "failed", "skipped")}
        write(args.record / "result.json", dict(
            origin="synthetic local", productCommit=target, startedAt=started_at, finishedAt=now(),
            elapsedMs=round((time.perf_counter() - start) * 1000, 1), windows=platform.version(),
            platform=platform.system(), python=platform.python_version(), powershell=subprocess.check_output(
                ["pwsh", "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], text=True, timeout=10).strip(),
            counts=dict(phases, notRun=planned - result.testsRun), cases=result.records,
            failures=[case.id() for case, _ in [*result.errors, *result.failures]]))
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
