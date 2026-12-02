"""한 측정의 이벤트·보드·인수인계와 실제 OTLP 구간을 같은 trace ID로 대조한다."""

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys

from ops.observability.trace_report import read_spans, summarize


def attributes(item):
    return {entry["key"]: next(iter(entry["value"].values())) for entry in item.get("attributes", [])}


def sample_observations(trace):
    by_name = defaultdict(list)
    for span in trace.values():
        by_name[span["name"]].append(span)

    def parent_is(span, name):
        return trace.get(span.get("parentSpanId"), {}).get("name") == name

    requests = by_name["qa.http.request"]
    collections = by_name["qa.events.collect"]
    decisions = by_name["qa.release.evaluate"]
    reports = by_name["qa.handoff.build"]
    calls = by_name["qa.summary.request"]
    request_parents = {span.get("parentSpanId") for span in requests}
    direct_decisions = [span for span in decisions if parent_is(span, "qa.http.request")]
    branches = {span.get("parentSpanId") for span in collections + reports + direct_decisions}
    connected = (
        len(requests) == 3 and len(request_parents) == 1 and None not in request_parents
        and branches == {span["spanId"] for span in requests}
        and len(collections) == 1 and parent_is(collections[0], "qa.http.request")
        and len(reports) == 1 and parent_is(reports[0], "qa.http.request")
        and len(decisions) == 2
        and {trace.get(span.get("parentSpanId"), {}).get("name") for span in decisions}
            == {"qa.http.request", "qa.handoff.build"}
        and all(parent_is(span, "qa.handoff.build") for span in calls)
    )
    return {
        "connectedSamples": int(connected),
        "summaryCalls": len(calls),
        "summaryErrors": sum(span.get("status", {}).get("code") == 2 for span in calls),
        "blockedSamples": int(any(int(attributes(span).get("qa.checks.environment_blocked", 0)) > 0 for span in decisions)),
    }


def snapshot(folder):
    run = json.loads((folder / "measurements.json").read_text(encoding="utf-8"))
    rows = {row["traceId"]: row for row in run["results"]}
    if len(rows) != run["samples"] or len(rows) != len(run["results"]):
        raise ValueError("샘플 수 또는 trace ID가 원본과 일치하지 않습니다.")
    source = folder / "traces"
    if not source.is_dir():
        source = folder / "traces.jsonl"
    spans, duplicates = read_spans(source)
    selected = {key: value for key, value in spans.items() if key[0] in rows}
    traces = defaultdict(dict)
    for (trace_id, span_id), (_, span) in selected.items():
        traces[trace_id][span_id] = span
    totals = Counter()
    for trace in traces.values():
        totals.update(sample_observations(trace))
    return {
        "codeSha": run["codeSha"], "environment": run["environment"], "fixtureSha": run["fixtureSha"],
        "summaryMode": run["summaryMode"], "samples": run["samples"], "passed": run["passed"],
        "failed": run["failed"], "skipped": run["skipped"], "unmeasuredLatencies": run["unmeasuredLatencies"],
        "latencyMs": run["latencyMs"], "samplesWithSpans": len(traces), "spanCount": len(selected),
        "duplicateRecordsInFiles": duplicates, "connectedSamples": totals["connectedSamples"],
        "summaryCalls": totals["summaryCalls"] if traces else None,
        "summaryErrors": totals["summaryErrors"] if traces else None,
        "blockedSamples": totals["blockedSamples"] if traces else None,
        "operations": summarize(selected, duplicates, None)["measurements"],
    }


def prometheus_text(data):
    # 한 번의 합성 측정 값이므로 재수집 간 차분 또는 rate로 해석하지 않도록 gauge로 내보낸다.
    lines = []
    gauges = {
        "samples": ("samples", data["samples"]),
        "connected_samples": ("samples with the measured HTTP and internal parent relationships", data["connectedSamples"]),
        "summary_calls": ("observed summary calls", data["summaryCalls"]),
        "summary_errors": ("observed summary calls that failed", data["summaryErrors"]),
        "blocked_samples": ("samples where release evaluation observed any environment-blocked check", data["blockedSamples"]),
    }
    for suffix, (help_text, value) in gauges.items():
        if value is not None:
            metric = "qa_relay_snapshot_" + suffix
            lines.extend([f"# HELP {metric} Last local measurement: {help_text}.", f"# TYPE {metric} gauge", f"{metric} {value}"])
    metric = "qa_relay_snapshot_http_seconds"
    lines.extend([f"# HELP {metric} Cumulative HTTP elapsed time from synthetic event submission.", f"# TYPE {metric} gauge"])
    for key, stage in (("ackMs", "ack"), ("boardMs", "board"), ("reportMs", "report")):
        if key in data["latencyMs"]:
            for point in ("p50", "p95"):
                seconds = data["latencyMs"][key][point] / 1000
                lines.append(f'{metric}{{stage="{stage}",statistic="{point}"}} {seconds:.6f}')
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="measurements.json과 traces 폴더 또는 traces.jsonl이 있는 작업 폴더")
    parser.add_argument("--prometheus", action="store_true", help="Prometheus 0.0.4 게이지 텍스트로 출력")
    args = parser.parse_args()
    try:
        data = snapshot(args.folder)
    except (KeyError, OSError, TypeError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 1
    if args.prometheus:
        sys.stdout.buffer.write(prometheus_text(data).encode("utf-8"))
    else:
        print(json.dumps(data, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
