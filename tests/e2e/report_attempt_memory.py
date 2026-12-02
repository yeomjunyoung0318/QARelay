"""같은 SHA에서 시도가 쌓인 PR과 최신 관찰만 있는 PR의 보고서 비용을 비교한다."""

import gc
from math import ceil
from statistics import median
import tracemalloc
from unittest.mock import patch

from report_history_fixture import save


TARGET = "4" * 40
CHECKS = ("unit-tests", "checkout-flow", "report-format", "keyboard")
OUTCOMES = ("passed", "passed", "failed", "skipped")
EARLIER_ATTEMPTS = 512
LATEST_TIME = "2026-01-12T12:00:00Z"
LATE_OBSERVATION = "2026-01-12T12:01:00.123400Z"


def prepare_current_attempts(originals, configs):
    configs.mkdir()
    for number, earlier in ((54, EARLIER_ATTEMPTS), (55, 0)):
        events = []
        for attempt in range(1, earlier + 1):
            for index, check in enumerate(CHECKS):
                # 이전 시도의 늦은 관찰은 최신 결과에는 지지만 보고서 기준 시각에는 들어간다.
                timestamp = LATE_OBSERVATION if attempt == 1 and index == 1 else "2026-01-12T09:00:00Z"
                events.append(dict(schemaVersion=1, prNumber=number, headSha=TARGET, checkId=check,
                                   attempt=attempt, sequence=1, status="pending", observedAt=timestamp,
                                   eventId=f"event-{number}-a{attempt}-{index}", evidenceId=None))
        for index, (check, status) in enumerate(zip(CHECKS, OUTCOMES)):
            latest = dict(schemaVersion=1, prNumber=number, headSha=TARGET, checkId=check,
                          attempt=EARLIER_ATTEMPTS + 1, sequence=1, status=status, observedAt=LATEST_TIME)
            source = f"ev-{number}-latest-{index}"
            events.append(dict(latest, eventId=f"event-{number}-latest-{index}", evidenceId=source))
            save(originals / (source + ".json"), dict(latest, id=source, kind="check_result", executed=status != "skipped",
                                                       message="Local synthetic observation."))
        pr = dict(number=number, title="Synthetic current retry history", headSha=TARGET, requiredChecks=CHECKS[:2])
        save(configs / f"pr{number}.json", dict(schemaVersion=1, pr=pr, initialEvents=events, rerunEvents=[]))


def report_peak_bytes(relay, number):
    # HTTP 클라이언트, SQLite의 네이티브 메모리, 기동 시 시드 할당은 이 지표에서 제외한다.
    gc.collect()
    tracemalloc.start()
    try:
        value, _ = relay.handoff_with_reviewed_at(number, include_checks=True)
        assert len(value["checks"]) == len(CHECKS)
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


def measure_current_attempts(server, relay, store, get, samples, maximum_peak):
    results = {}
    port = server.server_port
    for number in (54, 55):
        route = f"/api/prs/{number}"
        board, _, _ = get(port, route)
        size = (EARLIER_ATTEMPTS + 1) * len(CHECKS) if number == 54 else len(CHECKS)
        assert len(board["history"]) == size
        expected_time = LATE_OBSERVATION if number == 54 else LATEST_TIME
        assert board["reviewedAt"] == expected_time
        assert [row["status"] for row in board["checks"]] == list(OUTCOMES)
        assert [row["attempt"] for row in board["checks"]] == [EARLIER_ATTEMPTS + 1] * len(CHECKS)
        record = dict(committedHistory=size, reviewedAt=expected_time, status=list(OUTCOMES), samplesMs=[])
        for label, suffix in (("plain", "/handoff"), ("detail", "/handoff?include=checks")):
            converted = 0
            convert = store.event_from_row

            def count(row):
                nonlocal converted
                converted += 1
                return convert(row)

            with patch.object(store, "event_from_row", count):
                value, _, reviewed_at = get(port, route + suffix)
            assert reviewed_at == expected_time
            if label == "detail":
                assert value["checks"] == board["checks"]
                value = value["report"]
            assert (value["prNumber"], value["headSha"], value["reviewState"]) == (number, TARGET, "reviewable")
            assert value["scope"] == list(CHECKS) and value["unverified"] == ["keyboard"]
            assert [item["id"] for item in value["evidence"]] == [row["evidenceId"] for row in board["checks"]]
            record[label + "EventObjects"] = converted
        record["reportPythonPeakBytes"] = report_peak_bytes(relay, number)
        record["reportCheckCount"] = len(CHECKS)
        results[str(number)] = record

    for iteration in range(samples):
        for number in ((55, 54) if iteration % 2 else (54, 55)):
            _, elapsed, _ = get(port, f"/api/prs/{number}/handoff?include=checks")
            results[str(number)]["samplesMs"].append(elapsed)
    for record in results.values():
        times = sorted(record["samplesMs"])
        record.update(p50Ms=median(times), p95Ms=times[ceil(len(times) * .95) - 1])
    if maximum_peak is not None:
        assert results["54"]["reportPythonPeakBytes"] <= maximum_peak, results["54"]
    return results
