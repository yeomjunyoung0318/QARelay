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
