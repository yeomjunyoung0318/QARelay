"""보고서 HTTP에서 실제 실행한 조회를 같은 DB에서 읽어 수신 순서와 SQLite 작업량을 측정한다."""

from contextlib import closing
from hashlib import sha256
import math
import sqlite3
import statistics
from unittest.mock import patch

from report_attempt_memory import CHECKS, EARLIER_ATTEMPTS, LATE_OBSERVATION, LATEST_TIME, OUTCOMES, TARGET


def observed_report(service, get, port, path):
    statements = []
    connect = service.events._connect

    def recording_connection():
        db = connect()
        db.set_trace_callback(statements.append)
        return db

    with patch.object(service.events, "_connect", recording_connection):
        doc, _, reviewed_at = get(port, path)
    selects = [statement for statement in statements if statement.lstrip().upper().startswith("SELECT")]
    assert len(selects) == 1, selects
    return doc, reviewed_at, selects[0]


def query_work(db, sql, expected_ids):
    plan = [row["detail"] for row in db.execute("EXPLAIN QUERY PLAN " + sql)]
    calls = 0

    def count_instructions():
        nonlocal calls
        calls += 1
        return 0

    # execute가 첫 행을 준비한다. 계측 콜백이 설치된 시간은 HTTP 지연 표본에서 제외한다.
    db.set_progress_handler(count_instructions, 1)
    try:
        with closing(db.execute(sql)) as cursor:
            at_first = calls
            ordered_ids = [row["eventId"] for row in cursor]
    finally:
        db.set_progress_handler(None, 0)
    assert ordered_ids == expected_ids
    return {"sql": sql, "queryPlan": plan, "eventRows": len(ordered_ids),
            "orderedIdSha256": sha256("\n".join(ordered_ids).encode()).hexdigest(),
            "progressCallsAtExecuteReturn": at_first, "progressCallsAtCompletion": calls}


def measure_report_query_order(port, service, get, samples, before):
    results = {}
    with closing(sqlite3.connect(service.settings.db_path)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        storage = {"sqlite": sqlite3.sqlite_version, "pages": db.execute("PRAGMA page_count").fetchone()[0],
                   "pageBytes": db.execute("PRAGMA page_size").fetchone()[0], "progressInterval": 1}
        for number in (54, 55):
            path = f"/api/prs/{number}"
            board, _, _ = get(port, path)
            ids = [event["eventId"] for event in board["history"] if event["headSha"] == TARGET]
            assert len(ids) == (EARLIER_ATTEMPTS + 1 if number == 54 else 1) * len(CHECKS)
            plain, plain_at, query = observed_report(service, get, port, path + "/handoff")
            detail, detail_at, detail_query = observed_report(service, get, port, path + "/handoff?include=checks")
            assert query == detail_query
            assert board["reviewedAt"] == plain_at == detail_at == (LATE_OBSERVATION if number == 54 else LATEST_TIME)
            assert detail["checks"] == board["checks"]
            assert [row["status"] for row in board["checks"]] == list(OUTCOMES)
            assert plain["headSha"] == TARGET and plain["prNumber"] == number and plain["reviewState"] == "reviewable"
            assert plain == dict(detail["report"], generatedAt=plain["generatedAt"])
            assert [source["id"] for source in plain["evidence"]] == [check["evidenceId"] for check in board["checks"]]
            work = query_work(db, query, ids)
            if before:
                prior = before["prs"][str(number)]
                assert work["orderedIdSha256"] == prior["orderedIdSha256"]
                if number == 54:
                    assert work["progressCallsAtExecuteReturn"] <= prior["progressCallsAtExecuteReturn"] // 4, work
                    assert work["progressCallsAtCompletion"] < prior["progressCallsAtCompletion"], work
                else:
                    assert work["progressCallsAtCompletion"] <= 2 * prior["progressCallsAtCompletion"], work
            results[str(number)] = {**work, "reviewedAt": detail_at, "report": plain, "checks": detail["checks"], "samplesMs": []}

    for iteration in range(samples):
        for number in ((55, 54) if iteration % 2 else (54, 55)):
            _, elapsed, _ = get(port, f"/api/prs/{number}/handoff?include=checks")
            results[str(number)]["samplesMs"].append(elapsed)
    for record in results.values():
        times = sorted(record["samplesMs"])
        record.update(p50Ms=statistics.median(times), p95Ms=times[math.ceil(samples * .95) - 1])
    return results, storage
