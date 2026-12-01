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
4. 로컬 데모 재실행은 `POST /api/demo/prs/{number}/rerun`의 Board로 화면을 갱신한다. [rerun-feedback.mjs](src/features/pr-checks/rerun-feedback.mjs)가 직전 화면과 응답의 PR·대상 SHA를 확인한 뒤 두 이력의 `eventId`를 비교한다. [run-history.mjs](src/features/pr-checks/run-history.mjs)가 이전 SHA를 포함한 모든 회차를 검사별로 보여준다.
5. 보고서 화면은 Board를 그린 뒤 `GET /api/prs/{number}/handoff`를 호출한다. [report.mjs](src/features/handoff/report.mjs)가 받은 범위·미확인·시각·근거와 데모 요약 또는 미제공을 표시한다. 보고서 요청이 실패해도 검사와 이력을 열 수 있다.

보고서 조회는 [read-handoff.mjs](src/features/handoff/read-handoff.mjs)에서 대상 PR·SHA를 대조한다. 성공한 보고서 응답에 단일 UTC `QA-Reviewed-At`이 있으면 상단과 보고서에 그 기준 시각과 보고서의 판정을 함께 표시한다. 보고서 생성 시각은 별도 항목이다. 구버전이거나 헤더가 유효하지 않으면 Board를 한 번 더 읽고 PR·SHA·판정·검사 범위·원본 ID와 링크를 대조한다. 불일치 시 ‘보드 다시 조회’를 제공한다.

### 검사별 재실행 이력

이력 탭은 `Board.history`를 검사별로 묶고 전체 검사 수와 수신 이벤트 수를 표시한다. 한 건짜리 묶음은 닫힌 상태, 두 건 이상은 열린 상태로 시작한다. 대상 SHA의 기록을 먼저 놓고 같은 SHA 안에서는 시도와 순번이 큰 기록부터 읽는다. 5건이 넘는 검사는 처음 5건만 표시한다. 검사 제목 아래 버튼으로 나머지를 펼치거나 처음 5건으로 줄이며, 이미 받은 이력을 사용한다. 원본 링크를 열면 해당 증빙을 조회한다.

이 화면은 The Bootstrap Authors의 Bootstrap Dashboard 5.3.8에서 채택한 `list-group`과 기본 버튼 `btn btn-sm btn-outline-secondary`를 사용한다. 각 검사 제목은 브라우저 기본 `details/summary`로 열고 닫는다. 버튼의 접근 가능한 이름에는 검사 ID와 동작이 들어가며 `aria-expanded`로 전체 기록의 펼침 상태를 알린다. 템플릿과 CSS의 MIT 저작권·허가 고지는 저장소에 보존한다. [공식 Dashboard 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/site/src/assets/examples/dashboard/index.astro) · [화면별 적용 근거](../docs/frontend-design.md) · [MIT 라이선스 사본](../docs/frontend-evidence/bootstrap-LICENSE.txt)

합성 PR 45의 12개 검사에 각각 24회가 있는 보드를 Windows Chrome 158에서 확인했다. 390px에서 변경 전 최초 화면은 288행·문서 높이 54,019px였고, 변경 후에는 60행·12,808px였다. 두 화면 모두 전체 수신 이벤트는 288건이다. [변경 전 제품 측정](../ops/evidence/product/long-history-before.json)

| 실제 조작 | DOM과 API에서 확인한 결과 | Windows 캡처 |
| --- | --- | --- |
| 390px로 이력 열기 | PR 목록과 Board를 각 1회 조회. 열린 검사 12개에 각 5행, 가로 넘침 0px | [첫 5건과 검사별 버튼](evidence/history/preview-390.png) |
| `case-01` 버튼에 Tab으로 이동해 Space로 펼치기 | 선택한 검사 24행, 다른 검사 각 5행으로 총 79행. 같은 버튼에 초점 유지. 320px에서 가로 넘침 0px | [펼친 상태와 키보드 초점](evidence/history/expanded-320.png) |
| 가장 오래된 원본 열기, Esc로 닫고 다시 줄이기 | 이전 SHA의 1차·순번 1·실패 원본 GET 1회. Esc로 원본 링크에 복귀. 줄인 뒤 총 60행. 펼침·줄이기 자체의 API 요청 0회 | [이전 SHA의 원본 대화상자](evidence/history/evidence-390.png) |

저장소 루트에서 다음 명령을 실행하면 실제 프론트 HTTP 서버, 합성 백엔드와 설치된 Windows Chrome 또는 Edge가 기동한다. 기본 8건과 빈 이력, 5·6건 경계, 같은 시도의 순번, 288건 및 PR 전환을 확인한다. `QA_HISTORY_CAPTURE_DIR`에 폴더를 지정하면 같은 세 화면의 PNG를 저장한다.

```powershell
$env:QA_HISTORY_CAPTURE_DIR = Join-Path $env:TEMP 'qa-relay-history-captures'
node --test frontend/test/run-history.test.mjs
```

계약 기준 `69c00b3`, Win32NT 10.0.26200, Node 26.13.1, Chrome 158.0.8127.37에서 이력 회귀 6개(브라우저 시나리오 5개와 상위 테스트)가 통과했다. 프론트 Node 테스트 4개 파일을 함께 실행한 결과는 48개 통과, 실패 0개, 스킵 0개였다.

### 재실행 결과 알림

재실행 버튼 바로 아래에서 직전 화면 이후 새로 보이는 검사 이벤트 수와 현재 이력 건수를 읽을 수 있다. 두 조회 사이 다른 경로로 수집된 이벤트도 포함한다. 신규 이벤트가 없으면 그 사실과 현재 이력 건수를 함께 알린다. 판정은 응답의 `Board.reviewState`를 사용한다. POST 실패, PR·SHA 불일치 또는 이력 식별자 누락·중복 시에는 결과 미확인 안내와 현재 보드를 다시 여는 링크를 표시한다.

버튼은 The Bootstrap Authors의 Bootstrap 5.3.8 `btn btn-primary`를 사용한다. 바로 아래의 기존 `role="status"`, `aria-live="polite"` 영역에서 결과를 읽어 주며 키보드 초점은 버튼에 머문다. MIT로 배포된 CSS와 저작권 고지는 저장소에 있다. [공식 버튼 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_buttons.scss) · [라이선스 사본](../docs/frontend-evidence/bootstrap-LICENSE.txt) · [화면별 출처](../docs/frontend-design.md)

## 재현

로컬 클라이언트가 `/api/` 요청에 유효한 W3C 버전 `00`의 `traceparent`를 보내면 프록시는 값을 그대로 백엔드에 전달한다. 두 ID가 각각 0이 아닌 소문자 16진수여야 하며 trace ID는 32자리, parent ID는 16자리, 플래그는 2자리다. 헤더가 없거나 유효하지 않아도 조회는 그대로 진행한다. 클라이언트가 보낸 `baggage`, `tracestate`, 인증·쿠키 및 임의 헤더는 상류 전달 대상에서 제외한다.

HTTP 집중 회귀는 독립 프론트와 메모리 합성 백엔드를 임시 루프백 포트에서 기동하고 종료한다.

```powershell
node --test frontend/test/frontend.test.mjs
```

재실행 알림은 아래 명령으로 검증한다. Windows에 설치된 Chrome 또는 Edge에서 Tab으로 버튼에 초점을 두고 Space로 누른다. 실제 프론트와 루프백 합성 백엔드 사이에서 요청을 세고 화면의 한국어 알림, 서버 판정, 버튼 초점을 확인한다.

```powershell
node --test frontend/test/rerun-feedback.test.mjs
```

| Windows Chrome 158에서 확인한 조건 | 이전 화면 이후 새로 보이는 검사 이벤트 | 현재 이력 | 버튼을 눌렀을 때의 API 요청 |
| --- | ---: | ---: | --- |
| PR 42 첫 재실행 | 1건 | 9건 | POST 1회 |
| PR 42 반복 재실행 | 없음 | 9건 | POST 1회 |
| 재실행 이벤트가 없는 PR 44 | 없음 | 0건 | POST 1회 |
| PR 42에 이전 SHA의 이벤트도 함께 도착 | 2건 | 10건 | POST 1회 |

집중 테스트는 브라우저 시나리오 12개를 실행한다. PR·SHA 불일치, 누락·중복 식별자와 HTTP 오류에서 기존 성공 건수를 지우고, 오류 뒤 Tab과 Enter로 보드를 다시 조회했다. 응답을 기다리는 동안 버튼을 두 번 눌러도 POST는 한 번이었으며 이력 화면으로 이동하면 이전 요청이 중단됐다. Win32NT에서 프론트의 세 Node 테스트 파일은 42개 통과, 실패 0개, 스킵 0개였다. 아래 Orca 브라우저 회귀도 Demo 9개, RequiredSkip 10개가 통과했다.

보고서 시차 회귀는 Windows의 설치된 Chrome 또는 Edge를 격리된 임시 프로필로 열어 실제 프론트 HTTP 경로를 실행한다. 합성 백엔드는 첫 Board에서 10:06을 반환하고 뒤이어 조회한 보고서에 11:45의 근거를 제공한다. 아래 명령은 상단·보고서의 시각과 판정, 프록시 헤더, 중단된 요청 및 백엔드 호출 횟수를 확인한다.

```powershell
node --test frontend/test/handoff-freshness.test.mjs
```

| 시차 조건 | Board GET | Handoff GET | 기대 결과 |
| --- | ---: | ---: | --- |
| 유효 헤더, 보류 유지 또는 검토 가능 전환 | 1 | 1 | 상단과 보고서 모두 11:45. 요약 미제공도 동일 |
| 헤더 누락·중복·잘못된 UTC, 새 Board와 근거 일치 | 2 | 1 | 새 Board의 기준 시각과 보고서 표시 |
| 호환 조회에서 PR·SHA·판정·검사 범위·근거 불일치 | 2 | 1 | 보고서 조회 오류와 보드 재조회 링크 |
| 처음 선택한 PR·SHA와 다른 보고서 또는 보고서 HTTP 오류 | 1 | 1 | 기존 Board의 기준 시각 유지, 보고서 조회 오류 |

Windows Chrome 158에서 HTTP와 보고서 시차 테스트 두 파일을 함께 실행해 29개 통과, 실패 0개, 스킵 0개를 확인했다. 브라우저는 새 원본과 11:45 UTC 판정을 함께 표시했고 보고서 생성 시각은 12:00 UTC였다. 호환 조회 도중 재실행하거나 검사 화면으로 이동한 두 경우 모두 합성 백엔드에서 이전 요청의 연결 종료를 확인했다.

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
