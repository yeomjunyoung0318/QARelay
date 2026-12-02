import json
import logging
import os
import re
import secrets
import time
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from threading import Lock

from .http_routes import HttpRoute


SERVICE = "qa-relay-backend"
SPAN_KINDS = {
    "qa.http.request": 2,       # SERVER
    "qa.events.collect": 1,     # INTERNAL
    "qa.release.evaluate": 1,
    "qa.handoff.build": 1,
    "qa.summary.request": 3,    # CLIENT
}
TEXT_ATTRIBUTES = {
    "http.request.method": {"GET", "POST"},
    "http.route": {route.value for route in HttpRoute},
    "qa.ingest.source": {"event", "demo_rerun"},
    "qa.ingest.result": {"accepted", "duplicate", "mixed", "empty", "conflict"},
    "qa.review.state": {"on_hold", "reviewable"},
    "qa.summary.mode": {"demo", "unavailable"},
}
INTEGER_ATTRIBUTES = {
    "http.response.status_code", "qa.ingest.accepted", "qa.ingest.duplicate",
    "qa.checks.environment_blocked",
}
TRACEPARENT = re.compile(r"([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})")


def parse_traceparent(headers):
    if len(headers) != 1:
        return None
    value = headers[0].strip(" \t")
    match = TRACEPARENT.fullmatch(value[:55])
    if not match or match[1] == "ff" or int(match[2], 16) == 0 or int(match[3], 16) == 0:
        return None
    if len(value) > 55 and (match[1] == "00" or value[55] != "-" or "," in value):
        return None
    return match[2], match[3]


def new_id(byte_count):
    value = secrets.token_hex(byte_count)
    while int(value, 16) == 0:
        value = secrets.token_hex(byte_count)
    return value


@dataclass
class SpanResult:
    attributes: dict = field(default_factory=dict)
    failed: bool = False
    traceparent: str | None = None


class RequestBatch:
    def __init__(self, parent):
        self.trace_id, self.parent_id = parent or (new_id(16), None)
        self.spans = []


class LocalTraceFile:
    def __init__(self, directory):
        self.path = directory / f"traces-{os.getpid()}-{new_id(8)}.jsonl" if directory else None
        self.active = ContextVar("qa_request_trace", default=None)
        self.lock = Lock()
        self.write_failed = False
        # Windows Python 3.12에서 짧은 판정 구간도 분해할 수 있는 고해상도 카운터를 쓴다.
        self.epoch_offset_ns = time.time_ns() - time.perf_counter_ns()

    def timestamp(self):
        return str(self.epoch_offset_ns + time.perf_counter_ns())

    @contextmanager
    def request(self, headers):
        if self.path is None:
            yield SpanResult()
            return
        batch = RequestBatch(parse_traceparent(headers))
        token = self.active.set(batch)
        try:
            with self.span("qa.http.request") as result:
                yield result
        finally:
            self.active.reset(token)
            self._append(batch.spans)

    @contextmanager
    def span(self, name):
        result = SpanResult()
        batch = self.active.get()
        if batch is None:
            yield result
            return
        parent = batch.parent_id
        span_id = new_id(8)
        result.traceparent = f"00-{batch.trace_id}-{span_id}-01"
        start = self.timestamp()
        batch.parent_id = span_id
        try:
            yield result
        except BaseException:
            result.failed = True
            raise
        finally:
            end = self.timestamp()
            batch.parent_id = parent
            span = {
                "traceId": batch.trace_id, "spanId": span_id, "name": name,
                "kind": SPAN_KINDS[name], "flags": 1,
                "startTimeUnixNano": start, "endTimeUnixNano": end,
                "attributes": otlp_attributes(result.attributes, span_name=name),
                "status": {"code": 2 if result.failed else 1},
            }
            if parent is not None:
                span["parentSpanId"] = parent
            batch.spans.append(span)

    def _append(self, spans):
        envelope = {"resourceSpans": [{
            "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": SERVICE}}]},
            "scopeSpans": [{"scope": {"name": "qa-relay.backend"}, "spans": spans}],
        }]}
        line = (json.dumps(envelope, separators=(",", ":")) + "\n").encode("utf-8")
        # 요청 전체를 한 줄로 써서 동시에 종료된 요청의 레코드가 섞이지 않게 한다.
        with self.lock:
            try:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                with self.path.open("ab", buffering=0) as stream:
                    previous_end = stream.tell()
                    try:
                        if stream.write(line) != len(line):
                            raise OSError("불완전한 추적 레코드")
                    except OSError:
                        # 디스크 용량 등의 문제로 일부만 쓴 줄이 다음 요청에 붙는 것을 막는다.
                        stream.truncate(previous_end)
                        raise
            except OSError:
                if not self.write_failed:
                    logging.getLogger(__name__).warning("로컬 추적 파일 기록 실패")
                self.write_failed = True
            else:
                self.write_failed = False


def otlp_attributes(values, *, span_name=None):
    attributes = []
    for key, value in values.items():
        if key == "http.route" and span_name != "qa.http.request":
            continue
        if key in INTEGER_ATTRIBUTES and type(value) is int and value >= 0:
            encoded = {"intValue": str(value)}
        elif key == "qa.summary.enabled" and type(value) is bool:
            encoded = {"boolValue": value}
        elif type(value) is str and value in TEXT_ATTRIBUTES.get(key, ()):
            encoded = {"stringValue": value}
        else:
            continue
        attributes.append({"key": key, "value": encoded})
    return attributes
