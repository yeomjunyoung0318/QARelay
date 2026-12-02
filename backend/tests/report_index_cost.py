"""같은 시험 DB에서 보고서 조회를 비교하고, 각 DB의 복사본에서 HTTP 수집 비용을 잰다."""

import argparse
from contextlib import closing, contextmanager
from dataclasses import replace
from http.client import HTTPConnection
import json
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
from threading import Thread
from time import perf_counter


ROOT = Path(__file__).resolve().parents[2]
SAMPLES = 7
BATCH_SIZE = 32


def get(port, path):
    started = perf_counter()
    with closing(HTTPConnection("127.0.0.1", port, timeout=10)) as connection:
        connection.request("GET", path)
        with connection.getresponse() as response:
            assert response.status == 200, (path, response.status)
            document = json.loads(response.read())
            return document, round((perf_counter() - started) * 1000, 3), response.getheader("QA-Reviewed-At")


def storage(path):
    with closing(sqlite3.connect(path)) as db:
        return dict(pages=db.execute("PRAGMA page_count").fetchone()[0], bytes=path.stat().st_size,
                    pageBytes=db.execute("PRAGMA page_size").fetchone()[0],
                    journal=db.execute("PRAGMA journal_mode").fetchone()[0],
                    synchronous=db.execute("PRAGMA synchronous").fetchone()[0])


@contextmanager
def serving(service):
    from backend.src.http_api import RelayHTTPServer

    with RelayHTTPServer(service) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


def report_costs(service, originals, published, baseline):
    from report_query_order import measure_report_query_order

    reads = {}
    with serving(service) as port:
        reports, _ = measure_report_query_order(port, service, get, SAMPLES, None if baseline else published)
        for number, result in reports.items():
            expected = published["prs"][number]
            assert result["report"] == dict(expected["report"], generatedAt=result["report"]["generatedAt"])
            assert all(result[key] == expected[key] for key in ("checks", "reviewedAt", "orderedIdSha256"))
            for source in result["report"]["evidence"]:
                original = json.loads((originals / (source["id"] + ".json")).read_bytes())
                assert get(port, source["sourceUrl"])[0] == original
            reads[number] = {key: result[key] for key in (
                "eventRows", "progressCallsAtExecuteReturn", "progressCallsAtCompletion",
                "orderedIdSha256", "queryPlan", "p50Ms", "p95Ms",
            )}
    return reads


def collect_samples(port, initial):
    from local_service import http_json

    next_attempt = max(event["attempt"] for event in initial) + 1
    observations = [dict(initial[0], eventId=f"index-cost-{i}", attempt=next_attempt + i)
                    for i in range(SAMPLES * BATCH_SIZE)]
    times = []
    for offset in range(0, len(observations), BATCH_SIZE):
        batch = observations[offset:offset + BATCH_SIZE]
        started = perf_counter()
        replies = [http_json(port, "POST", "/api/events", event) for event in batch]
        times.append(round((perf_counter() - started) * 1000, 3))
        assert replies == [(201, dict(schemaVersion=1, eventId=event["eventId"], result="accepted")) for event in batch]
    first = observations[0]
    for event, status in ((first, 200), (dict(first, status="failed"), 409), (dict(first, eventId="same-slot"), 409)):
        code, reply = http_json(port, "POST", "/api/events", event)
        assert code == status and (code != 200 or reply["result"] == "duplicate")
    return observations, times


def measure(product, database, scratch, baseline):
    # 두 프로세스는 같은 픽스처와 계측기를 쓰고 백엔드 소스 경로만 바꾼다.
    sys.path.insert(0, str(product))
    sys.path.append(str(ROOT / "tests/e2e"))
    from backend.src.relay import Relay
    from backend.src.settings import Settings
    from report_attempt_memory import prepare_current_attempts

    originals, configs = scratch / "originals", scratch / "prs"
    shutil.copytree(product / "contracts/examples/evidence", originals)
    prepare_current_attempts(originals, configs)
    published = json.loads((ROOT / "ops/evidence/observability/report-query-order-before.json").read_bytes())
    settings = Settings(0, database, originals, "127.0.0.1", 4311, ai_timeout=1, ai_enabled=False,
                        additional_demos_dir=configs)
    reads = report_costs(Relay(settings), originals, published, baseline)
    write_db = scratch / "collect.sqlite3"
    shutil.copyfile(database, write_db)
    write_settings = replace(settings, db_path=write_db)
    initial = json.loads((configs / "pr54.json").read_bytes())["initialEvents"]
    with serving(Relay(write_settings)) as port:
        received, times = collect_samples(port, initial)
    restarted = Relay(write_settings)
    assert restarted.events.history(54) == initial + received
    assert restarted.events.history(55) == json.loads((configs / "pr55.json").read_bytes())["initialEvents"]
    return dict(sqlite=sqlite3.sqlite_version, reports=reads, seeded=storage(database), collected=storage(write_db),
                postsPerSample=BATCH_SIZE, collectMs=times)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("product", type=Path, help="backend와 contracts가 있는 소스 루트")
    parser.add_argument("database", type=Path, help="격리 폴더에서 변경 전후에 다시 열 시험 DB")
    parser.add_argument("--baseline", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=args.database.resolve().parent) as temp:
        print(json.dumps(measure(args.product.resolve(), args.database.resolve(), Path(temp), args.baseline)))
