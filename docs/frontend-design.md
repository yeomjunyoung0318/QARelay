# QA Relay 프론트 설계와 출처

## 화면에서 이어지는 작업

PR 목록에서 번호와 제목을 선택한다. 보드의 첫 화면은 대상 SHA, 검토 상태, 기준 시각, 필수·선택 검사와 회차를 보여준다. 검사 결과와 사유의 원문은 같은 출처의 증빙 링크로 연다. 재실행 이력은 검사별로 묶고 각 이벤트의 SHA, 시도, 순번, 관찰 시각, 제출된 증빙을 보존한다. 이전 커밋의 이력에는 ‘이전 SHA’를 표시한다.

로컬 데모 재실행 버튼은 백엔드에 POST하고 반환된 Board로 화면을 갱신한다. 보드의 판정은 `Board.reviewState`에서 읽는다. 보고서 탭에서만 Handoff를 받으며 생성 시각, 범위, 미확인 검사, 원본과 데모 요약을 구분한다. 요약 미제공, 보고서 요청 실패, 원본 404를 각각 해당 영역에 표시한다. PR 제목·증빙 메시지·요약은 텍스트로 넣고 증빙 링크는 계약의 상대 경로와 ID가 일치할 때만 연다. 운영자·사용자의 배포 승인 동작은 이 화면의 범위 밖이다.

## 검토한 공식 화면

| 원본과 작성자 | 확인한 동작 | QA Relay에 적용하는 범위 |
| --- | --- | --- |
| GitLab의 [Unit test reports](https://docs.gitlab.com/ci/testing/unit_test_reports/)와 [공식 보관본의 Test summary 화면](https://archives.docs.gitlab.com/17.6/ee/ci/testing/img/junit_test_report_v13_9.png) | 요약에서 개별 검사로 내려가 상세 근거를 연다. | 보드 상단의 검토 상태, 현재 검사 목록, 증빙 상세의 순서 |
| Buildkite의 [Test suites overview](https://buildkite.com/docs/pipelines/configure/tests/test-suites)와 [Tests 탭 화면](https://buildkite.com/docs/assets/tests-tab-B0itGYxO.png) | 검사 단위로 실행을 묶고 결과를 필터링한다. | 검사 결과 필터, 이력의 검사별 펼침 및 회차 비교 |

두 자료에서는 정보 구조와 상호작용을 참고했다. 저장소에 넣는 화면 캡처는 QA Relay의 합성 데이터만 담는다.

## 실제 사용하는 무료 템플릿과 라이선스

**The Bootstrap Authors의 Bootstrap Dashboard v5.3.8**을 채택한다. 공식 소스의 navbar, sidebar, main grid와 표를 바탕으로 한국어 QA 업무에 맞게 내용을 교체한다. 제품 런타임에는 버전이 고정된 공식 배포 CSS를 넣는다. 브라우저 기본 DOM, 링크, select, details, dialog와 Node 내장 HTTP로 동작해 패키지 설치·빌드·CDN 없이 사용할 수 있다. React/Primer를 추가할 때 필요한 빌드 및 패키지 관리 비용을 피할 수 있다. 다음 버전으로 바꿀 때에는 배포 CSS와 고지문을 함께 비교하고 좁은 화면·키보드 검증을 반복한다. [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [고정 버전 템플릿 원본](https://github.com/twbs/bootstrap/blob/v5.3.8/site/src/assets/examples/dashboard/index.astro) · [고정 버전 CSS](https://raw.githubusercontent.com/twbs/bootstrap/v5.3.8/dist/css/bootstrap.min.css)

템플릿 코드와 CSS는 MIT로 사용·수정·재배포할 수 있다. Copyright (c) 2011–2025 The Bootstrap Authors와 허가문을 배포물에 보존한다. CSS 헤더를 유지하고 원문은 이 저장소의 [라이선스 사본](frontend-evidence/bootstrap-LICENSE.txt)에 둔다. 문서 본문의 라이선스는 CC BY 3.0이다. 제품에는 Bootstrap의 코드와 토큰을 쓰며 설명 문구는 팀이 읽는 한국어로 작성한다. 글꼴은 운영체제 기본 글꼴, 제어 기호는 브라우저 기본 요소 및 배포 CSS에 포함된 폼 표시를 사용한다. [MIT 원문](https://github.com/twbs/bootstrap/blob/v5.3.8/LICENSE) · [공식 사용 조건](https://getbootstrap.com/docs/5.3/about/license/)

| 적용 화면 | 재사용하는 구조와 컴포넌트 |
| --- | --- |
| 공통·PR 탐색 | Dashboard의 어두운 navbar, 밝은 sidebar, 반응형 col-md-3/col-lg-2 및 col-md-9/col-lg-10 본문. 작은 화면에서는 PR 선택을 본문 앞에 둔다. |
| 보드·검사 결과 | 제목 영역, card, table, badge와 form-select. 기본 글자·간격·외곽선과 Bootstrap의 success/danger/warning/info/secondary 등 의미별 색상 토큰을 사용한다. 상태는 한국어로 함께 쓴다. |
| 재실행 이력·근거 | list-group과 네이티브 details로 검사별 이벤트를 펼친다. 원본의 실행 여부와 메시지는 dialog에서 읽고 JSON 링크로도 접근한다. |
| 인수인계 보고서 | nav, card와 목록으로 범위·미확인·원본·요약을 나눈다. 오류와 미제공은 텍스트로 표시한다. |

## Figma Community 후보 검토

IBM이 게시한 [(v11) Carbon Design System 원본](https://www.figma.com/community/file/1157761560874207208)을 데이터 표·입력 UI 키트 후보로 확인했다. IBM은 외부 사용자가 Community 파일을 복제해 워크스페이스 라이브러리에 게시하는 경로를 안내한다. Figma의 일반 조건은 무료 디자인 파일의 CC BY 4.0, 작성자 귀속과 유료 리소스의 별도 조건을 구분한다. 이 원본에서 개별 파일·내장 자산의 재배포 조건까지 확인되지 않아 채택을 보류했다. 해당 파일의 컴포넌트·아이콘·폰트는 제품에 포함하지 않는다. [IBM 배포 안내](https://www.carbondesignsystem.com/getting-started/designing/design-resources) · [Figma Community 라이선스](https://help.figma.com/hc/en-us/articles/360042296374-Figma-Community-copyright-and-licensing)

Flowbite가 배포하는 [Community edition의 대시보드 템플릿](https://flowbite.com/figma/)도 비교했다. 배포처는 무료판에 데스크톱·모바일 대시보드가 들어 있다고 안내한다. [Community 원본](https://www.figma.com/community/file/1179442320711977498)의 개별 고지와 포함 자산 권리까지 대조하지 못해 이 템플릿도 사용하지 않았다.

## 구현 경계와 검증 계획

이번 변경은 독립 브라우저 서비스의 첫 구현이다. 검토는 소스·라이선스, HTTP 진입점·전달, 검사·이력·보고서 화면, 합성 회귀와 실화면 증빙 순서로 나눈다. `frontend/server.mjs`는 루프백에서 정적 파일과 자체 health를 제공하고 같은 출처의 API 요청을 설정된 백엔드로 전달한다. 브라우저에는 서비스 주소나 고정 PR 번호를 넣지 않는다. `frontend/src/features/pr-checks/`는 Board·Evidence를, `frontend/src/features/handoff/`는 Handoff를 소비한다.

계약 예제의 7개 검사 상태, 이전 SHA, 반복 POST, 요약 미제공, 원본 소실과 백엔드 단절을 확인한다. 데스크톱과 좁은 화면에서 선택·필터·원본·재실행·보고서를 확인하고 키보드 포커스와 상세 닫기 후 복귀를 기록한다.

## RE-02 검증 기록

Run `run_3da2740439dd`, 계약 기준 `0c59df33d7863681b21e66a96e20ab0f97d28765`. Windows 네이티브 Win32NT, PowerShell 7.7.0, Node 26.13.1, Orca 내장 브라우저에서 확인했다. 이 회차의 `frontend/` Git 트리는 `ff4886c698d8d557e887f08fd69e99768ef9de74`이며 결과 커밋에서 `git rev-parse HEAD:frontend`로 대조한다. 제품 화면의 대상은 합성 PR 42의 `2222222222222222222222222222222222222222`이며 이전 SHA는 `1111111111111111111111111111111111111111`이다.

| 실제 사용 경로 | 관찰 결과와 캡처 |
| --- | --- |
| 최초 보드 | 검토 보류, 필수 2개·선택 5개. 통과·실패·건너뜀·미실행·환경 차단·진행 중·미확인 각 1개. [1366×1000 보드](frontend-evidence/board-initial.png) |
| 키보드로 차단 근거 열기 | 첫 Tab에서 본문 건너뛰기 링크, Enter로 본문 이동. 필수 필터 2행에서 원본 링크를 Enter로 열어 ‘실행하지 않음’을 확인했다. 닫기 버튼의 `:focus-visible`은 true였고 Esc로 닫은 뒤 같은 원본 링크로 포커스가 돌아왔다. [원본 상세](frontend-evidence/evidence-keyboard.png) |
| 좁은 화면과 필터 | 390×844 및 320×740에서 문서 가로 폭이 각각 390px 및 320px였다. 필수 범위에서 실패 상태를 추가하면 0행과 빈 결과 안내가 보였다. [390px 화면](frontend-evidence/board-narrow.png) |
| 실제 데모 POST와 회차 | 결제 2차 통과, 백엔드 응답의 검토 가능 표시, 선택 검사 실패 유지. 두 번째 POST 후에도 총 이력 9건, 검사 묶음 7개다. 결제 묶음은 현재 SHA의 2차 통과·1차 환경 차단과 이전 SHA의 1차 통과를 보여준다. [재실행 이력](frontend-evidence/history-rerun.png) |
| 기본 보고서 | 데모 요약과 미해결·다음 단계, 범위 7개, 미확인 5개, 원본 7개, 요약 인용 3개를 확인했다. [데모 보고서](frontend-evidence/handoff-demo.png) |
| 필수 스킵·요약 중단 | 키보드 검사를 필수로 설정한 fixture에서 결제 2차 통과 후에도 건너뜀과 검토 보류가 남았다. 요약 미제공, 범위 7개·미확인 4개·원본 링크 7개를 확인했고 결제 2차 원본을 열었다. [요약 미제공](frontend-evidence/handoff-unavailable.png) |
| 원본 소실·백엔드 중단 및 복구 | 원본 1개의 404를 상세 창에 표시했고 닫자 보고서와 포커스가 유지됐다. fixture 종료 시 원본 조회와 보드 새로고침에 HTTP 502가 보였고 프론트 health는 200이었다. fixture 재기동 후 ‘다시 조회’로 7행이 복구됐다. |
| 외부 텍스트와 로컬 자원 | 합성 마크업 문자열이 제목과 원본 메시지에 그대로 표시됐다. 두 요소 내부에 생성된 자식 요소는 각각 0개였다. 브라우저에서 원본 JSON의 ID를 확인했고 보드가 요청한 다른 출처 자원은 0개였다. |

| 검증 명령 | 통과 | 실패 | 스킵 |
| --- | ---: | ---: | ---: |
| `node --test frontend/test/frontend.test.mjs` | 9 | 0 | 0 |
| `pwsh -NoProfile -File frontend/test/Test-BoardBrowser.ps1 -Scenario Demo` | 8 | 0 | 0 |
| `pwsh -NoProfile -File frontend/test/Test-BoardBrowser.ps1 -Scenario RequiredSkip` | 9 | 0 | 0 |
| `pwsh -NoProfile -File contracts/Test-Contracts.ps1` | 132 | 0 | 0 |

브라우저 회귀의 시나리오별 fixture 준비는 [Windows 재현 명령](../frontend/README.md#재현)에 있다. 제품 데이터의 ‘건너뜀’은 자동 회귀 통과 수와 별도로 기록했다. 배포 CSS의 SHA-256은 `d85327d99c7a3ee1f9b5d0500d1370acea3ad2db39c163c2f51f232baedbdede`이다.

공식 소스·권리 조사, 코드 작성, 로컬 합성 검증과 캡처는 Orca 프론트 워커가 수행했다. 사람이 승인한 범위는 프론트 구현과 로컬 검증이다. 세 제품 프로세스 통합은 총괄·검증 워커의 다음 작업이며 이 회차의 실 CI, 실제 모델, 클라우드 배포는 미실행이다.
