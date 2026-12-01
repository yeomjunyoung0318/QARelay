"""보고서 HTTP와 Windows 브라우저 측정에 쓰는 동일한 PR 48·49를 만든다."""

import argparse
import json
from pathlib import Path


HEAD = "7" * 40
OLD_COMMITS = 128
OLD_CHECKS = 8


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def setup_pr(number, previous_commits, originals, configs):
    checks = ["unit-tests", "checkout-flow", "report-format", "keyboard"]
    pr = dict(number=number, title="합성 보고서 이력 측정", headSha=HEAD, requiredChecks=checks[:2])
    observations = []

    def add(tag, sha, check, sequence, status, observed_at):
        evidence_id = None if status == "pending" else "ev-" + tag
        observation = dict(schemaVersion=1, prNumber=number, headSha=sha, checkId=check, attempt=1,
                           sequence=sequence, status=status, observedAt=observed_at)
        observations.append(dict(observation, eventId="event-" + tag, evidenceId=evidence_id))
        if evidence_id:
            save(originals / (evidence_id + ".json"), dict(observation, id=evidence_id, kind="check_result",
                 executed=status in ("passed", "failed"), message="로컬 합성 관찰"))

    for revision in range(1, previous_commits + 1):
        for check in range(OLD_CHECKS):
            for seq, state in enumerate(("pending", "passed"), 1):
                tag = f"{number}-{revision}-{check}-{seq}"
                add(tag, f"{revision:040x}", f"suite-{check}", seq, state, "2025-12-01T08:00:00Z")
    for index, (check, status) in enumerate(zip(checks, ("passed", "passed", "failed", "skipped"))):
        add(f"{number}-current-{index}", HEAD, check, 1, status, "2026-01-12T11:00:00Z")
    save(configs / f"pr-{number}.json", dict(schemaVersion=1, pr=pr, initialEvents=observations, rerunEvents=[]))


def prepare_reports(originals, configs):
    configs.mkdir()
    setup_pr(48, OLD_COMMITS, originals, configs)
    setup_pr(49, 0, originals, configs)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("originals", type=Path, help="격리 백엔드의 원본 폴더")
    parser.add_argument("configs", type=Path, help="측정용 PR 설정을 생성할 새 폴더")
    args = parser.parse_args()
    prepare_reports(args.originals, args.configs)
