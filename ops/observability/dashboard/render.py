"""합성 측정 폴더들의 snapshot을 독립 HTML 비교표로 저장한다."""

import argparse
from html import escape
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile

from ops.observability.flow_snapshot import snapshot


ROOT = Path(__file__).resolve().parents[3]
CSS = ROOT / "frontend/src/vendor/bootstrap-5.3.8.min.css"
LICENSE = ROOT / "docs/frontend-evidence/bootstrap-LICENSE.txt"
MISSING = "미측정"


def value_text(value):
    return MISSING if value is None else escape(str(value))


def metric_row(label, values, css_class=""):
    cells = "".join(f'<td class="{css_class}">{value_text(value)}</td>' for value in values)
    return f'<tr><th scope="row">{escape(label)}</th>{cells}</tr>'


def metric_group(title, rows, columns):
    return (f'<tbody><tr class="table-light"><th colspan="{columns}" scope="rowgroup">'
            f'<span class="group-label">{escape(title)}</span></th></tr>\n' + "\n".join(rows) + "\n</tbody>")


def comparison(folders):
    runs = [snapshot(folder) for folder in folders]
    labels = [folder.resolve().name for folder in folders]
    headers = "".join(f'<th scope="col"><span tabindex="0">{escape(label if labels.count(label) == 1 else str(folder))}</span></th>'
                      for folder, label in zip(folders, labels))
    columns = len(runs) + 1

    def fields(entries):
        return [metric_row(label, (run[key] for run in runs), "font-monospace text-break" if key.endswith("Sha") else "")
                for key, label in entries]

    conditions = fields([
        ("codeSha", "대상 코드 SHA"), ("fixtureSha", "합성 PR SHA"), ("environment", "측정 환경"),
        ("summaryMode", "요약 모드"), ("samples", "표본 수"),
    ])
    results = fields([("passed", "통과"), ("failed", "실패"), ("skipped", "스킵"),
                      ("unmeasuredLatencies", "지연 미측정")])
    latencies = []
    for stage, label in [("ackMs", "수집 응답"), ("boardMs", "보드 조회"), ("reportMs", "보고서 조회")]:
        for percentile in ("p50", "p95"):
            values = [(run["latencyMs"].get(stage) or {}).get(percentile) for run in runs]
            latencies.append(metric_row(f"{label} {percentile}", values))
    traces = fields([("samplesWithSpans", "span이 있는 표본"), ("connectedSamples", "연결된 표본"),
                     ("summaryCalls", "요약 호출"), ("summaryErrors", "요약 오류"),
                     ("blockedSamples", "환경 차단 표본")])
    groups = "\n".join([
        metric_group("측정 조건", conditions, columns),
        metric_group("누적 지연 (ms)", latencies, columns),
        metric_group("추적 관측 (건)", traces, columns),
        metric_group("흐름 검증 (건)", results, columns),
    ])
    stylesheet = CSS.read_text(encoding="utf-8").split("/*# sourceMappingURL=")[0]
    license_notice = LICENSE.read_text(encoding="utf-8")
    return f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>운영 측정 비교 · QA Relay</title>
<style>/* {license_notice} */
{stylesheet}
.table thead th {{min-width: 13rem}}
.table thead th:first-child {{min-width: 9rem}}
.table th[scope=row], .table th:first-child[scope=col] {{position: sticky; left: 0}}
.table td {{font-variant-numeric: tabular-nums}}
.table td, .table th {{padding-inline: .75rem}}
.group-label {{position: sticky; left: .75rem}}
.table-responsive {{overflow-y: hidden; scroll-padding-inline-start: 9rem; scroll-snap-type: x mandatory}}
.table thead th:not(:first-child) {{scroll-snap-align: start}}
.table-responsive:focus-visible, th span:focus {{outline: 2px solid var(--bs-primary); outline-offset: 1px}}
</style>
</head>
<body>
<header class="navbar bg-dark px-3 px-md-4" data-bs-theme="dark"><span class="navbar-brand">QA Relay</span></header>
<main class="container-fluid px-3 px-md-4 py-3">
<h1 class="h3 fw-semibold">운영 측정 비교</h1>
<p id="units" class="small text-body-secondary">지연은 이벤트 전송부터 각 응답 수신까지의 누적 시간입니다. 미측정은 관측값이 없는 항목입니다.</p>
<p class="d-md-none small">다른 측정은 표를 옆으로 밀거나 Tab 키로 열 제목을 이동해 확인하세요.</p>
<div class="table-responsive" role="region" tabindex="0" aria-label="측정 폴더별 비교" aria-describedby="units">
<table class="table table-sm table-bordered align-middle small mb-0">
<caption class="visually-hidden">측정 조건별 HTTP 지연과 추적 결과</caption>
<thead class="table-dark"><tr><th scope="col">측정 폴더</th>{headers}</tr></thead>
{groups}
</table>
</div>
</main>
</body>
</html>
"""


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folders", type=Path, nargs="+", help="비교 순서대로 지정한 측정 폴더")
    parser.add_argument("--output", type=Path, required=True, help="생성할 .html 파일")
    args = parser.parse_args(argv)
    if args.output.suffix.lower() != ".html":
        parser.error("--output에 .html 경로를 지정하세요.")
    temporary = None
    try:
        page = comparison(args.folders)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=args.output.parent, delete=False, mode="w", encoding="utf-8", newline="\n") as stream:
            temporary = Path(stream.name)
            stream.write(page)
        temporary.replace(args.output)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(error, file=sys.stderr)
        return 1
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
