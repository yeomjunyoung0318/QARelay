"""로컬 OTLP JSON 파일에서 구간별 지연과 같은 트레이스의 호출 관계를 읽는다."""

import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import re
import sys


# contracts/README.md의 백엔드 HTTP 경로 패턴이다. 수신한 원문 URL로 패턴을 만들지 않는다.
PUBLIC_HTTP_ROUTES = {
    "/health", "/api/prs", "/api/prs/{number}", "/api/prs/{number}/handoff",
    "/api/evidence/{id}", "/api/events", "/api/demo/prs/{number}/rerun",
}


def files_at(path):
    if path.is_file():
        return [path]
    if not path.is_dir():
        raise ValueError(f"추적 파일 또는 디렉터리를 찾을 수 없습니다: {path}")
    return sorted(file for file in path.iterdir() if file.suffix in {".ndjson", ".jsonl", ".json"} and file.is_file())


def read_spans(path):
    spans = {}
    duplicates = 0
    for file in files_at(path):
        with file.open(encoding="utf-8-sig") as lines:
            for number, line in enumerate(lines, start=1):
                if not line.strip():
                    continue
                try:
                    for resource in json.loads(line)["resourceSpans"]:
                        attrs = resource["resource"]["attributes"]
                        service = next(a["value"]["stringValue"] for a in attrs if a["key"] == "service.name")
                        for scope in resource["scopeSpans"]:
                            for item in scope["spans"]:
                                key = item["traceId"], item["spanId"]
                                if not re.fullmatch(r"[0-9a-fA-F]{32}", key[0]) or not re.fullmatch(r"[0-9a-fA-F]{16}", key[1]):
                                    raise ValueError("유효하지 않은 추적 ID")
                                if int(item["endTimeUnixNano"]) < int(item["startTimeUnixNano"]):
                                    raise ValueError("음수 지연")
                                entry = service, item
                                if key in spans:
                                    if spans[key] != entry:
                                        raise ValueError("기존 span과 충돌")
                                    duplicates += 1
                                else:
                                    spans[key] = entry
                except (KeyError, StopIteration, TypeError, ValueError) as error:
                    raise ValueError(f"OTLP 데이터를 확인할 수 없습니다: {file.name} {number}행") from error
    return spans, duplicates


def recorded_attribute(span, key, value_type):
    attributes = span.get("attributes")
    if not isinstance(attributes, list):
        return None
    values = [attr.get("value") for attr in attributes
              if isinstance(attr, dict) and attr.get("key") == key]
    if len(values) != 1 or not isinstance(values[0], dict) or values[0].keys() != {value_type}:
        return None
    return values[0][value_type]


def recorded_http_status(span):
    value = recorded_attribute(span, "http.response.status_code", "intValue")
    # OTLP JSON은 64비트 정수를 십진 문자열로도 전달한다.
    if isinstance(value, str) and re.fullmatch(r"-?[0-9]{1,19}", value):
        value = int(value)
    return value if type(value) is int and -(2**63) <= value < 2**63 else None


def recorded_http_route(span):
    kind = span.get("kind")
    if type(kind) is not int or kind != 2:  # OTLP SpanKind.SERVER
        return None
    route = recorded_attribute(span, "http.route", "stringValue")
    return route if isinstance(route, str) and route in PUBLIC_HTTP_ROUTES else None


def summarize(spans, duplicates, trace_id):
    by_name = defaultdict(list)
    trace_ids = set()
    timeline = []
    for (trace, span_id), (service, item) in spans.items():
        if trace_id and trace != trace_id:
            continue
        start = int(item["startTimeUnixNano"])
        duration = (int(item["endTimeUnixNano"]) - start) / 1_000_000
        error = item.get("status", {}).get("code", 0) == 2
        by_name[service, item["name"]].append((duration, error))
        trace_ids.add(trace)
        if trace_id:
            row = {"startNs": str(start), "service": service, "name": item["name"],
                   "spanId": span_id, "parentSpanId": item.get("parentSpanId"),
                   "durationMs": round(duration, 3), "error": error}
            http_status = recorded_http_status(item)
            if http_status is not None:
                row["httpStatus"] = http_status
            http_route = recorded_http_route(item)
            if http_route is not None:
                row["httpRoute"] = http_route
            timeline.append(row)
    measurements = []
    for (service, name), values in sorted(by_name.items()):
        durations = sorted(d for d, _ in values)
        n = len(values)
        measurements.append({"service": service, "span": name, "n": n,
                             "p50Ms": round(durations[math.ceil(n * .5) - 1], 3),
                             "p95Ms": round(durations[math.ceil(n * .95) - 1], 3),
                             "errorSpans": sum(error for _, error in values)})
    result = {"traces": sorted(trace_ids), "duplicateRecordsInFiles": duplicates, "measurements": measurements}
    if trace_id:
        result["timeline"] = sorted(timeline, key=lambda i: int(i["startNs"]))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    parser.add_argument("--trace-id", help="하나의 traceId를 지정하면 부모 span과 시간순 경로를 출력")
    args = parser.parse_args()
    try:
        spans, duplicates = read_spans(args.path)
        result = summarize(spans, duplicates, args.trace_id)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(str(error), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=True, indent=2))
    return 0 if result["measurements"] else 1


if __name__ == "__main__":
    sys.exit(main())
