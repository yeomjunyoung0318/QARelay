import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from ops.observability.flow_snapshot import prometheus_text, sample_observations, snapshot
from ops.observability.trace_report import read_spans


EVIDENCE = Path(__file__).resolve().parents[1] / "evidence" / "observability"


class FlowSnapshotTests(unittest.TestCase):
    def test_initial_health_and_repeated_evaluations_are_excluded(self):
        result = snapshot(EVIDENCE / "with-tracing")
        self.assertEqual((result["samples"], result["connectedSamples"], result["spanCount"]), (14, 14, 112))
        self.assertEqual((result["blockedSamples"], result["summaryCalls"], result["summaryErrors"]), (2, 14, 0))

    def test_missing_instrumentation_is_distinct_from_a_measured_zero(self):
        result = snapshot(EVIDENCE / "before-tracing")
        self.assertEqual(result["samplesWithSpans"], 0)
        self.assertIsNone(result["summaryErrors"])
        self.assertNotIn("qa_relay_snapshot_summary_errors", prometheus_text(result))
        unavailable = snapshot(EVIDENCE / "ai-off-before")
        self.assertEqual((unavailable["passed"], unavailable["summaryErrors"]), (7, 7))

    def test_missing_parent_breaks_the_measured_flow(self):
        folder = EVIDENCE / "with-tracing"
        trace_id = json.loads((folder / "measurements.json").read_text())["results"][0]["traceId"]
        spans, _ = read_spans(folder / "traces.jsonl")
        sample = {sid: span.copy() for (tid, sid), (_, span) in spans.items() if tid == trace_id}
        self.assertEqual(sample_observations(sample)["connectedSamples"], 1)
        collection = next(span for span in sample.values() if span["name"] == "qa.events.collect")
        del collection["parentSpanId"]
        self.assertEqual(sample_observations(sample)["connectedSamples"], 0)

    def test_duplicate_span_records_and_conflicts(self):
        line = (EVIDENCE / "with-tracing" / "traces.jsonl").read_bytes().splitlines(keepends=True)[0]
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "sample.jsonl"
            path.write_bytes(line + line)
            unique, duplicates = read_spans(path)
            self.assertEqual(duplicates, len(unique))
            different = json.loads(line)
            different["resourceSpans"][0]["scopeSpans"][0]["spans"][0]["status"]["code"] = 2
            with path.open("ab") as output:
                output.write(json.dumps(different).encode() + b"\n")
            with self.assertRaisesRegex(ValueError, "sample.jsonl 3"):
                read_spans(path)
