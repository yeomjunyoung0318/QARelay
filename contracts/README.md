# QA Relay 서비스 계약 v1

## 사용자 흐름과 인수 기준

1. PR 보드를 열면 대상 커밋, 필수 검사, 각 검사의 최신 시도, 원본 근거를 확인할 수 있다.
2. 백엔드는 PR의 신뢰된 대상 SHA와 필수 검사 목록을 기준으로 검토 가능 여부를 계산한다. 같은 SHA의 필수 검사마다 개별 실행과 통과를 입증하는 원본이 있어야 한다.
3. 합성 PR 42의 첫 화면에서는 단위 검사가 통과했고 결제 흐름 검사가 환경 차단 상태다. 이전 SHA에서 통과한 결제 검사는 이력에 남는다.
4. 사용자가 로컬 데모 재실행을 선택하면 같은 SHA의 새 결제 검사 증빙을 반영한다. 두 필수 검사가 통과하면 검토 가능으로 바뀐다. 배포 승인과 배포 실행은 별도다.
5. 보고서에는 대상 SHA, 검사 범위, 미확인 항목, 기준 시각과 원본 링크가 있다. AI가 중단돼도 검사 목록, 판정, 근거 및 재실행 이력이 열린다.

## 프로세스와 HTTP

Windows에서 세 프로세스를 각각 루프백에 바인딩한다. 기본 프론트는 4173, 백엔드는 4310, AI 서버는 4311 포트다. 프론트는 같은 출처의 `/api/` 요청을 백엔드로 전달한다. 설정은 `QA_FRONTEND_PORT`, `QA_BACKEND_PORT`, `QA_AI_PORT`로 재정의한다. 백엔드에는 `QA_AI_URL`, 프론트에는 `QA_BACKEND_URL`로 상류 주소를 지정할 수 있다. AI URL의 기본값은 로컬 AI 서버다. 포트의 범위는 1–65535다.

응답 객체의 필드·열거값·필수 여부는 [v1.schema.json](v1.schema.json)의 이름 있는 정의를 따른다. JSON은 UTF-8이다. 모든 시각은 UTC이고 커밋은 소문자 40자리 전체 SHA다. 오류는 `{schemaVersion: 1, error: "..."}` 형태다.

| 서버 | 메서드와 경로 | 성공 응답 |
| --- | --- | --- |
| 세 서버 | GET /health | 200 및 JSON의 `status: "ok"`. 각 프로세스 자체의 상태 |
| 프론트 | GET / | PR 보드. 검사, 이전 시도, 원본 및 보고서를 조회 |
| 백엔드 | GET /api/prs | 200 PrList |
| 백엔드 | GET /api/prs/{number} | 200 Board |
| 백엔드 | POST /api/events | 201 EventReceipt(accepted), 같은 이벤트 재전송 시 200 EventReceipt(duplicate) |
| 백엔드 | GET /api/evidence/{id} | 200 Evidence. 합성 원본 파일이 사라지면 404 |
| 백엔드 | GET /api/prs/{number}/handoff | 200 Handoff. AI 실패 시에도 같은 판정과 원본 조회 가능 |
| 백엔드 | POST /api/demo/prs/{number}/rerun | 본문 생략 또는 빈 JSON 객체. 지정된 합성 재실행 이벤트를 적용하고 200 Board 반환 |
| AI 서버 | POST /v1/summaries | SummaryInput을 받고 200 SummaryOutput 반환 |

없는 리소스는 404, 형식 위반은 400, 이미 사용한 이벤트 ID나 같은 검사 시도 내 순번과 내용이 충돌하면 409다. 같은 이벤트 재전송과 합성 재실행 버튼의 반복 클릭은 한 번 반영된다.

## 이벤트와 판정

- [demo.json](examples/demo.json)의 `pr`은 신뢰된 로컬 설정이다. 시작 시 `initialEvents`만 적재하고, `rerunEvents`는 사용자가 로컬 재실행을 선택할 때 적용한다. 요청에서 PR의 대상 SHA나 필수 검사 목록을 바꿀 수 없다.
- 검사별 최신 순서는 같은 PR·SHA·검사에서 `(attempt, sequence)`가 큰 순서다. 수신 순서와 `observedAt`은 순위에 영향을 주지 않는다. Board.history에는 이전 SHA를 포함해 이 PR에 수락한 모든 이벤트를 한 번씩 넣는다.
- Board.checks는 대상 SHA의 개별 검사 및 설정에 있는 필수 검사를 포함한다. 같은 SHA의 필수 이벤트가 없으면 `not_run / missing_event`이고 attempt와 증빙 필드는 null이다. 과거 SHA의 통과는 이력에서만 조회한다.
- 백엔드는 이벤트의 evidenceId로 신뢰된 로컬 원본을 조회한다. 원본의 ID, PR·SHA·검사·시도·순번·상태가 일치해야 한다. 원본 부재는 `unknown / evidence_missing`, 불일치는 `unknown / evidence_mismatch`, 상위 작업만 확인된 경우는 `unknown / not_check_result`로 표시한다. 이 세 경우 보드 현재 행의 증빙 ID 및 링크는 null이다. 제출된 ID는 이력에 보존한다.
- 원본이 개별 검사이고 상태가 passed 또는 failed인데 `executed`가 true가 아니면 `unknown / not_executed`다. 다른 유효한 관찰값은 일곱 상태를 그대로 표시한다. `reviewable`은 모든 필수 행이 passed인 경우다. 선택 검사의 실패도 계속 표시한다.
- 로컬 원본은 [examples/evidence](examples/evidence/)의 UTF-8 JSON이다. 파일명은 검증된 ID에 `.json`을 붙인다. 읽을 수 없는 원본이 이전 성공으로 대체되지 않아야 한다. 계약에서 생성하는 원본 링크는 같은 출처의 `/api/evidence/{id}`다. 외부 이벤트 텍스트와 그 안의 링크·명령은 데이터로만 취급한다.

## 여러 합성 PR의 로컬 설정

`QA_ADDITIONAL_DEMOS_DIR`을 설정하면 백엔드가 시작할 때 해당 디렉터리 바로 아래의 `*.json`을 추가로 읽는다. 형식은 v1 스키마의 `LocalDemo`다. 기본 PR 42는 기존 `examples/demo.json`에서 읽고, PR 목록은 기본 PR 다음에 추가 PR의 번호 오름차순으로 반환한다. 설정하지 않으면 기존 단일 PR 데모와 DB를 그대로 사용한다. 추가 원본도 설정된 같은 증빙 위치에서 조회한다. [PR 43 예제](examples/additional-pr/pr-43.json)

PR 번호는 전체 설정에서 유일하고, 시드·재실행 이벤트의 PR 번호는 해당 파일의 PR과 일치해야 한다. 시드에는 이전 SHA의 관찰도 들어갈 수 있다. 등록된 PR의 이벤트·재실행·보드·보고서 조회는 항상 그 PR에만 적용한다. 수집 요청이 새 PR을 등록하거나 대상 SHA·필수 검사를 바꾸는 경로는 없다. 모든 설정의 형식과 중복을 확인한 후 초기 이벤트를 한 트랜잭션으로 반영한다. 명시한 설정 경로를 읽지 못하거나 동일 이벤트 키에 내용이 충돌하면 기동 실패로 기록하고 기존 데이터를 보존한다.

인수 예제에서 PR 42와 43은 의도적으로 SHA와 `checkout-flow` 검사 ID, 최초 시도·순번을 공유한다. 처음에는 42가 환경 차단으로 보류이고 43은 통과로 검토 가능이다. 43만 재실행하면 43에서는 2차 실패가 표시되고 42의 판정과 이력 8건은 그대로다. 두 PR을 각각 반복 재실행해도 이력은 42가 9건, 43이 2건이다. 보고서와 원본의 PR 번호를 실제 응답에서 대조한다.

## 로컬 CI 산출물 가져오기

로컬 수집기의 `run.json`, `event.json`, `evidence/<id>.json`이 한 묶음이다. 이벤트와 원본은 각각 `CheckEvent`, `Evidence`이고 PR·SHA·검사·시도·순번·상태·관찰 시각 및 증빙 ID가 일치해야 한다. 실행 기록의 SHA·이벤트 ID·증빙 ID·상태도 확인한다. 대상 PR과 필수 검사는 사용자가 미리 설정한 보드가 소유한다. [Windows에서 생성한 묶음](../ops/evidence/ci-to-board/before/)

가져오기는 루프백 서비스와 명시한 로컬 원본 디렉터리에만 적용한다. 검증을 마친 원본을 먼저 완전한 파일로 설치하고 기존 이벤트 API에 제출한다. 같은 ID의 다른 원본은 보존하고 충돌로 처리한다. 동일 묶음을 다시 가져오면 원본과 이력이 중복되지 않는다. 원본 보관 뒤 HTTP가 실패하면 보관 파일을 유지하고 실패를 보고한다. 같은 명령으로 복구할 수 있다. 이전 SHA의 실제 검사도 이력에는 보관하고 현재 검토 상태는 기존 백엔드 정책으로 계산한다.

## 보고서와 AI 입력

- Board의 `reviewedAt`은 대상 SHA의 최신 관찰 시각이다. 관찰이 전혀 없을 때 조회 시각을 쓴다. Handoff의 `generatedAt`은 보고서 생성 시각이다.
- 성공한 `GET /api/prs/{number}/handoff`의 `QA-Reviewed-At` 응답 헤더에는 그 보고서를 조립한 **같은 Board**의 `reviewedAt`을 넣는다. 단일 UTC 문자열이며 `UtcTime` 정의를 따른다. 프론트 프록시는 이 메타데이터를 같은 출처로 전달한다. v1 JSON 본문·오류 응답은 기존 소비자가 그대로 읽을 수 있다.
- 인수인계 탭의 상단 판정과 기준 시각은 화면에 표시한 보고서의 `reviewState`와 위 헤더를 한 번에 반영한다. PR과 SHA가 다르면 다시 조회한다. 이전 서버로부터 유효한 헤더를 받지 못하면 보드를 한 번 다시 읽어 PR·SHA·판정·검사 범위·원본 ID와 링크가 보고서와 맞을 때만 함께 표시한다. 일치하지 않는 경우 새 자료가 들어왔음을 표시하고 보드 재조회 경로를 제공한다.
- 동시 수집 인수 사례는 PR 42의 보드 응답 직후, 보고서 조회 직전에 같은 SHA의 결제 검사를 2차 스킵으로 수집하는 것이다. 두 판정 모두 보류지만, 보고서가 2차 근거를 표시할 때 상단 시각은 2차 관찰 시각이어야 한다. 2차 결과가 통과여서 판정도 검토 가능으로 바뀐 경우와 AI가 꺼진 경우를 같은 기준으로 확인한다.
- Handoff.scope에는 확인 대상으로 표시한 모든 검사 ID를 넣는다. unverified에는 개별 통과·실패가 확인되지 않은 검사 ID를 넣는다. evidence에는 현재 행에 연결된 유효한 원본 ID와 조회 경로를 넣는다. 이전 SHA나 중복 ID는 포함하지 않는다.
- 백엔드는 스키마로 정한 검사 ID, 필수 여부, 상태, 증빙 ID 및 판정 정보만 AI에 보낸다. 원본 메시지나 임의 URL은 전송하지 않는다. AI 응답은 입력에 실제로 있었던 증빙 ID만 인용해야 한다. AI는 요청의 판정을 바꾸지 않고 관찰된 내용만 한국어로 요약한다.
- 기본 요약은 `mode: "demo"`로 표시하는 결정론적 어댑터다. AI 연결 실패·시간 초과·응답 형식 오류·입력 밖의 인용은 모두 Handoff의 `summaryMode: "unavailable"`, `summary: null`로 나타낸다. 프론트는 데모 또는 미제공을 텍스트로 표시한다.
- [초기 보드](examples/board.json), [요약 입력](examples/summary-input.json), [요약 출력](examples/summary-output.json), [보고서](examples/handoff.json)는 형태와 의미의 예다. 목록 표시 순서와 요약 문장 자체는 소비자 계약에 포함되지 않는다.

Windows용 PowerShell 7.5 이상에서 `pwsh -NoProfile -File contracts/Test-Contracts.ps1`로 예제·참조·수락/거부 사례를 확인한다.
