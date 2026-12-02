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

1. 프론트 서버가 `GET /`에 보드를 제공한다. 화면은 같은 출처의 `GET /api/prs`에서 PR을 선택한다. 검사 탭은 현재 검사와 이력 ID, 이력 탭은 전체 보드, 인수인계 탭은 상세 보고서를 요청한다. 프록시가 설정한 백엔드에 메서드·경로·쿼리·본문을 전달한다. [서버](server.mjs) · [화면 진입점](src/board-page.mjs) · [프록시](transport/backend-proxy.mjs)
2. 검사 결과 화면은 응답의 `checks`를 표시하고 필터링한다. 검토 라벨은 백엔드가 계산한 `reviewState`에 대응한다. [검사 표](src/features/pr-checks/check-results.mjs) · [상태 표시](src/presentation.mjs)
3. 원본 링크를 열면 [evidence-dialog.mjs](src/features/pr-checks/evidence-dialog.mjs)가 `GET /api/evidence/{id}`를 호출한다. 원본 종류·실제 실행 여부·결과·메시지를 확인하고 같은 출처의 JSON으로 이동할 수 있다.
4. 재실행 버튼은 화면에 표시된 PR과 전체 SHA로 조건부 POST를 한 번 보낸다. 검사·보고서 탭은 `?include=checks`로 현재 검사와 전체 이벤트 ID를 받고, 이력 탭은 쿼리 없이 모든 이력 행을 받는다. 구형 서버가 같은 요청에 전체 보드를 돌려주면 그 이력의 ID를 사용한다. 비교 기준이 없는 보고서는 클릭 직전 `GET /api/prs/{number}?include=checks`를 한 번 보낸다. 대상이나 응답을 확인할 수 없으면 현재 보드를 다시 열 수 있다. [재실행 알림](src/features/pr-checks/rerun-feedback.mjs) · [응답 계약](../contracts/README.md#검사-결과-탭의-첫-조회)
5. 보고서 탭은 선택한 PR의 `GET /api/prs/{number}/handoff?include=checks`를 요청한다. PR과 SHA, 판정·근거·기준 시각을 확인하면 상단과 보고서 본문을 함께 표시한다. 이전 일반 보고서에 유효한 시각 헤더가 없을 때만 전체 보드를 한 번 읽어 대조한다. 이때 확인한 보드는 다음 재실행의 비교에도 사용한다. [보고서 조회](src/features/handoff/read-handoff.mjs) · [보고서 표시](src/features/handoff/report.mjs)

### 검사 결과 탭의 첫 조회

검사 탭은 `GET /api/prs/{number}?include=checks` 한 건에서 현재 행, 서버 판정·기준 시각, 해당 PR의 전체 이벤트 ID를 받는다. 구형 백엔드가 같은 요청에 전체 `Board`를 반환해도 그 응답으로 검사 표를 연다. 재실행은 화면을 연 시점과 POST 응답의 ID 집합을 대조하므로 그 사이 이전 SHA로 도착한 수집도 신규 건수에 포함된다. 확인할 수 없는 ID로는 신규 건수를 표시하지 않는다. 이 화면은 The Bootstrap Authors의 Dashboard 5.3.8 표·필터·버튼을 사용한다. [계약과 예제](../contracts/README.md#검사-결과-탭의-첫-조회) · [변경 전 Windows 측정](../ops/evidence/observability/checks-first-before.json) · [디자인 출처](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

계약 `e96125e`의 프론트와 루프백 합성 백엔드에서 PR 48의 같은 검사 네 행을 열었다. 두 경우 모두 Chrome에서 PR 목록과 검사 결과를 각 한 번 GET했다. 검사 결과는 통과 2건·실패 1건·건너뜀 1건이었다. [측정에 사용한 전체 보드](../ops/evidence/observability/board-transfer-browser/measured/pr48-board.json.gz) · [Chrome 회귀](test/checks-first-cases.mjs)

| 첫 검사 응답 | Chrome이 읽은 본문 | 본문의 전체 이력 행 | 재실행 비교에 사용한 ID |
| --- | ---: | ---: | ---: |
| `CheckOverview` | 38,213바이트 | 0 | 2,052개 |
| 구형 `Board` | 488,853바이트 | 2,052 | 2,052개 |

화면을 연 뒤 이전 SHA의 이벤트를 한 건 추가했다. 첫 재실행은 신규 1건·현재 이력 2,053건, 반복은 신규 0건이었다. 두 번 모두 조건부 POST 한 건으로 끝났다. 이후 이력 탭을 열었을 때 전체 보드를 한 번 조회했고, `ev-48-1-0-2`를 눌렀을 때 해당 원본만 한 번 조회했다. [Windows Chrome 재실행 화면](evidence/rerun/checks-first.png)

Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 집중 회귀 47개와 이를 포함한 프론트 전체 회귀 168개가 통과했다. 두 실행 모두 실패·스킵·취소 0개였다. 아래 PowerShell 명령으로 두 응답, 잘못된 ID, 320px 키보드 PR 전환을 재현한다. 첫 줄은 캡처를 저장할 위치다.

```powershell
$env:QA_CHECKS_FIRST_CAPTURE = Join-Path $env:TEMP 'qa-relay-checks-first.png'
node --test --test-concurrency=1 frontend/test/rerun-feedback.test.mjs frontend/test/pr-navigation.test.mjs frontend/test/frontend.test.mjs
$env:QA_CHECKS_FIRST_CAPTURE = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

### 필터가 적용된 화면에서 필수 검사 진행 상황 읽기

검사 결과 표 위의 ‘필수 검사 2개 중 1개 통과 · 선택 검사 5개’는 현재 대상 SHA의 전체 검사 범위를 요약한다. `renderChecks`가 응답의 `checks`에서 필수 행을 고르고 그중 `status === 'passed'`인 행을 센다. 필터는 표에 보이는 행만 바꾸므로 일치하는 행이 0개여도 요약을 읽을 수 있다. 재실행이나 새로고침으로 응답이 바뀌면 같은 응답의 검사 수, 서버 판정과 UTC 기준 시각을 표시한다. [검사 화면](src/features/pr-checks/check-results.mjs) · [검사 조회 계약](../contracts/README.md#검사-결과-탭의-첫-조회) · [변경 전 Windows 기록](../ops/evidence/product/required-check-count-before/result.json)

GitLab Test summary에서 전체 결과를 먼저 읽고 개별 검사를 여는 순서를 참고했다. 적용 위치는 The Bootstrap Authors의 Dashboard 5.3.8 표 제목 바로 아래에 있는 기존 보조 문단(`.small.text-body-secondary`)이다. 배포 CSS의 저작권·MIT 허가문을 보존한다. IBM Carbon과 Flowbite의 Figma Community 후보 검토 및 컴포넌트별 사용 범위는 디자인 문서에 기록돼 있다. [GitLab Unit test reports](https://docs.gitlab.com/ci/testing/unit_test_reports/) · [Bootstrap Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [공식 글자 스타일](https://getbootstrap.com/docs/5.3/content/typography/) · [v5.3.8 MIT 원문](https://github.com/twbs/bootstrap/blob/v5.3.8/LICENSE) · [저장소의 MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt) · [디자인 출처와 Figma 후보](../docs/frontend-design.md)

Windows Chrome의 두 번째 프로필에서 `/?pr=42&scope=required&status=environment_blocked`를 열었다. 같은 주소와 SHA에서 결제 검사의 새 결과를 받은 뒤에도 선택 검사는 5개였다. 아래 화면은 독립 프론트 서버와 루프백 합성 백엔드에서 캡처했다.

| 320px에서 본 PR 42 | 필수 통과 | 필터 결과 | 서버 판정과 UTC 기준 시각 |
| --- | --- | --- | --- |
| [공유 주소를 처음 열었을 때](evidence/required-count/required-blocked-320.png) | 2개 중 1개 | 결제 검사 1행 | 검토 보류 · 2026-01-12 10:06 |
| [같은 주소를 새로고침했을 때](evidence/required-count/latest-empty-320.png) | 2개 중 2개 | 0행 | 검토 가능 · 2026-01-12 10:10 |

최초 열기와 새로고침은 각각 PR 목록과 검사 결과를 한 번씩 조회했다. 320px에서 키보드로 필터를 바꾸는 동안 추가 요청과 가로 넘침은 0이었다. 검사 개요와 구형 전체 보드 모두 같은 SHA로 재실행하면 조건부 POST 한 번으로 2개 중 2개로 바뀌고, 버튼에 초점을 유지한 채 ‘이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 9건입니다.’를 표시했다. [필터·집계 Chrome 회귀](test/check-filters.test.mjs) · [재실행 회귀](test/rerun-feedback.test.mjs)

```powershell
$env:QA_CHECK_FILTER_CAPTURE_DIR = Join-Path $PWD 'frontend/.qa-relay/re57-capture'
node --test --test-concurrency=1 frontend/test/check-filters.test.mjs frontend/test/rerun-feedback.test.mjs
$env:QA_CHECK_FILTER_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

기준 커밋은 `602b8449ab6933b18a3eaab1a5997f5f61f2fa8c`이며 검증한 `frontend/src` 트리는 `4b66a3bad2f91cae90aea7d9ed3526aff74b12ad`이다. Windows 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Chrome 158.0.8127.107에서 집중 62개를 포함한 프론트 전체 322개가 통과했다. 실패·스킵·취소는 각각 0개였다. 이전 SHA에 결제 통과 이력이 있는 구형 보드, 필수 미실행과 선택 통과·실패가 공존하는 보드, 검사 0개인 보드도 확인했다.

Orca 브라우저에서는 기본 데모 9개와 필수 검사 스킵 시나리오 10개가 별도로 통과했다. 세 서비스를 연결한 두 프로필 인수는 총괄이 실행한다. [기본 데모와 필수 스킵 재현 명령](#재현) · [Orca 브라우저 검사](test/Test-BoardBrowser.ps1)

### 필터가 적용된 검사 주소 전달

검사 결과에서 **검사 범위**와 **검사 상태**를 고른 뒤 브라우저 주소를 전달한다. 예를 들어 `/?pr=42&scope=required&status=environment_blocked`는 PR 42의 필수 검사 중 현재 환경 차단인 행을 연다. 전체를 고르면 해당 키가 빠진다. 잘못되거나 중복된 값은 그 조건만 전체로 해석한다. 받는 사람이 주소를 열거나 새로고침하면 그 시점의 서버 판정과 행을 읽는다. [화면 주소 계약](../contracts/README.md#담당자에게-필터가-적용된-검사-화면-전달) · [변경 전 Windows 측정](../ops/evidence/product/check-filter-link-before.json)

두 필터는 The Bootstrap Authors의 Dashboard 5.3.8 검사 표와 기존 네이티브 `form-select`를 사용한다. 필터 변경은 현재 방문 기록의 주소와 표의 행을 갱신한다. 이력·인수인계 보고서·제출 시도 링크는 각 화면의 주소를 사용한다. [공식 선택기 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/forms/_form-select.scss) · [디자인 출처](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

직접 연 검사 탭에서 `readCheckFilters`는 범위 두 개와 v1 상태 일곱 개를 기존 선택기 값에 대조한다. `openBoard`가 PR 목록과 해당 PR의 검사 결과를 각 한 번 조회하면 `renderChecks`가 그 결과에서 행을 걸러낸다. 키보드로 선택을 바꾸면 `changeCheckFilters`가 표시된 PR로 주소를 만들고 `history.replaceState`로 현재 항목을 갱신한다. [선택값과 표](src/features/pr-checks/check-results.mjs) · [화면 진입점](src/board-page.mjs) · [페이지 주소 생성](src/api.mjs)

독립 프론트 서버와 루프백 합성 백엔드로 Windows Chrome 프로필 두 개를 차례로 열었다. 보내는 쪽에서 조건을 바꾸거나 전체로 돌아오는 동안 HTTP 요청과 추가 방문 기록은 각각 0건이었다. 받는 쪽 목록에서 PR 43을 첫째로 배치해도 주소가 지정한 PR 42가 열렸다. 최초 열기와 새로고침 모두 `GET /api/prs` 한 번, `GET /api/prs/42?include=checks` 한 번을 보냈다. [주소·요청 기록](evidence/filters/filter-link.json)

| 같은 주소를 연 시점 | 검사 행 | 서버 판정 | 320px 화면 |
| --- | --- | --- | --- |
| 필수 결제 검사가 환경 차단됐을 때 | `checkout-flow` 1행 | 검토 보류 | [환경 차단](evidence/filters/required-blocked-320.png) |
| 결제 검사가 통과한 뒤 새로고침 | 0행, ‘조건에 맞는 검사가 없습니다.’ | 검토 가능 | [최신 결과](evidence/filters/latest-empty-320.png) |

재실행은 `CheckOverview`와 구형 `Board` 모두 같은 SHA의 조건부 POST 1회로 선택을 유지했다. 대상 변경으로 412를 받은 뒤 필터를 바꾸면 ‘현재 보드 다시 조회’도 바뀐 조건으로 열린다. 아래 PowerShell 명령은 저장소 루트에서 실행한다. 첫 줄을 지정하면 320px 공유 주소와 390px 필터 해제의 화면 캡처, 주소·요청 기록을 저장한다. [필터 회귀](test/check-filters.test.mjs)

```powershell
$env:QA_CHECK_FILTER_CAPTURE_DIR = Join-Path $PWD 'frontend/.qa-relay/filter-captures'
node --test --test-concurrency=1 frontend/test/check-filters.test.mjs frontend/test/pr-navigation.test.mjs frontend/test/rerun-feedback.test.mjs
$env:QA_CHECK_FILTER_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

계약 `9cbb901`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 집중 회귀 49개와 이를 포함한 프론트 전체 회귀 181개가 통과했다. 두 실행 모두 실패·스킵·취소 0개였다. 실제 세 서비스의 두 프로필 인수는 별도 통합 검사에서 실행한다. [제품 인수 경로](../tests/e2e/check-filter-link.mjs)

#### 빈 결과에서 전체 검사로 돌아가기

검사가 있는 PR에서 선택한 조건에 맞는 행이 0개이면 빈 결과 안내에 **필터 해제** 버튼이 나타난다. 한 번 누르면 범위와 상태가 모두 전체로 돌아가고, 현재 보드에서 받아 둔 검사들이 같은 순서로 표시된다. 키보드 초점은 **검사 범위** 선택기로 이동하고 기존 상태 영역에는 표시된 검사 수가 갱신된다. 실제 검사 목록이 비어 있으면 안내만 표시한다.

`renderChecks`는 현재 두 선택값을 함께 바꾸고 기존 `changeCheckFilters`를 한 번 호출한다. 이 경로는 현재 PR의 주소에서 `scope`와 `status`를 제거한다. 빈 결과 안내에는 The Bootstrap Authors의 Bootstrap 5.3.8 작은 테두리 버튼을 적용하며 배포 CSS와 MIT 고지를 유지한다. [공식 버튼 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_buttons.scss) · [화면별 출처](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

직접 확인하려면 저장소 루트의 별도 PowerShell 창에서 `node frontend/test/fixture-backend.mjs`와 `node frontend/server.mjs`를 실행한다. `http://127.0.0.1:4173/?pr=42&scope=required&status=environment_blocked`에서 **로컬 데모 재실행**을 누르면 결제 검사가 통과해 표가 빈다. **필터 해제**를 클릭하거나 Tab으로 이동해 Space를 누르면 주소는 `/?pr=42`가 된다.

Windows Chrome에서 390px 너비로 확인한 결과, 두 조건을 Space 한 번으로 해제하자 0행에서 7행으로 돌아왔다. 결제는 통과, 보고서 형식은 실패였고 같은 PR·SHA·검토 가능 판정과 수신 이력 9건이 유지됐다. 가로 넘침은 0px였고, 키보드 초점은 화면 안의 **검사 범위 · 전체 검사**에 표시됐다. 상태 하나 또는 범위 하나만 적용한 빈 결과도 클릭 한 번으로 복원됐다. 해제 중 브라우저 및 합성 백엔드 요청과 추가 방문 기록은 모두 0건이었다. [빈 결과에서 버튼에 둔 초점](evidence/filters/empty-reset-390.png) · [해제 후 초점과 일곱 검사](evidence/filters/cleared-focus-390.png)

검사 표만 재현하는 명령은 `node --test --test-concurrency=1 frontend/test/check-filters.test.mjs`다. 정상 목록, 실제 검사 0개, HTTP 오류, 뒤로 가기, 현재·이전 서버 응답의 조건부 재실행도 같은 테스트에서 검증한다. [Windows Chrome 회귀](test/check-filters.test.mjs)

계약 `c043bcd`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 필터·PR 이동·재실행 집중 회귀 52개와 이를 포함한 프론트 전체 회귀 226개가 통과했다. 두 실행 모두 실패·스킵·취소 0개였다. 세 서비스의 제품 인수는 총괄이 통합 후 실행한다. [변경 전 측정](../ops/evidence/product/check-filter-reset-before.json) · [제품 인수 경로](../tests/e2e/check-filter-link.mjs)

### 같은 화면에서 다른 PR 열기

보고서를 읽다가 데스크톱 왼쪽의 PR 링크를 누르거나 작은 화면에서 **PR 선택**의 값을 바꾸면 새 PR의 보고서가 열린다. 이력이나 검사 결과를 보는 중에도 같은 탭으로 이동한다. 주소의 `pr`이 대상을, `view`가 탭을 정한다. `/?pr=42`와 **검사 결과** 탭은 검사를 연다. 브라우저 뒤로·앞으로도 각 주소의 PR과 탭을 연다. [화면 전환 계약](../contracts/README.md#같은-화면에서-다른-pr-열기) · [변경 전 Windows 측정](../ops/evidence/product/pr-view-switch-before.json)

PR 선택에는 The Bootstrap Authors의 Dashboard 5.3.8 사이드바, `list-group` 링크와 `form-select`를 사용한다. 저작권 및 MIT 허가문은 로컬 배포 CSS와 라이선스 사본에 보존한다. [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [목록 스타일](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_list-group.scss) · [선택기 스타일](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/forms/_form-select.scss) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

저장소 루트의 PowerShell에서 두 PR의 로컬 데모를 실행하고 `http://127.0.0.1:4174/?pr=42&view=handoff`를 연다. PR 43을 선택하면 주소는 `/?pr=43&view=handoff`가 된다.

```powershell
$env:QA_ADDITIONAL_DEMOS_DIR = (Resolve-Path contracts/examples/additional-pr).Path
py -3 ops/run_demo.py --frontend-port 4174 --backend-port 4320 --ai-port 4321 --db-path .qa-relay/multiple-demo.sqlite3
```

`renderPrList`가 만드는 링크의 `href`와 선택기의 `change` 처리는 `boardUrl`에 새 PR 번호와 현재 탭을 전달한다. 새 페이지의 `openBoard`는 `GET /api/prs`로 대상을 찾는다. 이어서 보고서는 `GET /api/prs/{number}/handoff?include=checks`, 이력은 `GET /api/prs/{number}`, 검사 결과는 `GET /api/prs/{number}?include=checks`를 한 번 호출한다. [주소 생성](src/api.mjs) · [PR 전환과 조회](src/board-page.mjs)

Windows Chrome에서 같은 SHA의 PR 42와 43을 1440px 링크와 320px 키보드 선택기로 전환했다. 세 탭 모두 추가 탭 클릭 0회, 브라우저와 합성 백엔드 양쪽에서 GET 2회·POST 0회였다. 보고서의 원본을 열면 해당 원본만 한 번 GET했다. PR 42는 검토 보류와 `ev-checkout-blocked`의 환경 차단을, PR 43은 검토 가능과 `ev-pr43-checkout-passed`의 통과를 표시했다. 뒤로·앞으로 이동해도 PR 선택, 판정, 원본이 주소와 일치했다. [320px에서 PR 42로 전환한 보고서](evidence/navigation/pr-switch-handoff-320.png)

프론트 서버와 루프백 합성 데이터를 사용하는 회귀 명령이다. 첫 명령에 `QA_PR_SWITCH_CAPTURE_DIR` 환경 변수로 출력 폴더를 지정하면 320px 캡처도 남긴다. [PR 전환 회귀](test/pr-navigation.test.mjs) · [긴 이력의 PR 격리 회귀](test/run-history.test.mjs)

```powershell
node --test --test-concurrency=1 frontend/test/pr-navigation.test.mjs frontend/test/run-history.test.mjs
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

계약 커밋 `2b573f2`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 집중 검사 14개와 이를 포함한 프론트 전체 검사 112개가 통과했다. 두 실행 모두 실패·스킵·취소 0개였다.

### 원본을 닫고 다른 원본 열기

검사 결과·이력·보고서의 원본 링크는 같은 대화상자를 사용한다. 새 링크를 열 때는 진행 중인 이전 조회를 취소하고, 선택한 ID의 응답이나 조회 오류를 표시한다. 창을 닫은 상태에서는 진행 중인 조회를 정리한다. 브라우저가 앞 창의 `close` 이벤트를 늦게 보내더라도 다시 연 창의 요청은 계속된다. 원본 JSON 이동과 키보드 초점 복귀는 기본 링크와 네이티브 `dialog`가 처리한다. 대화상자는 기존 Bootstrap 5.3.8 MIT의 카드·닫기 버튼을 사용한다. [원본 조회 계약](../contracts/README.md#이벤트와-판정) · [디자인 출처](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

변경 전 Chrome 측정에서 `ev-unit`을 닫고 같은 브라우저 작업에서 `ev-checkout-blocked`를 열면 두 번째 원본이 HTTP 200이어도 1.2초 뒤까지 로딩 문구가 남았다. 변경 후 같은 조작은 두 원본을 각 1회 GET하고 두 번째 원본의 메시지와 JSON 링크를 표시했다. [변경 전 측정](../ops/evidence/product/source-switch-before.json)

| Windows Chrome 조작 | 확인한 결과 |
| --- | --- |
| 첫 원본의 응답을 기다리다 Escape로 닫거나 다음 원본을 열기 | 합성 백엔드에서 첫 HTTP 연결이 응답 전 종료됐다. 닫힌 창의 본문은 늦은 완료에도 그대로였고, 다시 연 경우에는 새 원본이 표시됐다. |
| 새 조회 중에 이전 요청 완료, 또는 새 조회가 끝난 뒤 이전 요청 완료 | 앞 요청이 먼저 끝나도 다음 원본의 ID 불일치 오류가 표시됐다. 새 404 뒤에 첫 성공이 도착하면 404 안내를, 새 200 뒤에 첫 JSON 오류가 도착하면 두 번째 원본을 계속 표시했다. |
| Tab과 Enter로 원본 열기, Escape로 닫고 다음 링크 클릭 | 닫기 버튼에서 첫 링크로 초점이 돌아왔다. 다음 원본의 ‘원본 JSON 열기’와 보드 링크의 Ctrl+클릭 모두 선택한 ID의 같은 출처 JSON을 열었다. |

저장소 루트에서 다음 명령을 실행한다. 테스트는 독립 프론트 서버, 루프백 합성 원본, 설치된 Windows 브라우저를 사용한다. 응답 대기 중인 경우는 HTTP 연결의 종료를 관찰한다. 본문을 모두 받은 경우에는 테스트에서 그 본문을 JSON 해석에 넘기는 시점을 제어한다. [집중 회귀](test/evidence-switch.test.mjs)

```powershell
node --test frontend/test/evidence-switch.test.mjs
node --test frontend/test/*.test.mjs
```

계약 `fb0f7c0`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.37에서 원본 전환 시나리오 9개가 통과했다. Node 집계는 상위 테스트를 포함해 집중 회귀 10개, 프론트 전체 75개 통과였고 두 실행 모두 실패 0개·스킵 0개였다. Orca 브라우저 회귀는 Demo 9개와 RequiredSkip 10개가 통과했다. 실제 제품 백엔드와의 전환 검증은 총괄이 통합 후 실행한다. [제품 통합 진입점](../tests/e2e/evidence-switch.mjs)

### 현재 읽을 수 없는 원본 다시 조회

`evidence_missing`은 판정 시점에 서버가 원본을 확인할 수 없었다는 뜻이다. 검사 보드, 상세 보고서와 다운로드는 공통 사유 표와 `checkRowLabels`를 통해 **현재 원본 확인 불가**를 표시한다. 제출 이력에서 원본을 열어 HTTP 503을 받으면 대화상자에 ID와 **원본 다시 조회** 버튼이 나타난다. 버튼을 누르면 현재 열린 원본의 같은 주소로 GET 한 건을 보낸다. [v1 원본 조회 계약](../contracts/README.md#이벤트와-판정) · [공통 사유](src/presentation.mjs) · [검사 행](src/features/pr-checks/check-results.mjs) · [보고서 파일](src/features/handoff/save-report.mjs)

`enableEvidenceDialog`는 원본 ID와 로컬 링크를 대조한 뒤 `requestJson`으로 조회한다. 각 조회에는 `AbortController`가 있다. 닫기·전환 시 진행 중인 요청을 취소하고, 열린 창의 현재 요청만 결과를 표시한다. 503이 반복되면 같은 버튼으로 다시 읽을 수 있다. 404는 자료 부재, 500은 서버의 원본 확인 실패, 프록시의 502는 백엔드 연결 실패로 표시한다. 200이어도 JSON·ID·표시 필드가 잘못되면 해당 응답 오류를 알린다. [원본 대화상자](src/features/pr-checks/evidence-dialog.mjs) · [HTTP 오류 처리](src/api.mjs)

오류 안내에는 기존 `aria-live="polite"` 영역을, 재조회에는 The Bootstrap Authors의 Bootstrap 5.3.8 작은 윤곽선 버튼을 사용한다. Tab으로 버튼에 도달하고 Space로 재조회한다. 요청 중에는 버튼에 초점이 유지되고, 성공한 뒤 Escape를 누르면 원래 링크로 돌아간다. MIT 저작권과 허가문은 로컬 CSS와 라이선스 사본에 보존한다. [공식 버튼 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_buttons.scss) · [화면별 디자인 출처](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

변경 전 PR 42의 371바이트 원본 `ev-unit`은 다른 프로세스가 사용 중일 때 503을 반환했다. 읽기를 복구하려면 창을 닫고 다시 열어야 했다. Windows Chrome과 루프백 합성 서버에서 이제 같은 창에서 한 번의 조작으로 503 → 200을 확인했다. 최초 GET 1회, 명시적 재조회 GET 1회, POST 0회였다. 보드·보고서·1,445바이트 UTF-8 다운로드에는 필수 `unit-tests`의 미확인 사유가 같았고, 그 원본 ID는 보고서 근거에서 제외됐다. [변경 전 Windows 파일 잠금 측정](../ops/evidence/product/busy-original-before.json) · [390px 보고서](evidence/source-retry/source-unavailable-report-390.png) · [320px 재조회 버튼](evidence/source-retry/source-503-320.png) · [복구된 원본](evidence/source-retry/source-restored-320.png) · [실제 다운로드](evidence/source-retry/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T101000Z.txt)

저장소 루트에서 합성 HTTP 응답, 키보드와 파일 다운로드를 순차 검증한다. 캡처 경로를 지정하면 PNG 세 장과 다운로드한 텍스트 파일을 보관한다.

```powershell
$env:QA_SOURCE_RETRY_CAPTURE_DIR = Join-Path (Get-Location) 'frontend/.qa-relay/source-retry-captures'
node --test --test-concurrency=1 frontend/test/evidence-switch.test.mjs frontend/test/handoff-checks.test.mjs frontend/test/report-file.test.mjs
$env:QA_SOURCE_RETRY_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

계약 `03d1f6c`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 집중 회귀 73개와 이를 포함한 프론트 전체 151개가 통과했다. 실패·스킵·취소는 모두 0개다. 재조회 대기 중 연타, 다시 받은 503, 404·500·502, 잘못된 JSON과 응답 필드, 닫은 요청의 취소, 이전 요청의 늦은 완료를 확인했다. 실제 제품의 Windows 파일 잠금은 통합 후 총괄이 검증한다. [대화상자 회귀](test/evidence-switch.test.mjs) · [보드·보고서·실제 파일 회귀](test/report-file.test.mjs)

#### 원본 JSON의 PR 번호·시도·순번

원본 대화상자는 선택한 ID의 GET 응답 본문을 한 번 읽는다. 세 정수는 브라우저의 `JSON.parse`가 제공하는 숫자 원문(`context.source`)으로 확인한다. 이렇게 하면 `9007199254740992` 다음의 `9007199254740993`도 원본에 적힌 숫자 그대로 읽을 수 있다. 메시지와 **원본 JSON 열기**는 같은 응답의 검증된 ID에 연결된다. 대화상자의 버튼과 링크는 기존 Bootstrap 5.3.8 MIT 구성을 사용한다. [v1 원본 형식](../contracts/v1.schema.json) · [공식 버튼 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_buttons.scss) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

수정 전 `1a1b84c`에서 PR 42의 두 원본은 모두 HTTP 200이었고 대화상자에 표시된 순번과 원본 링크는 0개였다. Windows Chrome 158.0.8127.107에서는 이제 각 링크를 한 번 열어 `2차 · 순번 9007199254740992`와 `3차 · 순번 9007199254740993`을 구별했다. 원본 메시지와 JSON 링크가 두 건 모두 표시됐고, 각 GET은 1회, POST는 0회였다. 같은 검사에서 PR 번호 `9007199254740993`, 시도 `9007199254740992`, 310자리 순번도 원문과 대조했다. [원본 대화상자](src/features/pr-checks/evidence-dialog.mjs) · [Chrome 회귀](test/evidence-switch.test.mjs)

아래 명령으로 통합 후보의 관찰값과 보완 후의 화면을 재현한다. Windows 10.0.26200, Node 26.13.1에서 503 뒤 동일 ID 수동 GET 1회, 연타와 닫기·전환, 잘못된 정수 거부, 목록·보드·보고서·조건부 재실행과 실제 파일 다운로드를 확인했다. 세 파일의 Node 집계는 68개 통과, 실패·스킵·취소 0개였다.

```powershell
git show a20d507:ops/evidence/product/large-sequence-candidate.json
node --test --test-concurrency=1 frontend/test/evidence-switch.test.mjs frontend/test/report-open.test.mjs frontend/test/report-file.test.mjs
```

### 화면에 표시된 보고서 저장

보고서 주소를 다시 열면 그 PR의 현재 결과가 나온다. 특정 시점의 판정과 근거를 보관하려면 인수인계 보고서 제목 옆의 **보고서 저장**을 누른다. PR·대상 SHA와 기준 시각을 확인한 보고서에 이 버튼이 나타난다. The Bootstrap Authors의 Bootstrap 5.3.8 작은 윤곽선 버튼을 사용하며, 저작권 고지와 MIT 허가문은 로컬 CSS와 라이선스 사본에 보존한다. [저장 계약](../contracts/README.md#화면에-표시된-인수인계-보고서-보관) · [변경 전 PR 50의 주소 재방문](../ops/evidence/product/pr-target-change/README.md) · [공식 버튼 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_buttons.scss) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

브라우저가 표시한 보고서로 한국어 UTF-8 텍스트 파일을 만든다. 파일 이름에는 PR 번호, 전체 커밋 SHA, 판정 기준 UTC 시각이 들어간다. 본문에는 서버의 판정과 기준·생성 시각, 범위·미확인 항목, 검사별 결과와 원본 조회 경로, 화면에 표시된 요약을 담는다. 이전 서버의 일반 보고서는 검사별 상세 미제공과 확인된 원본 목록을 담는다. 열려 있는 보고서를 저장할 때 추가 API 요청은 0회다.

`readHandoff`가 보고서를 확인하면 `renderHandoff`가 같은 보고서의 판정·시각·검사 행과 요약을 표시한다. 버튼을 누르면 `saveReportFile`이 그 자료로 UTF-8 BOM과 Windows 줄바꿈(CRLF)을 갖춘 `.txt` 파일을 만든다. 원본 ID와 로컬 경로는 화면 링크와 같은 규칙으로 대조한다. 보고서를 다시 읽는 중이거나 대상·시각이 맞지 않으면 저장 버튼을 지운다. [화면 렌더링](src/features/handoff/report.mjs) · [파일 생성](src/features/handoff/save-report.mjs)

Windows Chrome에서 합성 PR 42의 같은 주소를 두 번 열었다. A를 표시한 채 서버를 B로 바꾸고 Enter를 누르자 A 파일이 저장됐다. 같은 주소를 새로 열고 스페이스바를 누르자 B 파일이 저장됐고 A의 바이트와 해시는 그대로였다. 두 번 모두 브라우저와 프록시 상류에서 추가 API 요청 0회를 확인했다. 320px에서 Tab으로 저장에 도달했고 저장 후 초점이 유지됐다. 가로 넘침은 0px였다. [실제 A 다운로드](evidence/handoff/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T101000Z.txt) · [키보드 초점 화면](evidence/handoff/report-save-320.png)

| 파일 | 판정 기준 UTC | 판정 | 요약 | 바이트 | 파일 SHA-256 |
| --- | --- | --- | --- | ---: | --- |
| A | 2026-01-12 10:10:00 | 검토 가능 | 데모 | 1,407 | `27aeefb9b6f7426742c15af6b10d00593ef431e9f766c85e2b2500d51fc98400` |
| B | 2026-01-12 11:02:00 | 검토 보류 | 미제공 | 591 | `4df41ee509d94afdc3b2bbe281e637d48e7ce1443b0de3349b6c399aab428d7a` |

저장소 루트에서 실행하면 새 Chrome 프로필과 루프백 합성 서버로 재현한다. `QA_REPORT_FILE_CAPTURE_DIR`를 지정하면 해당 폴더에 첫 다운로드와 화면 캡처를 남긴다. 일반 보고서는 UTC 헤더가 있을 때와 없을 때 모두 검사별 상세 미제공을 기록했다. 헤더가 없을 때만 여는 과정에서 보드를 한 번 조회했다. [다운로드 회귀](test/report-file.test.mjs)

```powershell
$env:QA_REPORT_FILE_CAPTURE_DIR = Join-Path (Get-Location) 'frontend/.qa-relay/report-file-evidence'
node --test --test-concurrency=1 frontend/test/report-file.test.mjs
$env:QA_REPORT_FILE_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

계약 커밋 `cd536cd`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 저장 시나리오 7개가 통과했다. Node 집계는 상위 테스트 포함 집중 8개, 프론트 전체 104개 통과였다. 기존 Orca 브라우저 검사는 Demo 9개와 RequiredSkip 10개가 통과했다. 실패·스킵·취소는 모두 0개였다.

### 보고서 요약의 인용 확인

이전 서버가 데모 요약을 보내면 `displayableSummary`가 본문·미해결 항목·다음 단계에서 `[증빙ID]`를 읽어 같은 요약의 `evidenceIds`와 대조한다. 선언한 ID는 각각 보고서의 유효한 원본 경로와 연결되어야 한다. 인용이 어긋나면 화면과 저장 파일에 **요약 미제공**을 표시하고 같은 PR·SHA의 판정, UTC 시각과 근거를 유지한다. 인용 없는 기존 문장과 선언한 ID를 여러 번 인용한 문장도 읽을 수 있다. [보고서 계약](../contracts/README.md#보고서와-ai-입력) · [데모 어댑터의 인용 규칙](../ai-server/src/handoff_summary/contract.py) · [변경 전 Windows 관찰](../ops/evidence/product/handoff-citations-before.json)

일반·상세 보고서 모두 `renderHandoff`가 확인한 요약 하나를 기존 Bootstrap Dashboard 5.3.8 카드와 `saveReportFile`에 전달한다. 인용 확인에는 이미 받은 원본 목록을 사용한다. [화면과 저장의 공통 진입점](src/features/handoff/report.mjs) · [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [The Bootstrap Authors의 MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

합성 PR 42의 계약 입력을 로컬 데모 서버의 `POST /v1/summaries`로 보낸 실제 응답을 회귀에 사용했다. 원본 7개가 선언됐고 `ev-checkout-blocked`가 본문과 미해결 항목에 반복된다. 이 기본 응답과 인용 없는 구형 문장, 한 ID를 두 번 쓴 다음 단계는 화면과 파일에 그대로 표시됐다. 세 구역 중 한 곳만 이전 ID를 쓰거나 본문이 인용한 현재 원본을 선언에서 빠뜨린 경우에는 둘 다 요약 미제공이었다. [계약 입력](../contracts/examples/summary-input.json) · [기본 데모 응답](test/fixtures/pr42-demo-summary.json) · [Chrome 다운로드 회귀](test/report-file.test.mjs)

구버전 백엔드 두 개를 각각 로컬에서 실행하고 본문·미해결 항목·다음 단계에 `[ev-previous-checkout]`이 한 번씩 섞인 데모 응답을 공급했다. 두 백엔드 모두 `summaryMode`를 `demo`로 돌려줬다. Chrome은 PR 42의 검토 보류, 기준 시각 `2026-01-12 10:06:00 UTC`와 정상 원본 경로 7개를 보존했다. 보고서를 열 때 목록과 보고서 GET이 각 1회였고 원본 조회와 저장 시 추가 API 요청은 0회였다.

| 구버전 백엔드 | 보고서 | 응답의 이전 인용 | 화면의 이전 인용 | 저장 파일의 이전 인용 | Windows 다운로드 |
| --- | --- | ---: | ---: | ---: | ---: |
| `8652b02` | 일반 · 검사별 상세 미제공 | 3 | 0 | 0 | 804바이트 |
| `8544516` | 상세 · 필수 2개 포함 7행 | 3 | 0 | 0 | 1,080바이트 |

고정 시각 합성 회귀에서 다음 단계 한 곳에만 이전 ID를 넣은 경우에도 다운로드 파일은 정상 원본 7개와 요약 미제공을 담았다. 이 파일은 UTF-8 BOM과 CRLF를 포함해 1,073바이트다. [실제 다운로드 파일](evidence/handoff/citations/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) · [Windows Chrome 화면](evidence/handoff/citations/summary-unavailable.png)

```powershell
$env:QA_CITATIONS_CAPTURE_DIR = Join-Path (Get-Location) 'frontend/.qa-relay/citation-evidence'
node --test --test-concurrency=1 frontend/test/report-file.test.mjs
$env:QA_CITATIONS_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

계약 커밋 `8544516`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 인용 대조 21건이 각각 실제 파일을 내려받아 통과했다. 저장 집중 검사는 이를 포함해 29개, 프론트 전체는 133개 통과였고 실패·스킵·취소는 0개였다.

#### 요약 본문과 목록 항목의 줄 구분

요약 본문, 미해결 항목, 다음 단계에서 서버가 LF 또는 CRLF로 나눈 줄을 그대로 읽을 수 있다. PR 42의 기본 데모는 대상·판정·검사 범위와 두 필수 검사 관찰을 본문 다섯 줄로 보낸다. 긴 줄은 좁은 창에서 감기고, 줄 안의 대괄호 인용은 기존 원본 링크로 열린다. [보고서 계약](../contracts/README.md#보고서와-ai-입력) · [기존 화면에서 다섯 줄이 한 줄로 합쳐진 기록](../ops/evidence/product/summary-lines-before/result.json)

보고서에는 The Bootstrap Authors의 Dashboard 5.3.8 카드와 목록을 사용한다. 줄 구분은 요약의 문단과 목록 항목에 적용하며, 저장은 검증한 원문으로 UTF-8 파일을 만든다. [보고서 화면](src/features/handoff/report.mjs) · [화면 스타일](src/board.css) · [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [화면별 적용과 Figma 후보 기록](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

| Windows Chrome 화면 | 응답 본문 | 화면 본문(`innerText`) | 저장한 본문 | 자동 줄바꿈 포함 표시 줄 | 가로 넘침 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [390 × 844](evidence/handoff/summary-lines/summary-390.png) | 5줄 | 5줄 | 5줄 | 8줄 | 0px |
| [1440 × 1000](evidence/handoff/summary-lines/summary-1440.png) | 5줄 | 5줄 | 5줄 | 7줄 | 0px |

PR 42를 열 때 PR 목록과 상세 보고서를 각각 한 번 조회했다. 본문 인용 `[ev-checkout-blocked]`에 Tab으로 이동해 Enter를 눌렀을 때 결제 원본 GET이 한 번 발생했고, Esc로 닫으면 같은 인용에 초점이 돌아왔다. 화면 폭 변경과 파일 저장에서 추가 API 요청은 각각 0건이었다. 기본 데모의 실제 다운로드는 기존 파일과 바이트 단위로 일치했다(2,515바이트). [기본 데모 다운로드](evidence/handoff/inline-citations/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt)

일반·상세 보고서 양쪽에서 한 줄 항목, LF와 CRLF로 나뉜 여러 줄 항목, 중간 빈 줄과 마지막 줄바꿈을 화면과 저장 파일에서 대조했다. 요약 미제공 시에는 화면과 파일에 같은 미제공 문구가 남았다. [빈 줄이 든 실제 UTF-8 다운로드](evidence/handoff/summary-lines/multiline/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt)

저장소 루트에서 실행하면 첫 명령으로 정한 폴더에 두 캡처와 다운로드가 남는다.

```powershell
$env:QA_SUMMARY_LINES_CAPTURE_DIR = Join-Path $PWD 'frontend/.qa-relay/re50-captures'
node --test --test-concurrency=1 frontend/test/report-file.test.mjs
$env:QA_SUMMARY_LINES_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

기준 커밋 `33089dc`, Windows 10.0.26200, Chrome 158.0.8127.107, Node 26.13.1에서 저장 집중 검사 91개와 이를 포함한 프론트 전체 250개가 통과했다. 두 실행 모두 실패·스킵·취소는 0개였다. HTTP에는 로컬 프론트와 합성 백엔드를 사용했다. 세 서비스 조합의 제품 인수는 총괄의 별도 검증 범위다.

#### 요약이 가리키는 PR·SHA·시각 확인

요약 본문·미해결 항목·다음 단계에 `데모 요약 · PR #42 · SHA <전체 SHA> · <UTC>` 형식의 줄이 있으면 보고서의 PR, 전체 SHA, 판정 기준 시각과 대조한다. 한 줄이라도 다른 대상을 가리키면 화면과 UTF-8 저장 파일에 ‘요약 미제공’을 표시한다. 담당자는 서버 판정과 기준 시각을 확인하고 현재 원본을 열 수 있다. 표준 줄이 없는 인계 메모도 읽고 저장할 수 있다. [보고서 계약](../contracts/README.md#보고서와-ai-입력) · [이전 SHA가 표시된 Windows 기록](../ops/evidence/product/handoff-citations/re59-before/result.json)

`readHandoff`가 상세·일반 응답의 `QA-Reviewed-At`을 확인한다. 헤더를 확인할 수 없는 구형 일반 응답은 기존 보드 대조에서 얻은 `reviewedAt`을 쓴다. `renderHandoff`는 이 시각을 요약 검증에 전달하고 그 결과 하나를 기존 보고서 카드와 저장 버튼에 사용한다. The Bootstrap Authors의 Dashboard 5.3.8 카드·버튼과 MIT 고지를 유지한다. [보고서 조회](src/features/handoff/read-handoff.mjs) · [화면과 저장](src/features/handoff/report.mjs) · [공식 카드](https://getbootstrap.com/docs/5.3/components/card/) · [디자인 출처와 Figma 후보](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

예를 들어 보고서의 기준 시각이 `10:06:00.1234Z`이면 같은 날의 `10:06:00.123400Z`는 일치한다. `10:06:00.123401Z`는 보고서가 실제로 생성된 시각이어도 다른 기준으로 처리한다. 시각의 소수부는 비교할 때만 여섯 자리로 맞춘다. 저장 파일에는 표시한 기준 시각과 생성 시각이 각각 남는다. [UTC 비교](src/reviewed-at.mjs) · [일반·상세 서버 응답의 Chrome 회귀](test/report-target-statement.mjs)

세 필드가 한 줄을 이루면 각 값을 검증한다. PR 번호는 선행 0을 지운 십진 문자열로 대조하므로 `#00042`는 `#42`와 일치한다. 축약하거나 대문자로 쓴 SHA, 달력에 없는 2월 30일, 연도 0000, 일곱 자리 소수와 UTC 오프셋 표기는 ‘요약 미제공’으로 처리한다. 문장 안에 예시를 인용하거나 대상 줄 뒤에 설명을 이어 쓴 기존 메모는 그대로 읽고 저장할 수 있다.

Windows Chrome에서 PR 42의 기록된 이전 SHA가 섞인 응답을 열고, 같은 주소에서 정상 응답을 다시 받았다. 두 번 모두 화면과 UTF-8 파일에서 검토 보류, 현재 SHA, 기준 시각 `2026-01-12T10:06:00Z`와 원본 7개를 확인했다. 이전 SHA를 가리킨 대상 줄은 양쪽에서 0건이었다.

| 루프백에서 받은 보고서 | 보고서 열기 중 추가 보드 GET | 요약 미제공 시 저장 파일 | 정상 응답 복구 후 저장 파일 |
| --- | ---: | ---: | ---: |
| 검사 행과 UTC 헤더가 있는 상세 응답 | 0회 | [1,080바이트](evidence/handoff/target-statement/unavailable/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) | [2,693바이트](evidence/handoff/target-statement/restored/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |
| UTC 헤더가 있는 일반 응답 | 0회 | 804바이트 | 2,417바이트 |
| UTC 헤더가 없는 일반 응답 | 1회 | 804바이트 | 2,417바이트 |

각 화면을 열 때 PR 목록과 `/api/prs/42/handoff?include=checks`를 한 번씩 조회했다. Space로 파일을 저장할 때 추가 API 요청은 0회였다. 요약 미제공 화면에서도 Enter로 결제 원본을 열면 `GET /api/evidence/ev-checkout-blocked` 한 건으로 같은 PR·SHA의 원본이 열리고, Escape로 닫으면 그 링크로 초점이 돌아온다.

```powershell
$env:QA_SUMMARY_TARGET_CAPTURE_DIR = Join-Path $PWD 'frontend/.qa-relay/re59-downloads'
node --test --test-concurrency=1 frontend/test/handoff-freshness.test.mjs frontend/test/report-file.test.mjs
$env:QA_SUMMARY_TARGET_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

기준 커밋은 `7c0005cabd126ce15944c0fcc43a320d6816d901`, 검증한 `frontend/src` 트리는 `062e68c896390939bd7a3469bfd20b74e9ce8597`이다. Windows 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Chrome 158.0.8127.107에서 대상 줄 42개를 포함한 집중 회귀 190개와 프론트 전체 364개가 통과했다. 두 실행 모두 실패·스킵·취소 0개였다. Orca 브라우저에서는 기본 데모 9개와 필수 검사 스킵 시나리오 10개가 추가로 통과했다. 실제 두 제품 조합의 인수는 총괄이 진행한다. [기본 시나리오 재현](#재현)

`842a76c`에서 구형 서버의 `2026-02-30T10:06:00Z`가 화면과 다운로드에 남은 기록은 `git show 5412a6b:ops/evidence/product/handoff-citations/re59-date-before/result.json`으로 읽을 수 있다. 수정 후 같은 자료를 Windows Chrome에서 열자 화면과 1,080바이트 UTF-8 파일에 ‘요약 미제공’이 표시됐다. 같은 주소의 다음 정상 응답에서는 데모 요약과 2,693바이트 파일이 복구됐다. 두 경우 모두 PR 42의 검토 보류, 기준 시각 `2026-01-12T10:06:00Z`, 원본 7개가 유지됐고 저장 시 추가 요청은 0회였다.

같은 Windows 환경에서 위 두 명령으로 검증한 `frontend/src` 트리는 `ff04d3c30171a7752cbcb36c1aff73d187a02154`다. 대상 줄 검증 70개를 포함해 집중 회귀 218개, 프론트 전체 392개가 통과했다. 두 실행 모두 실패·스킵·취소 0개였다.

#### 요약이 서술한 검사 결과 확인

인수인계 보고서에서 `필수 검사 checkout-flow · 통과 [ev-checkout-blocked]`처럼 특정 검사의 상태를 단정한 줄은 같은 검사의 서버 결과와 일치해야 한다. 수정 전 PR 42의 본문에는 이 통과 줄이 있었고, 같은 응답의 미해결 항목과 검사행에는 환경 차단이 적혀 있었다. 이 응답은 화면과 저장 파일 모두 **요약 미제공**으로 표시한다. 담당자는 같은 PR의 판정 기준 시각과 검사 원본을 계속 확인할 수 있다. [보고서 계약](../contracts/README.md#보고서와-ai-입력) · [수정 전 PR 42의 화면·다운로드 기록](../ops/evidence/product/handoff-citations/re52-before/result.json)

`readHandoff`가 상세 검사행이나 이미 대조한 보드를 반환하면 `renderHandoff`가 그 검사행을 `displayableSummary`에 전달한다. 화면과 UTF-8 다운로드는 여기서 확인한 요약 하나를 사용한다. 기존 Bootstrap Dashboard 5.3.8의 보고서 카드·결과 표·저장 버튼을 재사용한다. [응답 읽기](src/features/handoff/read-handoff.mjs) · [보고서 표시](src/features/handoff/report.mjs) · [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [적용 화면과 Figma 후보 검토](../docs/frontend-design.md) · [The Bootstrap Authors의 MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

| 받은 응답 | 대조하는 자료 | 보드 GET |
| --- | --- | ---: |
| 상세 보고서와 유효한 `QA-Reviewed-At` | 같은 응답의 `CheckRow.status` | 0회 |
| 이전 일반 보고서, `QA-Reviewed-At` 누락 또는 형식 오류 | 호환 조회에서 PR·SHA·판정·검사 범위·원본이 일치한 보드의 `CheckRow.status` | 1회 |
| 이전 일반 보고서, 유효한 `QA-Reviewed-At` | 같은 검사의 두 상태 줄이 서로 다른지 대조한다. 범위 안 검사에 단일 상태만 있으면 그 문구를 보존한다. | 0회 |

본문·미해결 항목·다음 단계 각각에서 줄 바깥 공백과 끝의 인용을 제외하고 설명 전체가 `통과`, `실패`, `건너뜀`, `미실행`, `환경 차단`, `결과 대기 중`, `결과를 알 수 없음`일 때 대조한다. 인용 없는 상태 줄과 반복 인용도 같은 규칙을 따른다. 원본 확보 안내, 조치 문장, 실행 근거가 없다는 설명은 원문을 보존하며 인용은 해당 검사의 원본과 별도로 대조한다.

Windows Chrome에서 수정 전 PR 42 응답을 다시 열고 같은 주소를 새로고침해 결제 한 줄을 바로잡은 응답을 받았다. 세 형태 모두 PR 목록과 상세 요청(`GET /api/prs/42/handoff?include=checks`)이 각 1회였고, 원본 GET과 저장으로 추가된 API 요청은 0회였다. 검토 보류, 전체 SHA `2222222222222222222222222222222222222222`, 기준 시각 `2026-01-12 10:06:00 UTC`, 원본 7개가 화면과 UTF-8 파일에 남았다. 아래는 Chrome이 상세 응답에서 실제로 저장한 파일이다.

| 결제 결과 | 화면의 요약 | 파일의 잘못된 결제 통과 줄 | 다운로드 |
| --- | --- | ---: | --- |
| 본문은 통과, 미해결 항목은 환경 차단 | 요약 미제공 | 0건 | [1,080바이트](evidence/handoff/check-status/unavailable/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |
| 본문과 미해결 항목 모두 환경 차단 | 데모 요약 | 0건 | [2,693바이트](evidence/handoff/check-status/restored/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |

저장소 루트의 PowerShell에서 실행한다. 첫 명령은 실제 다운로드 두 개를 보관할 경로를 정한다. [검사 상태·호환성 36건](test/report-check-status.mjs) · [브라우저·HTTP·다운로드 검증](test/report-file.test.mjs)

```powershell
$env:QA_CHECK_STATUS_CAPTURE_DIR = Join-Path $PWD 'frontend/.qa-relay/re52-captures'
node --test --test-concurrency=1 frontend/test/report-file.test.mjs
$env:QA_CHECK_STATUS_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
git rev-parse HEAD:frontend/src
```

계약 커밋 `dd1134f9140335bea344076932d4827e39d77884`, 검증한 `frontend/src` 트리 `70cc8c8b8c87505e231527bb9f1fccaad239b175`를 사용했다. Windows 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Chrome 158.0.8127.107에서 새 사례는 응답 형태별 12개씩 36개가 통과했다. 저장 집중 검사 127개, 이를 포함한 프론트 전체 286개가 통과했고 두 실행 모두 실패·스킵·취소 0개였다. 수정 전 재현 실행에서 기존 일반 보고서의 Chrome 탐색이 한 번 시간 초과됐고, 같은 검사는 수정 후 두 실행에서 모두 통과했다. 두 실제 제품 조합 인수는 총괄의 별도 검증 범위다.

#### 표준 검사 줄에서 인용한 원본 확인

요약 본문·미해결 항목·다음 단계에서 `필수 검사 unit-tests · 통과 [ev-unit]`처럼 검사 ID를 명시한 줄은 그 검사의 현재 원본을 인용해야 한다. 상세 보고서는 검사행의 원본을 사용하고, 기준 시각 헤더가 없어 보드를 대조한 일반 보고서는 이미 확인한 보드의 검사행을 사용한다. 일반 보고서 화면에는 원본 목록과 같은 PR의 검사 보드 링크가 보이고, 파일에는 ‘검사별 상세 미제공’과 원본 목록이 담긴다. [보고서 계약](../contracts/README.md#보고서와-ai-입력) · [단위 검사 줄이 결제 원본을 인용했던 Windows 기록](../ops/evidence/product/handoff-citations/re47-before/result.json)

기준 시각 헤더가 있는 구형 일반 보고서는 검사별 자료 없이도 범위 밖 검사나 서로 다른 검사에 같은 원본을 붙인 줄을 확인할 수 있다. 이 경우 화면과 저장 파일에 함께 **요약 미제공**이 표시된다. 비교할 줄이 하나뿐이면 원본 이름이나 목록 순서에서 소유 검사를 추측하지 않는다. 요약 카드·검사 표·저장 버튼에는 기존 The Bootstrap Authors의 Dashboard 5.3.8을 적용한다. [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [화면별 출처와 Figma 후보 기록](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

PR 42의 보고서를 열면 `GET /api/prs`와 `GET /api/prs/42/handoff?include=checks`를 순서대로 한 번씩 요청한다. `readHandoff`가 선택한 PR과 SHA를 대조하면 `loadReport`가 그 응답의 검사행 또는 기존 호환 조회에서 확인한 검사행을 `renderHandoff`에 전달한다. `displayableSummary`가 확인한 요약 하나를 화면과 `saveReportFile`에서 함께 쓴다. [응답 대조](src/features/handoff/read-handoff.mjs) · [보고서 진입점](src/board-page.mjs) · [요약 검증](src/features/handoff/report.mjs)

| PR 42의 응답 | 추가 보드 GET | 서로 다른 두 검사 줄이 같은 원본 인용 | 표준 줄 하나만 다른 검사의 원본 인용 |
| --- | ---: | --- | --- |
| 상세 보고서 | 0회 | 요약 미제공 | 검사행과 달라 요약 미제공 |
| 일반 보고서, 유효한 시각 헤더 | 0회 | 요약 미제공 | 보고서에서 모순을 확인할 수 없어 표시 |
| 일반 보고서, 시각 헤더 없음 | 1회 | 요약 미제공 | 대조한 보드의 검사행과 달라 요약 미제공 |

PR 42의 단위 검사와 결제 검사가 모두 `ev-checkout-blocked`를 인용한 응답을 Windows Chrome에서 열었다. 세 응답 형태 모두 화면과 다운로드에 잘못된 단위 검사 줄이 0건이었고, 대상 SHA `2222222222222222222222222222222222222222`, 검토 보류, 기준 시각 `2026-01-12 10:06:00 UTC`와 원본 7개가 보존됐다. 원본 GET과 저장 시 추가 API 요청은 각각 0회였다. 상세 파일은 1,073바이트였고 두 일반 파일은 같은 797바이트였다. [Windows 상세 화면](evidence/handoff/check-citations/detailed/summary-unavailable.png) · [상세 다운로드](evidence/handoff/check-citations/detailed/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) · [일반 다운로드](evidence/handoff/check-citations/plain/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt)

각 응답 형태에서 같은 주소를 새로고침해 정상 데모가 다시 표시되고 저장되는 것도 확인했다. 검사와 원본 목록의 순서를 다르게 보내고, 본문과 미해결 항목·다음 단계에 LF·CRLF, 같은 검사의 반복 인용, 자유 문장의 복수 인용, 무인용 줄을 넣어 대조했다. `coverage`의 원본을 확인할 수 없는 사례에서는 남은 원본 6개를 보존하고, 검사행이 있는 응답에서 `coverage`가 인용한 `ev-unit`이 다른 검사의 원본임을 확인했다.

저장소 루트의 PowerShell에서 아래 명령을 실행하면 새 Chrome 프로필의 로컬 다운로드를 UTF-8로 열어 화면과 비교한다. 캡처 경로를 지정하면 상세 화면과 상세·일반 텍스트 파일을 보관한다. [검사 인용 회귀](test/report-check-citations.mjs) · [실제 다운로드와 요청 수 검증](test/report-file.test.mjs)

```powershell
$env:QA_CHECK_CITATIONS_CAPTURE_DIR = Join-Path $PWD 'frontend/.qa-relay/re47-captures'
node --test --test-concurrency=1 frontend/test/report-file.test.mjs frontend/test/handoff-freshness.test.mjs frontend/test/handoff-checks.test.mjs frontend/test/report-open.test.mjs
$env:QA_CHECK_CITATIONS_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

계약 `f68900b`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 세 응답 형태의 검사별 인용 21건을 각각 실제 다운로드로 대조했다. 최종 집중 회귀 146개와 이를 포함한 프론트 전체 247개가 통과했고, 두 실행 모두 실패·스킵·취소 0개였다. 첫 집중 실행에서는 기존 PR 46의 보고서 다시 조회 검사에서 DOM 대기 10초가 한 번 만료됐다. 해당 파일을 단독 실행했을 때 23개 모두 통과했고 이후 집중·전체 실행에서도 통과했다. 세 서비스 제품 조합 인수는 총괄이 별도로 수행한다.

#### 요약의 표준 판정 줄 확인

보고서의 `reviewState`가 `on_hold`이면 요약의 표준 줄은 `백엔드 판정 · 검토 보류`, `reviewable`이면 `백엔드 판정 · 검토 가능`이다. 일반·상세 보고서 모두 `displayableSummary`가 요약 본문, 미해결 항목, 다음 단계의 각 줄에서 바깥 공백을 제거해 표준 문구를 대조한다. 맞지 않는 줄이 있으면 요약 카드와 UTF-8 저장 파일에 **요약 미제공**을 표시한다. 담당자는 같은 화면에서 서버 판정, 기준 시각과 원본을 계속 읽을 수 있다. [보고서 계약](../contracts/README.md#보고서와-ai-입력) · [변경 전 Windows 관찰](../ops/evidence/product/summary-review-statement-before.json) · [백엔드 검증 결과](../ops/evidence/product/summary-review-statement-backend.json)

판정 이름은 `presentation.mjs`의 상태 배지에서 가져온다. `renderHandoff`가 `displayableSummary`의 결과를 요약 카드와 `saveReportFile`에 함께 전달한다. The Bootstrap Authors의 Dashboard 5.3.8 카드·배지와 저장 버튼을 재사용한다. [판정 이름](src/presentation.mjs) · [보고서 표시](src/features/handoff/report.mjs) · [텍스트 저장](src/features/handoff/save-report.mjs) · [화면별 적용 근거](../docs/frontend-design.md) · [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

PR 42의 보류·가능 판정 각각에 대해 세 구역 중 한 곳에 반대 줄을 넣고 실제 Chrome 다운로드와 화면을 대조했다. 알 수 없는 값, 값 안의 여분 공백, 표준 줄에 덧붙인 인용도 요약 미제공으로 표시했다. 표준 줄 없는 구형 문장과 문장 중간의 일반 설명은 보존했다. 잘못된 응답 뒤 같은 주소를 새로고침하자 바깥 공백·탭과 LF·CRLF가 섞인 올바른 표준 줄이 여러 번 있어도 데모 요약과 유효한 인용이 돌아왔다. [브라우저·다운로드 대조 항목](test/report-summary-files.mjs)

아래 파일은 SHA `2222222222222222222222222222222222222222`의 판정 기준 시각을 `2026-01-12 10:06:00 UTC`, 생성 시각을 `10:07:30 UTC`로 고정한 합성 HTTP 응답에서 내려받았다. 일반·상세 응답 모두 목록과 보고서 GET이 각 1회, 원본 GET과 저장 시 추가 API 요청은 0회였다. UTC 헤더가 없는 구버전 일반 응답은 보드 GET 1회로 근거와 판정을 대조했다. [상세 보고서 화면](evidence/handoff/review-statement/detailed/summary-unavailable.png)

| 응답 | 화면의 반대 표준 줄 | 파일의 반대 표준 줄 | 보존한 원본 | Chrome UTF-8 다운로드 |
| --- | ---: | ---: | ---: | --- |
| 일반 | 0 | 0 | 7개 | [797바이트](evidence/handoff/review-statement/plain/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |
| 상세 | 0 | 0 | 7개 | [1,073바이트](evidence/handoff/review-statement/detailed/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |

저장소 루트의 Windows PowerShell에서 실행한다. `QA_REVIEW_STATEMENT_CAPTURE_DIR`는 두 다운로드와 캡처를 복사할 선택 경로다. 구버전 확인은 로컬 Git의 `8652b02`와 `8544516`, 설치된 Python을 사용한다.

```powershell
$env:QA_REVIEW_STATEMENT_CAPTURE_DIR = Join-Path (Get-Location) 'frontend/.qa-relay/review-statement-captures'
node --test --test-concurrency=1 frontend/test/report-file.test.mjs
$env:QA_REVIEW_STATEMENT_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/report-legacy-backends.mjs
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

기준 커밋 `c7c3b09`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 저장 집중 회귀 67개를 포함한 프론트 전체 214개가 통과했다. 별도로 기동한 이전 백엔드 2종도 각각 통과했다. 두 백엔드는 반대 줄을 담은 데모 요약을 실제로 반환했고, 화면과 파일에는 해당 줄이 0건이었다. 미제공 파일은 일반 804바이트·상세 1,080바이트였고 같은 주소의 정상 응답을 다시 저장한 파일은 일반 2,246바이트·상세 2,522바이트였다. 세 실행 모두 실패·스킵·취소는 0개였다. 변경된 백엔드와 제품의 통합 인수는 별도 검증 범위다. [이전 두 서버의 Chrome 회귀](test/report-legacy-backends.mjs)

#### 보고서 문장에서 인용한 원본 열기

PR 42의 미해결 항목은 여섯 줄이다. 담당자는 원하는 줄의 `[증빙ID]`에 Tab으로 이동해 Enter로 원본을 읽고, Escape로 그 인용에 돌아온다. 요약 본문·미해결 항목·다음 단계 모두 같은 조작을 쓴다. `displayableSummary`가 현재 보고서의 원본 경로와 요약의 선언 목록을 대조한 뒤, `renderHandoff`가 해당 표기를 기존 `evidenceLink`로 연결한다. 파일에는 같은 요약의 원문과 인용 ID가 담긴다. [계약](../contracts/README.md#보고서와-ai-입력) · [변경 전 여섯 행의 Windows 측정](../ops/evidence/product/inline-citations-before.json)

인용은 The Bootstrap Authors의 Dashboard 5.3.8에서 채택한 기본 링크와 `link-offset-2`, 기존 원본 대화상자와 키보드 초점 표시를 사용한다. MIT 저작권 고지와 허가문은 배포 CSS와 로컬 라이선스 사본에 있다. [공식 링크 유틸리티](https://getbootstrap.com/docs/5.3/utilities/link/) · [화면별 출처](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

Windows Chrome 158.0.8127.107에서 미해결 여섯 행을 각 검사의 원본 ID와 대조했다. 링크는 변경 전 0개에서 6개가 됐다. 320px에서 가로 넘침은 0px였고 `[ev-checkout-blocked]`에 초점을 둔 시점까지 원본 GET은 0회였다. Enter를 누르자 `/api/evidence/ev-checkout-blocked` 한 건을 조회해 PR 42·같은 SHA의 `checkout-flow` 원본을 표시했다. Escape로 그 행의 인용에 복귀했고 POST는 0회였다. [키보드로 선택한 미해결 항목](evidence/handoff/inline-citations/unresolved-citation-320.png)

화면에서 한 ID를 두 번 쓴 문장과 두 ID를 함께 쓴 문장은 각각 원래 순서대로 연결됐다. 일반 URL과 `<em>` 표기는 그대로 읽혔다. 구버전 일반·상세 응답에 현재 목록 밖의 인용이 있으면 화면과 파일에 요약 미제공이 표시됐다. PR 42의 기본 데모를 저장할 때 추가 API 요청은 0회였다. 변경 전후의 다운로드는 모두 UTF-8 BOM과 CRLF를 포함한 2,515바이트였고 SHA-256은 `1ec0910808fb80b465683dbd09283ecc72fd08cec3b9e17ee0daa1f1c26b3034`였다. [실제 다운로드](evidence/handoff/inline-citations/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) · [문장별 링크 검증](test/report-inline-citations.mjs)

저장소 루트의 Windows PowerShell에서 다음 명령을 실행한다. 설치된 Chrome, 프론트 서버와 루프백 합성 응답을 쓴다. 기준 커밋 `60ef196`, Windows 10.0.26200, Node 26.13.1에서 보고서·다운로드·원본 대화상자 집중 회귀 80개가 통과했다. 나머지 여섯 테스트 파일의 78개를 합해 프론트 Node 회귀 158개가 통과했고 실패·스킵·취소는 0개였다.

```powershell
$env:QA_INLINE_CITATIONS_CAPTURE_DIR = Join-Path (Get-Location) 'frontend/.qa-relay/inline-citations'
node --test --test-concurrency=1 frontend/test/report-file.test.mjs frontend/test/evidence-switch.test.mjs frontend/test/handoff-checks.test.mjs
$env:QA_INLINE_CITATIONS_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

### 인수인계 보고서의 검사별 결과

담당자는 보고서에서 실패한 검사의 이름과 필수·선택 구분을 읽고 그 행의 원본으로 이동한다. 보고서 응답의 PR·SHA, 전체 검사 범위, 증빙 ID와 원본 경로를 대조한 뒤 상단과 본문에 보고서 판정과 단일 UTC `QA-Reviewed-At`을 표시한다. 보고서 생성 시각은 별도 항목이다. 요약이 꺼져 있어도 같은 검사 표를 읽을 수 있고, 원본이 없는 행에도 검사 결과와 사유가 남는다. 상세 응답의 기준 시각이나 대응 관계를 확인할 수 없으면 보고서와 보드를 다시 조회하는 경로를 제공한다. [보고서 계약](../contracts/README.md#보고서와-ai-입력)

이전 서버가 기본 Handoff를 반환하면 보고서 자체의 원본과 해당 PR의 검사 보드 링크를 표시한다. 유효한 기준 시각이 없을 때만 보드를 한 번 읽어 PR·SHA·판정·범위·근거를 대조한다. 이때 받은 이력은 재실행을 누를 때 다시 사용할 수 있다.

보고서 기준 카드 안의 표는 기존 검사 화면의 Bootstrap `table`, 상태 `badge`, 원본 링크와 한국어 사유 표시를 재사용한다. 좁은 화면에서는 각 행에 검사명, 상태, 시도와 링크가 함께 배치된다. The Bootstrap Authors의 Dashboard 5.3.8 및 CSS를 로컬에서 사용하고 MIT 저작권·허가 고지를 보존한다. [공식 Dashboard 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/site/src/assets/examples/dashboard/index.astro) · [공식 표 스타일](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_tables.scss) · [화면별 출처](../docs/frontend-design.md) · [MIT 라이선스 사본](../docs/frontend-evidence/bootstrap-LICENSE.txt)

AI를 끈 합성 PR 46의 보고서에서 `unit-tests`는 필수 통과, `checkout-flow`는 필수 실패, `report-format`은 선택 실패로 표시됐다. 변경 전에는 필수 결제 실패를 찾으려고 원본 2건을 열었다. 변경 후에는 해당 행에서 `ev-1bd52` 하나를 열었다. 320px 화면에서 가로 넘침은 0px였고 Tab과 Enter로 연 뒤 Esc로 닫으면 같은 링크에 초점이 돌아왔다. [변경 전 측정](../ops/evidence/product/handoff-checks-before.json) · [Windows Chrome에서 본 보고서](evidence/handoff/checks-320.png)

변경 전 Windows Chrome에서 PR 48의 보고서를 열 때 전체 보드 응답으로 이력 2,052건과 488,853바이트를 받았다. 현재 직접 열기 경로는 PR 목록 → 선택한 PR의 상세 보고서 순서다. 판정 확인 전과 응답 불일치 시에는 상단에 ‘판정 미확인’을 표시한다. `renderHandoff`는 받은 검사 행을 표에 보여 주고 `showReview`는 같은 응답의 판정과 기준 시각을 상단에 반영한다. 원본 링크를 열면 해당 ID로 GET을 한 번 보낸다. [변경 전 측정](../ops/evidence/observability/report-open-before.json)

PR 42의 합성 이력을 8건과 2,052건으로 설정해 각각 보고서를 직접 열었다. Windows Chrome이 받은 API 응답 본문은 두 경우 모두 목록 193바이트와 상세 보고서 2,408바이트였다. 이력 탭을 직접 열자 보드 GET 한 번으로 2,052건을 받았고, 이전 SHA의 결제 검사 원본 `ev-previous-checkout`을 키보드로 열어 PR·SHA·검사를 대조했다. [직접 연 보고서 화면](evidence/handoff/report-open.png) · [전송량·재실행 회귀](test/report-open.test.mjs)

재실행 직전 조회에서 다른 SHA가 확인되면 POST는 0회다. 조회 직후 대상이 바뀌면 표시 중인 SHA로 보낸 POST 1회가 412를 받고 같은 탭의 복구 링크에 초점이 놓인다. 두 경우 모두 링크로 새 대상을 확인한 뒤 다시 눌러야 그 대상으로 재실행된다. 같은 SHA의 합성 사례에서는 클릭 전에 도착한 관찰 1건을 기준 이력에 포함했고, 클릭 후의 신규 1건과 현재 이력 10건을 표시했다.

저장소 루트에서 아래 명령을 실행하면 독립 프론트 HTTP 서버, 루프백 합성 백엔드와 Windows 브라우저로 재현한다. 브라우저 파일을 한 번에 하나씩 실행하며 캡처 경로를 지정하면 직접 연 보고서와 320px 검사 표를 각각 PNG로 저장한다.

```powershell
$env:QA_HANDOFF_CAPTURE_DIR = Join-Path $env:TEMP 'qa-relay-handoff-capture'
$env:QA_REPORT_OPEN_CAPTURE_DIR = $env:QA_HANDOFF_CAPTURE_DIR
node --test --test-concurrency=1 frontend/test/report-open.test.mjs frontend/test/handoff-checks.test.mjs frontend/test/handoff-freshness.test.mjs frontend/test/rerun-feedback.test.mjs
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

계약 `f3453ed`, Win32NT 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 직접 열기 회귀 14개(브라우저 사례 13개와 상위 테스트), 보고서·재실행 집중 회귀 70개, 프론트 전체 96개가 통과했다. 각 집계는 앞의 회귀를 포함하며 최종 실패·스킵·취소는 0개다. 별도 Orca 브라우저에서 Demo 9개, RequiredSkip 10개가 통과했다. 처음 브라우저 파일을 동시에 실행한 시도에서는 탐색 시간 초과와 Chrome 종료 오류가 있었다. 시차 회귀의 종료 처리에서 프론트와 합성 서버를 항상 정리하도록 고친 후 위 순차 명령으로 검증했다. 실제 제품 백엔드의 측정은 총괄이 수행한다. [제품 전송량 측정](../tests/e2e/report-open-cost.mjs)

계약 `8652b02`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.37에서 보고서 집중 회귀 36개가 통과했다. 빈 범위, 원본 없는 미실행·미확인, 요약 인용, 지연 수집에 따른 판정 변경, 구버전의 보드 이동, 잘못된 행·근거·기준 시각과 재조회 복구를 확인했다. 이 회귀를 포함한 프론트 Node 테스트는 65개 통과, 실패 0개, 스킵 0개였다. 아래 Orca 브라우저 회귀는 Demo 9개와 RequiredSkip 10개가 통과했다. 제품 백엔드와의 전체 서비스 통합은 총괄 검증 범위다.

#### 보고서에서 처음 재실행할 때 받는 이력

기본 데모의 `/?pr=42&view=handoff`에서 **로컬 데모 재실행**을 누르면, 비교 기준이 없는 첫 클릭에만 `GET /api/prs/42?include=checks`를 보낸다. `rerunDemo`는 응답의 PR·전체 SHA를 화면과 대조하고, `readBoardBaseline`이 구분한 응답에서 모든 이벤트 ID를 읽는다. 검사 요약은 `historyEventIds`, 이전 서버의 전체 보드는 각 이력 행의 `eventId`를 사용한다. 유효한 빈 배열은 이력 0건이다. [보고서 재실행 계약](../contracts/README.md#보고서와-ai-입력) · [버튼과 응답 처리](src/board-page.mjs) · [이벤트 ID 검증·건수 비교](src/features/pr-checks/rerun-feedback.mjs)

RE-53에서 Windows Chrome으로 PR 48의 합성 이력 2,052건(현재 SHA 4건, 이전 SHA 2,048건)을 측정했다. 보고서를 열 때는 목록과 보고서 GET이 각 1회였다. 첫 클릭 후에는 비교 GET → 화면의 `expectedHeadSha`로 조건부 POST → 상세 보고서 GET이 각 1회였고 원본 GET은 0회였다. 당시 POST는 항상 전체 보드를 반환했다. 이후 탭별 응답 크기는 아래 재실행 측정에 기록했다. [변경 전 제품 측정](../ops/evidence/observability/report-rerun-read-before/result.json) · [재현에 사용한 PR 48 보드 원문](../ops/evidence/observability/board-transfer-browser/measured/pr48-board.json.gz)

| 비교 GET 응답 | 비교 GET 크기 | 비교 GET의 이력 행 | POST 응답 크기 | 첫 클릭의 안내 |
| --- | ---: | ---: | ---: | --- |
| 현행 `CheckOverview` | 38,213 B | 0행 · ID 2,052개 | 488,853 B | 신규 없음 · 현재 이력 2,052건 |
| 이전 `Board` | 488,853 B | 2,052행 | 488,853 B | 신규 없음 · 현재 이력 2,052건 |

비교 GET은 현행 응답에서 450,640바이트(92.2%) 줄었다. 두 형태 모두 POST 뒤의 보고서에 검토 가능, `2026-01-12 11:00:00 UTC`, 현재 원본 4개가 표시됐다. 다음 클릭은 직전 POST의 전체 보드를 기준으로 사용했다. 이전 SHA의 이벤트 1건이 새로 수집되자 비교 GET 0회로 신규 1건·현재 이력 2,053건을 알렸다.

검사·이력 탭과 구버전 보고서의 호환 조회에서 이미 받은 기준도 재사용한다. 첫 비교 응답의 대상이나 ID를 확인할 수 없으면 POST 0회로 현재 보드를 다시 열 수 있다. 조회와 POST 사이에 대상이 바뀐 경우에는 원래 SHA로 보낸 POST 한 번이 412를 받고 복구 링크로 초점이 이동했다. 기존 Bootstrap Dashboard 5.3.8의 버튼·상태 알림·링크를 사용한다. [키보드·연타·중단·오류 회귀](test/report-open.test.mjs) · [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [적용 화면과 Figma 후보](../docs/frontend-design.md) · [The Bootstrap Authors의 MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

저장소 루트의 Windows PowerShell에서 실행한다. 집중 검사는 로컬 프론트와 합성 HTTP 백엔드로 두 응답 형태를 재현한다.

```powershell
node --test --test-concurrency=1 frontend/test/report-open.test.mjs
node --test --test-concurrency=1 frontend/test/*.test.mjs
git rev-parse HEAD:frontend/src
```

검증 기준은 계약 커밋 `54761cb1968b501c30def6115b507b3bda006dc4`와 `frontend/src` 트리 `3baa8a9b9825a54bb623f1bd7223af6da560fcb7`이다. Windows 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Chrome 158.0.8127.107에서 보고서 재실행 집중 검사 29개가 통과했다. 이를 포함한 프론트 전체 301개가 통과했고 두 실행 모두 실패·스킵·취소는 0개였다. 실제 제품의 PR 48·49 현행·구형 서버 조합과 PR 50 대상 전환은 총괄이 별도로 검증한다.

### 유효한 원본이 없는 검사의 제출 이력

검사 보드와 상세 보고서의 **원본 근거** 열에서, 시도가 기록됐지만 판정 근거가 없는 행은 **유효한 원본 없음**으로 표시한다. **제출 이력 보기**를 누르면 해당 PR·전체 SHA·검사·시도의 모든 제출을 순번별로 읽을 수 있다. 링크가 가리킨 시도를 찾을 수 없으면 **전체 이력 보기**로 같은 PR의 이력을 연다. 현재 SHA에 검사 이벤트가 없는 행에는 특정 시도로 가는 링크가 없다. [제출 이력 계약](../contracts/README.md#판정에-쓰이지-않은-제출-이력-확인) · [변경 전 Windows 측정](../ops/evidence/product/submitted-history-before.json)

한 시도를 열면 전체 이벤트 수와 최신 순번 다섯 건이 먼저 보인다. 여섯 건부터는 **나머지 N건 펼치기** 버튼으로 같은 시도의 나머지를 읽고, 같은 버튼으로 처음 다섯 건으로 돌아온다. 다섯 건 이하는 한 번에 표시한다.

원본 근거 열은 기존 Bootstrap 5.3.8 표와 링크를 사용한다. 전체 이력과 제출 이력은 같은 Dashboard의 `list-group`, 네이티브 `details/summary`, `btn-outline-secondary` 버튼을 공유한다. 이동하면 검사와 시도 제목에 초점이 닿고, Tab과 Enter로 원하는 원본을 연다. 판정은 서버의 `reviewState`를 표시하고, 요약 인용과 저장 파일에는 보고서에 포함된 유효한 원본만 연결한다. [공식 표 스타일](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_tables.scss) · [공식 목록](https://getbootstrap.com/docs/5.3/components/list-group/) · [공식 버튼](https://getbootstrap.com/docs/5.3/components/buttons/) · [화면별 적용과 Figma 후보 검토](../docs/frontend-design.md) · [The Bootstrap Authors의 MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

검사 보드와 상세 보고서가 공용 검사 행에 PR과 전체 SHA를 전달한다. `submittedHistoryUrl`은 `view=history` 주소에 `headSha`, `checkId`, `attempt`를 담는다. 링크를 열면 PR 목록과 해당 보드를 한 번씩 조회하고, `renderHistory`가 그 PR·SHA·검사·시도에 맞는 `Board.history`를 순번 내림차순으로 표시한다. 이동 중 HEAD가 바뀌어도 요청한 SHA의 기록이 남아 있으면 **이전 SHA**로 표시한다. 원본 대화상자는 선택한 ID만 조회한다. [검사 행](src/features/pr-checks/check-results.mjs) · [주소 생성과 확인](src/api.mjs) · [제출 이력 표시](src/features/pr-checks/run-history.mjs)

Windows Chrome에서 합성 PR 46의 `checkout-flow` 2차를 열었다. 더 최근의 시도 6건이 있어도 순번 2와 1이 함께 보였다. 제출 원본은 두 경우 모두 ‘통과’였고, 첫 원본을 열기 전 원본 GET은 0회, 선택 후 해당 원본 GET은 1회였다. 320px에서 가로 넘침은 0px였다. 별도의 PR 42 다운로드에서는 상위 작업의 통과 원본을 열고 뒤로 간 뒤에도 검토 보류와 유효한 인용 `ev-unit`을 보존했다. 이 제출의 ID는 요약과 실제 UTF-8 파일에 0건이었다. [검사 보드](evidence/history/submitted-board-320.png) · [상세 보고서](evidence/history/submitted-report-320.png) · [두 순번과 키보드로 선택한 원본](evidence/history/submitted-attempt-320.png)

저장소 루트에서 다음 PowerShell 명령으로 루프백 합성 서버와 설치된 Windows Chrome을 사용해 재현한다. 캡처 경로를 지정하면 검사 보드와 상세 보고서, 제출 2건과 120건의 이력 화면을 PNG로 저장한다.

```powershell
$env:QA_SUBMITTED_HISTORY_CAPTURE_DIR = Join-Path (Get-Location) 'frontend/.qa-relay/submitted-history-captures'
node --test --test-concurrency=1 frontend/test/handoff-checks.test.mjs frontend/test/run-history.test.mjs frontend/test/evidence-switch.test.mjs
$env:QA_SUBMITTED_HISTORY_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
```

계약 `ec1e60b`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 집중 회귀 59개와 이를 포함한 프론트 전체 141개가 통과했다. 실패·스킵·취소는 모두 0개다. 구버전 일반 보고서, 같은 시도의 7개 순번, 대상 부재와 전체 이력 복귀, 288건짜리 직접 연 이력도 확인했다. 제품 전체 인수는 총괄이 별도로 실행한다.

기존 제품에서 390px로 PR 46의 결제 2차 제출을 열면 120행이 한꺼번에 표시됐고 문서 높이는 22,724px였다. 수정한 프론트의 합성 HTTP 회귀에서는 같은 시도의 순번 120~116과 **이벤트 120건**이 먼저 보였다. 첫 화면은 5행·1,754px였고, Space로 펼치면 120행·22,771px, Enter로 줄이면 같은 5행·1,754px로 돌아왔다. 펼침 전후 모두 검토 보류였고 320px와 390px에서 가로 넘침은 0px였다. [제품의 변경 전 기록](../ops/evidence/product/long-submitted-history-before-windows/result.json) · [390px 첫 화면](evidence/history/submitted-preview-390.png)

검사 보드에서 연 6건과 보고서에서 연 5·7·120건을 대조했다. 펼침·줄이기에서 주소, 방문 기록 수와 버튼 초점이 유지됐고 추가 API 호출은 0회였다. 순번 1을 선택했을 때만 `GET /api/evidence/ev-46-sequence-1` 1회가 발생했고 Escape로 같은 링크에 복귀했다. [Windows Chrome 회귀](test/history-preview.mjs)

기준 커밋은 `08a0e7ede54a30e248912902d3d7d734dd2ca999`, 검증한 `frontend/src` 트리는 `1a286380bc55c2837839c28f8b85b5bb6908dca5`다. Windows 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Chrome 158.0.8127.107에서 위 명령으로 집중 회귀 64개와 프론트 전체 395개가 통과했다. 최종 두 실행의 실패·스킵·취소는 0개였다. 중간 실행에서 기존 큰 순번 원본 검사의 첫 보드 링크 대기가 한 번 시간 초과했고, 해당 검사와 원본 코드를 그대로 둔 최종 두 실행에서 통과했다. 세 서비스 통합 인수는 총괄 담당이며 호스팅 CI·실제 모델·원격 게시는 미실행이다.

### 큰 시도·순번과 제출 이력 주소

PR 42에서 같은 시도의 순번 `9007199254740992`와 `9007199254740993`은 서로 다른 제출이다. 검사 결과와 상세 보고서는 백엔드가 선택한 시도를 표시하고, 제출 이력 링크에는 그 숫자의 십진 자릿수 전체를 담는다. 전체 이력과 특정 시도 이력은 HTTP 응답의 숫자 원문을 기준으로 정렬한다. 링크를 따라가면 같은 PR·SHA·검사·시도에 속한 기록만 열고, 사용자가 원본을 선택할 때 해당 ID를 조회한다. 이미 채택한 The Bootstrap Authors의 Dashboard 5.3.8 표·목록·링크와 MIT 고지를 유지한다. [시도·순번 계약](../contracts/README.md) · [변경 전 Windows 관찰](../ops/evidence/product/history-ranks-before.json) · [공식 Dashboard](https://github.com/twbs/bootstrap/blob/v5.3.8/site/src/assets/examples/dashboard/index.astro) · [화면별 출처](../docs/frontend-design.md) · [MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

`requestJsonResponse`가 받은 JSON 원문을 한 번 읽는다. `reviveCheckRank`는 안전한 정수의 기존 숫자 타입을 유지하고, 더 큰 시도·순번은 검증한 십진 문자열로 전달한다. 검사 요약·전체 보드·상세 보고서와 재실행 응답이 이 경로를 쓴다. 이력은 자릿수와 같은 길이의 숫자열을 차례로 비교한다. 제출 주소는 앞에 0이 없는 양의 십진 자릿수를 읽어 같은 PR·SHA·검사 안의 시도와 대조한다. [HTTP와 주소](src/api.mjs) · [정수 원문 검증·비교](src/check-rank.mjs) · [이력 정렬·선택](src/features/pr-checks/run-history.mjs)

직접 적은 310자리 시도는 Chrome의 검사 행, 이력 주소, 제출 한 건과 원본 대화상자에서 자릿수가 모두 일치했다. 보드의 지수 표기를 십진수로 바꿀 때 추가할 0은 숫자 원문의 길이와 유한 `Number`의 최대 십진 자릿수 309의 합 이내로 제한한다. 이를 넘는 축약 표기나 따옴표로 감싼 숫자는 검사 응답 오류로 안내하고 다시 조회할 수 있다. 원본 대화상자는 큰 지수 표기를 그대로 읽는다. 예를 들어 짧은 입력 `1e400`은 원본에서 그 글자와 JSON 링크가 보이고, `4.20e1`은 42로 표시된다. [원본 대화상자](src/features/pr-checks/evidence-dialog.mjs) · [원본·503 회귀](test/evidence-switch.test.mjs)

Windows Chrome에서 합성 PR 42의 대상 SHA `2222222222222222222222222222222222222222`를 확인했다. 아래 횟수는 브라우저가 실제 프론트 서버를 통해 루프백 HTTP 대역에 보낸 요청이다. [큰 정수 회귀](test/history-ranks-cases.mjs)

| 사용자 조작 | 화면과 요청 |
| --- | --- |
| 전체 이력 열기, 결제 2차 주소 직접 열기 | 화면마다 PR 목록과 보드 GET 각 1회, 원본 GET 0회. 두 화면 모두 `9007199254740993`번 통과가 `9007199254740992`번 진행 중보다 먼저였다. 검토 가능 상태에서 Enter로 선택한 `ev-rank-passed`만 GET 1회였다. [390px의 두 순번](evidence/history/ranks/sequences-390.png) |
| 필수 검사 필터에서 재실행 | 조건부 POST 1회. 응답 보드에 새로운 이벤트 2건·전체 12건과 검토 보류가 표시됐다. 검사 요약과 이전 서버의 전체 보드는 각각 `?include=checks` GET 1회로 같은 시도 링크를 표시했다. |
| 검사 보드와 상세 보고서에서 제외된 상위 작업의 제출 이력 열기 | 두 화면 모두 `unit-tests`의 `9007199254740993`차·미확인을 표시했다. 보고서 GET은 1회였고, 각 제출 이력 이동은 목록·보드 GET 각 1회로 제출 한 건에 초점이 갔다. 원본을 열 때 GET 1회가 503을 반환했고, 수동 재조회는 같은 `ev-rank-workflow` GET 1회로 원본의 상위 작업·통과와 순번 1을 표시했다. 보드 판정은 검토 보류였다. [320px 원본](evidence/history/ranks/submitted-original-320.png) |
| 두 큰 시도 주소와 이전 SHA 주소 직접 열기 | 각각 해당 시도 한 건을 표시했다. 기록이 없는 유효한 시도는 부재 안내를, 선행 0·음수·소수·지수·공백이 있는 시도 주소는 잘못된 대상 안내를 표시했다. 두 경우 모두 원본 GET 0회였다. |

저장소 루트의 Windows PowerShell에서 실행한다. 캡처 경로는 선택 사항이다.

```powershell
$env:QA_HISTORY_RANKS_CAPTURE_DIR = Join-Path (Get-Location) 'frontend/.qa-relay/history-ranks-captures'
node --test --test-concurrency=1 frontend/test/run-history.test.mjs frontend/test/handoff-checks.test.mjs frontend/test/evidence-switch.test.mjs frontend/test/rerun-feedback.test.mjs frontend/test/check-filters.test.mjs
$env:QA_HISTORY_RANKS_CAPTURE_DIR = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
node --test --test-concurrency=1 frontend/test/report-legacy-backends.mjs
```

기준 커밋 `5fecb5d`, Windows 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 집중 회귀 102개가 통과했다. 이를 포함한 프론트 전체 223개와 별도 구버전 백엔드 회귀 2개도 통과했다. 세 실행 모두 실패·스킵·취소는 0개였다. 실제 제품 백엔드로 수행하는 `tests/e2e/evidence-switch.mjs --history-ranks after` 통합 인수는 총괄이 담당한다.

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

재실행 버튼 아래에서 새로 보이는 검사 이벤트 수와 현재 이력 건수를 읽을 수 있다. 이미 보드를 받았으면 직전 화면의 이력과 비교한다. 이력을 받지 않은 보고서에서는 재실행 직전 조회를 기준으로 표시한다. 두 조회 사이 다른 경로로 수집된 이벤트도 포함하며, 신규가 0건이면 그 사실을 알린다. 판정은 서버 응답에서 읽는다.

대상 커밋이 바뀌어 서버가 412를 반환하면 이번 재실행이 적용되지 않았음을 알린다. 오래된 화면의 버튼을 비활성화하고, 버튼에 있던 초점을 같은 PR·같은 탭의 ‘현재 보드 다시 조회’ 링크로 옮긴다. 다른 곳으로 옮긴 초점은 유지한다. 보고서를 읽던 중이면 이 링크로 새 대상의 보고서를 열 수 있다. 새 보드를 읽은 뒤 사용자가 다시 눌러야 새 SHA로 POST한다. 이전 서버의 400, 연결 실패·중단 또는 응답 불일치는 ‘재실행 결과 미확인’으로 표시한다. 이 경우에도 빈 본문으로 재전송하지 않는다. [재실행 대상 계약](../contracts/README.md#화면에서-재실행할-대상-확인)

버튼은 The Bootstrap Authors의 Bootstrap 5.3.8 `btn btn-primary`를 사용한다. 안내는 기존 `role="status"`, `aria-live="polite"` 영역과 기본 링크를 재사용하고 일반 성공·미확인 결과에서는 버튼 초점을 유지한다. MIT로 배포된 CSS와 저작권 고지는 저장소에 있다. [공식 버튼 소스](https://github.com/twbs/bootstrap/blob/v5.3.8/scss/_buttons.scss) · [라이선스 사본](../docs/frontend-evidence/bootstrap-LICENSE.txt) · [화면별 출처](../docs/frontend-design.md)

#### 검사·보고서·이력 탭의 재실행 응답

검사 결과와 보고서에서 **로컬 데모 재실행**을 누르면 `POST /api/demo/prs/{number}/rerun?include=checks`를 한 번 보낸다. 이력 탭은 같은 경로에 쿼리 없이 POST한다. 본문은 세 탭 모두 화면에 표시된 전체 SHA를 담은 JSON 객체 `{"expectedHeadSha":"…"}`다. `rerunEventIds`는 PR·SHA, 응답 형태, 판정·UTC 시각·검사 행과 이벤트 ID를 대조한다. 확인한 ID 집합 하나로 신규·전체 건수를 표시하고 다음 클릭의 비교 기준을 보관한다. 이력 탭은 이전 SHA·시도·순번을 표시하므로 전체 보드가 필요하다. [화면 진입점](src/board-page.mjs) · [두 응답의 ID 대조](src/features/pr-checks/rerun-feedback.mjs) · [보고서와 공유하는 검사 행 검증](src/check-row.mjs)

Windows Chrome에서 합성 PR 48의 현재 SHA 이벤트 4건과 이전 SHA 이벤트 2,048건을 열었다. 아래 크기는 프론트 HTTP를 통해 받은 POST 응답 본문이다. 같은 화면과 데이터에서 구형 서버가 쿼리를 무시하고 전체 보드를 반환하는 경우도 측정했다. [변경 전 제품 Chrome 기록](../ops/evidence/observability/checks-rerun-response-before/result.json) · [합성 입력의 전체 보드](../ops/evidence/observability/board-transfer-browser/measured/pr48-board.json.gz)

| 재실행 화면과 수집 시점 | 현행 POST 응답 | 구형 POST 응답 | 화면에서 확인한 결과 |
| --- | ---: | ---: | --- |
| 검사 탭을 연 뒤 이전 SHA 이벤트 1건 도착 | 38,241 B · 이력 0행 | 489,069 B · 2,053행 | 신규 1건·현재 이력 2,053건. 반복은 신규 0건 |
| 보고서 첫 클릭, 비교 GET 이후 새 수집 없음 | 38,213 B · 이력 0행 | 488,853 B · 2,052행 | 신규 0건·현재 이력 2,052건. 다음 클릭은 비교 GET 없이 이전 SHA 신규 1건 표시 |
| 검사에서 이력 탭으로 이동한 뒤 재실행 | 489,069 B · 2,053행 | 489,069 B · 2,053행 | 쿼리 없는 POST 1회. 이전 원본 `ev-48-1-0-2`를 열 때 원본 GET 1회 |

검사 탭에서 받은 현행 POST 응답은 구형 서버의 응답보다 450,828바이트(92.2%) 작았다. 검사 네 행과 현재 원본 링크, `2026-01-12 11:00:00 UTC`, 버튼의 키보드 초점을 확인했다. PR 48은 선택 검사 실패·건너뜀이 있어도 서버가 **검토 가능**으로 응답했다. PR 42에서 키보드 검사가 필수이면 결제 재실행이 통과한 뒤에도 **검토 보류**였다. 공통 화면은 Bootstrap Dashboard 5.3.8의 표·버튼·상태 안내를 사용한다. [PR 48 실제 Windows 화면](evidence/rerun/checks-rerun-response.png) · [Dashboard 공식 원본](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [Figma 후보·적용 범위](../docs/frontend-design.md) · [Bootstrap MIT 고지](../docs/frontend-evidence/bootstrap-LICENSE.txt)

상세 보고서는 첫 클릭 전 비교 기준이 없을 때만 검사 GET을 한 번 보내며, 성공한 POST 뒤에는 상세 보고서 GET 한 번으로 판정과 원본을 갱신한다. 필터가 있는 검사 탭은 성공 후에도 선택을 유지한다. ID가 중복되거나 직전 기준의 ID가 빠진 응답, ID 형식 오류, 이력 행과 ID가 섞인 응답, 대상 불일치에서는 **재실행 결과 미확인**과 현재 보드 링크가 표시됐다. 412에서는 이번 재실행이 적용되지 않았다는 안내가 나왔고 추가 POST는 0회였다. [보고서 회귀](test/report-open.test.mjs) · [검사·이력·412 회귀](test/rerun-feedback.test.mjs) · [필터 유지 회귀](test/check-filters.test.mjs)

저장소 루트의 Windows PowerShell에서 아래 명령으로 같은 합성 데이터와 임시 Chrome 프로필을 사용한다. 캡처 경로를 지정하면 첫 클릭 직후 화면을 저장한다.

```powershell
$env:QA_CHECKS_FIRST_CAPTURE = Join-Path $env:TEMP 'qa-checks-rerun-response.png'
node --test --test-concurrency=1 frontend/test/frontend.test.mjs frontend/test/rerun-feedback.test.mjs frontend/test/report-open.test.mjs
$env:QA_CHECKS_FIRST_CAPTURE = $null
node --test --test-concurrency=1 frontend/test/*.test.mjs
git rev-parse HEAD:frontend/src
```

계약 커밋은 `d27864d051b969dc5416bea09c60facb067fc961`, 검증한 `frontend/src` 트리는 `6582142958b7d4dad2ab6383e721cac275a8f26e`이다. Windows 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Chrome 158.0.8127.107에서 집중 87개와 이를 포함한 프론트 전체 320개가 통과했다. 두 실행 모두 실패·스킵·취소 0개였다. 수치는 루프백의 합성 백엔드와 실제 프론트에서 측정했고, 실제 제품 서비스 조합의 최종 인수는 총괄이 별도로 진행한다.

기본 fixture 진입점과 Orca 브라우저로 Demo 9개, RequiredSkip 10개도 통과했다. 이 검사는 위 320개와 별도로 집계했다. 첫 자동 실행은 하위 PowerShell이 한글 접근성 트리 JSON을 읽는 도중 중단됐다. 하위 셸에서 `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`와 `$OutputEncoding = [Console]::OutputEncoding`을 설정하고 두 시나리오를 처음부터 실행해 320px 필터, 원본 닫기 후 초점 복귀, 재실행과 보고서 모드를 확인했다. [기본 fixture 실행 순서](#재현) · [Orca 브라우저 검사](test/Test-BoardBrowser.ps1)

## 재현

로컬 클라이언트가 `/api/` 요청에 유효한 W3C 버전 `00`의 `traceparent`를 보내면 프록시는 값을 그대로 백엔드에 전달한다. 두 ID가 각각 0이 아닌 소문자 16진수여야 하며 trace ID는 32자리, parent ID는 16자리, 플래그는 2자리다. 헤더가 없거나 유효하지 않아도 조회는 그대로 진행한다. 클라이언트가 보낸 `baggage`, `tracestate`, 인증·쿠키 및 임의 헤더는 상류 전달 대상에서 제외한다.

HTTP 집중 회귀는 독립 프론트와 메모리 합성 백엔드를 임시 루프백 포트에서 기동하고 종료한다.

```powershell
node --test frontend/test/frontend.test.mjs
```

재실행 회귀는 Windows에 설치된 Chrome 또는 Edge에서 Tab과 Space로 실제 프론트 버튼을 누른다. 브라우저의 네트워크 이벤트와 루프백 합성 백엔드 양쪽에서 경로·Content-Type·원문 JSON·횟수를 읽고, 화면의 안내·검토 상태·키보드 초점을 확인한다. [검증 코드](test/rerun-feedback.test.mjs)

```powershell
node --test frontend/test/rerun-feedback.test.mjs frontend/test/handoff-freshness.test.mjs
node --test frontend/test/*.test.mjs
```

PR 50에서 서버의 대상이 A에서 B로 바뀐 뒤 A 탭의 버튼을 Space로 눌렀다. Chrome과 합성 백엔드에서 관찰한 요청은 한 번이고, JSON에는 A의 40자리 소문자 SHA 한 필드만 있었다. 응답은 412였고 B는 이력 4건·검토 가능을 유지했다. Enter로 ‘현재 보드 다시 조회’를 연 뒤 Space를 누르자 B의 SHA로 한 번 전송되어 이력 5건·검토 보류가 표시됐다. 같은 대상에서 한 번 더 누른 결과는 신규 0건·이력 5건이었다. [변경 전 제품 관찰](../ops/evidence/product/pr-target-change/README.md) · [변경 후 Windows Chrome 화면](evidence/rerun/target-changed.png)

이전 서버의 400과 백엔드 연결 종료 시의 502에서는 조건부 POST 1회 뒤 결과 미확인 안내를 읽었다. Chrome을 오프라인으로 둔 경우 브라우저의 전송 시도는 1회, 백엔드 수신은 0회였다. 짧거나 대문자인 SHA가 표시됐을 때는 버튼을 눌러도 전송이 0회였다. 보고서 조회 도중 412가 발생한 경우에는 진행 중인 읽기가 취소되고 같은 PR의 보고서를 다시 여는 링크를 확인했다.

계약 `e2d8ffc`, Win32NT 10.0.26200, Node 26.13.1, Chrome 158.0.8127.107에서 재실행·보고서 집중 테스트 40개와 이를 포함한 프론트 전체 테스트 82개가 통과했다. 두 집계 모두 상위 테스트를 포함하고 실패·스킵·취소는 0개였다. 별도 Orca 브라우저 회귀는 Demo 9개, RequiredSkip 10개를 통과했다. 실제 제품 백엔드와의 대상 전환 검증은 총괄이 통합 후 실행한다.

캡처를 다시 만들려면 새 PowerShell에서 아래 명령을 실행한다. 출력 파일은 지정 폴더의 `target-changed.png`다.

```powershell
$env:QA_RERUN_CAPTURE_DIR = Join-Path $env:TEMP 'qa-relay-rerun'
node --test frontend/test/rerun-feedback.test.mjs
```

| Windows Chrome 158에서 확인한 조건 | 이전 화면 이후 새로 보이는 검사 이벤트 | 현재 이력 | 버튼을 눌렀을 때의 API 요청 |
| --- | ---: | ---: | --- |
| PR 42 첫 재실행 | 1건 | 9건 | POST 1회 |
| PR 42 반복 재실행 | 없음 | 9건 | POST 1회 |
| 재실행 이벤트가 없는 PR 44 | 없음 | 0건 | POST 1회 |
| PR 42에 이전 SHA의 이벤트도 함께 도착 | 2건 | 10건 | POST 1회 |

RE-14 당시 브라우저 시나리오 12개에서 PR·SHA 불일치, 누락·중복 식별자와 HTTP 오류가 기존 성공 건수를 지우는지 확인했다. 오류 뒤 Tab과 Enter로 보드를 다시 조회했다. 응답을 기다리는 동안 버튼을 두 번 눌러도 POST는 한 번이었으며 이력 화면으로 이동하면 이전 요청이 중단됐다. 당시 Win32NT에서 프론트의 세 Node 테스트 파일은 42개 통과, 실패 0개, 스킵 0개였다.

보고서 시차 회귀는 Windows에 설치된 Chrome 또는 Edge를 격리된 임시 프로필로 연다. 합성 백엔드가 11:45 UTC에 관찰된 새 근거를 제공하면 상단과 보고서에 표시한 시각·판정, 프록시 헤더, 요청 중단과 백엔드 호출 횟수를 확인한다.

```powershell
node --test frontend/test/handoff-freshness.test.mjs
```

| 시차 조건 | Board GET | Handoff GET | 기대 결과 |
| --- | ---: | ---: | --- |
| 유효 헤더, 보류 유지 또는 검토 가능 전환 | 0 | 1 | 상단과 보고서 모두 11:45. 요약 미제공도 동일 |
| 기본 Handoff의 헤더 누락·중복·잘못된 UTC, 보드와 근거 일치 | 1 | 1 | 확인한 보드의 기준 시각과 보고서 표시 |
| 상세 응답의 헤더 또는 검사별 원본 대응 불일치 | 0 | 1 | 판정 미확인, 보고서·보드 재조회 경로 |
| 호환 조회에서 PR·SHA·판정·검사 범위·근거 불일치 | 1 | 1 | 판정 미확인, 보드 재조회 링크 |
| 처음 선택한 PR·SHA와 다른 보고서 또는 보고서 HTTP 오류 | 0 | 1 | 판정과 기준 시각 미확인, 보고서 조회 오류 |

RE-12 당시 Windows Chrome 158에서 HTTP와 보고서 시차 테스트 두 파일을 함께 실행해 29개 통과, 실패 0개, 스킵 0개를 확인했다. 브라우저는 새 원본과 11:45 UTC 판정을 함께 표시했고 보고서 생성 시각은 12:00 UTC였다. 호환 조회 도중 재실행하거나 검사 화면으로 이동한 두 경우 모두 합성 백엔드에서 이전 요청의 연결 종료를 확인했다.

제품 백엔드 없이 화면을 확인하려면 첫 번째 PowerShell에서 다음 합성 백엔드를 시작하고 두 번째 PowerShell에서 `node frontend/server.mjs`를 실행한다. fixture는 `contracts/examples/`의 두 회차를 제공하며 프로세스를 재시작하면 초기 보드로 돌아간다. fixture의 수신 포트는 `QA_BACKEND_PORT`로 지정할 수 있다.

```powershell
node frontend/test/fixture-backend.mjs
```

Orca worktree에서 다음 브라우저 회귀를 실행한다. 이 명령은 새 로컬 탭에서 실제 버튼을 눌러 합성 재실행을 적용하고 탭을 닫는다. 각 시나리오는 초기 상태의 fixture를 사용한다. 커스텀 프론트 포트는 `-Port`로 지정한다.

```powershell
pwsh -NoProfile -File frontend/test/Test-BoardBrowser.ps1 -Scenario Demo
```

필수 스킵·요약 중단·원본 404는 첫 번째 PowerShell의 fixture를 종료한 뒤 다음 설정으로 바꿔 재현한다. 세 번째 PowerShell에서 `pwsh -NoProfile -File frontend/test/Test-BoardBrowser.ps1 -Scenario RequiredSkip`을 실행한다. 보고서의 `ev-coverage`를 직접 열면 원본 조회 시점의 404도 확인할 수 있다.

```powershell
node frontend/test/fixture-backend.mjs --required-skip --no-summary --missing=ev-coverage
```

텍스트 표시 회귀는 fixture에 `--literal-text`를 지정한다. PR 제목과 원본 메시지에 들어 있는 `<em>합성 텍스트</em>`이 문자 그대로 보여야 한다. 실제 화면과 결과는 [디자인·검증 기록](../docs/frontend-design.md)에 있다.
