# 이벤트 반영 시간과 로컬 분산 추적

저장소 루트에서 실행한다. 각 측정은 빈 SQLite DB와 원본 사본, 임시 루프백 포트를 사용한다. 샘플마다 같은 PR의 필수 검사를 새 시도로 수집하고 일곱 상태를 순서대로 순환한다.

```powershell
py -3 -m ops.observability.measure_flow --samples 14 --traces
py -3 -m ops.observability.measure_flow --samples 3 --without-ai --traces
```

콘솔에 출력한 작업 폴더의 `measurements.json`에 대상 코드 SHA, 합성 PR의 SHA, 샘플 수, 개별 시도의 검사 결과와 시간이 남는다. 시간은 프론트 프록시로 이벤트 전송을 시작한 순간부터 각각의 HTTP 응답 본문을 다 읽을 때까지의 누적 시간이다. `ackMs`는 수집 응답, `boardMs`는 뒤이어 조회한 보드, `reportMs`는 마지막에 조회한 보고서다. 브라우저가 그리기를 마치는 시각은 별도의 사용자 화면 검증에서 기록한다.

각 시도의 최신 증빙 ID·시도 번호, 백엔드 판정, 보고서의 원본과 요약 모드를 실제 응답과 대조한다. 측정 실패는 프로세스 종료 코드 1과 해당 행의 검사 결과로 나타낸다. `unmeasuredLatencies`는 HTTP 흐름이 끝까지 도달하지 못한 시도 수다. p50·p95는 수집한 각 시도에서 오름차순으로 가장 가까운 상위 순위를 사용한다.

추적을 켜면 `traces` 하위에 기록된 OTLP JSON을 읽을 수 있다. 아래 변수에는 바로 앞에서 출력한 폴더의 실제 경로를 넣는다.

```powershell
$measurementDir = Read-Host '측정 폴더 경로'
$sample = Get-Content -Raw (Join-Path $measurementDir 'measurements.json') | ConvertFrom-Json
py -3 ops/observability/trace_report.py (Join-Path $measurementDir 'traces')
py -3 ops/observability/trace_report.py (Join-Path $measurementDir 'traces') --trace-id $sample.results[0].traceId
```

리더는 서비스와 구간별 지연, 오류 span 수, 지정한 trace ID의 부모 span과 시작 시각을 보여 준다. 동일한 span의 중복 기록은 한 번만 집계한다. 파일 충돌이나 손상은 파일명·행과 함께 오류로 반환한다. 추적이 없는 폴더의 측정 구간은 0개이며 조회 종료 코드는 1이다. [OpenTelemetry 파일 형식](https://opentelemetry.io/docs/specs/otel/protocol/file-exporter/) · [W3C Trace Context](https://www.w3.org/TR/trace-context/)

`--trace-id`를 주면 각 span에 기록된 정수 속성 `http.response.status_code`가 시간순 목록의 `httpStatus`에 숫자로 표시된다. 보고서를 반환한 SERVER와 요약 서버를 호출한 CLIENT의 상태는 각각의 행에서 확인한다. 응답 전에 끊긴 호출이나 과거 기록에서 이 속성이 없으면 해당 행에는 `httpStatus`가 생략된다.

수집·판정·인수인계의 연결 수, 요약 호출·실패 수, 환경 차단이 관측된 시도 수를 같은 실측 폴더에서 조회할 수 있다. 연결 1건은 같은 호출자 trace ID로 보낸 세 HTTP 요청과 수집·판정·보고서의 부모 span이 모두 맞는 시도다. 같은 시도의 보드와 보고서에서 환경 차단이 두 번 관측돼도 1건으로 센다. 초기 상태 확인 요청은 샘플 집계에서 제외한다. 추적 자료가 전혀 없는 측정에서는 요약 호출·오류와 환경 차단 수를 미측정으로 둔다.

```powershell
py -3 -m ops.observability.flow_snapshot ops/evidence/observability/with-tracing
py -3 -m ops.observability.flow_snapshot ops/evidence/observability/ai-off-before --prometheus
```

Prometheus 출력은 해당 합성 실행에 대한 gauge다. 기록한 원본, 대상 SHA, Windows 지연 결과는 [전후 비교](../evidence/observability/README.md), 추가 운영 도구를 기동할 때 필요한 승인은 [운영 인계](../HANDOFF.md)에 있다.

## 실행 중인 로컬 AI가 종료되는 경우

```powershell
node tests/e2e/measure-ai-outage.mjs --target 5e7ea74 --samples 7
```

실제 데모 요약을 확인한 뒤 그 측정이 시작한 AI 프로세스를 종료한다. 프론트에서 보고서를 반복 조회하고, 중간에 PR을 재실행해 판정·원본이 최신 시도로 바뀌는지도 대조한다. AI를 복구한 뒤 첫 보고서에서 데모 요약과 같은 원본이 나와야 통과한다. 시간은 각 보고서 GET의 본문 수신까지의 왕복 ms다. 이벤트 POST부터 잰 누적 시간은 위의 `measure_flow`가 기록한다. [초기 Windows 7개 표본](../evidence/observability/unexpected-ai-outage-before.json)

`--target b44ae6e`로 같은 7건을 확인했을 때 보고서 p50은 1023.3→269.3 ms, p95는 1030.1→279.6 ms였다. 보류·검토 가능 모두 원본 7건을 유지했고, AI를 다시 기동한 첫 요청에서 데모 요약을 받았다. 로컬 연결 기한 기본값은 250 ms, 전체 응답 기한 기본값은 1000 ms다. [개선 후 원본](../evidence/observability/unexpected-ai-outage-after.json) · [백엔드 설정과 지연 응답 시험](../../backend/README.md)

## RE-45 요약 호출의 HTTP 상태

합성 PR 42의 상세 보고서를 네 번 조회했다. 보고서를 반환한 SERVER의 `httpStatus`는 매번 200이었다. 요약을 요청한 CLIENT의 `httpStatus`와 `error`를 함께 보면 서버의 503 응답, 200 응답의 인용 오류, 응답 전 연결 실패를 구분할 수 있었다. 네 보고서 모두 검토 보류, 기준 시각 `2026-01-12T10:06:00Z`, 현재 원본 7건을 유지했다. [네 호출의 실제 응답과 시간순 목록](../evidence/observability/summary-upstream-status-after.json)

| 요약 호출 | CLIENT httpStatus | CLIENT error | 보고서의 요약 |
| --- | ---: | --- | --- |
| 요약 서버가 503 반환 | 503 | true | 미제공 |
| 200 응답의 인용이 현재 근거와 불일치 | 200 | true | 미제공 |
| 어댑터 중단으로 응답 없음 | 필드 생략 | true | 미제공 |
| 결정론적 데모 어댑터 복구 | 200 | false | 데모 |

제품 `1864e262bb06a05a107ca954537cc544bd9f8baa`에서 2026-12-02 14:34:21.771–14:34:25.073 KST에 Windows NT 10.0.26200 x64, PowerShell 7.7.0, Node 26.13.1, Python 3.12.10으로 실행했다. 운영 CLI 커밋 `8661237`의 집중 회귀 7건과 최종 제품의 Windows 통합 시나리오 1건이 통과했다. 실패·스킵·미실행은 각 0건이다. 최종 제품에서 기존 파일 호환 검사도 재확인했다. 기존 15개 span 중 SERVER 5개에만 200이 표시됐고, 추적 ID 없이 조회한 요약 호출 2건의 p50과 p95는 각각 7.554 ms와 165.968 ms였다. [기존 추적 파일](../../backend/examples/re06-trace.jsonl)

루프백 프론트·백엔드, 제어한 응답과 데모 어댑터를 사용했다. 호스팅 CI와 실제 모델은 미실행이다. 재현 시 `--output`에는 새 파일 경로를 지정한다.

```powershell
py -3 -B -m unittest -v ops.observability.test_trace_report ops.observability.test_flow_snapshot
py -3 ops/observability/trace_report.py backend/examples/re06-trace.jsonl --trace-id 6655c7a93e1540e781688f8cee687fd2
node tests/e2e/summary-upstream-status.mjs --target 1864e262bb06a05a107ca954537cc544bd9f8baa --phase after --timeline --output ops/evidence/observability/summary-upstream-status-after.json
```

## RE-56 서버 요청의 HTTP 경로

`trace_report.py <추적 파일 또는 폴더> --trace-id <ID>`의 시간순 목록에서 `httpStatus`와 `httpRoute`를 함께 읽는다. 예를 들어 404의 경로 패턴이 `/api/prs/{number}`이면 PR 조회, `/api/evidence/{id}`이면 제출 원본 조회에서 응답한 것이다. [공개 HTTP 경로 계약](../../contracts/README.md) · [변경 전 세 404의 실제 타임라인](../evidence/observability/http-route-before.json)

CLI는 SERVER span에 `http.route` 속성이 정확히 하나 있고, 그 `stringValue`가 공개 패턴 일곱 개 중 하나일 때만 `httpRoute`를 출력한다. 하위 CLIENT·INTERNAL span, 미매칭 요청과 예전 기록에서는 해당 필드를 생략한다. 구체적인 PR 번호, 원본 ID와 쿼리를 담은 경로도 그대로 생략한다. ID 없이 조회하면 기존 서비스·구간별 표본 수, p50·p95, 오류 집계가 나온다. [CLI](trace_report.py) · [독립 파일 실행과 경계 회귀](test_trace_report.py)
