# QA Relay 프론트

Windows PowerShell에서 저장소 루트를 작업 디렉터리로 사용한다. 기본 백엔드가 4310에서 실행 중이면 다음 명령으로 보드를 연다. 런타임은 Node 내장 모듈과 저장소의 정적 파일만 사용한다.

```powershell
node frontend/server.mjs
```

보드 주소는 `http://127.0.0.1:4173/`이고 자체 상태는 `GET /health`에서 확인한다. 주소의 `?pr=번호`로 PR을 다시 열 수 있으며 `view=history`와 `view=handoff`로 이력과 보고서를 직접 연다.

| 프론트 환경 변수 | 기본값 | 형식 |
| --- | --- | --- |
| `QA_FRONTEND_PORT` | `4173` | 1–65535의 정수. 프론트는 127.0.0.1에 바인딩한다. |
| `QA_BACKEND_URL` | `http://127.0.0.1:4310` | 백엔드의 HTTP(S) 출처. 호스트와 선택적 포트를 지정한다. 경로·계정 정보·쿼리는 제외한다. |

예를 들어 다른 포트로 실행하려면 프론트를 시작하는 PowerShell에서만 설정한다.

```powershell
$env:QA_FRONTEND_PORT = '44173'
$env:QA_BACKEND_URL = 'http://127.0.0.1:44310'
node frontend/server.mjs
```

## 요청과 수정 위치

1. [server.mjs](server.mjs)가 `GET /`에 [index.html](src/index.html)을 제공한다. [board-page.mjs](src/board-page.mjs)가 같은 출처의 `GET /api/prs`, 이어서 선택한 번호의 `GET /api/prs/{number}`를 호출한다. [backend-proxy.mjs](transport/backend-proxy.mjs)가 설정한 백엔드에 메서드·경로·쿼리·본문을 전달한다.
2. [check-results.mjs](src/features/pr-checks/check-results.mjs)가 Board의 현재 행을 표시하고 필터링한다. 검토 라벨은 [presentation.mjs](src/presentation.mjs)의 `reviewBadge`가 Board.reviewState에 대응시킨다. 검토 정책은 백엔드에서 관리한다.
3. 원본 링크를 열면 [evidence-dialog.mjs](src/features/pr-checks/evidence-dialog.mjs)가 `GET /api/evidence/{id}`를 호출한다. 원본 종류·실제 실행 여부·결과·메시지를 확인하고 같은 출처의 JSON으로 이동할 수 있다.
4. 로컬 데모 재실행은 `POST /api/demo/prs/{number}/rerun`의 Board로 화면을 갱신한다. [run-history.mjs](src/features/pr-checks/run-history.mjs)가 수신한 모든 회차와 이전 SHA를 검사별로 보여준다.
5. 보고서 화면은 Board를 그린 뒤 `GET /api/prs/{number}/handoff`를 호출한다. [report.mjs](src/features/handoff/report.mjs)가 받은 범위·미확인·시각·근거와 데모 요약 또는 미제공을 표시한다. 보고서 요청이 실패해도 검사와 이력을 열 수 있다.

## 재현

로컬 클라이언트가 `/api/` 요청에 유효한 W3C 버전 `00`의 `traceparent`를 보내면 프록시는 값을 그대로 백엔드에 전달한다. 두 ID가 각각 0이 아닌 소문자 16진수여야 하며 trace ID는 32자리, parent ID는 16자리, 플래그는 2자리다. 헤더가 없거나 유효하지 않아도 조회는 그대로 진행한다. 클라이언트가 보낸 `baggage`, `tracestate`, 인증·쿠키 및 임의 헤더는 상류 전달 대상에서 제외한다.

HTTP 집중 회귀는 독립 프론트와 메모리 합성 백엔드를 임시 루프백 포트에서 기동하고 종료한다.

```powershell
node --test frontend/test/frontend.test.mjs
```

제품 백엔드 없이 화면을 확인하려면 첫 번째 PowerShell에서 다음 합성 백엔드를 시작하고 두 번째 PowerShell에서 `node frontend/server.mjs`를 실행한다. fixture는 `contracts/examples/`의 두 회차를 제공하며 프로세스를 재시작하면 초기 보드로 돌아간다. fixture의 수신 포트는 `QA_BACKEND_PORT`로 지정할 수 있다.

```powershell
node frontend/test/fixture-backend.mjs
```

Orca worktree에서 다음 브라우저 회귀를 실행한다. 이 명령은 새 로컬 탭에서 실제 버튼을 눌러 합성 재실행을 적용하고 탭을 닫는다. 각 시나리오는 초기 상태의 fixture를 사용한다. 커스텀 프론트 포트는 `-Port`로 지정한다.

```powershell
pwsh -NoProfile -File frontend/test/Test-BoardBrowser.ps1 -Scenario Demo
```

필수 스킵·요약 중단·원본 소실은 첫 번째 PowerShell의 fixture를 종료한 뒤 다음 설정으로 바꿔 재현한다. 세 번째 PowerShell에서 `pwsh -NoProfile -File frontend/test/Test-BoardBrowser.ps1 -Scenario RequiredSkip`을 실행한다. 보고서의 `ev-coverage`를 직접 열면 원본 조회 시점의 404도 확인할 수 있다.

```powershell
node frontend/test/fixture-backend.mjs --required-skip --no-summary --missing=ev-coverage
```

텍스트 표시 회귀는 fixture에 `--literal-text`를 지정한다. PR 제목과 원본 메시지에 들어 있는 `<em>합성 텍스트</em>`이 문자 그대로 보여야 한다. 실제 화면과 결과는 [디자인·검증 기록](../docs/frontend-design.md)에 있다.
