# QA Relay 백엔드

PR 보드는 신뢰된 로컬 PR 설정, SQLite에 수락한 검사 이력, 조회 시점에 읽은 합성 원본으로 구성한다. 대상 SHA에서 각 검사의 가장 큰 `(attempt, sequence)`를 선택한다. 필수 검사마다 해당 시도의 개별 실행과 통과를 원본에서 확인하면 `reviewable`이다. 선택 검사의 실패와 이전 SHA의 이력도 보드에 남긴다. 전체 필드와 예제는 [서비스 계약](../contracts/README.md)을 따른다.

## Windows 실행

저장소 루트에서 Python 3.12 표준 라이브러리로 실행한다.

```powershell
py -3 backend/server.py
```

다른 PowerShell에서 초기 보드, 원본, 보고서, 합성 재실행을 차례로 확인한다.

```powershell
$api = 'http://127.0.0.1:4310'
Invoke-RestMethod "$api/health"
Invoke-RestMethod "$api/api/prs"
(Invoke-RestMethod "$api/api/prs/42?include=checks").checks | Format-Table checkId, status, sourceUrl
$board = Invoke-RestMethod "$api/api/prs/42"
$board.checks | Format-Table checkId, required, status, reason, attempt, sourceUrl
Invoke-RestMethod "$api/api/evidence/ev-unit"
Invoke-RestMethod "$api/api/prs/42/handoff"
$rerunRequest = @{expectedHeadSha = $board.pr.headSha} | ConvertTo-Json -Compress
$rerun = Invoke-RestMethod -Method Post "$api/api/demo/prs/42/rerun?include=checks" -ContentType 'application/json' -Body $rerunRequest
$rerun.reviewState
$rerun.historyEventIds.Count
```

| 환경 변수 | 기본값 | 범위와 동작 |
| --- | --- | --- |
| `QA_BACKEND_PORT` | `4310` | 1–65535. 백엔드는 127.0.0.1에 바인딩한다. |
| `QA_DB_PATH` | `backend/.qa-relay/events.sqlite3` | SQLite 파일 경로. 부모 폴더는 시작 시 만든다. 같은 경로로 재시작하면 수집·재실행 이력이 이어진다. |
| `QA_EVIDENCE_DIR` | `contracts/examples/evidence` | 읽기 전용 합성 원본 폴더. 격리 시 이 폴더의 JSON 파일을 원하는 폴더로 복사한 뒤 지정한다. 빈 폴더에서는 원본 누락을 관찰할 수 있다. |
| `QA_ADDITIONAL_DEMOS_DIR` | 미설정 | 시작할 때 기본 데모와 이 폴더 바로 아래의 `*.json`을 읽는다. 각 파일은 계약의 `LocalDemo` 하나다. 미설정이거나 폴더가 비어 있으면 기본 PR만 등록한다. |
| `QA_AI_ENABLED` | `1` | 시작 시 문자열 `0` 또는 `1`을 받는다. `0`이면 보드에서 바로 요약 미제공 보고서를 만든다. `1`이면 보고서를 요청할 때마다 설정된 로컬 AI를 호출한다. |
| `QA_AI_PORT` | `4311` | 1–65535. 기본 AI 주소에 사용한다. |
| `QA_AI_URL` | `http://127.0.0.1:<QA_AI_PORT>` | 로컬 데모 AI의 HTTP 주소. 설정한 주소의 `/v1/summaries`로 요청한다. 해당 전체 경로를 직접 지정해도 된다. |
| `QA_AI_CONNECT_TIMEOUT_MS` | `250` | 1–60000 밀리초 정수. TCP 연결은 이 값과 전체 요청 기한 중 짧은 값까지 기다린다. |
| `QA_AI_TIMEOUT_MS` | `1000` | 1–60000 밀리초 정수. 연결·요청 전송·응답 수신에 쓸 전체 시간이다. 연결 후에는 남은 시간을 사용하고, 기한이 지나면 요약을 미제공으로 표시한다. |
| `QA_OTLP_DIR` | 미설정 | 지정한 로컬 폴더에 백엔드 프로세스별 UTF-8 JSON Lines 추적 파일을 쓴다. 빈 값은 추적을 끈다. |

독립 백엔드를 `QA_AI_ENABLED=0`으로 시작하면 `QA_AI_URL`, `QA_AI_PORT`, `QA_AI_TIMEOUT_MS`, `QA_AI_CONNECT_TIMEOUT_MS`를 읽지 않는다. 이 네 값의 형식이 잘못돼도 보드·원본을 열 수 있고 보고서는 요약 미제공으로 반환한다. 백엔드 포트·저장소 등 서비스 자체 설정은 계속 적용한다. 스위치를 `1`로 바꾸거나 생략하고 재시작하면 그 프로세스의 AI 설정을 검증한다. 활성 모드에서 URL을 지정하면 해당 주소의 포트를 사용한다.

RE-06은 HTTP 요청의 실제 수집·판정·보고서·로컬 AI 호출 시간을 측정한다. HTTP 경계에서 W3C `traceparent`를 읽고 요청 안의 작업에 부모 span을 연결한다. 파일 기록은 HTTP 응답 전송을 시도한 뒤에 수행한다. SQLite 트랜잭션, 정책 함수 및 응답 본문은 추적 파일에 의존하지 않는다.

기본 파일 경로는 소스 트리를 기준으로 정한다. 환경 변수에 지정한 상대 파일 경로는 프로세스의 작업 디렉터리를 기준으로 해석한다.
수집 요청 본문과 AI 응답은 각각 최대 64 KiB다. 원본이 사라지면 개별 조회는 404, 저장된 원본의 형식 또는 ID가 잘못됐으면 500, 파일을 읽을 수 없는 I/O 오류는 503이다. 보드는 해당 행을 `unknown`으로 표시하고 수락한 이벤트를 이력에 보존한다.

## 요청이 처리되는 위치

| 요청 | 호출 순서와 책임 |
| --- | --- |
| 시작 | `server.py` → `src/settings.py` → `src/relay.py`. `src/local_demos.py`가 모든 설정의 형식과 고유 키를 검증하면 저장소가 초기 이벤트 전체를 한 트랜잭션으로 시드한다. |
| 수집·재실행 | `src/http_api.py` → `src/relay.py` → `src/ingest/event_store.py`. 형식을 검사하고 한 트랜잭션 안에서 이벤트 ID와 검사 시도·순번의 유일성을 확인한다. 재전송은 중복 영수증을 돌려주고 서로 다른 기록이 같은 키를 차지하면 409로 되돌린다. 재실행도 같은 수집 경로를 사용한다. |
| 보드·원본 | `src/relay.py`에서 이력을 조회하고 `src/release_policy.py`에서 최신 시도를 선택한다. `src/evidence.py`가 그 시도의 원본을 디스크에서 읽으면 순수 정책 함수가 각 행의 상태·사유와 검토 여부를 판정한다. 원본은 개별 조회에서도 다시 읽는다. |
| 검사 결과 탭 | `src/http_api.py` → `Relay.check_overview` → `EventStore.read_overview_events`. 기존 보드 판정에 전체 이력의 이벤트 ID만 붙여 `CheckOverview`를 반환한다. |
| 인수인계 | 동일한 보드의 판정과 링크를 `src/handoff.py`에서 조립한다. `src/summary_client.py`는 허용된 필드만 로컬 AI에 보내고 응답 형식과 인용 ID를 검사한다. 시간 초과·연결 실패·잘못된 응답은 `summaryMode=unavailable`로 표시한다. |

회귀는 임시 DB와 증빙 사본을 사용한다. 실제 HTTP 프로세스 기동과 재시작, 필수 검사 판정, 수집 충돌, AI 장애 경로를 함께 실행한다.

```powershell
py -3 -m unittest discover -s backend/tests -v
```

## RE-02 검증 기록

2026-12-02 KST, Win32NT · PowerShell 7.7.0 · Python 3.12.10. 계약 커밋은 `0c59df3`, 합성 PR 42의 판정 대상 SHA는 `2222222222222222222222222222222222222222`다.

| 실행 | 관측 |
| --- | --- |
| 백엔드 unittest | 20개 통과, 실패 0, 스킵 0. 15.041초. 이전 SHA만 있는 보드, 실제 원본의 누락·복구, 상위 작업 결과, 실행 여부, 시도·순번 역순, 중단 후 재전송, 충돌 롤백 및 프로세스 재시작을 포함한다. |
| `pwsh -NoProfile -File contracts/Test-Contracts.ps1` | 계약 예제 검사 132개 통과, 실패 0, 스킵 0. |
| `py -3 backend/server.py` 후 실제 HTTP 조회 | 기본 포트 4310이 사용 중이어서 53957과 전용 DB로 검증했다. `/health` 응답 정상. 목록·보드·원본·보고서·재실행·이벤트의 실제 응답 9건이 해당 v1 스키마와 일치했다. |
| 합성 PR 42 | 초기 7개 검사·7개 상태·이력 8건, 필수 통과 1/2로 보류. 재실행 후 필수 통과 2/2로 검토 가능, 이력 9건. 재실행 반복 후에도 9건. |
| 중복과 충돌 | 같은 이벤트의 동시 요청 12건 중 수락 1건·중복 11건. 이벤트 ID 충돌과 검사 시도 내 순번 충돌은 모두 409. 배치의 마지막 이벤트가 충돌할 때 앞선 삽입도 롤백됐다. |
| AI 장애 | 독립 호출에서 AI 연결 차단 시 요약 미제공, 보류 판정과 현재 원본 7건 유지. 시간제한 200 ms에서 보고서 왕복 212 ms, 표본 1건. 로컬 대역으로 데모 응답, ID 오류, 잘린 응답, 무응답과 지연 전송도 검증했다. |

실 CI·클라우드·실제 모델 호출은 미실행이다. 다음 통합 검증은 프론트와 실제 로컬 결정론적 AI 서버를 함께 띄워 보드·재실행·인수인계 보고서 흐름을 확인하는 작업이다.

## RE-06 로컬 파일 추적

`src/otlp_file.py`가 Python 표준 라이브러리로 OTLP의 추적 파일 형식을 작성한다. `QA_OTLP_DIR` 아래 `traces-<프로세스 ID>-<임의 식별자>.jsonl`의 UTF-8 한 줄이 HTTP 요청 한 건의 `ExportTraceServiceRequest`다. 최상위 `resourceSpans`는 파일 규격의 `TracesData`와 같은 구조다. 줄 끝은 LF, `service.name`은 `qa-relay-backend`다. ID는 각각 16바이트·8바이트의 16진수, 시작·종료 시각은 Unix 나노초의 십진 문자열이다. [파일 규격](https://opentelemetry.io/docs/specs/otel/protocol/file-exporter/) · [OTLP JSON 인코딩](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding) · [ExportTraceServiceRequest 정의](https://github.com/open-telemetry/opentelemetry-proto/blob/main/opentelemetry/proto/collector/trace/v1/trace_service.proto)

HTTP 진입점은 유효한 `traceparent`의 trace ID와 부모 span ID를 이어받는다. 헤더가 없거나 잘못됐으면 새 trace에서 처리한다. 파일 추적을 켠 프로세스는 모든 처리 요청을 기록하고, 로컬 AI에는 백엔드 CLIENT span을 부모로 한 `traceparent`만 추가한다. AI 서버 내부와 시작 시드 작업은 계측 범위 밖이다. [W3C Trace Context](https://www.w3.org/TR/trace-context/#traceparent-header)

| 고정 span 이름 | 실제 측정 구간과 허용 속성 |
| --- | --- |
| `qa.http.request` | GET·POST 처리와 응답 쓰기. `http.request.method`, `http.response.status_code`와 매칭된 공개 경로의 `http.route`를 기록한다. 400 이상, 응답 쓰기 중단, 처리 예외는 오류다. |
| `qa.events.collect` | 검증을 거친 이벤트의 SQLite 수집 트랜잭션. `qa.ingest.source`는 `event` 또는 `demo_rerun`이다. `qa.ingest.result`는 `accepted`, `duplicate`, 배치의 `mixed`·`empty`, 또는 `conflict`다. 성공한 트랜잭션에만 `qa.ingest.accepted`와 `qa.ingest.duplicate` 건수를 기록한다. |
| `qa.release.evaluate` | 이력 조회부터 대상 SHA의 최신 시도 선택, 파일 확인, 판정까지. `qa.review.state`는 보드의 검토 상태, `qa.checks.environment_blocked`는 현재 보드의 필수·선택 검사 중 환경 차단 건수다. |
| `qa.handoff.build` | 보고서에 쓸 보드 조회, 선택적 AI 호출, 결과와 원본 링크 조립. `qa.summary.enabled`는 호출 설정을 나타내는 불리언이고 `qa.summary.mode`는 응답의 `demo` 또는 `unavailable`이다. |
| `qa.summary.request` | 백엔드가 로컬 AI를 호출하고 응답·인용을 확인하는 시간. `http.response.status_code`는 이 호출에서 응답 헤더를 받았을 때의 정수 상태다. 유효한 데모 요약은 `demo`, 미제공은 `unavailable`과 오류 코드 2다. |

각 span의 `status.code`는 해당 작업의 완료 성공 1 또는 오류 2다. 예를 들어 AI 호출이 실패해도 판정과 원본을 담은 보고서가 완성되면 보고서 span은 성공이다. 코드가 고른 열거값·건수만 속성으로 내보낸다. 경과 시간은 종료 시각과 시작 시각의 차이며 프로세스 시작 시각에 고해상도 카운터를 연결해 측정한다. 동시 요청은 각자의 span 목록을 사용하고 파일에 한 줄씩 직렬로 추가한다. 파일 쓰기에 실패한 요청의 추적은 유실될 수 있고, 다음 요청에서 기록을 다시 시도한다.

### Windows 재현

아래 집중 회귀는 독립 백엔드와 로컬 AI 대역을 임시 포트에 띄운다. AI 대역이 정상 응답한 뒤 응답을 지연시키므로 한 trace의 두 보고서를 비교할 수 있다.

```powershell
py -3 -m unittest discover -s backend/tests -p test_otlp_http.py -v
```

직접 파일을 남기려면 첫 번째 PowerShell에서 전용 DB와 추적 폴더로 시작한다.

```powershell
$runDir = Join-Path 'backend/.qa-relay' ([Guid]::NewGuid().ToString('N'))
$env:QA_DB_PATH = Join-Path $runDir 'events.sqlite3'
$env:QA_OTLP_DIR = Join-Path $runDir 'traces'
$env:QA_BACKEND_PORT = '14310'
py -3 backend/server.py
```

같은 저장소의 두 번째 PowerShell에서 하나의 trace로 연결한다. 보고서는 설정된 로컬 AI의 실제 응답 여부에 따라 요약 모드를 반환한다.

```powershell
$api = 'http://127.0.0.1:14310'
$trace = [Guid]::NewGuid().ToString('N')
$headers = @{traceparent = "00-$trace-b25938f83e057ab3-01"}
(Invoke-RestMethod "$api/api/prs/42" -Headers $headers).reviewState
(Invoke-RestMethod "$api/api/demo/prs/42/rerun" -Method Post -Headers $headers).reviewState
(Invoke-RestMethod "$api/api/prs/42" -Headers $headers).reviewState
Invoke-RestMethod "$api/api/prs/42/handoff" -Headers $headers | Select-Object reviewState, summaryMode
```

### 실측과 미실행 범위

Win32NT · Python 3.12.10, 기준 백엔드 `991cf37`, 합성 PR 42의 대상 SHA `2222222222222222222222222222222222222222`. 실제 파일에서 연결된 HTTP 요청 5줄을 추출했다. [실측 NDJSON 샘플](examples/re06-trace.jsonl)

| 항목 | 관측 |
| --- | --- |
| 같은 trace 1건 | 초기 GET → 재실행 POST → 보드 GET → 정상·지연 보고서 GET 2건. HTTP 5, 수집 1, 판정 5, 보고서 2, AI 호출 2로 총 15개 span. |
| 판정 5회 | 초기 `on_hold`·환경 차단 1건에서 재실행 후 `reviewable`·0건. 판정 2.926–4.488 ms, 재실행 수집 5.306 ms. |
| AI 호출 2회 | 데모 7.554 ms, 미응답 165.968 ms(설정 기한 150 ms). 보고서 2건 모두 HTTP 200, 같은 검토 상태와 원본. |
| 동시 수집·장애 | 같은 이벤트 12회 동시 전송에서 수락 1·중복 11, 추가 충돌은 HTTP 409. 본문 전송 중단은 400, 수집 0. 기록 꺼짐, 출력 경로가 파일인 경우, Windows 읽기 전용 파일에서 판정·저장·원본 조회를 확인했다. |
| 회귀 | 전체 백엔드 28개 통과(20.185초), 그중 추적 집중 검사 8개. 계약 예제 132개 통과. 실패 0, 스킵 0. |

검증 범위는 로컬 HTTP와 표준 라이브러리 파일 내보내기다. OpenTelemetry SDK·외부 Collector·Prometheus·Grafana 설치 및 실행, 실 CI·클라우드·실제 모델 호출은 미실행이다.

## RE-09 AI를 끈 로컬 보고서

로컬 AI를 사용하지 않는 회차는 백엔드를 시작할 PowerShell에서 설정한다.

```powershell
$env:QA_AI_ENABLED = '0'
py -3 backend/server.py
```

`GET /api/prs/42/handoff`는 현재 보드로 보고서를 조립하고 `summaryMode=unavailable`, `summary=null`을 반환한다. 추적을 켜면 `qa.handoff.build`에 `qa.summary.enabled=false`가 남는다. 기본값 또는 `1`에서는 이 속성이 `true`이고, 호출에 실패하면 `qa.summary.request`에 오류가 기록된다. AI를 다시 사용하려면 `QA_AI_ENABLED`를 `1`로 설정하고 백엔드를 재시작한다. 이미 활성 상태라면 다음 보고서 요청에서 복구된 AI를 바로 호출한다.

### 재현과 검증

```powershell
py -3 -m unittest discover -s backend/tests -k ai_setting -v
py -3 -m unittest discover -s backend/tests -v
```

Win32NT · Python 3.12.10, 기준 백엔드 `e923c42`와 합성 PR 42에서 확인했다.

| 조건 | 관측 |
| --- | --- |
| 응답 가능한 AI 대역, 설정 `0` | 초기 보류와 재실행 후 검토 가능 상태에서 보고서 각 1건. AI 대역의 TCP 연결·HTTP 요청과 CLIENT span은 각각 0건. 두 보고서의 대상 SHA·현재 원본·범위·미확인 항목이 각각의 보드와 일치했고 이력 8건·9건을 보존했다. 별도 검사에서 AI 연결 객체·타이머 생성도 0건이었다. |
| 설정 `1`, 같은 주소의 대역 중단·재시작 | 동일 백엔드에서 보고서 3건의 요약 모드는 `demo → unavailable → demo`, CLIENT span 결과는 성공·오류·성공이었다. 판정과 현재 증빙은 세 번 모두 같았다. |
| 설정 검증 | 미설정 기본값은 활성. 빈 값 등 잘못된 값 7개를 거부했고, `QA_AI_ENABLED=2`로 서버 진입점을 실행했을 때 종료 코드는 1이었다. |

집중 회귀 4개 통과(1.611초), 이를 포함한 전체 백엔드 회귀 32개 통과(21.960초), 계약 예제 검사 132개 통과. 각 실행의 실패·스킵은 모두 0개다. 통합 데모의 지연 분포와 실제 모델 호출은 이 백엔드 검증의 측정 범위 밖이다.

## RE-10 여러 PR의 판정·원본·이력

저장소 루트에서 다음과 같이 실행하면 기본 PR 42와 추가 PR 43을 조회할 수 있다. 새 DB 경로는 두 PR의 초기 상태를 재현하기 위한 것이다. 기존 단일 PR DB에 같은 설정을 추가해도 저장된 수집·재실행 이력이 이어진다.

```powershell
$env:QA_ADDITIONAL_DEMOS_DIR = 'contracts/examples/additional-pr'
$env:QA_DB_PATH = Join-Path 'backend/.qa-relay' ("multi-" + [Guid]::NewGuid().ToString('N') + '.sqlite3')
py -3 backend/server.py
```

`GET /api/prs`는 기본 PR을 먼저, 추가 PR을 번호 오름차순으로 반환한다. 보드·수집·재실행·보고서는 해당 번호의 설정을 사용하고 원본은 `QA_EVIDENCE_DIR`에서 읽는다. 설정에서 PR을 빼면 그 PR의 API와 원본 조회는 404다. 등록을 복원하면 그동안 보존된 SQLite 이력을 다시 조회할 수 있다.

`src/local_demos.py`가 각 파일의 `LocalDemo` 형식과 이벤트 소속을 검사한다. 모든 초기·재실행 선언에서 이벤트 ID는 전역 고유이고, 위치 키는 PR 번호·SHA·검사 ID·시도·순번이다. 다른 PR에 예약된 재실행 ID로 이벤트를 수집하면 HTTP 409를 반환한다. 빈 배열과 과거 SHA는 유효하다. `src/ingest/event_store.py`는 초기 이벤트 전체를 한 트랜잭션에 넣고 예약된 재실행 키도 기존 DB와 대조한다. 같은 내용의 저장 기록은 재사용하고, 충돌하면 트랜잭션을 롤백한다.

```powershell
py -3 -m unittest discover -s backend/tests -p test_multi_pr.py -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

Win32NT · Python 3.12.10 · 계약 `75165a3`. 두 PR 모두 대상 SHA `2222222222222222222222222222222222222222`와 검사 `checkout-flow`를 사용했다.

| 실제 HTTP 검증 | 관측 |
| --- | --- |
| 초기 조회 → 43만 재실행 | 42는 보류·이력 8건, 43은 검토 가능·1건으로 시작했다. 43의 2차 검사가 실패한 뒤에도 42의 보드와 8건 이력은 동일했다. |
| 수집·반복 재실행·재기동 | 42가 43의 예약 ID를 보내면 409, 42의 새 이벤트는 201, 중복은 200이었다. 양쪽 재실행을 반복하고 백엔드를 재기동한 후에도 42는 검토 가능·9건, 43은 보류·2건이었다. |
| 인수인계 보고서와 원본 | 독립 백엔드와 로컬 결정론적 AI 서버로 보고서 4건을 생성했다. 전후 각각 42의 인용 7건·43의 인용 1건, 원본 조회 총 16건의 PR 번호·증빙 ID·대상 SHA가 일치했다. |
| 잘못된 설정과 부분 반영 | 설정 간 중복, 이벤트 소속 오류, 읽기 실패, 기존 DB와 초기·재실행 키의 충돌을 검증했다. 충돌한 시작의 신규 시드 반영은 0건이었다. |

여러 PR 집중 회귀 9개가 7.292초에 통과했다. 이를 포함한 전체 백엔드 회귀 41개가 29.662초에 통과했고, 계약 검사 170개도 모두 통과했다. 각 실행의 실패와 스킵은 0개다. 화면 통합, 실 CI, 원격 배포 및 실제 모델 호출은 이 백엔드 검증에서 미실행이다.

## RE-11 로컬 AI의 연결 기한과 전체 요청 기한

`GET /api/prs/{number}/handoff`에서 요약이 활성 상태이면 `src/summary_client.py`가 보고서마다 한 번 연결한다. 기본 설정에서 TCP 연결에 최대 250 ms를 쓰고, 연결되면 소켓의 송수신 제한을 전체 1000 ms 중 남은 시간으로 바꾼다. 헤더나 본문이 조금씩 도착해도 전체 기한은 처음 연결을 시도한 시각부터 계산한다. 연결이나 응답에 실패하면 현재 SHA의 판정과 원본 링크를 포함한 `unavailable` 보고서를 반환한다. 복구된 AI는 다음 요청에서 바로 이용할 수 있다. `QA_AI_ENABLED=0`이면 연결 횟수는 0이다.

이 Windows 호스트에서는 AI 프로세스를 종료한 뒤 루프백 TCP 연결 실패가 즉시 전달되지 않았다. 기존 프론트 경유 측정 7건의 p50은 1023.3 ms, p95는 1030.1 ms였다. 연결을 수락한 프로세스가 응답을 멈추면 전체 기한까지 기다린다. 보고서 왕복에는 보드·디스크 원본 조회와 Windows 스케줄링 시간도 포함된다. [변경 전 프론트 측정](../ops/evidence/observability/unexpected-ai-outage-before.json)

저장소 루트의 PowerShell에서 아래 회귀를 재현할 수 있다. 집중 검사는 임시 DB와 루프백 포트를 사용하며 로컬 결정론적 AI 프로세스의 기동·종료·복구를 포함한다.

```powershell
py -3 -m unittest discover -s backend/tests -k connect_timeout -k ai_setting_off -k timeout_covers_initial_silence -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

Win32NT 빌드 26200 · Python 3.12.10 · 기준 커밋 `cdd5aae`. 다음 시간은 합성 PR 42의 대상 SHA `2222222222222222222222222222222222222222`에 대해 백엔드 HTTP로 보고서를 직접 요청한 왕복 시간이다.

| 조건 | 결과 |
| --- | --- |
| 정상 요약 후 AI 프로세스 종료 | 연결 250 ms·전체 1000 ms. 보류 4건과 재실행 후 검토 가능 3건이 모두 기존 판정과 요약 미제공을 반환했다. p50 265.136 ms, p95 270.268 ms였다. 일곱 번 모두 원본 7개를 유지했고 각 보고서 수신 후 링크 49건의 PR·SHA·ID를 확인했다. |
| 같은 포트에서 AI 재기동 | 첫 보고서가 16.258 ms에 `demo`를 반환했고 검토 가능 판정과 원본 7개가 유지됐다. |
| 연결된 대역의 응답 지연 | 헤더를 450 ms 지연하면 466.495 ms에 정상 요약을 받았다. 2000 ms 지연하면 1024.562 ms에 요약 미제공을 반환했다. 명시적 비활성에서 대역에 도착한 추가 TCP 연결과 HTTP 요청은 각각 0건이었다. |
| 설정 검증 | 양 끝값 1·60000 ms를 허용하고 잘못된 값 8종을 거부했다. `QA_AI_CONNECT_TIMEOUT_MS=0`으로 백엔드를 기동하면 종료 코드 1, DB 생성 0건이었다. |

같은 순서로 직접 재려면 새 `QA_DB_PATH`에 기본 기한과 `QA_AI_ENABLED=1`을 사용한다. 별도 PowerShell에서 `py -3 ai-server/server.py`와 `py -3 backend/server.py`를 기동해 첫 보고서가 `demo`인지 확인하고, AI를 실행한 창에서 Ctrl+C를 누른다. 다음 명령은 보류 4번과 재실행 후 검토 가능 3번의 p50·p95를 밀리초로 출력한다.

```powershell
$api = 'http://127.0.0.1:4310'
$durations = 1..7 | ForEach-Object {
    if ($_ -eq 5) { $null = Invoke-RestMethod "$api/api/demo/prs/42/rerun" -Method Post }
    (Measure-Command { $null = Invoke-RestMethod "$api/api/prs/42/handoff" }).TotalMilliseconds
}
$sorted = @($durations | Sort-Object)
$sorted[3], $sorted[6]
```

집중 회귀 7개, 이를 포함한 전체 백엔드 회귀 45개, 계약 검사 170개가 통과했다. 각 실행의 실패·스킵은 0개다. 변경 후 프론트 경유 p95 500 ms 인수 측정은 총괄이 독립 실행한다. 실 CI, 클라우드, 실제 모델 호출은 미실행이다.

## RE-12 인수인계 보고서의 판정 기준 시각

성공한 `GET /api/prs/{number}/handoff`는 `QA-Reviewed-At` 응답 헤더 한 개에 해당 보고서를 만든 보드의 `reviewedAt`을 담는다. 대상 SHA에 관찰이 있으면 가장 최근 관찰의 UTC 문자열이고, 없으면 그 보드를 평가한 시각이다. JSON의 `generatedAt`은 보고서 조립 시각이다. 요약이 미제공이어도 기준 시각·판정·근거는 같은 평가에서 나온다. 이전에는 PR 42에서 새 근거가 표시됐는데도 화면 기준 시각이 11:45 UTC 대신 10:06 UTC에 머물렀다. [변경 전 관측](../ops/evidence/product/handoff-freshness-before.json)

`src/relay.py`의 `handoff_with_reviewed_at`이 보드를 한 번 읽어 요약 입력과 보고서를 만들고 그 보드의 기준 시각을 함께 반환한다. 기존 `Relay.handoff(number)` 호출자는 v1 본문을 받는다. `src/http_api.py`가 성공한 보고서 응답에만 기준 시각을 싣는다.

```powershell
# 백엔드 기동 후 다른 PowerShell에서 확인한다.
$reply = Invoke-WebRequest 'http://127.0.0.1:4310/api/prs/42/handoff'
$reply.Headers['QA-Reviewed-At']
($reply.Content | ConvertFrom-Json).reviewState

py -3 -m unittest discover -s backend/tests -p test_handoff_metadata.py -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

Win32NT 빌드 26200 · Python 3.12.10 · 기준 커밋 `b44ae6e`. PR 42와 43의 대상 SHA는 `2222222222222222222222222222222222222222`였다.

| 검증 | 관측 |
| --- | --- |
| 독립 백엔드와 로컬 결정론적 AI | 정상·스킵·통과·AI 종료·명시적 비활성을 포함한 보고서 6건에 헤더가 각각 한 개였다. 스킵 후에도 보류 판정을 유지하면서 기준 시각이 10:06:00Z에서 11:45:00.125000Z로 이동했다. 6개 보고서의 원본 링크 36건에서 PR·SHA·ID를 확인했다. |
| 평가 도중 수집과 겹친 요청 | PR 42의 초기 보고서를 평가하는 동안 재실행 이벤트를 HTTP로 수집했다. 초기 응답 전에 PR 43과 갱신된 PR 42의 보고서도 완료했다. 세 보고서의 UTC 시각은 초기 42가 10:06Z, 43이 10:11Z, 갱신된 42가 10:10Z였고 판정·요약 입력·인용이 각각 일치했다. |
| 조회 수와 빈 PR | 관찰이 있는 PR과 빈 PR 각각에서 SQLite SELECT 1회, 정책 평가 1회, 원본 읽기 7회·0회를 확인했다. 대상 SHA에 관찰이 없는 경우 헤더는 그 요청의 보드 평가 시각과 일치했다. |
| HTTP 계약 | 보드·원본·재실행 등 일반 응답과 400·404·500·501 오류의 메타데이터 헤더는 0개였다. 보고서 v1 필드, Content-Type·Content-Length·Cache-Control을 확인했다. |

집중 회귀 5개, 이를 포함한 백엔드 전체 50개, 계약 검사 170개가 통과했다. 각 실행의 실패·스킵은 0개다. 프론트 경유 3개 사례는 총괄의 별도 검증 범위다. 실 CI·외부 모델 호출은 미실행이다.

## RE-15 검사 이벤트와 원본의 관찰 시각

`Relay.board`가 이벤트 이력과 디스크 원본을 읽으면 `src/release_policy.py`의 `evaluate_check`가 이벤트와 원본의 `observedAt`을 UTC 시점으로 대조한다. `.125Z`와 `.125000Z`처럼 같은 순간이면 해당 원본을 연결한다. 1마이크로초라도 다르면 현재 행은 `unknown / evidence_mismatch`가 되며 필수 검사는 검토를 보류한다. 보고서와 요약 입력에는 이 판정에서 확인된 근거만 들어간다. 변경 전에는 65분과 1마이크로초가 어긋난 두 필수 검사가 모두 검토 가능으로 처리되고 요약에도 인용됐다. [변경 전 관측](../ops/evidence/product/evidence-time-before.json)

검사별 최신 이벤트는 대상 SHA에서 `(attempt, sequence)`로 선택한다. `Board.reviewedAt`은 시각이 불일치한 이벤트도 포함해 대상 SHA에 수락된 이벤트 중 가장 늦은 관찰 시각이다. 다음 담당자는 이력의 증빙 ID로 `GET /api/evidence/{id}`를 열어 이벤트와 원본의 관찰 시각을 대조할 수 있다.

저장소 루트의 PowerShell에서 재현한다. 집중 회귀는 임시 DB와 증빙 사본을 사용한다.

```powershell
py -3 -m unittest discover -s backend/tests -k observation_time -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

Win32NT 빌드 26200 · Python 3.12.10 · 기준 커밋 `aca6d85`. 합성 PR 42의 대상 SHA `2222222222222222222222222222222222222222`에서 백엔드와 로컬 결정론적 AI를 독립 프로세스로 실행했다.

| 필수 검사 관찰 | 실제 HTTP 결과 |
| --- | --- |
| 65분 차이와 1마이크로초 차이 | 2건 모두 보류, 해당 원본의 현재 링크와 요약 인용은 0건이었다. 각 보고서에는 다른 검사 근거 6개가 남았다. |
| 같은 순간의 두 표기 | `.125Z`와 `.125000Z`, 초 단위와 `.000000Z`는 각각 통과했다. 두 보고서 모두 해당 원본을 연결하고 인용했다. |
| 다음 정상 관찰 | 다음 시도의 통과 이벤트와 원본이 일치하자 검토 가능으로 복구하고 근거 7개를 연결했다. 보고서 5건 모두 `QA-Reviewed-At`에 해당 보드의 이벤트 관찰 시각을 원래 표기로 반환했다. |
| 이력과 진단 | 이벤트 5건의 증빙 ID로 원본을 읽고 백엔드 재기동 후에도 5건을 다시 조회했다. 불일치 이벤트를 포함한 수신 이력 14건이 보존됐다. |

선택 검사에서 시각이 다른 원본을 요약 대역이 인용하면 백엔드는 요약을 미제공으로 처리하고, 검토 상태는 필수 검사 결과를 따른다. 기존 백엔드 회귀 50개는 종전 데이터와 기대값으로 통과했다. 새 집중 회귀 2개를 포함해 백엔드 전체 52개, 계약 검사 172개가 통과했고 각 실행의 실패·스킵은 0개였다. 프론트 통합은 총괄의 별도 검증 범위다. 실 CI·실제 모델 호출은 미실행이다.

## RE-17 같은 관찰의 이벤트 재전송

`POST /api/events`는 새 관찰에 HTTP 201 `accepted`를 반환한다. 같은 `eventId`를 재전송하면 `observedAt`은 UTC 시점으로, 다른 필드는 값 그대로 대조한다. 전부 일치하면 HTTP 200 `duplicate`다. 예를 들어 첫 이벤트의 `.544000Z`를 `.544Z`로 재전송해도 이력에는 처음 받은 표기 한 건이 남는다. 1마이크로초가 다르거나 상태·원본 ID 등 다른 필드가 바뀌면 409다. 같은 PR·SHA·검사·시도·순번에 다른 이벤트 ID를 제출해도 409다. [PR 44 변경 전 기록](../ops/evidence/ci-to-board/replay-time-before.json)

`src/http_api.py`에서 받은 이벤트를 `Relay.collect`가 검증하고 `src/ingest/event_store.py`의 `is_replay`가 SQLite 쓰기 트랜잭션 안에서 기존 행과 비교한다. 저장소는 비교용 사본에서만 UTC 문자열을 마이크로초 정밀도의 `datetime`으로 읽는다. 중복은 추가 저장 없이 영수증을 반환하므로 재기동 뒤에도 이력과 원본 링크에서 최초 관찰을 확인할 수 있다.

저장소 루트의 PowerShell에서 실행한다.

```powershell
py -3 -m unittest discover -s backend/tests -p test_event_replay_time.py -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

Win32NT 빌드 26200과 Python 3.12.10에서 보존된 PR 44 수집기 파일을 임시 원본 디렉터리에 복사했다. 대상 SHA는 `c47b154ddeb376a0ab928290c486e5772b3ccd98`다. 기준 커밋 `215ca1b`의 백엔드가 첫 이벤트를 수락하고 다음 요청에 409를 반환한 SQLite 파일을 그대로 사용해 새 백엔드를 기동했다. [사용한 이벤트](../ops/evidence/ci-to-board/before/event.json)

| 실제 HTTP 검증 | 관측 결과 |
| --- | --- |
| 기존 DB에서 PR 44 재전송 | `.544Z`와 최초 표기 `.544000Z`가 모두 200이었다. 1마이크로초 늦은 `.544001Z`는 409였다. 보드는 검토 가능, 이력 1건, 최초 표기 `.544000Z`를 유지했다. 원본 링크가 반환한 시각은 `.544Z`였고 원본 파일의 SHA-256은 전후 모두 `56917e22e75db3bbee0048758b2e216733fc9481e5f16e262e0e0bcb9c69b50b`였다. |
| 별도 연결로 동시에 보낸 두 요청 | 초 단위와 `.000000Z`를 제출해 201 수락 1건과 200 중복 1건을 받았다. 이력 1건과 보드 기준 시각은 수락된 요청의 표기와 일치했다. |
| 기존 행과의 충돌 및 설정 재적용 | 시간·상태·원본 ID·다른 이벤트 ID의 순번 점유 등을 바꾼 11건은 모두 409였다. 기존 행을 동등한 시각의 재실행 또는 초기 시드로 다시 설정한 두 경우에도 이력은 1건이었다. |

집중 회귀 4개(4.025초), 이를 포함한 백엔드 전체 56개(43.356초), 계약 검사 172개가 통과했다. 각 실행의 실패·스킵은 0개였다. 프론트와 운영 CLI를 통한 묶음 재전송은 총괄이 별도로 검증한다. 외부 CI와 실제 모델 호출은 미실행이다.

## RE-19 인수인계 보고서의 검사별 결과와 원본

`GET /api/prs/{number}/handoff?include=checks`는 `schemaVersion`, `report`, `checks`를 반환한다. `report`는 기존 Handoff 본문이고, `checks`는 해당 보고서에 사용한 보드의 전체 검사 행이다. 필수·선택 여부, 상태, 사유, 시도와 원본 링크를 한 행에서 읽는다. 원본이 없으면 그 행의 `evidenceId`와 `sourceUrl`은 null이다. [상세 보고서 계약 예제](../contracts/examples/handoff-with-checks.json)

`src/http_api.py`가 보고서 GET의 쿼리를 읽고 `Relay.handoff_with_reviewed_at`에 상세 여부를 전달한다. 이 함수가 `Relay._evaluate_board`로 보드를 한 번 평가한 뒤, AI가 활성화된 경우에만 그 보드에서 만든 입력으로 요약을 요청한다. `build_handoff`에 전달한 보드의 `checks`를 상세 응답에 넣고, 같은 보드의 `reviewedAt`을 `QA-Reviewed-At` 헤더에 싣는다. 요약이 미제공이어도 검사 행과 해당 원본을 조회할 수 있다.

`include` 값이 정확히 하나이고 `checks`일 때 상세 응답을 선택한다. 다른 이름의 쿼리 인자는 무시한다. `include` 생략·빈 값·다른 값·중복은 기본 Handoff를 반환한다. Python의 `Relay.handoff(number)`는 Handoff를, `Relay.handoff_with_reviewed_at(number)`는 Handoff와 기준 시각을 반환한다.

백엔드를 실행한 상태에서 다른 PowerShell로 헤더와 검사별 원본을 조회한다. 회귀 명령은 저장소 루트에서 실행하며, 각 테스트가 임시 DB와 합성 원본 사본을 사용한다.

```powershell
$reply = Invoke-WebRequest 'http://127.0.0.1:4310/api/prs/42/handoff?include=checks'
$detail = $reply.Content | ConvertFrom-Json
$reply.Headers['QA-Reviewed-At']
$detail.checks | Format-Table checkId, required, status, reason, attempt, sourceUrl

py -3 -m unittest discover -s backend/tests -k detailed_handoff -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

Win32NT 빌드 26200 · Python 3.12.10 · 기준 커밋 `8652b02`. 집중 회귀는 6개, 이를 포함한 전체 백엔드 회귀는 62개, 공통 계약 검사는 181개가 통과했다. 각 실행의 실패·스킵은 0개였다.

| 실제 HTTP 검증 | 관측 결과 |
| --- | --- |
| PR 46의 필수·선택 실패 | AI를 명시적으로 끄고 요청했을 때 연결은 0회였다. 필수 결제 검사와 선택 보고서 검사의 실패가 각각 올바른 원본에 연결됐다. 다음 결제 검사 원본이 없자 해당 행은 `unknown / evidence_missing`으로 남고 나머지 두 원본만 보고서에 포함됐다. |
| 판정과 요약 호출 수 | PR 42의 일곱 상태가 모두 보였다. AI 정상·503·비활성 세 요청에서 각각 이력 조회 1회, 원본 읽기 7회, 정책 평가 1회, 보고서 조립 1회였다. 요약 요청은 각각 1·1·0회였다. 이전 SHA의 관찰만 있는 경우 두 필수 행은 모두 `not_run / missing_event`였고 현재 원본 링크는 0개였다. |
| 보고서 조립 도중 같은 SHA에 새 이벤트 수집 | 진행 중인 PR 42 보고서는 환경 차단 1차·10:06 UTC·기존 원본을, 다음 보고서는 통과 2차·10:10 UTC·새 원본을 반환했다. 같은 SHA와 검사 ID를 쓰는 PR 43은 자신의 1차 원본과 10:11 UTC를 반환했다. 세 응답 모두 해당 행·헤더·요약 인용이 일치했다. |

독립 백엔드와 로컬 결정론적 AI를 실행해 PR 42의 상세 응답을 받았다. AI 종료 후에도 보류 판정과 원본 7개를 읽었고, 합성 재실행 후 검토 가능 판정과 10:10 UTC 헤더를 확인했다. 이때의 상세 응답 3개, 기본·중첩 Handoff 4개, 개별 CheckRow 21개가 모두 공통 스키마를 통과했다. 프론트 화면 통합은 별도 검증 범위다. 실 CI·클라우드·실제 모델 호출은 미실행이다.

## RE-22 보고서의 SQLite 조회 범위

기본 보고서와 `?include=checks` 보고서는 등록된 PR 번호와 대상 SHA를 함께 조건으로 주어 SQLite에서 이벤트를 읽는다. 기존 복합 인덱스의 앞 두 열이 `prNumber`, `headSha`다. 전체 보드와 로컬 재실행 응답은 그 PR의 모든 SHA 이력을 반환하며, 이전 시도의 원본은 이력의 증빙 ID로 조회할 수 있다. [변경 전 PR 48·49 측정](../ops/evidence/observability/report-history-before.json)

두 조회 모두 최초 수신 순서(`rowid`)로 이벤트를 복구해 같은 정책을 적용한다. 검사 결과는 가장 높은 시도·순번을 따르고, `QA-Reviewed-At`은 현재 SHA에 수집된 **모든 시도** 중 가장 늦은 관찰을 따른다. 시간이 같은 관찰은 먼저 수신한 시각 표기를 사용한다. 현재 SHA에 관찰이 없으면 그 평가 시각과 미실행 필수 행을 반환한다.

`Relay._evaluate_board`는 보고서 요청에서 `EventStore.read_history(number, head_sha=target_sha)`를 호출한다. SQLite가 반환한 행을 `event_from_row`로 복구하고 `latest_for_target`, `evaluate_release`를 거쳐 기존 요약 입력과 보고서를 조립한다. 합성 PR 48의 실제 SELECT 실행 계획은 `sqlite_autoindex_check_events_2 (prNumber=? AND headSha=?)`를 사용했다. 관찰이 있는 PR과 빈 PR에서 기본·상세 보고서 모두 이벤트 SELECT와 정책 평가가 각 1회였다. 활성 AI의 정상·503 응답에는 요약을 각 1회 요청했고, 명시적 비활성에서는 0회였다.

저장소 루트의 Windows PowerShell에서 검증한다. 첫 명령은 두 보고서의 SQL·복구 행 수, 빈 PR, AI 가용 여부와 동시 수집을 확인한다.

```powershell
py -3 -m unittest discover -s backend/tests -k report_history -k detailed_handoff -k collection_during_evaluation -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

Win32NT 빌드 26200 · Python 3.12.10 · SQLite 3.49.1에서 `13df9b5`가 만든 DB를 재사용했다. 추가 PR의 초기 시드를 비운 뒤 새 백엔드를 기동해 보드 전체, 생성 시각을 제외한 두 보고서, 이전 원본이 종전 응답과 일치하고 SQLite 스키마 버전 1이 보존되는 것을 확인했다. 실제 HTTP 회귀에서 전체 보드는 2,052행을 복구했고, 기본·상세 보고서는 각각 현재 SHA 4행과 이전 SHA 0행을 복구했다. 현재 필수 검사 결과는 10차 통과였고 기준 시각은 9차 관찰의 `12:00:00.125000Z`였다. 같은 시각의 `.125Z` 표기, 누락된 선택 원본, 같은 SHA인 다른 PR도 함께 검증했다.

AI를 끄고 독립 백엔드 프로세스에서 경로별로 한 번 예열한 뒤 7번씩 조회했다. 표본은 루프백 HTTP 연결부터 JSON 해석까지이며, PR·경로의 요청 순서는 회차마다 뒤집었다. 각 셀은 p50 / p95 밀리초다. 통과 조건은 조회 행 수와 응답 계약이다.

| PR · 전체 이력 | 보고서 | 변경 전 | 변경 후 |
| --- | --- | ---: | ---: |
| 48 · 2,052행 | 기본 | 15.993 / 18.031 | 6.617 / 8.798 |
| 48 · 2,052행 | 상세 | 14.713 / 16.151 | 5.956 / 6.143 |
| 49 · 4행 | 기본 | 7.918 / 8.793 | 6.227 / 10.230 |
| 49 · 4행 | 상세 | 6.894 / 11.573 | 6.046 / 7.138 |

공통 합성 PR 48·49로 상세 보고서의 행 수와 지연을 독립 측정하는 총괄 재현 명령은 `py -3 tests/e2e/report-history-cost.py --target (git rev-parse --short HEAD)`다.

Windows에서 전체 보드·재실행의 481,360바이트 응답을 기본 수신 버퍼의 Python HTTP 클라이언트로 반복 조회하자 5초 읽기 시간 초과가 변경 전 12건 중 6건, 변경 후 12건 중 3건 발생했다. 같은 DB에서 클라이언트 소켓에 1 MiB 수신 버퍼를 지정한 경우 두 버전 모두 12건 전부 응답했다. 변경 후 PowerShell `Invoke-WebRequest`로도 전체 보드·재실행을 두 번씩 호출해 4건 모두 HTTP 200, 본문 481,360바이트, 이력 2,052건을 확인했다. 대용량 회귀는 이 버퍼와 최대 64 KiB 단위 읽기를 사용해 실제 본문 길이가 `Content-Length`와 같은지 확인한다. 이 회귀를 24회 반복해 전체 보드와 재실행 응답 48건의 이력 2,052개를 각각 대조했다.

첫 전체 회귀에서 재실행 응답 수신 오류가 1건 있었다. 수신 검증을 보완한 최종 실행은 집중 9개, 이를 포함한 백엔드 전체 63개, 공통 계약 181개가 통과했고 각 실행의 실패·스킵은 0개였다. 실 CI·외부 운영 연동·실제 모델 호출은 미실행이다.

## RE-25 화면에 표시된 커밋의 재실행

`POST /api/demo/prs/{number}/rerun`은 화면에서 읽은 `expectedHeadSha`를 선택적으로 받는다. `src/http_api.py`에서 본문을 해석하고, `Relay.rerun`은 경로의 PR을 조회해 그 데모의 현재 `headSha`와 대조한다. 일치하면 해당 데모의 `rerunEvents`를 기존 트랜잭션으로 수집하고 HTTP 200과 전체 Board를 반환한다. 대상이 바뀌었으면 수집 전에 HTTP 412와 v1 Error를 반환한다. 현재 대상과 필수 검사는 백엔드가 기동할 때 읽은 로컬 PR 설정에서 가져온다. [재실행 요청 계약과 예제](../contracts/README.md#화면에서-재실행할-대상-확인)

본문 생략, `{}`, Python의 `Relay.rerun(number)`는 현재 대상의 재실행을 요청한다. `expectedHeadSha`를 보낼 때는 소문자 16진수 40자 문자열을 쓴다. 잘못된 본문은 400, 정상 본문으로 미등록 PR을 지정하면 404다.

저장소 루트의 Windows PowerShell에서 실행한다. 집중 회귀는 같은 SQLite 파일과 증빙 사본으로 `backend/server.py`를 A 대상에서 종료한 뒤 B 대상으로 기동한다.

```powershell
py -3 -m unittest discover -s backend/tests -p test_rerun_target.py -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

| PR 50에서 확인한 요청 | HTTP와 보드 결과 |
| --- | --- |
| A를 표시한 뒤 A 재실행 | 200. 필수 검사 통과, 이력 1건. |
| B로 재기동한 뒤 B 검사 2건과 늦은 A 검사 1건 수집 | B는 10:20 UTC 기준 검토 가능, 전체 이력 4건. PR 42는 계속 A를 가리킨다. |
| A를 담은 요청 단독 1건과 동시 4건 | 모두 412. B 보드 본문 전체와 증빙 디렉터리의 파일명·바이트가 요청 전과 일치했다. |
| A 요청 2건과 B 요청 2건을 동시에 전송 | A는 둘 다 412, B는 둘 다 200. B의 `unit-tests` 2차 실패 1건만 추가돼 10:30 UTC 기준 검토 보류, 이력 5건이었다. B 재전송도 같은 보드를 반환했다. |

별도의 HTTP 시험에서는 잘못된 본문 21건이 400, 미등록 PR 요청 4건이 404, 등록 PR에서 이전 SHA를 보낸 요청 5건이 412였다. 이 30건의 `Relay.collect_events` 호출은 0회였고, 이어서 현재 SHA를 담은 계약 예제를 보내자 수집이 1회였다.

기준 커밋 `e2d8ffc`, Win32NT 빌드 26200, Python 3.12.10, SQLite 3.49.1에서 집중 회귀 3개(1.625초), 이를 포함한 백엔드 전체 66개(46.507초), 공통 계약 188개가 통과했다. 각 실행의 실패·스킵은 0개였다. PowerShell로 독립 백엔드에서 받은 본문 5건도 `Test-Json`으로 확인했다. 현재 대상의 첫 요청과 반복 요청은 모두 Board, 이전 대상·잘못된 본문·미등록 PR은 각각 412·400·404의 Error 스키마를 통과했다. 브라우저 통합·외부 CI·실제 모델 호출은 이번 백엔드 검증에서 미실행이다.

## RE-29 큰 보드의 Windows 직접 전송

인수 입력은 PR 48의 2,052행·488,853바이트 보드다. 작은 대조군은 PR 49의 4행·1,973바이트 보드다. 격리된 포트와 SQLite 파일에서 실제 HTTP 핸들러를 기동하고, 별도 Python 프로세스가 기본 수신 버퍼로 읽는다. 서버에서 성공한 본문 쓰기의 바이트 수, 쓰기 방향 종료(`SHUT_WR`), 핸들 닫힘을 기록한다. 클라이언트에서는 헤더의 길이, 실제 읽은 바이트, JSON과 이력, 연결의 EOF를 각각 확인한다. 전체 길이와 일치한 응답은 SHA-256으로도 대조한다. [이력 전송 계약](../contracts/README.md#보고서와-ai-입력) · [최초 브라우저 미완료 기록](../ops/evidence/observability/history-transfer-incomplete.json)

기준 `e2bd728`의 연속 네 번째 요청에서 본문 488,853바이트의 `sendall`이 18.49 ms에 반환했고 서버는 19.01 ms에 송신 방향을 종료하고 19.05 ms에 핸들을 닫았다. 클라이언트의 마지막 읽기는 51.11 ms의 누적 456,960바이트였고 EOF 없이 시간 초과됐다. 변경 후 같은 요청은 서버 쓰기 13.57 ms, 핸들 닫힘 14.09 ms, 마지막 바이트 수신 32.03 ms, EOF 32.04 ms였다. 서버 측 쓰기 반환과 원격 수신은 별도 관측값이다. TCP 패킷별 ACK와 커널 내부의 원인은 계측하지 않았다.

`src/http_api.py`의 `RelayHandler.write_json`은 Windows에서 JSON 본문이 64 KiB를 넘을 때 해당 연결의 `SO_SNDBUF`를 0으로 설정하고 기존 쓰기 한 번으로 응답한다. 수신 버퍼 기본값은 65,536바이트, 송신 기한은 5초였다. 작은 보드와 과거 원본 응답은 송신 버퍼 65,536바이트를 사용했다. 양쪽 버전의 큰 보드와 재실행 응답에서 동일한 SHA-256과 과거 원본 `ev-48-1-0-2`를 확인했다. [표본별 바이트·시각·종료 결과](examples/re29-board-transfer.json)

| Win32NT 빌드 26200 직접 HTTP | 변경 전 큰 응답 완주 | 변경 후 큰 응답 완주 |
| --- | ---: | ---: |
| Python 3.12.10 기본 수신 버퍼, 최종 대조 | 6/11 | 11/11 |
| Node 26.13.1에서 계측 없는 독립 백엔드로 직접 요청, 같은 DB 재사용 | 6/8 | 8/8 |
| Node 직접 요청, 각각 새 DB에서 아래 재현 명령 실행 | 6/8 | 8/8 |

Python의 변경 전 세 측정은 합계 20/33건, 큰 응답 연결의 송신 버퍼만 0으로 설정한 세 측정은 33/33건이 완주했다. 별도 대조에서 `SHUT_WR` 뒤 상대 종료까지 핸들을 보유했을 때는 8/11건, 64 KiB 단위 쓰기는 11/11건, 분할 쓰기에 원래 전체 기한을 적용했을 때는 8/11건이 완주했다. 각 대조의 미완료 응답은 456,960바이트에서 끝났다.

의도적 중단은 완주 집계에서 제외했다. 변경 후 최종 대조에서 클라이언트가 4,096바이트를 읽고 닫자 서버 쓰기가 `ConnectionResetError`로 끝났고 23.67 ms에 핸들이 닫혔다. 이어서 작은 보드 1,973바이트와 이전 SHA 원본 293바이트를 모두 받았다. 이때 성공 반환한 본문 쓰기는 0건이지만 클라이언트가 이미 받은 4,096바이트는 별도로 기록했다.

저장소 루트에서 아래 명령을 실행한다. Python 진단은 큰 응답 11건, 작은 보드 3건, 과거 원본 1건, 의도적 중단 1건을 측정한다. Node 진단은 `backend/server.py`를 별도 프로세스로 기동한다. 각 요청은 한 번씩 전송되며 정상 응답이 미완료면 진단 명령은 종료 코드 1을 반환한다.

```powershell
py -3 backend/tests/board_transfer_probe.py
py -3 backend/tests/board_transfer_probe.py --node
py -3 -m unittest discover -s backend/tests -k board_transfer -k report_history -k interrupted_request -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

변경 전과 대조하려면 별도 폴더에 기준 소스를 풀고 같은 진단에 그 경로를 지정한다.

```powershell
$probeDir = New-Item -ItemType Directory -Force -Path (Join-Path 'backend/.qa-relay' ('re29-' + [guid]::NewGuid()))
git archive --format=zip --output="$probeDir/base.zip" e2bd728 backend/src backend/server.py contracts
Expand-Archive -LiteralPath "$probeDir/base.zip" -DestinationPath "$probeDir/base"
py -3 backend/tests/board_transfer_probe.py --source "$probeDir/base"
py -3 backend/tests/board_transfer_probe.py --node --source "$probeDir/base"
```

집중 회귀 4개, 이를 포함한 전체 백엔드 회귀 67개, 공통 계약 188개가 통과했다. 각 실행의 실패·스킵은 0개였다. 백엔드 직접 연결과 프론트 프록시의 전후 측정은 별도이며, 이 백엔드 검증에서 브라우저 통합·실 CI·외부 모델 호출은 미실행이다.

## RE-31 보고서의 요약 인용

`GET /api/prs/42/handoff`와 `GET /api/prs/42/handoff?include=checks`는 같은 보드의 현재 증빙 ID를 로컬 `POST /v1/summaries` 입력으로 보낸다. 백엔드의 `backend/src/wire_format.py`에서 응답의 `evidenceIds`가 이 입력에 속하는지 확인하고, `summary`, `unresolved`, `nextSteps`의 각 `[증빙ID]`가 응답에서 선언한 목록에 있는지도 확인한다. 같은 ID를 여러 번 인용하거나 대괄호 인용을 생략할 수 있다.

현재 원본이라도 목록에서 빠졌거나 이전 SHA의 원본을 인용하면 해당 보고서는 HTTP 200으로 `summaryMode: "unavailable"`, `summary: null`을 반환한다. PR·대상 SHA·판정·기준 시각과 원본 링크는 그 보드에서 가져온다. 자동 재요청은 0회이며 다음 보고서 요청에서 새 요약을 다시 검증한다.

저장소 루트에서 아래 명령으로 재현한다. HTTP 회귀는 임시 SQLite와 루프백 포트를 쓰며, 합성 요약 대역과 기본 결정론적 AI 서버를 각각 기동한다.

```powershell
py -3 -m unittest discover -s backend/tests -k citation -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

Windows 10.0.26200과 Python 3.12.10에서 이전 SHA의 `[ev-previous-checkout]`, 현재 입력에는 있지만 선언에서 뺀 `[ev-visual]`, ID에 공백이 붙은 `[ ev-unit ]`을 세 구역에 한 번씩 넣어 두 보고서 형식으로 요청했다. 기준 커밋 `bc7cec1`에서 그대로 노출됐던 18건 모두 수정 후 요약 미제공이 됐다. 각 보고서에서 PR 42의 SHA·검토 보류 판정·기준 시각(`2026-01-12T10:06:00Z`)이 유지됐고 현재 원본 7개는 모두 조회됐다.

각 형식에서 바로 이어진 정상 요청은 반복 인용을 포함한 데모 요약을 반환했고, 대괄호가 없는 기존 응답도 통과했다. 대역이 받은 요약 요청은 보고서 22건에 22회였다. 기본 결정론적 AI 서버에서도 일반·상세 2건 모두 현재 증빙을 인용했다.

인용 집중 회귀 5개, 이를 포함한 전체 백엔드 회귀 69개, 공통 계약 188개가 통과했다. 각 실행의 실패·스킵은 0개였다. 프론트엔드와 제품 E2E는 별도 배정이며 이 검증에서 실 CI와 실제 모델 호출은 미실행이다.

## RE-35 같은 SHA에서 시도가 누적된 보고서

일반·상세 보고서는 해당 PR과 대상 SHA를 조건으로 한 SQLite SELECT 하나를 수신 순서(`rowid`)로 읽는다. `latest_for_target`은 각 행을 한 번 보고 검사별 최신 `(attempt, sequence)`와 전체 대상 관찰의 최대 UTC 시각을 갱신한다. 수신 순서가 선택 검사의 표시 순서를 정하고, 최대 시각이 동률이면 먼저 받은 표기를 유지한다. 이 읽기를 끝내고 선택된 원본을 검증한 다음 같은 판정에서 보고서를 조립한다.

보고서가 동시에 보유하는 이벤트 수는 대상 검사 수에 비례한다. 전체 보드와 쿼리 없는 데모 재실행에는 이전 SHA를 포함한 전체 이력을 원래 순서의 목록으로 싣는다.

Windows 11 빌드 26200, Python 3.12.10, SQLite 3.49.1에서 기준 커밋 `9eefe71`과 수정본에 같은 합성 입력을 넣었다. PR 54는 같은 SHA의 검사 4개에 512차까지 대기 관찰이 있고 513차에서 통과·통과·실패·스킵이 됐다. PR 55는 같은 SHA·검사·마지막 결과 4건만 가진다. AI를 끄고 시드가 끝난 뒤 `Relay.handoff_with_reviewed_at` 호출 한 번의 Python 최대 할당을 `tracemalloc`으로 측정했다.

| PR · 대상 행 수 | 일반 보고서 바이트, 전 → 후 | 상세 보고서 바이트, 전 → 후 | 보고서당 이벤트 변환, 전 → 후 | 동시 보유 이벤트 최댓값, 전 → 후 |
| --- | ---: | ---: | ---: | ---: |
| 54 · 2,052행 | 1,251,131 → 21,882 | 1,251,123 → 21,494 | 2,052 → 2,052 | 2,052 → 6 |
| 55 · 4행 | 20,677 → 20,653 | 20,371 → 20,451 | 4 → 4 | 4 → 4 |

PR 54 상세 보고서의 21,494바이트는 계약 기준 1,240,199바이트의 1.73%다. 인수 상한은 310,049바이트다. 이벤트 개수는 별도 호출에서 `event_from_row`가 반환한 딕셔너리의 생성과 해제를 계수했다. 양쪽 SQLite 실행 계획은 기존 인덱스 `sqlite_autoindex_check_events_2`로 PR·SHA를 찾고 `ORDER BY rowid`에 임시 B-tree를 사용했다. SQLite 자체 정렬 메모리와 프로세스 전체 RSS는 측정하지 않았다. [계약 기준 측정](../ops/evidence/observability/report-current-attempts-before.json)

별도 백엔드 프로세스에서 메모리·행 계측을 끄고 두 PR의 상세 보고서를 번갈아 7회씩 읽었다. 로컬 HTTP 요청부터 JSON 해석까지 p50은 PR 54가 18.748 → 15.308 ms, PR 55가 7.972 → 7.102 ms였다. 지연값은 이 실행의 표본이다.

HTTP 회귀에서 512차의 `12:01:00.123400Z`와 `.1234Z`가 같은 순간일 때 첫 표기가 기준 시각이 됐고, 최신 검사 결과는 513차에서 가져왔다. 재실행으로 6건을 추가한 보드의 이력 2,058건과 순서는 같은 DB 재기동·반복 재실행 후에도 같았다. 시도·순번 9와 10, `10**30 - 1`과 `10**30`의 우선순위도 원본 ID로 대조했다. 보고서가 첫 행을 읽는 중 새 수집이 시작되면 그 응답은 기존 검토 가능 판정과 기준 시각을 반환했고, 다음 보고서에서 새 실패와 시각이 함께 나타났다.

저장소 루트에서 첫 명령을 실행하면 해당 Windows 환경의 PR 54 일반·상세 보고서 최대 할당이 출력된다.

```powershell
py -3 -m unittest discover -s backend/tests -k report_attempts -k report_history -k detailed_handoff -k collection_during_evaluation -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

집중 회귀 12개, 이를 포함한 전체 백엔드 회귀 72개, 공통 계약 188개가 통과했다. 실패·스킵은 모두 0개였다. 독립 제품 벤치마크는 총괄이 담당한다. 실 CI·외부 모델 호출은 미실행이다.

## RE-36 독립 백엔드의 비활성 AI 설정

Windows 11 빌드 26200과 Python 3.12.10에서 자식 프로세스 전용 환경, 임시 SQLite·원본·추적 폴더로 `py -3 backend/server.py`를 실행했다. 기준 커밋 `6874240`에서는 `QA_AI_ENABLED=0`에서도 잘못된 URL, 포트, 전체 기한, 연결 기한을 각각 주면 네 번 모두 종료 코드 1이었다. [변경 전 Windows 데모 관찰](../ops/evidence/product/disabled-ai-settings-before.json)

| 수정 후 단독 기동 조건 | 실제 결과 |
| --- | --- |
| 비활성, URL 포트 `invalid`, `QA_AI_PORT=unset`, 전체 기한 `250ms`, 연결 기한 `0`을 함께 지정 | `/health` 200. PR 42 일반·상세 보고서 모두 요약 미제공. 검토 보류, 기준 시각 `2026-01-12T10:06:00Z`, 이력 8건과 원본 7개를 확인했다. AI 연결·요청·`qa.summary.request` span은 각각 0건이었다. |
| 같은 DB, 활성으로 재시작하고 유효한 로컬 URL과 기한을 지정 | 상세 보고서 1건이 `demo`를 반환했다. 연결·요약 요청·CLIENT span은 각각 1건이었다. 보드와 원본, 기준 시각은 비활성일 때와 같았다. |
| 활성 상태의 잘못된 AI 옵션 4종, 잘못된 스위치, 비활성 상태의 잘못된 백엔드 포트 | 6개 경우 모두 해당 설정 이름을 출력하고 종료 코드 1로 끝났다. 각 임시 DB 생성은 0건이었다. AI 포트 오류는 URL을 생략해 포트 설정이 실제 쓰이는 경우에 확인했다. |

저장소 루트에서 설정 파서와 독립 HTTP 서버 회귀를 실행한다.

```powershell
py -3 -m unittest discover -s backend/tests -k settings -k ai_setting -k connect_timeout -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

집중 회귀 12개, 이를 포함한 전체 백엔드 회귀 74개, 공통 계약 188개가 통과했다. 실패·스킵은 모두 0개였다. 실행기·Windows Chrome 통합은 별도 배정이며 실 CI·외부 모델 호출은 미실행이다.

## RE-39 검사 결과 탭의 첫 조회

`GET /api/prs/{number}?include=checks`는 현재 검사와 재실행 전후를 비교할 `historyEventIds`를 반환한다. 백엔드는 한 SQLite 읽기 트랜잭션에서 해당 PR의 모든 SHA에 걸친 이벤트 ID를 수신 순서로 읽고, 대상 SHA의 관찰만 기존 판정 함수에 전달한다. 현재 검사·원본·기준 시각은 전체 보드와 같은 규칙을 따른다. `include`가 누락되거나 값이 모호하면 기존 전체 보드를 반환한다. 재실행 POST의 응답 선택은 아래 RE-54를 따른다.

Windows 11 빌드 26200, Python 3.12.10, SQLite 3.49.1에서 각 HTTP 응답을 끝까지 읽고 본문 길이가 `Content-Length`와 일치하는지 확인했다. 두 PR의 대상 SHA는 `7777777777777777777777777777777777777777`이다. 기준 시각은 `2026-01-12T11:00:00Z`, 검사 상태는 순서대로 통과·통과·실패·스킵이며 필수 두 검사가 통과해 둘 다 검토 가능이었다.

| PR | 전체 보드 바이트 | 검사 조회 바이트 | 검사 행 | 검사 조회의 전체 이력 행 / 이벤트 ID | 복원한 이벤트 / 읽은 원본 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 48 | 488,853 | 38,240 | 4 | 0 / 2,052 | 4 / 4 |
| 49 | 1,973 | 1,056 | 4 | 0 / 4 | 4 / 4 |

PR 48의 첫 검사 응답은 전체 보드의 7.82%로 계약 상한인 48,885바이트 이내였다. 첫 응답을 받은 뒤 이전 SHA 이벤트 한 건을 수집하고 같은 대상 SHA로 재실행하자 전체 이력은 2,053건, 기존 ID 목록과의 차이는 한 건이었다. 이후 전체 보드는 489,099바이트였고 과거 원본 `ev-48-1-0-2`는 HTTP 200으로 293바이트를 반환했다. [변경 전 측정](../ops/evidence/observability/checks-first-before.json)

동시 수집 회귀는 임시 DB를 WAL 모드로 열어 두 SELECT 사이에 다른 HTTP 요청의 커밋을 완료시켰다. 첫 응답은 수집 전 ID·시각·보류 판정을, 다음 응답은 새 ID·시각·검토 가능 판정과 해당 원본을 반환했다. 별도로 계약 커밋 `3845b7f`의 `backend/server.py`로 만든 DB를 새 서버의 같은 `QA_DB_PATH`에서 열었다. PR 42의 런타임 수집을 포함한 이력 9건과 원본, PR 48·49의 전체 보드, SQLite 테이블·인덱스 정의가 재기동 전후 일치했다.

저장소 루트에서 실행한다. 크기 회귀는 임시 DB와 합성 원본을 만들고 두 PR의 HTTP 본문 바이트 수를 출력한다.

```powershell
py -3 -m unittest discover -s backend/tests -k check_overview -k detailed_handoff -k report_history -k report_attempts -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

집중 회귀 16개(검사 조회 신규 5개 포함), 이를 포함한 전체 백엔드 회귀 79개, 공통 계약 198개가 통과했다. 실패·스킵은 모두 0개였다. 집중 회귀에서 PR 54의 현재 SHA 관찰 2,052건으로 보고서를 만들 때 Python 최대 할당은 일반 응답 20,601바이트, 상세 응답 20,483바이트였다. 프론트·Chrome 통합은 별도 배정이며 실 CI와 실제 모델 호출은 미실행이다.

## RE-41 요약이 인용한 백엔드 판정

`GET /api/prs/{number}/handoff`와 상세 요청 `?include=checks`는 보드에서 계산한 `reviewState`를 로컬 요약 요청에 보낸다. 백엔드는 요약 본문·미해결 항목·다음 단계에서 바깥 공백을 제거한 줄이 `백엔드 판정 · `으로 시작하면 요청의 판정과 대조한다. `on_hold`의 정식 문구는 `백엔드 판정 · 검토 보류`, `reviewable`은 `백엔드 판정 · 검토 가능`이다. 한 줄이라도 다르면 HTTP 200 보고서의 `summaryMode`는 `unavailable`, `summary`는 `null`이 된다. 판정 줄은 생략할 수 있고 본문에 적은 일반 설명은 그대로 제공한다. [변경 전 보류 PR의 일반 보고서·화면·저장 파일 관찰](../ops/evidence/product/summary-review-statement-before.json)

`src/summary_client.py`의 `request_summary`가 로컬 `POST /v1/summaries`의 응답, 입력의 증빙 ID와 판정을 `src/wire_format.py`의 `validate_summary`로 전달한다. 이 함수가 대괄호 인용과 판정 줄을 검증한다. 형식이 맞으면 줄바꿈과 공백을 포함한 원문을 보고서에 사용한다.

Windows 11 빌드 26200, Python 3.12.10, SQLite 3.49.1에서 백엔드 프로세스와 루프백 요약 대역을 실행했다. PR 42의 대상 SHA는 `2222222222222222222222222222222222222222`다. 초기 보드의 기준 시각은 `2026-01-12T10:06:00Z`(검토 보류), 같은 SHA로 재실행한 뒤에는 `2026-01-12T10:10:00Z`(검토 가능)였다.

| 일반·상세 보고서에 보낸 요약 | HTTP 결과 |
| --- | --- |
| 세 구역 중 하나에 반대 판정 줄을 넣은 12건, 맞는 판정 줄에 다른 문구를 덧붙인 4건 | 변경 전 16건 모두 데모 요약으로 노출됐다. 수정 후 16건 모두 요약 미제공이었다. 각 보고서의 PR·SHA·판정·기준 시각·현재 원본 7개가 일치했다. |
| 판정 줄 없이 본문 중간에서 판정 문구를 언급한 4건 | 4건 모두 원문 그대로 데모 요약을 반환했다. |
| 거절 직후 LF·CRLF, 바깥 공백과 반복된 정식 판정 줄을 보낸 4건 | 다음 요청 4건 모두 데모 요약이 복구됐다. |

보고서 24건에서 요약 대역이 받은 연결·POST는 각각 24건이었다. 초기·재실행 후 보드의 원본 링크를 각각 7개씩 열어 PR 번호와 대상 SHA를 확인했다. 저장소 루트에서 판정 줄·증빙 인용·상세 보고서 회귀를 함께 실행한다.

```powershell
py -3 -m unittest discover -s backend/tests -k summary_review_statement -k citation -k detailed_handoff -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

집중 회귀 12개를 포함해 백엔드 전체 80개와 공통 계약 198개가 통과했다. 수정 후 실패·스킵은 0개다. 이번 백엔드 검증에서 Chrome 화면과 파일 저장, 실 CI, 실제 모델 호출은 미실행이다.

## RE-45 보고서에서 호출한 요약 서버의 HTTP 상태

`GET /api/prs/{number}/handoff`와 상세 보고서의 바깥 HTTP 상태는 `qa.http.request` SERVER span에 기록한다. `src/relay.py`에서 연 `qa.summary.request` CLIENT span에는 `src/summary_client.py`가 로컬 `POST /v1/summaries` 응답 헤더를 받은 즉시 해당 응답의 `http.response.status_code`를 기록한다. 헤더 수신 전 연결 실패·시간 초과는 이 속성을 생략한다. 응답을 받은 뒤 본문이나 증빙 인용 검증에 실패하면 수신 상태는 보존하고 CLIENT span은 오류로 기록한다. [변경 전 PR 42의 네 요청](../ops/evidence/observability/summary-upstream-status-before.json)

Windows 11 빌드 26200, Python 3.12.10, SQLite 3.49.1에서 백엔드 프로세스에 상세 보고서를 네 번 요청했다. 파일에서 HTTP 503의 속성 값은 OTLP 정수 표현인 `{"intValue":"503"}`이었다. 합성 대역을 종료한 뒤 같은 포트에 `ai-server/server.py`의 결정론적 어댑터를 기동해 복구를 확인했다.

| 요약 서버 관찰 | 보고서 HTTP | CLIENT의 HTTP 상태 | CLIENT span 상태 | 보고서 요약 |
| --- | ---: | ---: | --- | --- |
| 503 응답 | 200 | 503 | 오류(2) | 미제공 |
| 200 응답, 이전 SHA 증빙을 인용한 본문 | 200 | 200 | 오류(2) | 미제공 |
| 요약 서버 종료 후 연결 실패 | 200 | 속성 없음 | 오류(2) | 미제공 |
| 정상 어댑터 복구 후 첫 응답 | 200 | 200 | 성공(1) | 데모 |

네 보고서 모두 PR 42, SHA `2222222222222222222222222222222222222222`, `QA-Reviewed-At: 2026-01-12T10:06:00Z`, 검토 보류와 현재 원본 7개를 유지했다. 각 원본 링크에서도 PR·SHA·ID가 일치했다. 추가 HTTP 회귀에서 헤더 전 연결 종료와 시간 초과는 상태 속성이 없었고, 200 헤더 수신 후 본문이 끊긴 경우는 200과 오류였다. 첫 요청이 200 응답의 본문을 기다리는 동안 두 번째 요청이 429로 끝나도 각 CLIENT span의 상태는 각각 200·429였다. AI 명시적 비활성은 CLIENT span 0건, 추적 비활성은 정상 요약 요청 1회와 추적 파일 0개였다.

저장소 루트의 첫 번째 PowerShell에서 로컬 데모 어댑터를 실행한다.

```powershell
$env:QA_AI_PORT = '14311'
py -3 ai-server/server.py
```

두 번째 PowerShell에서 백엔드 프로세스 전용 DB와 추적 폴더를 지정한다.

```powershell
$runDir = Join-Path $env:TEMP ([Guid]::NewGuid().ToString('N'))
$env:QA_DB_PATH = Join-Path $runDir 'events.sqlite3'
$env:QA_OTLP_DIR = Join-Path $runDir 'traces'
$env:QA_BACKEND_PORT = '14310'
$env:QA_AI_ENABLED = '1'
$env:QA_AI_URL = 'http://127.0.0.1:14311'
py -3 backend/server.py
```

세 번째 PowerShell에서 상세 보고서를 요청한다. 첫 명령의 CLIENT span은 두 번째 창의 `$env:QA_OTLP_DIR` 아래 NDJSON에 담긴다. 회귀 명령은 별도 임시 포트·DB를 사용한다.

```powershell
(Invoke-RestMethod 'http://127.0.0.1:14310/api/prs/42/handoff?include=checks').report.summaryMode
py -3 -m unittest discover -s backend/tests -k test_otlp_http -k test_handoff_http -k test_handoff_metadata -k test_summary_connect_timeout -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

집중 회귀 35개(OTLP 13개 포함), 이를 포함한 백엔드 전체 81개, 공통 계약 198개가 통과했다. 수정 후 실패·스킵은 모두 0개였다. 프론트 경유 `tests/e2e/summary-upstream-status.mjs`는 독립 인수 대상이다. 이번 백엔드 검증에서 통합 인수·실 CI·실제 모델 호출·원격 게시는 미실행이다.

## RE-47 검사별 요약 인용

일반·상세 인수인계 보고서는 요약 본문, 미해결 항목과 다음 단계의 각 줄을 검사한다. `필수 검사 unit-tests · 통과 [ev-unit]`처럼 검사를 명시한 표준 줄에서는 모든 대괄호 인용이 그 검사의 현재 원본 ID와 같아야 한다. 요청에 없거나 현재 원본이 없는 검사에 원본을 귀속해도 요약은 미제공이 된다. 일반 설명은 응답에 선언된 현재 원본 여러 개를 함께 인용할 수 있고, 인용이 없는 문구도 허용한다. [같은 SHA의 결제 원본이 단위 검사 줄에 표시된 변경 전 관찰](../ops/evidence/product/handoff-citations/re47-before/result.json)

`GET /api/prs/42/handoff`와 `GET /api/prs/42/handoff?include=checks`는 `Relay.handoff_with_reviewed_at`에서 보드를 한 번 평가한다. `src/summary_client.py`의 `request_summary`는 그 평가로 만든 `SummaryInput.checks`의 검사 ID와 원본 ID를 `src/wire_format.py`의 `validate_summary`에 전달한다. 인용이 잘못되면 기존 보고서에 `summaryMode: "unavailable"`, `summary: null`을 쓴다. 다음 보고서 요청은 그때의 검사 행으로 새 응답을 검증한다.

Windows 네이티브 빌드 26200, Python 3.12.10, SQLite 3.49.1에서 계약 커밋 `f68900b`과 합성 PR 42로 검증했다. 저장소 루트에서 다음 명령을 실행한다. HTTP 테스트는 임시 DB와 복사한 원본, 독립 `backend/server.py` 프로세스와 루프백 요약 대역을 사용한다.

```powershell
py -3 -m unittest discover -s backend/tests -k check_line_citation -v
py -3 -m unittest discover -s backend/tests -k citation -k summary_review_statement -k detailed_handoff -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

변경 전 일반·상세 HTTP에서 잘못된 인용 10건 모두 데모 요약으로 표시됐다. 변경 후 두 형식을 각각 9회 조회해 HTTP 200과 요약 호출 1회씩을 확인했다. 잘못된 검사·현재 범위 밖 검사·원본이 없는 검사에 귀속한 10건은 모두 요약 미제공이었다. 나머지 8건은 LF·CRLF와 공백, 같은 원본의 반복, 일반 문장의 복수 인용, 무인용 문구를 원문대로 반환했다. 두 형식 모두 다음 정상 요청에서 요약을 복구했다.

PR 42의 대상 SHA `2222222222222222222222222222222222222222`, 판정 `on_hold`, `QA-Reviewed-At` 값 `2026-01-12T10:06:00Z`와 원본 링크 7개가 유지됐다. 별도 사례에서 같은 SHA의 `visual` 2차 관찰을 원본 없이 수집하자 현재 원본은 6개가 됐다. 이때 `visual`에 다른 원본을 인용한 요약은 미제공이었고, 원본이 없다고 적은 무인용 요약은 정상 표시됐다.

신규 회귀 3개가 통과했다. 이를 포함한 인용·판정·상세 보고서 집중 회귀 15개, 백엔드 전체 84개, 공통 계약 198개가 통과했고 실패·스킵은 각 0개였다. 백엔드 전체 회귀에는 실제 로컬 데모 어댑터의 두 보고서 형식도 포함된다. 브라우저 표시와 다운로드는 총괄의 별도 인수 대상이며, 이 검증에서 실 CI·실제 모델·원격 게시는 미실행이다.

## RE-52 요약에 표시한 검사 결과

일반·상세 보고서의 요약 본문, 미해결 항목, 다음 단계에서 `필수 검사 checkout-flow · 통과 [ev-checkout-blocked]`처럼 결과를 단정한 줄은 같은 요청의 `SummaryInput.checks`와 대조한다. 줄 양끝의 공백과 끝에 붙은 인용을 제외한 설명 전체가 일곱 데모 상태 이름 중 하나일 때 적용한다. 결과가 현재 검사 상태와 다르면 HTTP 200 보고서에서 요약만 미제공이 되고, 판정·기준 시각·원본은 보드에서 평가한 그대로 반환된다. ‘원본에서 실패한 항목을 확인하세요’ 같은 조치와 실행 근거가 없다는 안내는 원문대로 표시한다. [환경 차단된 결제 검사에 통과가 표시된 변경 전 관찰](../ops/evidence/product/handoff-citations/re52-before/result.json)

`GET /api/prs/42/handoff`와 `GET /api/prs/42/handoff?include=checks`는 `Relay.handoff_with_reviewed_at`의 같은 평가 경로를 쓴다. `src/summary_client.py`의 `request_summary`는 그 요청의 검사 ID별 상태를 `src/wire_format.py`의 `validate_summary`에 전달한다. 현재 원본이 없는 행도 상태 대조에 포함한다. 인용의 소유권과 백엔드 판정 줄도 기존 규칙으로 검사한다. 상태 대조에는 추가 DB 조회나 요약 호출이 없다.

Windows 빌드 26200, PowerShell 7.7.0, Python 3.12.10, SQLite 3.49.1에서 계약 커밋 `dd1134f`을 기준으로 재현했다. 저장소 루트에서 실행하면 HTTP 테스트가 임시 DB·원본 사본·로컬 요약 대역과 독립 `backend/server.py` 프로세스를 사용한다. 마지막 명령은 이 회귀를 추가한 로컬 커밋 SHA를 출력한다.

```powershell
py -3 -m unittest discover -s backend/tests -p test_summary_check_status.py -v
py -3 -m unittest discover -s backend/tests -k test_summary_check_status -k test_handoff_http -k test_handoff_metadata -k test_otlp_http -k test_multi_pr -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
git log -1 --diff-filter=A --format=%H -- backend/tests/test_summary_check_status.py
```

PR 42의 일반·상세 HTTP를 각각 14회 조회했다. 28건 모두 HTTP 200이었고, 보고서당 로컬 요약 POST는 1회, 자동 재요청은 0회였다. 잘못된 통과, 그 반대 방향, 현재 범위 밖 검사의 단정을 포함해 20건은 요약 미제공이 됐다. 정상 8건에서 인용 없는 상태, 동일 인용의 반복, LF·CRLF, 일곱 상태와 자유 안내가 그대로 반환됐다. 잘못된 결과 뒤 정상 대역의 응답 헤더를 60ms 늦춰도 다음 요청에서 복구됐다.

초기 대상 SHA `2222222222222222222222222222222222222222`의 결제 원본은 `environment_blocked`, `executed=false`였다. 잘못된 요약에서도 `on_hold`, `QA-Reviewed-At: 2026-01-12T10:06:00Z`, 검사별 원본 링크 7개가 보존됐다. 같은 SHA에서 2차 재실행이 통과하자 같은 무인용 ‘통과’ 줄이 정상 표시됐다. 원본 없는 3차 관찰 뒤에는 현재 상태 `unknown`, 보류 판정, 원본 6개를 유지하며 ‘결과를 알 수 없음’을 허용했다.

기준 커밋의 기존 회귀 84개 중 4개는 공통 요약 예제의 새 결제 인용을 그대로 사용해 실패했다. 일반 보고서 예제를 비교하는 대역은 해당 예제의 요약을 돌려주도록 하고, 단일 검사와 여러 PR을 검증하는 대역은 각 사례의 원본만 인용하도록 고쳤다. 수정 후 신규 HTTP 회귀 2개, 이를 포함한 집중 회귀 45개(판정 줄·인용·OTLP 포함), 백엔드 전체 86개, 공통 계약 198개가 통과했다. 실패·스킵은 모두 0개였다. 브라우저·다운로드는 총괄 인수 대상이며 실 CI와 실제 모델은 미실행이다.

## RE-54 재실행 응답에서 현재 검사와 이력 ID 받기

`POST /api/demo/prs/{number}/rerun?include=checks`는 등록된 PR의 합성 이벤트를 수집한 뒤 HTTP 200으로 `CheckOverview`를 반환한다. 요청 본문에 `expectedHeadSha`가 있으면 수집 전에 등록된 PR의 대상 SHA와 대조한다. 보드 GET과 재실행 POST 모두 `include` 값이 하나이고 `checks`일 때 검사 요약을 선택한다. 쿼리 없는 POST와 기존 Python 호출 `Relay.rerun(number)`는 전체 `Board`를 반환한다. [공통 HTTP 계약](../contracts/README.md#검사-결과-탭의-첫-조회)

`src/http_api.py`에서 응답 형식을 선택한다. 검사 요약을 요청하면 `src/relay.py`의 `Relay.rerun`은 수집 직후 `check_overview`를 한 번 호출한다. 기존 SQLite 읽기 트랜잭션에서 해당 PR 전체 SHA의 이력 ID를 수신 순서로 읽고, 대상 SHA의 관찰로 검사·원본·판정·기준 시각을 계산한다.

Windows 11 빌드 26200, Python 3.12.10, SQLite 3.49.1에서 임시 DB와 합성 원본을 사용했다. 기준 커밋 `d27864d`에서 PR 42의 첫 조건부 POST는 `?include=checks`를 붙여도 전체 이력 9건(3,669 B)을 반환했다. 아래는 수정 후 각 POST 응답을 끝까지 읽고 `Content-Length`와 대조한 JSON 본문 크기다.

| 합성 PR | 이력 ID | 전체 보드 POST | 검사 요약 POST |
| --- | ---: | ---: | ---: |
| 42, 첫 결제 재실행 | 9 | 3,669 B | 1,600 B |
| 48, 이전 SHA 128개 | 2,052 | 488,853 B | 38,240 B |
| 48, 이전 SHA 관찰 1건 추가 | 2,053 | 489,099 B | 38,271 B |
| 49, 현재 SHA만 있음 | 4 | 1,973 B | 1,056 B |

PR 42는 첫 재실행에서 `event-checkout-pass`가 추가돼 8건에서 9건이 됐고 `reviewable`로 바뀌었다. 반복 요청은 같은 ID 9개와 결제 원본을 반환했다. 두 POST 모두 수집 1회·평가 1회였고, SHA 불일치 412에서는 둘 다 0회였다. 잘못된 요청 400, 미등록 PR 404, 충돌 409의 일괄 롤백도 확인했다. 이력이 빈 PR 43의 요약은 빈 ID 목록이었다. PR 48의 2,052건과 PR 49의 4건을 비교한 결과, 검사 요약은 각각 현재 SHA 이벤트 4행을 복원하고 원본 4개를 읽었다. [PR 48·49 기준 측정](../ops/evidence/observability/report-rerun-read-after/result.json) · [이전 SHA 관찰 추가 사례](../ops/evidence/observability/checks-rerun-response-before/result.json)

동시 수집 회귀는 PR 42 재실행의 ID 조회와 대상 SHA 조회 사이에 결제 3차 실패를 다른 HTTP 요청으로 커밋한다. 진행 중이던 응답은 2차 통과·ID 9개·10:10 UTC였고, 다음 조회는 3차 실패·ID 10개·13:00 UTC였다.

저장소 루트의 PowerShell에서 다음 명령으로 재현한다. 조건부 POST·중복·동시 수집·응답 크기를 포함한 집중 회귀 19개, 백엔드 전체 88개, 공통 계약 198개가 통과했다. 각 실행에서 실패와 스킵은 0개였다. 프론트 통합은 총괄의 별도 인수 대상이며, 호스팅 CI와 실제 모델은 미실행이다.

```powershell
py -3 -m unittest discover -s backend/tests -k test_check_overview -k test_rerun_target -k test_event_http -k test_detailed_handoff_only_for_one_checks -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

## RE-56 HTTP 추적에서 404가 발생한 경로 구분하기

로컬 파일 추적을 켜면 GET·POST 핸들러가 공개 경로와 일치한 시점에 그 요청의 `qa.http.request` SERVER span에 `http.route`를 기록한다. 값은 계약의 경로 패턴이다. 예를 들어 미등록 PR의 404는 `/api/prs/{number}`, 제출한 원본 파일이 사라졌을 때의 404는 `/api/evidence/{id}`다. 요청 메서드에 맞는 경로가 없으면 속성을 생략한다. [공통 HTTP 계약](../contracts/README.md#요약-호출의-http-상태와-보고서-상태)

`src/http_api.py`의 GET·POST 분기가 `src/http_routes.py`의 패턴으로 요청을 선택한다. 번호·본문 검증과 리소스 조회보다 먼저 패턴을 기록하므로 400·404·409·412·500에서도 어떤 경로가 요청을 처리했는지 알 수 있다. `src/otlp_file.py`는 같은 일곱 패턴을 SERVER span의 문자열 값으로만 내보낸다. 검사 판정·수집·보고서·요약 CLIENT span은 각각의 기존 속성을 사용한다.

Windows 11 빌드 26200, PowerShell 7.7.0, Python 3.12.10에서 변경 전 제품 `eef3a7d45e5909dcd8df6a3658f32a80976cdc50`과 계약 커밋 `5ddd1da51896d94822338b2b06758f9916d227b0` 기반 수정본을 독립 백엔드 HTTP로 대조했다. 격리한 SQLite와 합성 원본 사본을 사용했다. 기준 사례 일곱 건의 상태와 JSON 문서가 모두 일치했다. [변경 전 프론트·백엔드·CLI 기록](../ops/evidence/observability/http-route-before.json)

| GET 관찰 | HTTP | 수정 후 SERVER의 `http.route` |
| --- | ---: | --- |
| PR 42 검사 요약, 원본 복원 뒤 같은 요약 | 200 두 번 | `/api/prs/{number}` |
| 제출 원본 `ev-unit`, 복원 뒤 같은 원본 | 200 두 번 | `/api/evidence/{id}` |
| 미등록 PR 59 | 404 | `/api/prs/{number}` |
| `ev-unit` 파일 일시 부재 | 404 | `/api/evidence/{id}` |
| 미정의 경로 | 404 | 속성 생략 |

경로가 기록된 요청은 0/7건에서 6/7건이 됐다. 두 버전 모두 SERVER 7건과 판정 2건을 기록했다. 복원 후 PR 42는 이력 8건, `on_hold`, 기준 시각 `2026-01-12T10:06:00Z`였다. 별도 동시 요청에서는 첫 보고서가 요약 응답을 기다리는 동안 두 번째 보고서와 원본 조회를 끝냈다. 두 보고서는 보고서 패턴을, 원본 조회는 원본 패턴을 각자의 trace에 남겼다. 요약 CLIENT를 포함해 하위 span에 기록된 `http.route`는 0건이었다.

저장소 루트의 PowerShell에서 다음 명령으로 공개 경로 일곱 개, 오류, 동시 요청과 무추적 설정을 재현한다. 추적 집중 17개, 백엔드 전체 92개, 공통 계약 198개가 통과했다. 실패와 스킵은 각 0개였다. 운영 CLI와 프론트 제품 인수는 별도 담당이며, 호스팅 CI와 실제 모델은 미실행이다.

```powershell
py -3 -m unittest discover -s backend/tests -k test_http_route -k test_otlp_http -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

## RE-59 요약의 대상 PR·커밋·판정 시각 확인

일반·상세 보고서는 로컬 요약 응답의 본문, 미해결 항목, 다음 단계에서 `데모 요약 · PR #<번호> · SHA <전체 SHA> · <UTC 기준 시각>` 형식의 줄을 확인한다. 대조 기준은 해당 요청의 `SummaryInput.prNumber`, `headSha`, `reviewedAt`이다. 한 줄이라도 다른 대상을 가리키면 보고서는 HTTP 200으로 판정과 현재 원본을 제공하고, 요약은 `summaryMode: "unavailable"`, `summary: null`로 표시한다. [공통 요약 계약](../contracts/README.md#보고서와-ai-입력)

`src/summary_client.py`의 `request_summary`가 로컬 어댑터에 보낸 준비 데이터를 `src/wire_format.py`의 `validate_summary`에 넘긴다. 각 줄의 바깥 공백을 제거해 대상 선언 전체를 대조하고, 통과한 문자열은 줄바꿈까지 그대로 돌려준다. 대상 줄이 없는 기존 문장과 기존 Python 호출 형태를 지원한다. 시각은 이벤트에서 사용하던 v1 UTC 형식과 달력 검증을 거쳐 마이크로초로 비교한다.

Windows 11 빌드 26200, PowerShell 7.7.0, Python 3.12.10에서 계약 커밋 `7c0005c`의 독립 백엔드에 이전 SHA가 들어간 보존 응답을 보냈다. 수정 전에는 일반·상세 모두 그 줄을 `demo`로 반환했다. PR 42의 실제 대상 SHA는 `2222222222222222222222222222222222222222`, 판정은 `on_hold`, `QA-Reviewed-At`은 `2026-01-12T10:06:00Z`였다. [변경 전 응답·화면·저장 파일 기록](../ops/evidence/product/handoff-citations/re59-before/result.json)

수정 후 본문·미해결·다음 단계에 각각 다른 PR, 같은 PR의 이전 SHA, 1µs 늦은 시각을 넣었다. 일반·상세 보고서 18건 모두 요약만 미제공이었다. 현재 원본 7개와 별도로 조회한 이전 SHA의 원본 1개는 내용이 같았고, 두 보고서 모두 다음 정상 응답에서 `demo`로 복구했다. 대상 줄이 잘못된 상세 보고서 한 건에서 대상 SHA 이력 조회 1회, 판정 1회, 원본 읽기 7회, 요약 호출 1회를 확인했다.

윤일인 `2028-02-29T12:34:56.100000Z`에 결제 통과를 수집한 뒤 `.1Z` 표기를 허용했다. 1µs 빠르거나 늦은 시각, 소수 일곱 자리, UTC 오프셋 표기, 평년의 2월 29일은 미제공이었다. 두 HTTP 회귀에서 보고서 40건과 로컬 대역 호출 40건을 대조했다. 별도로 보존 응답을 다시 보낸 뒤 같은 포트에 결정론적 `ai-server/server.py`를 기동하자 다음 일반·상세 보고서 두 건 모두 현재 대상 줄과 원본 7개를 담은 `demo`로 복구했다.

저장소 루트의 PowerShell에서 아래 명령으로 재현한다. 신규 회귀 3개를 포함해 집중 26개, 백엔드 전체 95개, 공통 계약 198개가 통과했다. 실패와 스킵은 각 0개였다. 브라우저와 다운로드 파일의 최종 인수는 별도 담당이며, 호스팅 CI·실제 모델·원격 게시는 미실행이다.

```powershell
py -3 -m unittest discover -s backend/tests -p test_summary_target.py -v
py -3 -m unittest discover -s backend/tests -k test_summary_target -k test_handoff_http -k test_handoff_metadata -k test_summary_check_status -v
py -3 -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

## RE-60 현재 SHA 보고서의 SQLite 수신 순서

`GET /api/prs/{number}/handoff`와 `?include=checks`는 `Relay.handoff_with_reviewed_at` → `EventStore.read_history`에서 `WHERE prNumber = ? AND headSha = ? ORDER BY rowid`로 한 번 읽는다. `EventStore.seed`가 초기 이벤트와 재실행 키를 확인한 뒤 같은 트랜잭션에서 `check_events_by_pr_sha (prNumber, headSha)` 인덱스를 만든다. 두 키가 같은 인덱스 항목은 `rowid` 순서이므로 수신 순서대로 첫 행부터 읽을 수 있다. 기존 DB도 다음 기동 때 인덱스를 얻고, 이벤트 ID 기본 키와 검사 시도·순번 고유 제약은 계속 중복과 충돌을 구분한다. [저장과 조회 코드](src/ingest/event_store.py)

Windows 11 빌드 26200, PowerShell 7.7.0, Python 3.12.10, SQLite 3.49.1에서 기준 커밋 `03a71a603c59f218c7c10fd93f9b5d705f755a8e`로 시험 DB를 만들고 수정본에서 같은 파일을 다시 열었다. 공통 계측기로 확인한 두 보고서의 SELECT는 같았다. SQLite 진행 콜백 간격은 1이고, 첫 행은 `execute` 반환 시점, 완료는 커서 끝까지 읽은 시점이다. 상세 HTTP 시간은 콜백을 끄고 두 PR을 번갈아 7번씩 조회해 JSON을 읽은 값이다. [SQL·순서 계측기](../tests/e2e/report_query_order.py) · [변경 전 제품 측정](../ops/evidence/observability/report-query-order-before.json)

| PR과 대상 행 | 첫 행 콜백 전 → 후 | 완료 콜백 전 → 후 | 상세 HTTP p50 전 → 후 | 상세 HTTP p95 전 → 후 |
| --- | ---: | ---: | ---: | ---: |
| 54 · 2,052행 | 30,809 → 30 | 55,423 → 26,696 | 13.773 → 23.465 ms | 14.146 → 23.948 ms |
| 55 · 4행 | 88 → 30 | 126 → 71 | 6.240 → 10.472 ms | 6.689 → 11.168 ms |

두 PR 모두 이 환경에서 임시 정렬이 사라졌다. PR 54의 첫 행 ≤ 7,702회·완료 < 55,423회, PR 55의 완료 ≤ 252회 기준을 충족했다. 이 표본에서는 두 PR 모두 HTTP 지연이 늘었다. 일반·상세 보고서의 SHA(`4` 40자리), 판정 `reviewable`, 검사별 원본 4개가 일치했다. PR 54의 기준 시각은 `2026-01-12T12:01:00.123400Z`, PR 55는 `2026-01-12T12:00:00Z`였다. 수신 순서대로 나열한 ID의 SHA-256도 두 PR에서 각각 기존 기록과 일치했다.

| 같은 데이터의 DB 파일 | 변경 전 | 변경 후 | 증가량 |
| --- | ---: | ---: | ---: |
| 기본 PR 42 포함 2,064행 | 114페이지 · 466,944바이트 | 141페이지 · 577,536바이트 | 27페이지 · 110,592바이트 |
| 224건 추가 수집 후 2,288행 | 125페이지 · 512,000바이트 | 155페이지 · 634,880바이트 | 30페이지 · 122,880바이트 |

기본 SQLite 설정은 페이지 4,096바이트, 저널 `DELETE`, `synchronous=FULL`이었다. 전후 각각 시드 DB 복사본에서 AI·추적을 끄고, PR 54의 같은 SHA·검사에 새 `pending` 이벤트를 `POST /api/events`로 하나씩 보냈다. 한 표본은 직렬 요청 32개이며 각 요청이 자체 트랜잭션을 커밋한다. 변경 전 7회는 309.153, 310.038, 282.603, 302.463, 329.430, 286.808, 289.822 ms였고 변경 후 7회는 295.420, 294.308, 296.270, 288.485, 288.188, 300.428, 326.724 ms였다. 중앙값은 302.463 → 295.420 ms였다. 이 시간은 로컬 HTTP 왕복·JSON 처리·커밋을 포함한다. 인덱스만의 쓰기 시간, 디스크 물리 쓰기량과 SQLite 네이티브 메모리는 미측정이다.

각 복사본에서 224건이 수락되고 같은 이벤트 재전송은 200, 같은 ID의 내용 변경과 다른 ID의 자리 충돌은 각각 409였다. 재기동 후에도 224건의 수신 순서가 같았다. 별도 독립 백엔드 프로세스 회귀는 이전 테이블에 PR 54·55와 설정 밖의 과거 SHA 관찰을 섞어 저장한 2,057행의 `rowid`·이벤트 ID, 원본 링크, 고유 제약 및 두 번째 기동의 스키마 버전을 확인한다. [DB 업그레이드·동시 수집 회귀](tests/test_report_attempts.py)

저장소 루트의 PowerShell에서 아래 두 측정 명령을 순서대로 실행한다. 첫 명령이 이전 버전으로 만든 `history.sqlite3`를 두 번째 명령에 그대로 넘긴다. 출력에는 실행 계획, 순서 해시, 저장 공간과 수집 시간 표본이 들어 있다. [측정 코드](tests/report_index_cost.py)

```powershell
$base = '03a71a603c59f218c7c10fd93f9b5d705f755a8e'
$work = New-Item -ItemType Directory -Force -Path (Join-Path 'backend/.qa-relay' ('re60-' + [guid]::NewGuid().ToString('N')))
$archive = Join-Path $work.FullName 'before.zip'
$before = Join-Path $work.FullName 'before'
$db = Join-Path $work.FullName 'history.sqlite3'
git archive --format=zip "--output=$archive" $base backend/src backend/server.py contracts
Expand-Archive -LiteralPath $archive -DestinationPath $before
py -3 -B backend/tests/report_index_cost.py $before $db --baseline
py -3 -B backend/tests/report_index_cost.py . $db
```

집중 회귀 36개, 이를 포함한 백엔드 전체 96개, 공통 계약 198개가 통과했다. 실패·스킵은 각 0개였다. 최종 제품 SHA의 `--sqlite-order` 인수는 총괄이 담당한다. 호스팅 CI·실제 모델·원격 게시는 미실행이다.

```powershell
py -3 -B -m unittest discover -s backend/tests -k test_report_attempts -k test_report_history -k test_check_overview -k test_event_http -k test_event_replay_time -k test_multi_pr -k test_rerun_target -v
py -3 -B -m unittest discover -s backend/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```
