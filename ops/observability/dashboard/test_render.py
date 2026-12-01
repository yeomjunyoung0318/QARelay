from contextlib import redirect_stderr
from html.parser import HTMLParser
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from ops.observability.dashboard.render import comparison, main
from ops.observability.flow_snapshot import snapshot


EVIDENCE = Path(__file__).resolve().parents[2] / "evidence/observability"
FOLDERS = [EVIDENCE / name for name in ("before-tracing", "with-tracing", "ai-off-before", "ai-off-after")]


class TableRows(HTMLParser):
    def __init__(self, page):
        super().__init__()
        self.rows = {}
        self.cells = []
        self.cell = None
        self.feed(page)

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.cells = []
        if tag in ("td", "th"):
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in ("td", "th"):
            self.cells.append("".join(self.cell))
            self.cell = None
        if tag == "tr" and len(self.cells) > 1:
            self.rows[self.cells[0]] = self.cells[1:]


class DashboardTests(unittest.TestCase):
    def test_visible_cells_match_the_recorded_snapshots_in_order(self):
        rows = TableRows(comparison(FOLDERS)).rows
        self.assertEqual(rows["측정 폴더"], [folder.name for folder in FOLDERS])
        self.assertEqual(rows["표본 수"], ["14", "14", "7", "7"])
        runs = [snapshot(folder) for folder in FOLDERS]
        fields = {
            "대상 코드 SHA": "codeSha", "합성 PR SHA": "fixtureSha", "측정 환경": "environment",
            "요약 모드": "summaryMode", "표본 수": "samples", "통과": "passed", "실패": "failed",
            "스킵": "skipped", "지연 미측정": "unmeasuredLatencies", "span이 있는 표본": "samplesWithSpans",
            "연결된 표본": "connectedSamples", "요약 호출": "summaryCalls", "요약 오류": "summaryErrors",
            "환경 차단 표본": "blockedSamples",
        }
        for label, key in fields.items():
            expected = ["미측정" if run[key] is None else str(run[key]) for run in runs]
            self.assertEqual(rows[label], expected, label)
        for label, key in [("수집 응답", "ackMs"), ("보드 조회", "boardMs"), ("보고서 조회", "reportMs")]:
            for point in ("p50", "p95"):
                self.assertEqual(rows[f"{label} {point}"], [str(run["latencyMs"][key][point]) for run in runs])
        self.assertEqual(rows["요약 오류"], ["미측정", "0", "7", "0"])

    def test_add_folder_and_preserve_missing_latency_and_literal_text(self):
        with TemporaryDirectory() as temporary:
            folder = Path(temporary) / "새 조건 & 비교"
            folder.mkdir()
            source = json.loads((FOLDERS[0] / "measurements.json").read_text(encoding="utf-8"))
            source.update(environment="합성 <측정> & Windows", latencyMs={},
                          unmeasuredLatencies=source["samples"])
            (folder / "measurements.json").write_text(json.dumps(source), encoding="utf-8")
            (folder / "traces.jsonl").write_text("", encoding="utf-8")
            output = folder / "out/data.html"
            self.assertEqual(main([*map(str, FOLDERS), str(folder), "--output", str(output)]), 0)
            rows = TableRows(output.read_text(encoding="utf-8")).rows
            self.assertEqual(rows["측정 폴더"], [f.name for f in FOLDERS] + [folder.name])
            self.assertEqual(rows["수집 응답 p50"][-1], "미측정")
            self.assertEqual(rows["지연 미측정"][-1], "14")
            self.assertEqual(rows["측정 환경"][-1], source["environment"])

    def test_bad_folder_preserves_existing_output(self):
        with TemporaryDirectory() as temporary:
            output = Path(temporary) / "comparison.html"
            output.write_text("이전 결과", encoding="utf-8")
            with redirect_stderr(StringIO()):
                self.assertEqual(main([*map(str, FOLDERS), temporary, "--output", str(output)]), 1)
            self.assertEqual(output.read_text(encoding="utf-8"), "이전 결과")

    def test_render_is_reproducible_and_contains_license(self):
        page = comparison(FOLDERS)
        self.assertEqual(comparison(FOLDERS), page)
        self.assertIn("The MIT License (MIT)", page)
        self.assertIn("Bootstrap  v5.3.8", page)


if __name__ == "__main__":
    unittest.main()
