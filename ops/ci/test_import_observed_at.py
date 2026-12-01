"""로컬 CI 이벤트와 원본의 UTC 시점 및 원래 표기를 실제 가져오기 명령으로 확인한다."""

from hashlib import sha256
import json
import sys

from test_import_ci_bundle import ImportBoardCase, read, run_import_tests, write


MILLISECONDS = "2026-12-01T19:27:49.544Z"
MICROSECONDS = "2026-12-01T19:27:49.544000Z"


class ObservedAtTests(ImportBoardCase):
    def setUp(self):
        super().setUp()
        self.trace_dir = self.folder / "traces"
        self.start_backend(trace_dir=self.trace_dir)
        self.initial = self.board("not_run", "on_hold", 0)
        self.bundle = self.copy_bundle("utc")
        self.event_file = self.bundle / "event.json"
        source_name = read(self.event_file)["evidenceId"] + ".json"
        self.source_file = self.bundle / "evidence" / source_name
        self.installed = self.sources / source_name

    def set_times(self, event_at, source_at):
        for path, stamp in ((self.event_file, event_at), (self.source_file, source_at)):
            document = read(path)
            if document["observedAt"] != stamp:
                write(path, dict(document, observedAt=stamp))

    def post_statuses(self):
        requests = []
        for path in self.trace_dir.glob("*.jsonl"):
            for line in path.read_bytes().splitlines(keepends=True):
                if not line.endswith(b"\n"):
                    continue
                for span in json.loads(line)["resourceSpans"][0]["scopeSpans"][0]["spans"]:
                    if span["name"] == "qa.http.request":
                        attrs = {item["key"]: item["value"] for item in span["attributes"]}
                        requests.append((attrs["http.request.method"]["stringValue"],
                                         int(attrs["http.response.status_code"]["intValue"])))
        self.assertIn(("GET", 200), requests)
        return [code for method, code in requests if method == "POST"]

    def assert_receipt(self, result, source, outcome):
        event = read(self.event_file)
        self.assertEqual((result["source"], result["publication"], result["evidenceId"]),
                         (source, outcome, event["evidenceId"]))
        self.assertEqual(result["receipt"], {"schemaVersion": 1, "eventId": event["eventId"], "result": outcome})

    def reject_without_install(self):
        result = self.invoke(self.bundle, code=2)
        self.assertEqual(result["publication"], "unconfirmed")
        self.assertNotIn("receipt", result)
        self.assertEqual(list(self.sources.iterdir()), [])
        self.assertEqual(self.board("not_run", "on_hold", 0), self.initial)
        return result

    def test_same_instant_keeps_both_spellings(self):
        self.set_times(MICROSECONDS, MILLISECONDS)
        input_bytes = self.source_file.read_bytes()
        result = self.invoke(self.bundle)
        self.assert_receipt(result, "installed", "accepted")
        board = self.board("passed", "reviewable", 1)
        history = self.get("/api/prs/44")["history"]
        source = self.get(board["sourceUrl"])
        self.assertEqual(history, [read(self.event_file)])
        self.assertEqual(history[0]["observedAt"], MICROSECONDS)
        self.assertEqual(source, read(self.source_file))
        self.assertEqual(source["observedAt"], MILLISECONDS)
        self.assertEqual(self.installed.read_bytes(), input_bytes)
        posts = self.post_statuses()
        self.assertEqual(posts, [201])
        self.observations.update(result=result, board=board, history=history, source=source, postStatuses=posts,
                                 inputSha256=sha256(input_bytes).hexdigest(),
                                 installedSha256=sha256(self.installed.read_bytes()).hexdigest())

    def test_one_microsecond_difference(self):
        event_at = "2026-12-01T19:27:49.544001Z"
        self.set_times(event_at, MILLISECONDS)
        result = self.reject_without_install()
        posts = self.post_statuses()
        self.assertEqual(posts, [])
        self.observations.update(eventAt=event_at, originalAt=MILLISECONDS, result=result,
                                 originals=0, postStatuses=posts, board=self.initial)

    def test_invalid_calendar_and_v1_utc_format(self):
        bad_date = "2026-02-29T19:27:49.544Z"
        seven_digits = "2026-12-01T19:27:49.5440000Z"
        offset = "2026-12-01T19:27:49.544+00:00"
        cases = [(bad_date, bad_date), (bad_date, MILLISECONDS), (MILLISECONDS, bad_date),
                 (seven_digits, MILLISECONDS), (MILLISECONDS, seven_digits), (offset, offset)]
        rejected = []
        for event_at, source_at in cases:
            with self.subTest(event=event_at, source=source_at):
                self.set_times(event_at, source_at)
                result = self.reject_without_install()
                rejected.append(dict(eventAt=event_at, originalAt=source_at, result=result))
        posts = self.post_statuses()
        self.assertEqual(posts, [])
        self.observations.update(inputs=rejected, originals=0, postStatuses=posts, board=self.initial)

    def test_replay_preserves_existing_original_and_one_event(self):
        event_at = "2024-02-29T08:15:20Z"
        source_at = "2024-02-29T08:15:20.000000Z"
        self.set_times(event_at, source_at)
        # 같은 JSON이 이미 다른 들여쓰기와 BOM으로 저장된 경우에도 기존 바이트는 유지한다.
        existing = json.dumps(read(self.source_file), ensure_ascii=False, indent=4).encode("utf-8-sig")
        self.assertNotEqual(existing, self.source_file.read_bytes())
        self.installed.write_bytes(existing)
        first = self.invoke(self.bundle)
        self.assert_receipt(first, "reused", "accepted")
        second = self.invoke(self.bundle)
        self.assert_receipt(second, "reused", "duplicate")
        self.assertEqual(self.installed.read_bytes(), existing)
        # 설치된 원본 자체의 시각 문자열을 바꾼 새 문서는 기존 원본 ID와 충돌한다.
        self.set_times(event_at, event_at)
        conflict = self.invoke(self.bundle, code=3)
        self.assertNotIn("receipt", conflict)
        self.assertEqual(self.installed.read_bytes(), existing)
        self.assertEqual(list(self.sources.iterdir()), [self.installed])
        board = self.board("passed", "reviewable", 1)
        history = self.get("/api/prs/44")["history"]
        source = self.get(board["sourceUrl"])
        self.assertEqual(history, [read(self.event_file)])
        self.assertEqual(source, json.loads(existing))
        posts = self.post_statuses()
        self.assertEqual(posts, [201, 200])
        self.observations.update(first=first, replay=second, conflict=conflict, board=board, history=history,
                                 source=source, postStatuses=posts, existingSha256=sha256(existing).hexdigest(),
                                 finalSha256=sha256(self.installed.read_bytes()).hexdigest())


if __name__ == "__main__":
    sys.exit(run_import_tests(ObservedAtTests))
