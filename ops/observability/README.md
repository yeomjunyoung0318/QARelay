# 이벤트 반영 시간과 로컬 분산 추적

저장소 루트에서 실행한다. 각 측정은 빈 SQLite DB와 원본 사본, 임시 루프백 포트를 사용한다. 샘플마다 같은 PR의 필수 검사를 새 시도로 수집하고 일곱 상태를 순서대로 순환한다.

```powershell
py -3 -m ops.observability.measure_flow --samples 14 --traces
py -3 -m ops.observability.measure_flow --samples 3 --without-ai --traces
```

콘솔에 출력한 작업 폴더의 `measurements.json`에 대상 코드 SHA, 합성 PR의 SHA, 샘플 수, 개별 시도의 검사 결과와 시간이 남는다. 시간은 프론트 프록시로 이벤트 전송을 시작한 순간부터 각각의 HTTP 응답 본문을 다 읽을 때까지의 누적 시간이다. `ackMs`는 수집 응답, `boardMs`는 뒤이어 조회한 보드, `reportMs`는 마지막에 조회한 보고서다. 브라우저가 그리기를 마치는 시각은 별도의 사용자 화면 검증에서 기록한다.

각 단계의 2xx 응답 본문을 JSON으로 끝까지 읽으면 그 시점의 누적 ms를 기록한다. 다음 요청이 끊겨도 이미 기록한 시간은 해당 단계의 p50·p95 표본에 포함된다. 예를 들어 이벤트 수락(201)과 보드 조회(200) 뒤 보고서가 502를 반환하면 `ackMs`와 `boardMs`가 남고, `reportMs`는 생략된다. 각 단계의 `n`은 그 단계의 시간값이 있는 행 수다. p50·p95는 이 값들을 오름차순으로 정렬해 가장 가까운 상위 순위로 구한다.

요청이나 본문 읽기가 실패한 행에는 `passed=false`, 예외 종류를 담은 `error`, 실패한 요청의 `failedStage`(`ack`, `board`, `report`)를 남긴다. HTTP 오류 응답을 받았을 때만 정수 `httpStatus`가 있다. 세 응답을 모두 읽은 뒤에는 최신 증빙 ID·시도 번호, 백엔드 판정, 보고서의 원본과 요약 모드를 대조한다. 이 값이 기대와 다르면 흐름은 실패하고 세 시간값은 모두 유지된다. CLI는 실패가 한 건이라도 있으면 종료 코드 1, 모두 통과하면 0을 반환한다. `unmeasuredLatencies`는 보고서 시간값이 없는 시도 수다.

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

통합 제품 `ee574a57d4a5041a36ebbf36d148c7bcf285d051`에서 2026-12-02 18:05:25.397–18:05:27.194 KST에 Windows 프론트 경유 조회 7건을 한 번 실행했다. Win32NT 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Python 3.12.10, 새 SQLite와 임시 합성 원본을 사용했다. 각 요청의 trace ID로 해당 제품의 CLI를 실행해 실제 HTTP 상태, SERVER 속성과 시간순 행을 대조했다. [요청 7건과 실제 타임라인](../evidence/observability/http-route-after.json)

| 순서와 조회 | 실제 GET 경로 | HTTP 및 `httpStatus` | 시간순 행의 `httpRoute` | `error` |
| --- | --- | ---: | --- | --- |
| 1. PR 42 검사 | `/api/prs/42?include=checks` | 200 | `/api/prs/{number}` | false |
| 2. 단위 검사 원본 | `/api/evidence/ev-unit` | 200 | `/api/evidence/{id}` | false |
| 3. 등록되지 않은 PR 59 | `/api/prs/59?include=checks` | 404 | `/api/prs/{number}` | true |
| 4. 임시로 옮긴 PR 42 원본 | `/api/evidence/ev-unit` | 404 | `/api/evidence/{id}` | true |
| 5. 원본 복구 | `/api/evidence/ev-unit` | 200 | `/api/evidence/{id}` | false |
| 6. 미등록 주소 | `/api/unregistered-fixture-route` | 404 | 필드 생략 | true |
| 7. 복구 후 PR 42 검사 | `/api/prs/42?include=checks` | 200 | `/api/prs/{number}` | false |

서버 행 7개 중 공개 패턴이 표시된 행은 6개였다. 하위 `qa.release.evaluate` 2개에는 경로가 없었다. 합성 입력의 실제 주소는 증빙의 `path`에 기록했고, 서버 속성과 시간순 목록에서 구체적인 PR 번호·원본 ID·쿼리가 나온 경우는 0건이었다. 복구한 `ev-unit`은 Windows에서 내보낸 원래 371바이트와 같았고 SHA-256은 `019259dd56e294018630261909cb8be654d02f366e4e8cd4bcfef55cddbdf9dc`였다. 처음과 마지막 검사 응답 전체가 일치했다. PR 42의 대상은 `2222222222222222222222222222222222222222`, 검토 보류, 기준 시각 `2026-01-12T10:06:00Z`, 이력 ID 8개였고 단위 검사는 통과였다.

기존 RE-06 파일의 span 15개에는 `http.route`가 0개였고 최신 CLI가 추가한 경로도 0개였다. SERVER 5개의 `httpStatus=200`, 요약 호출 2건의 p50 7.554ms·p95 165.968ms·오류 1개가 유지됐다. 변경 전 CLI `eef3a7d45e5909dcd8df6a3658f32a80976cdc50`와 최신 CLI의 시간순 출력 및 ID 없는 집계가 각각 바이트 단위로 일치했다. [원래 추적 파일](../../backend/examples/re06-trace.jsonl) · [기존 파일 호환 결과와 출력 해시](../evidence/observability/http-route-legacy.json)

CLI 커밋 `4348fe81bf08e4e5b0634d5be286ed9434a4e802`의 집중 회귀 **9건 통과**, 통합 제품의 7회 조회 시나리오 **1건 통과**, 기존 파일 비교 **1건 통과**였다. 각 검증의 실패·스킵·미실행은 0건이다. 공개 패턴 7개 전체는 합성 span으로 독립 CLI에서 대조했고, 실제 프론트 인수에서 관찰한 핸들러는 PR 조회와 원본 조회였다. AI는 비활성으로 실행했다. 호스팅 CI·실제 모델·원격 게시는 미실행이다.

Windows 저장소 루트에서 실행한 명령이다. 제품 인수를 재현할 때는 `--output`에 기존 증빙과 겹치지 않는 새 파일 경로를 지정한다.

```powershell
py -3 -B -m unittest -v ops.observability.test_trace_report ops.observability.test_flow_snapshot
py -3 -B tests/e2e/http-route-trace.py --target ee574a57d4a5041a36ebbf36d148c7bcf285d051 --phase after --output ops/evidence/observability/http-route-after.json
py -3 -B -I ops/observability/trace_report.py backend/examples/re06-trace.jsonl --trace-id 6655c7a93e1540e781688f8cee687fd2
py -3 -B -I ops/observability/trace_report.py backend/examples/re06-trace.jsonl
```

## RE-61 중단된 측정의 단계별 표본

변경 전 Windows 측정에서 이벤트 수락과 보드 조회 뒤 보고서가 502로 중단된 행에는 세 시간값이 모두 빠졌다. 각 단계에서 한 번씩 중단한 세 회차와 정상 회차를 합친 표본 수는 수집·보드·보고서 모두 1개였다. [변경 전 실제 응답과 측정 행](../evidence/observability/flow-interruption-before.json)

저장소 루트의 Windows PowerShell에서 단계별 실패, 응답 내용 대조, 과거 파일 호환을 검증하고 일곱 검사 상태를 정상 CLI로 한 번씩 측정한다. 두 번째 명령이 출력한 폴더에 `measurements.json`과 원본 추적이 있다. [측정기](measure_flow.py) · [집중 회귀](test_measure_flow.py)

```powershell
py -3 -B -m unittest -v ops.observability.test_measure_flow ops.observability.test_flow_snapshot ops.observability.test_trace_report ops.observability.dashboard.test_render
py -3 -B -m ops.observability.measure_flow --samples 7 --traces
```

측정기 커밋 `da4d0e6efd128da6cc2508e8ce1ef52238a6967f`에서 2026-12-02 19:14:32–19:14:35 KST에 집중 회귀 7건과 기존 스냅샷·추적·대시보드 회귀 13건이 **20건 통과, 실패·스킵·미실행 각 0건**이었다. 제어한 HTTP 오류(수집 409, 보드 503, 보고서 502) 세 회차와 정상 한 회차의 단계별 표본은 3·2·1개였다. 루프백 연결 거절에서는 `failedStage=ack`와 `URLError`가 남았고 HTTP 상태는 없었다. 잘린 본문과 JSON 해석 오류에서는 마지막으로 읽은 단계까지만 시간이 남았다. 세 JSON을 읽고 판정이 어긋나면 시간값 세 개와 실패한 의미 검사가 남았다. CLI에 의미 검증 실패와 보드 본문 오류를 한 건씩 주었을 때 종료 코드 1, 실패 2건, `unmeasuredLatencies=1`이었다. 과거 파일에서 재계산한 표본 수와 p50·p95는 저장값과 일치했다.

같은 커밋에서 19:14:39–19:14:41 KST에 Win32NT 10.0.26200, PowerShell 7.7.0, Python 3.12.10, Node 26.13.1로 정상 CLI를 한 번 실행했다. 합성 PR 42의 대상은 `2222222222222222222222222222222222222222`였다. 프론트·백엔드·데모 요약을 거친 2~8회차에서 각각 다섯 가지 응답 검사가 모두 통과했다. **흐름 7건 통과, 실패·스킵·미실행 각 0건**, `unmeasuredLatencies=0`, 종료 코드 0이었다.

| 누적 시간 | 표본 수 | p50 (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| 이벤트 수락 `ackMs` | 7 | 15.007 | 18.606 |
| 보드 조회 `boardMs` | 7 | 27.600 | 31.432 |
| 보고서 조회 `reportMs` | 7 | 45.247 | 50.006 |

정상 실행의 로컬 원본은 `.qa-relay/measurements/ebb71ac584aa438ebc8ca4463450f873/measurements.json`이다. 아래 명령으로 같은 단계별 통계, 연결된 시도 7건과 span 56개, 데모 요약 호출 7건·오류 0건을 확인했다.

```powershell
py -3 -B -m ops.observability.flow_snapshot .qa-relay/measurements/ebb71ac584aa438ebc8ca4463450f873
```

통합 제품 `0855f48fca612058e4bdccafad4a7cc11a35345a`의 프론트 502 세 건과 정상 한 회차에서도 단계별 표본은 3·2·1건이었다. 같은 DB로 복구한 뒤 이력 11건과 수락된 원본 3건을 확인했다. 네 인수 검사가 모두 통과했다. [Windows 실측과 재현 명령](../evidence/observability/README.md#re-61-수집보드보고서-중간에-멈춘-측정)
