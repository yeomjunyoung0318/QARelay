import json
import time

from local_service import BackendProcessTest


SAMPLE_TRACE = "6655c7a93e1540e781688f8cee687fd2"
CALLER_SPAN = "b25938f83e057ab3"
MARKER = "synthetic-private-note"


def caller_headers(trace_id=SAMPLE_TRACE):
    return {"traceparent": f"00-{trace_id}-{CALLER_SPAN}-01", "X-Test-Note": MARKER}


def spans(record):
    return record["resourceSpans"][0]["scopeSpans"][0]["spans"]


def attributes(span):
    return {item["key"]: next(iter(item["value"].values())) for item in span["attributes"]}


class TraceFileTest(BackendProcessTest):
    def setUp(self):
        super().setUp()
        self.trace_dir = self.temp / "otlp"

    def records(self, count, trace_id=None):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            matches = []
            for path in self.trace_dir.glob("*.jsonl"):
                # 응답 전송 후 내보내므로 줄바꿈까지 기록된 요청을 기다린다.
                for line in path.read_bytes().split(b"\n")[:-1]:
                    self.assertNotIn(b"\r", line)
                    self.assertNotIn(MARKER.encode(), line)
                    record = json.loads(line.decode("utf-8"))
                    if trace_id is None or spans(record)[0]["traceId"] == trace_id:
                        matches.append(record)
            if len(matches) >= count:
                return matches
            time.sleep(0.01)
        self.fail(f"{count} complete trace records expected, got {len(matches)}")

    def assert_tree(self, record, trace_id):
        resource = record["resourceSpans"][0]
        self.assertEqual(resource["resource"]["attributes"], [
            {"key": "service.name", "value": {"stringValue": "qa-relay-backend"}}
        ])
        batch = spans(record)
        by_id = {span["spanId"]: span for span in batch}
        self.assertEqual(len(by_id), len(batch))
        server, = [span for span in batch if span["kind"] == 2]
        self.assertEqual(server["parentSpanId"], CALLER_SPAN)
        for span in batch:
            self.assertEqual(span["traceId"], trace_id)
            self.assertRegex(span["spanId"], r"^[0-9a-f]{16}$")
            self.assertNotEqual(int(span["spanId"], 16), 0)
            for key in ("startTimeUnixNano", "endTimeUnixNano"):
                self.assertRegex(span[key], r"^[1-9][0-9]+$")
            start, end = (int(span[key]) for key in ("startTimeUnixNano", "endTimeUnixNano"))
            self.assertLess(start, end)
            for item in span["attributes"]:
                if "intValue" in item["value"]:
                    self.assertRegex(item["value"]["intValue"], r"^[0-9]+$")
            if span is not server:
                self.assertNotIn("http.route", attributes(span))
                parent = by_id[span["parentSpanId"]]
                self.assertLessEqual(int(parent["startTimeUnixNano"]), start)
                self.assertLessEqual(end, int(parent["endTimeUnixNano"]))
        return server
