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
$board = Invoke-RestMethod "$api/api/prs/42"
$board.checks | Format-Table checkId, required, status, reason, attempt, sourceUrl
Invoke-RestMethod "$api/api/evidence/ev-unit"
Invoke-RestMethod "$api/api/prs/42/handoff"
(Invoke-RestMethod -Method Post "$api/api/demo/prs/42/rerun").reviewState
```

| 환경 변수 | 기본값 | 범위와 동작 |
| --- | --- | --- |
| `QA_BACKEND_PORT` | `4310` | 1–65535. 백엔드는 127.0.0.1에 바인딩한다. |
| `QA_DB_PATH` | `backend/.qa-relay/events.sqlite3` | SQLite 파일 경로. 부모 폴더는 시작 시 만든다. 같은 경로로 재시작하면 수집·재실행 이력이 이어진다. |
| `QA_EVIDENCE_DIR` | `contracts/examples/evidence` | 읽기 전용 합성 원본 폴더. 격리 시 이 폴더의 JSON 파일을 원하는 폴더로 복사한 뒤 지정한다. 빈 폴더에서는 원본 누락을 관찰할 수 있다. |
| `QA_AI_PORT` | `4311` | 1–65535. 기본 AI 주소에 사용한다. |
| `QA_AI_URL` | `http://127.0.0.1:<QA_AI_PORT>` | 로컬 데모 AI의 HTTP 주소. 설정한 주소의 `/v1/summaries`로 요청한다. 해당 전체 경로를 직접 지정해도 된다. |
| `QA_AI_TIMEOUT_MS` | `1000` | 1–60000 밀리초. 응답 기한을 넘기면 요약을 미제공으로 표시한다. |

기본 파일 경로는 소스 트리를 기준으로 정한다. 환경 변수에 지정한 상대 파일 경로는 프로세스의 작업 디렉터리를 기준으로 해석한다.
수집 요청 본문과 AI 응답은 각각 최대 64 KiB다. 원본이 사라지면 개별 조회는 404, 저장된 원본의 형식 또는 ID가 잘못됐으면 500, 파일을 읽을 수 없는 I/O 오류는 503이다. 보드는 해당 행을 `unknown`으로 표시하고 수락한 이벤트를 이력에 보존한다.

## 요청이 처리되는 위치

| 요청 | 호출 순서와 책임 |
| --- | --- |
| 시작 | `server.py` → `src/settings.py` → `src/relay.py`. 계약의 `demo.json`에서 PR 설정과 초기 이벤트를 읽고 한 트랜잭션으로 시드한다. |
| 수집·재실행 | `src/http_api.py` → `src/relay.py` → `src/ingest/event_store.py`. 형식을 검사하고 한 트랜잭션 안에서 이벤트 ID와 검사 시도·순번의 유일성을 확인한다. 재전송은 중복 영수증을 돌려주고 서로 다른 기록이 같은 키를 차지하면 409로 되돌린다. 재실행도 같은 수집 경로를 사용한다. |
| 보드·원본 | `src/relay.py`에서 이력을 조회하고 `src/release_policy.py`에서 최신 시도를 선택한다. `src/evidence.py`가 그 시도의 원본을 디스크에서 읽으면 순수 정책 함수가 각 행의 상태·사유와 검토 여부를 판정한다. 원본은 개별 조회에서도 다시 읽는다. |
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
