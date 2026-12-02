# QA Relay

QA 교대 때는 **결제 검사가 실패했는지, 환경 문제로 실행조차 못 했는지** 알아야 다음 작업을 정할 수 있다. QA Relay는 PR의 대상 커밋과 검사 회차를 기준으로 결과와 원본을 한 보드에 모은다.

**PR 42 · 결제 완료 화면의 영수증 링크.** 두 화면과 영상은 QA Relay `ee574a5`를 Windows Chrome에서 실행한 실제 기록이다. 합성 PR의 검사 대상은 두 회차 모두 커밋 `2222222…`다. 화면을 누르면 원본 크기로 열린다.

| 결제 1차 · 필수 1/2 통과 · **검토 보류** | 결제 2차 · 필수 2/2 통과 · **검토 가능** |
| --- | --- |
| `unit-tests`만 통과했다. 결제 테스트 환경이 준비되지 않아 `checkout-flow`를 실행하지 못했다. | 로컬 데모 재실행으로 같은 SHA의 결제 검사 원본이 추가됐다. 원본에서 개별 실행과 통과를 확인했다. |
| [![10:06 UTC 검토 보류. 결제 1차는 환경 차단, 필수 검사 2개 중 1개 통과](docs/readme-assets/windows-initial.png)](docs/readme-assets/windows-initial.png) | [![10:10 UTC 검토 가능. 결제 2차는 통과, 필수 검사 2개 중 2개 통과](docs/readme-assets/windows-reviewable.png)](docs/readme-assets/windows-reviewable.png) |

선택 검사 5개 중 `report-format`은 결제 재실행 뒤에도 실패로 남는다. 다음 담당자는 보고서의 **다음 단계**에서 이 검사의 원본을 열어 날짜 형식 오류를 확인할 수 있다. 이전 SHA `1111111…`의 결제 통과는 이력에 남고, 백엔드는 대상 SHA의 검사별 최신 기록과 원본을 대조해 검사 상태와 검토 가능 여부를 판정한다. 화면은 이 결과를 받아 필수 검사 중 몇 개가 통과했는지 표시한다. **검토 가능**은 배포 검토를 시작할 수 있다는 뜻이다. 배포 승인은 별도다. [결제 재실행 시연 · 60.4초](docs/readme-assets/windows-pr42.webm) · [결제 1차 원본](contracts/examples/evidence/ev-checkout-blocked.json) · [2차 원본](contracts/examples/evidence/ev-checkout-pass.json)

요약에서 검사별 원본으로 내려가는 순서는 GitLab을, 검사별로 재실행을 묶고 결과를 거르는 방식은 Buildkite를 참고했다. [GitLab Unit test reports](https://docs.gitlab.com/ci/testing/unit_test_reports/) · [Buildkite Test suites overview](https://buildkite.com/docs/pipelines/configure/tests/test-suites) · [화면 설계와 출처](docs/frontend-design.md)

## Windows에서 로컬 데모 실행

Python 3.12와 Node.js가 설치된 Windows에서 PowerShell로 **전체 제품 작업본의 루트**를 열고 실행한다. 기본 데이터는 합성 PR 42이며, 화면의 **데모 요약**은 비용 없는 결정론적 어댑터가 만든다.

```powershell
py -3 ops/run_demo.py
```

기동할 때 실행기는 프론트를 통해 PR 목록(`GET /api/prs`)과 PR 42의 일반 보고서(`GET /api/prs/42/handoff`)를 한 번씩 읽는다. 목록과 보고서의 PR 번호·전체 SHA를 대조한 뒤, 콘솔 한 줄에 주소와 보고서의 판정·요약 상태를 표시한다. 새 DB의 기본 데모에서는 `PR 42 · on_hold · 데모 요약`이 보인다.

1. 콘솔의 주소(기본 `http://127.0.0.1:4173/`)에서 **검사 결과**를 연다. 새 DB에서 **인수인계 보고서**로 이동하면 **다음 단계** 여섯 줄마다 해당 검사 원본 링크가 있다. 결제 안내의 `ev-checkout-blocked`에서 Enter를 눌러 ‘실행하지 않음’(`executed=false`)을 확인하고 Esc로 같은 링크에 돌아온다. [390px 보고서의 다음 단계](ops/evidence/product/next-step-sources-after/next-steps.png)
2. **검사 결과**로 돌아와 **로컬 데모 재실행**을 누른 뒤 `ev-checkout-pass`를 연다. 결제 2차의 실행 여부는 `true`다. **재실행 이력**에서 결제 검사를 펼치면 이전 SHA의 통과, 현재 SHA의 1차 환경 차단과 2차 통과가 보인다. 같은 버튼을 다시 눌러도 이력은 9건이다.
3. **인수인계 보고서**에서 결과 SHA, 기준 시각, 검사 범위와 미확인 항목을 확인한다. **검사별 결과**의 원본 ID를 누르면 해당 기록이 열린다. **보고서 저장**은 현재 보고서를 UTF-8 텍스트로 보관한다. [Windows에서 저장한 예시(PR 50)](ops/evidence/product/saved-handoff/verified/qa-relay-pr-50-b80f06cd6c76b96ed8ec8650eacb9d43983ff96a-20260112T100000Z.txt)

보고서를 열어 둔 사이 대상 SHA가 바뀌면 **현재 SHA의 인수인계 보고서**를 직접 열고 재실행한다. 합성 PR 50에서 이전 보고서의 첫 클릭은 대상 확인 GET 1건, 재실행 POST 0건으로 끝났다. 새 보고서에서 다시 눌렀을 때만 새 SHA를 조건으로 POST 1건이 적용됐다. 이력은 4건에서 5건으로, 판정은 검토 가능에서 검토 보류로 바뀌었다. [PR 50의 두 클릭과 실패 원본](ops/evidence/product/re54-pr50-eef3a7d-current/result.json) · [RE-53의 대상 변경 재현 명령](ops/evidence/observability/README.md#re-53-보고서에서-처음-재실행할-때의-대상-조회)

`Ctrl+C`로 실행기가 시작한 서비스를 함께 종료한다. 같은 명령으로 재시작하면 기본 DB `.qa-relay/demo.sqlite3`의 이력을 이어 본다. 1차부터 다시 보려면 `--db-path`에 아직 없는 파일명을 지정한다.

```powershell
py -3 ops/run_demo.py --db-path .qa-relay/pr42-fresh.sqlite3
```

**AI를 끄고 실행**하려면 기존 데모를 종료하고 `py -3 ops/run_demo.py --without-ai`를 실행한다. `QA_AI_ENABLED=0`도 같은 모드다. 프론트와 백엔드만 기동하고 보고서에 **요약 미제공**을 표시한다. 판정, 검사별 원본, 재실행 이력은 계속 열린다.

## 다음 담당자에게 검사 위치 전달

1. 결제 1차에서 **검사 결과 → 필수만 → 환경 차단**을 선택한다. 표 위에는 **필수 검사 2개 중 1개 통과 · 선택 검사 5개**, 표에는 차단된 결제 검사 한 행이 보인다. 주소 표시줄에서 `pr=42`, `scope=required`, `status=environment_blocked`가 담긴 주소를 복사한다. [첫 담당자의 필터 화면](ops/evidence/product/required-check-count-after/windows-sender-selected.png) · [RE-40 송신자 화면](docs/readme-assets/windows-sender-selected.png)
2. 같은 로컬 데모에서 새 브라우저 프로필로 주소를 연다. 수신자의 390px 화면에도 같은 PR·SHA와 두 필터, 결제 한 행, **검토 보류**가 보인다.
3. 별도 수집기가 같은 SHA의 결제 2차 통과를 보낸 뒤 수신자가 새로고침했다. 두 필터를 유지한 채 환경 차단 목록은 1행에서 0행으로 줄었다. 빈 표 위에도 **필수 검사 2개 중 2개 통과 · 선택 검사 5개**가 보였고, 판정은 **검토 가능**으로 바뀌었다. 전체 이력은 8건에서 9건으로 늘었다. [새로고침한 390px 화면](ops/evidence/product/required-check-count-after/windows-recipient-refreshed.png) · [두 프로필의 판정·요청 기록](ops/evidence/product/required-check-count-after/result.json) · [RE-40 수신자 화면](docs/readme-assets/windows-recipient-refreshed.png)
4. 빈 목록에서 **필터 해제**에 초점을 두고 Space를 한 번 누르면 `/?pr=42`에 전체 검사 7행이 다시 보인다. 이 동작이 추가한 HTTP 요청과 방문 기록은 각각 0건이었고, 대상 SHA·검토 가능 판정·검사 이력 9건은 그대로였다. [390px 해제 전 화면](frontend/evidence/filters/empty-reset-390.png) · [해제 후 전체 검사](frontend/evidence/filters/cleared-focus-390.png)

재실행 전 PR 42의 **데모 요약**은 기준 SHA·시각, 검토 보류 판정, 검사 범위(필수 2개·선택 5개), `unit-tests` 통과, `checkout-flow` 환경 차단을 다섯 줄로 구분한다. 제품 `33443d7`에서는 요약 응답의 줄 구분이 Windows Chrome의 1440px·390px 화면과 같은 세션의 저장 파일(2,693바이트)에도 그대로 남았다. 결제 줄의 `ev-checkout-blocked`를 Enter로 선택했을 때만 원본을 한 번 조회했고, Esc를 누르자 같은 링크에 초점이 돌아왔다. [390px 요약 화면](ops/evidence/product/summary-lines-after/summary-390.png) · [응답·화면·저장 파일 대조 기록](ops/evidence/product/summary-lines-after/result.json) · [Windows 재현 명령](ops/VERIFY.md#re-50-화면과-저장-파일의-요약-줄-구분)

PR 42의 결제 1차에서 **요약 미제공**이 보이면 보고서의 **검사별 결과**에서 `checkout-flow` 행의 `ev-checkout-blocked`를 연다. 원본에는 관찰 결과 ‘환경 차단’, 실제 실행 ‘실행하지 않음’이 표시된다. 저장한 보고서에도 판정과 검사별 원본 경로가 남는다. [결제 1차 원본](contracts/examples/evidence/ev-checkout-blocked.json) · [검토 보류 상태로 저장한 PR 42 보고서](ops/evidence/product/handoff-citations/re52-54761cb-current/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt)

합성 요약이 이 원본을 정확히 인용하고도 실행하지 않은 결제를 ‘통과’라고 썼다. 일반 HTTP 응답에 남은 잘못된 줄은 제품 `54761cb`의 백엔드에서 0건, 이전 백엔드(`33443d7`)에서 1건이었다. 같은 새 프론트에서는 두 조합 모두 상세 화면과 저장 파일에 **요약 미제공**이 표시됐고 잘못된 줄은 0건이었다. **검토 보류**, 10:06 UTC와 현재 원본 7개는 유지됐고, 다음 정상 조회에서 데모 요약이 복구됐다. [두 백엔드 조합의 HTTP·화면·다운로드와 재현 명령](ops/VERIFY.md#re-52-결제-검사-상태와-요약-문장의-일치)

<details>
<summary>요약의 SHA·날짜·판정 문구·원본 인용이 맞지 않을 때</summary>

PR 42의 합성 요약 첫 줄이 이전 SHA를 가리켰을 때, 일반 보고서 응답에 남은 잘못된 줄은 제품 `ee6999c`의 백엔드에서 0건, 이전 백엔드(`ee574a5`)에서 1건이었다. 두 조합 모두 Windows Chrome의 상세 화면과 저장 파일에 그 줄이 없었고, 이전 백엔드가 보낸 2월 30일도 화면과 파일에서 제외됐다. 세 경우 모두 **요약 미제공**과 함께 검토 보류, 10:06 UTC, 현재 원본 7개의 경로가 남았다. 저장 파일은 각각 1,080바이트였고, 다음 정상 조회에서 데모 요약이 돌아왔다. [저장한 PR 42 보고서](ops/evidence/product/handoff-citations/re59-ee6999c-current/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) · [세 응답·화면·다운로드와 Windows 재현 명령](ops/VERIFY.md#re-59-요약에-적힌-prsha기준-시각)

재실행 전 PR 42의 합성 요약에 판정이 ‘검토 가능’으로 잘못 적히자, 보고서 화면과 저장 파일 모두 **요약 미제공**을 표시했다. 두 곳에서 실제 판정인 **검토 보류**, 기준 시각(10:06 UTC), 현재 원본 7개를 확인할 수 있었고, 다음 정상 응답에서 데모 요약이 다시 보였다.

같은 PR의 다른 합성 요약에서는 단위 검사(`unit-tests`) 통과 줄이 결제 환경 차단 원본(`ev-checkout-blocked`)을 잘못 인용했다. 일반 HTTP 응답에는 이 줄이 제품 백엔드에서 0건, 이전 백엔드(`1864e26`)에서 1건 남았다. 같은 새 프론트의 **상세 보고서**와 저장 파일에는 두 조합 모두 잘못된 줄이 0건이었고, 검토 보류·10:06 UTC·현재 원본 7개가 유지됐다. 구형 일반 응답에 원본 ID 목록만 있으면 해당 ID가 어느 검사의 원본인지 확정할 수 없다. [상세 보고서 두 조합의 Windows 재현](ops/VERIFY.md#re-47-단위-검사-통과-줄에-붙은-결제-차단-원본)

</details>

**재실행 이력**과 **제출 이력 보기**에서 PR 42의 결제 2차는 순번 `9007199254740993`(통과), `9007199254740992`(진행 중) 순으로 보였다. 필수 `unit-tests`의 최신 시도에 상위 작업 결과만 들어왔을 때 보드와 보고서는 **검토 보류**를 표시했다. 제출 원본은 이력에서 선택할 때만 열렸고 자동 원본 조회는 0건이었다. [제출 이력 화면 예시(PR 46)](frontend/evidence/history/submitted-attempt-320.png)

이력 2,052건인 합성 PR 48의 보고서에서 처음 재실행을 눌렀을 때, 제품 `eef3a7d`에서 현재 대상을 확인한 GET과 그 SHA를 조건으로 보낸 POST의 응답 본문은 각각 38,240바이트였다. 이어 상세 보고서를 새로 읽었고 새 이벤트는 0건이었다. 같은 프론트에 이전 백엔드(`3665187`)를 연결한 대조 실행의 POST 응답은 488,853바이트였다(조합별 1회). **검사 결과** 탭을 연 뒤 재실행 전에 이전 SHA 이벤트가 따로 수집된 경우에는 새로 보이는 이벤트 1건과 전체 이력 2,053건이 표시됐다. 현재 SHA의 판정은 검토 가능으로 유지됐다. [PR 48의 요청 순서와 이력](ops/evidence/observability/re54-eef3a7d-current/result.json) · [이전 백엔드 대조](ops/evidence/observability/re54-eef3a7d-previous-backend/result.json)

Windows PowerShell이 경고를 출력한 PR 56에서는 같은 SHA의 계약 검사를 회차마다 한 번 실행했다. 1차는 199개 통과로 **검토 가능**, 2차는 198개 통과·1개 실패로 **검토 보류**였다. 다음 담당자는 2차 원본이 가리키는 합성 계약 `contracts/Test-Contracts.ps1`의 173행에서 첫 실패를 확인할 수 있다. [두 회차 재현 절차](ops/ci/README.md#re-43-경고와-호스트-안내가-있는-계약-검사)

제품 `1e36d14`의 합성 PR 57에서 필수 검사 `contracts`의 세 항목을 전부 스킵한 1차(`skipped`, `executed=false`, 수집기 종료 1)와 일부만 실행한 2차는 모두 **검토 보류**였다. 2차 원본에는 **통과 2 · 실패 0 · 스킵 1**과 재개 안내가 남았고, 필수 검사 전체 결과는 **미확인**이었다. 안내대로 같은 커밋에서 건너뛴 항목을 포함해 수집기를 다시 실행했고, 3차에서 셋 다 통과하자 **검토 가능**으로 바뀌었다. [세 회차의 검사 원본](ops/evidence/ci-to-board/partial-skip-after.json) · [Windows 재현 명령](ops/VERIFY.md#re-58-일부-스킵된-필수-계약-검사의-재개) · [전부 스킵 후 바로 통과한 별도 두 회차와 재전송(이력 2건)](ops/ci/README.md#re-48-전부-스킵한-계약-검사의-원본)

제품 `7b643e7`의 합성 PR 58에서는 필수 PowerShell 모듈이 없어 검사를 시작하지 못한 1차(환경 차단)와 모듈 준비 후 본문이 집계 없이 끝난 2차(미확인) 모두 검토 보류였다. 같은 SHA의 3차에서 영수증 검사 1개가 통과하자 검토 가능으로 바뀌었다. [원본의 모듈 요구사항과 세 회차 재현](ops/VERIFY.md#re-55-모듈이-준비되지-않은-계약-검사)

<details>
<summary>PR 42와 43의 재실행을 따로 확인하기</summary>

별도 PowerShell 창에서 아래 명령을 실행한다. 두 PR은 같은 대상 SHA와 검사 ID를 쓴다. PR 43만 재실행하면 43의 결제 2차는 실패하고 42는 기존 상태를 유지한다.

```powershell
$env:QA_ADDITIONAL_DEMOS_DIR = (Resolve-Path contracts/examples/additional-pr).Path
py -3 ops/run_demo.py --frontend-port 4174 --backend-port 4320 --ai-port 4321 --db-path .qa-relay/multiple-demo.sqlite3
```

</details>

## 서비스 진입점과 폴더

세 서비스를 따로 기동할 때는 통합 실행기를 종료하고, 저장소 루트에서 PowerShell 창 세 개에 아래 명령을 하나씩 실행한다. 기본 주소는 모두 루프백이다.

| 서비스 | 책임 | 독립 실행 | 기본 포트 |
| --- | --- | --- | --- |
| [ai-server/](ai-server/README.md) | 정제된 입력으로 데모 요약, 미해결 항목, 다음 단계와 증빙 ID 생성 | `py -3 ai-server/server.py` | 4311 |
| [backend/](backend/README.md) | 검사 이벤트 저장·중복 방지, 필수 검사 판정과 보고서 조립 | `py -3 backend/server.py` | 4310 |
| [frontend/](frontend/README.md) | 백엔드 판정 표시, 검사의 원본·이력·보고서 조회, 로컬 재실행 요청 | `node frontend/server.mjs` | 4173 |

- `contracts/`에는 서비스 간 스키마, HTTP 경로, 검토 정책과 합성 PR 원본이 있다. 상위 CI 작업의 성공만 들어오면 필수 검사의 개별 통과를 확인할 수 없어 검토를 보류한다. [서비스 계약](contracts/README.md)
- `ops/`에는 데모 실행기, 로컬 CI 결과 가져오기와 관측 도구가 있다. Windows에서 수집한 계약 검사 묶음은 재전송해도 기존 원본과 이벤트를 재사용한다. [PR 44 가져오기](ops/ci/README.md) · [보드·보고서 응답 측정](ops/observability/README.md)
- `tests/e2e/`에는 실제 서비스와 Windows 브라우저로 재현하는 인수 시나리오가 있다. `docs/`에는 화면 설계와 캡처가 있다. [제품 인수 절차](ops/VERIFY.md) · [책임별 수정 위치](ARCHITECTURE.md)

**보고서는 열리는데 요약이 없을 때**는 운영 CLI의 `timeline`에서 보고서 응답(`qa.http.request`, SERVER)과 요약 호출(`qa.summary.request`, CLIENT)을 찾는다. 저장소 루트에서 다음 명령으로 기존 추적 샘플을 읽을 수 있다.

```powershell
py -3 ops/observability/trace_report.py backend/examples/re06-trace.jsonl --trace-id 6655c7a93e1540e781688f8cee687fd2
```

기존 샘플에는 SERVER 5건의 HTTP 200만 기록돼 있고 CLIENT 2건에는 상태 코드가 없다. 제품 `1864e26`의 별도 Windows 검증에서 PR 42 보고서 4건은 모두 HTTP 200·검토 보류·현재 원본 7개였다. 요약 호출의 `httpStatus`와 `error`는 503 응답(`503/true`), 본문의 인용 오류(`200/true`), 응답 전 종료(코드 생략, `true`), 정상 복구(`200/false`)로 구분됐다. 상태 코드만으로 정확한 오류 원인을 단정할 수 없다. [운영 CLI 해석과 재현](ops/observability/README.md#re-45-요약-호출의-http-상태) · [네 호출의 추적 기록](ops/evidence/observability/summary-upstream-status-after.json)

**404가 보일 때**는 같은 `timeline`의 서버 행에서 `httpRoute`를 확인한다. 등록되지 않은 PR 조회에는 `/api/prs/{number}`, 누락된 원본 조회에는 `/api/evidence/{id}`가 기록됐다. 미등록 주소와 경로 정보가 없는 예전 추적에서는 이 필드를 생략한다. [세 가지 404의 실제 요청과 재현](ops/observability/README.md#re-56-서버-요청의-http-경로)

## Windows 테스트와 검증 범위

루트에서 PowerShell 7.5 이상으로 변경한 경로의 명령을 실행한다. 브라우저 검증에는 설치된 Windows Chrome 또는 Edge가 필요하다. `--smoke`도 기동 때와 같은 목록·보고서를 대조하고, 보고서의 요약 모드가 요청한 AI 설정과 일치하는지 확인한 뒤 종료한다.

```powershell
pwsh -NoProfile -File contracts/Test-Contracts.ps1
node --test --test-concurrency=1 (Get-ChildItem frontend/test -File -Filter '*.test.mjs').FullName
py -3 -m unittest discover -s backend/tests -v
py -3 -m unittest discover -s ai-server/tests -v
py -3 ops/run_demo.py --smoke
py -3 ops/run_demo.py --without-ai --smoke
```

제품 `be0f0f9`의 Windows 기동 검증에서 이력 2,056건을 저장한 DB의 첫 PR 목록 응답은 229바이트였다. 별도 DB에서 두 GET 사이에 결제 통과가 수집되자 콘솔과 보고서는 모두 `reviewable`을 표시했고 이력은 9건이었다. 재현할 때는 `launcher-review.py`의 `--output`에 새 파일 경로를 지정한다. [기동 검증 재현 명령](ops/VERIFY.md#re-46-데모-기동-안내의-pr과-보고서-판정) · [요청·콘솔 원본](ops/evidence/product/launcher-review-after.json)

첫 화면의 PNG 2장과 WebM(743,887바이트)은 제품 `ee574a57d4a5041a36ebbf36d148c7bcf285d051`을 Windows에서 검증할 때 보관한 원본과 바이트가 일치한다. 전체 시나리오 38개가 통과했고 실패·스킵·미실행은 각각 0개였다. 실제 HTTP 응답 68건이 스키마에 맞았고, 별도 Chrome에서 60.4초 영상의 168프레임을 끝까지 재생했다. [전체 실행과 파일 SHA-256](ops/evidence/product/re57-ee574a5-windows/result.json) · [HTTP 응답 원본](ops/evidence/product/re57-ee574a5-windows/http.jsonl) · [영상 재생 기록](ops/evidence/product/re57-ee574a5-windows/replay.json)

<details>
<summary>이전 제품 커밋의 Windows 검증 기록</summary>

| 검증한 범위 | 제품 SHA | 통과 / 실패 / 스킵 / 미실행 | 근거 |
| --- | --- | --- | --- |
| PR 42 전체 여정·조건부 재실행·정책·기동·녹화 (RE-54) | `eef3a7d45e5909dcd8df6a3658f32a80976cdc50` | 38 / 0 / 0 / 0 | [실행·캡처 해시](ops/evidence/product/re54-eef3a7d-windows/result.json) · [스키마로 검증한 HTTP 68건(직접 64건·Chrome 4건)](ops/evidence/product/re54-eef3a7d-windows/http.jsonl) · [영상 167프레임 재생·SHA-256](ops/evidence/product/re54-eef3a7d-windows/replay.json) |
| PR 42 전체 여정·정책·기동·녹화 (RE-51) | `33443d79df94e49b8a9e212917aa898d1367c045` | 38 / 0 / 0 / 0 | [실행·캡처 해시](ops/evidence/product/browser-contracts-current/result.json) · [HTTP 66건(Chrome의 검사·상세 보고서 본문 2건 포함)](ops/evidence/product/browser-contracts-current/http.jsonl) · [영상 167프레임 재생](ops/evidence/product/browser-contracts-current/replay.json) |
| 이전 제품의 PR 42 여정 대조 (RE-51, 녹화·재생 제외) | `2d7609d355df4250ed5c041a60e9d41c12b82331` | 17 / 0 / 2 / 0 | [녹화 시작·재생 스킵 기록](ops/evidence/product/browser-contracts-legacy/result.json) |
| PR 42 보드·원본·재실행, AI 중단·복구, 정책·계약, 기동·영상 (RE-02~04 당시 전체) | `2d7609d355df4250ed5c041a60e9d41c12b82331` | 38 / 0 / 0 / 0 | [당시 캡처 해시와 결과](ops/evidence/product/2d7609d-windows/result.json) · [당시 영상 재생 기록](ops/evidence/product/2d7609d-windows/replay.json) · [당시 재현 절차](ops/VERIFY.md#영상과-재현) |
| PR 42 필터 주소 전달 (RE-40, 준비·제품 경로·정리) | `d525c6d74bd56f89a9ede4c3244834b4b64893ff` | 3 / 0 / 0 / 0 | [송신·수신 결과](ops/evidence/product/check-filter-link-after/result.json) |
| PR 42 빈 목록에서 필터 해제 (RE-44, 준비·해제·정리) | `be05e3ff7712999401c49619e5f21709d06415be` | 3 / 0 / 0 / 0 | [해제 전후 행·요청·이력](ops/evidence/product/check-filter-reset-after.json) |
| PR 42 보고서 판정과 요약 문구 (RE-41, 백엔드 조합별 1회) | `5fecb5daddaee4c32c12a9b1b2c12a684aeaa020` | 2 / 0 / 0 / 0 | [제품 백엔드 결과](ops/evidence/product/handoff-citations/re41-5fecb5d-current/result.json) · [이전 백엔드 결과](ops/evidence/product/handoff-citations/re41-5fecb5d-previous-backend/result.json) |
| PR 42 상세 보고서의 검사별 인용과 저장 파일 (RE-47, 백엔드 조합별 1회) | `177e73d62fd83fb3df9d11ffbe60374e52af35dd` | 2 / 0 / 0 / 0 | [제품 백엔드 결과](ops/evidence/product/handoff-citations/re47-177e73d-current/result.json) · [이전 백엔드 결과](ops/evidence/product/handoff-citations/re47-177e73d-previous-backend/result.json) |
| PR 42 결제 원본과 요약의 ‘통과’ 문구 대조 (RE-52, 백엔드 조합별 1회) | `54761cb1968b501c30def6115b507b3bda006dc4` | 2 / 0 / 0 / 0 | [제품 백엔드 결과](ops/evidence/product/handoff-citations/re52-54761cb-current/result.json) · [이전 백엔드 결과](ops/evidence/product/handoff-citations/re52-54761cb-previous-backend/result.json) |
| PR 42 보고서의 다음 단계 여섯 줄과 결제 원본 열기 (RE-49, 브라우저 인수 1회) | `359c52e28bd0517da9d6130b5ca06a4a3acdbefe` | 1 / 0 / 0 / 0 | [결제 원본 GET 1건·Esc 초점 복귀](ops/evidence/product/next-step-sources-after/result.json) · [Windows 재현 명령](ops/VERIFY.md#re-49-다음-단계에서-결제-검사-원본-열기) |
| PR 42 큰 순번의 이력과 원본 선택 (RE-42, 독립 인수 1회) | `daa9655a38d795d847254ca6e1c9bbaf226c7a2a` | 1 / 0 / 0 / 0 | [이력 행과 원본 요청](ops/evidence/product/history-ranks-after.json) |
| PR 56 계약 검사 수집 (RE-43, 두 회차를 포함한 통합 시나리오 1건) | `04f5c6d562b508036f591e7459ac83c9fa3f9bf9` | 1 / 0 / 0 / 0 | [두 회차의 집계·보드·원본](ops/evidence/ci-to-board/diagnostic-streams-after.json) (증빙 커밋 `a4e51ab`) |
| PR 57 계약 스킵·통과와 첫 묶음 재전송 (RE-48, HTTP 인수 1회) | `f716c6dfe95c982b65153b147b3696715a13c7be` | 1 / 0 / 0 / 0 | [두 회차의 원본·판정과 재전송 기록](ops/evidence/ci-to-board/explicit-skip-after.json) |

RE-41에서 제품 백엔드의 일반 HTTP 응답은 요약 미제공이었고, 이전 백엔드(`e96125e`)의 일반 응답에는 ‘검토 가능’ 문구가 1건 남았다. 두 조합 모두 Windows 화면과 다운로드한 보고서(각 1,080바이트)에서 이 문구는 0건이었다. [HTTP 응답과 다운로드 원본](ops/VERIFY.md#re-41-보고서의-보류-판정과-요약-문구)

</details>

보관 영상은 `node tests/e2e/replay_recording.mjs ops/evidence/product/re57-ee574a5-windows/windows-pr42.webm`으로 재생한다. 다시 녹화할 때는 검증한 제품 커밋을 지정한다. `run_product.mjs`는 Git과 Windows 기본 tar를 사용하며, `--output`을 생략하면 실행 시각별 새 폴더에 기록한다. [두 프로필·녹화·재생 재현 절차](ops/VERIFY.md#re-57-두-담당자가-공유한-검사-화면의-필수-통과-수) · [RE-54 보고서·검사 재실행과 녹화 재현 명령](ops/VERIFY.md#re-54-검사와-보고서-재실행의-http-응답과-이력) · [RE-51의 두 실행과 Chrome 응답 대조 명령](ops/VERIFY.md#re-51-기본-여정에서-chrome이-받은-검사보고서-응답)

<details>
<summary>제품 커밋별 Windows 재현 명령</summary>

```powershell
$product = 'ee574a57d4a5041a36ebbf36d148c7bcf285d051'
$results = [IO.Directory]::CreateTempSubdirectory('qa-relay-required-count-').FullName
node tests/e2e/multiple-pr.mjs --target $product --filter-link after --required-count --output (Join-Path $results 'two-profiles')
node tests/e2e/run_product.mjs --suite all --record --target $product --rerun-response after --output (Join-Path $results 'windows')
node tests/e2e/replay_recording.mjs (Join-Path $results 'windows/windows-pr42.webm')

node tests/e2e/multiple-pr.mjs --target d525c6d74bd56f89a9ede4c3244834b4b64893ff --filter-link after
node tests/e2e/handoff-citations.mjs --target 5fecb5daddaee4c32c12a9b1b2c12a684aeaa020 --review-statement after
node tests/e2e/handoff-citations.mjs --target 5fecb5daddaee4c32c12a9b1b2c12a684aeaa020 --review-statement after --backend-target e96125e086d8ccad4558564df397f7ac61db5df7
node tests/e2e/multiple-pr.mjs --target be05e3ff7712999401c49619e5f21709d06415be --filter-reset after
node tests/e2e/evidence-switch.mjs --target daa9655a38d795d847254ca6e1c9bbaf226c7a2a --history-ranks after
py -3 tests/e2e/ci-diagnostic-streams.py --target 04f5c6d562b508036f591e7459ac83c9fa3f9bf9 --fixture-target c7c3b09dfbafa14a8d9cd594eef888e11d3ce4f1 --phase after
```

</details>

위 기록은 Windows에서 합성 입력으로 확인한 결과다. 호스팅 CI, 실제 모델 호출·평가, 외부 게시·배포는 미실행이다. [프로젝트 상태](STATE.md) · [운영 인계](ops/HANDOFF.md)
