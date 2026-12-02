# Windows 제품 통합 검증

**RE-02·03·04의 로컬 인수 검사 38개가 모두 통과했다.** 합성 PR 42는 필수 통과 1/2로 시작했고, 같은 SHA의 결제 검사 2차 원본을 받은 뒤 2/2로 검토 가능해졌다. 선택 검사 실패는 계속 표시됐다. [실행 집계·파일 해시](evidence/product/2d7609d-windows/result.json) · [60.5초 실제 시연](evidence/product/2d7609d-windows/windows-pr42.webm)

## 어느 빌드에서 확인했나

| 항목 | 최종 실행 |
| --- | --- |
| 검증한 제품 커밋 | `2d7609d355df4250ed5c041a60e9d41c12b82331` |
| 재현 검증기 | `git rev-parse HEAD:tests/e2e`로 대조할 Git 트리 `fb5a290e14dbf5e8ecd88b255afe432614e9888a` |
| 합성 PR 42의 대상 / 이전 SHA | `2222222222222222222222222222222222222222` / `1111111111111111111111111111111111111111` |
| 제품 검증 | 2026-12-02 04:06:09.828–04:07:28.364 KST, 78.536초 |
| 환경 | Win32NT 10.0.26200, PowerShell 7.7.0, Python 3.12.10, Node 26.13.1, Windows Chrome 158.0.8127.37 헤드리스 |
| 기본 시나리오 | 프론트 65485, 백엔드 65486, AI 65487. 세 프로세스의 루프백 리스너 PID와 health를 대조 |
| 정책 시나리오 | 55759 / 55760 / 55761, 별도 SQLite와 합성 증빙 사본. 이전 SHA만 있는 시작 상태를 위해 임시 시드에서 현재 결제 이벤트 1건을 제외 |
| 수행 주체 | Orca 독립 검증 워커 `task_38e64d9d409a` / `ctx_3710f39cc4af`. 사용자가 허용한 로컬 합성 시험이고, 검토 가능 여부는 백엔드가 계산 |

검증기는 로컬 Git 커밋에서 서비스·계약·데모 실행기를 추출한다. Windows 임시 폴더에 실행별 DB, 증빙 사본, 브라우저 프로필을 두고 로그인 없이 실행한다. 종료 시 직접 시작한 PID 트리를 정리하고 해당 포트의 재바인딩을 확인한다. 테스트 출력과 캡처는 유지한다.

## 결과와 사용자 경로

| 검증 그룹 | 통과 | 실패 | 스킵 | 미실행 |
| --- | ---: | ---: | ---: | ---: |
| 세 서비스, 사용자 화면, AI 복구, 실제 영상 | 18 | 0 | 0 | 0 |
| 정책 실패 분기, 이벤트 수집, 원본·백엔드 복구 | 17 | 0 | 0 | 0 |
| 데모 실행기 `--smoke`, `--without-ai --smoke` | 2 | 0 | 0 | 0 |
| 실제 응답의 계약 검증 | 1 | 0 | 0 | 0 |
| **합계** | **38** | **0** | **0** | **0** |

| PR 42에서 확인한 단계 | 관찰 결과 |
| --- | --- |
| 초기 검사 결과 | 필수 `unit-tests` 통과, `checkout-flow` 환경 차단. 선택 `report-format` 실패, `accessibility` 스킵, `browser-compat` 미실행, `visual` 진행 중, `coverage` 미확인. 현재 7행에 7가지 상태가 각각 1회 보인다. [초기 보드](evidence/product/2d7609d-windows/windows-initial.png) |
| 원본·키보드 | 첫 Tab의 ‘본문으로 이동’을 Enter로 연 뒤 Tab 8회로 결제 원본에 도달했다. Enter로 상세를 열자 닫기 버튼에 포커스가 갔고 Escape로 원래 링크에 복귀했다. ‘원본 JSON 열기’에서 `ev-checkout-blocked`와 `executed=false`를 읽었다. [원본 상세](evidence/product/2d7609d-windows/windows-keyboard-source.png) |
| 이전 회차와 보고서 | 초기 이력 8건에 이전 SHA 결제 통과와 현재 SHA 환경 차단이 함께 보인다. 보고서의 결과 SHA, 생성 UTC, 검사 범위 7개, 미확인 5개, 현재 원본 링크 7개를 실제 응답과 대조했다. 데모 요약의 인용 7개가 모두 그 원본에 있었다. [이력](evidence/product/2d7609d-windows/windows-initial-history.png) · [초기 보고서](evidence/product/2d7609d-windows/windows-initial-report.png) |
| 같은 SHA 재실행 | 결제 2차가 통과해 검토 가능, 선택 `report-format`은 실패. 이력은 8→9건, 두 번째 버튼 클릭 후 9건이었다. 보고서 미확인 항목은 5→4개로 줄었다. [검토 가능 화면](evidence/product/2d7609d-windows/windows-reviewable.png) · [재실행 이력](evidence/product/2d7609d-windows/windows-rerun-history.png) · [재실행 보고서](evidence/product/2d7609d-windows/windows-rerun-report.png) |
| AI 실제 종료와 복구 | AI 종료 후 리스너가 사라졌고 `summaryMode=unavailable`, `summary=null`이었다. 보드·이력 9건, 보고서 범위·미확인·링크, 원본 7건의 JSON 내용이 중단 전과 같았다. 사용자가 보고서에서 통과 원본을 열 수 있었다. 새 PID의 AI를 기동하자 같은 근거로 동일한 데모 요약이 복구됐다. [AI 중단 중 보고서](evidence/product/2d7609d-windows/windows-ai-stopped.png) |
| 좁은 화면 | Windows에서 320×740 CSS px로 줄였을 때 세로 스크롤바가 15px를 차지했다. 문서 너비와 가용 너비가 모두 305px로 가로 넘침이 0px였다. PR 선택과 7행을 확인했다. [320px 전체 화면](evidence/product/2d7609d-windows/windows-narrow.png) |

## 통과로 오판하지 않는 조건

아래 **9건 중 잘못된 검토 가능은 0건**이었다. 각 관찰의 판정·상태·사유·시도·증빙 ID는 실행 집계의 `nonpassingReviewCases`에 있다. 정책 테스트는 정상 수집 HTTP 경로를 사용하고, 원본 소실은 전용 폴더에서 파일을 잠시 옮겨 재현한다.

| 입력 | 결제 검사에서 확인한 결과 |
| --- | --- |
| 이전 SHA의 통과만 있고 현재 이벤트가 없음 | `not_run / missing_event`, 시도·원본·링크 null |
| 검토 가능이던 필수 원본 파일 소실 | `unknown / evidence_missing`, 직접 조회 404, 보고서 인용 제외, 이력 보존. 같은 파일 복구 후 새 이벤트 없이 검토 가능 |
| 필수 스킵 | `skipped / observed`, 화면에 필수·건너뜀·검토 보류 표시. [필수 스킵 화면](evidence/product/2d7609d-windows/windows-required-skip.png) |
| 나중에 도착한 통과 3건 | 낮은 시도, 같은 시도의 낮은 순번, 이전 SHA의 높은 시도를 각각 수락했다. 관찰 시각도 더 늦었지만 대상의 4차·순번 3 스킵이 최신으로 유지됨 |
| 명시적 미실행 | `not_run / observed` |
| 통과를 제출했지만 원본이 `executed=false` | `unknown / not_executed` |
| 상위 작업만 성공 | `unknown / not_check_result`, 현재 행의 증빙 ID와 링크 null |

8차 개별 실행·통과 원본으로 복구된 뒤 같은 이벤트를 총 3회 전달했다. 첫 응답은 201 accepted, 재전송 두 응답은 200 duplicate였다. 이 이벤트의 이력은 1건이고 추가 반영은 0/2건이다. 같은 ID에 다른 내용을 보내자 409였다. 이후 백엔드 종료 중 프론트 조회는 502, 같은 DB로 기동한 후 원래 보드와 이력 16건이 복구됐다. [실제 HTTP 요청·응답 원본](evidence/product/2d7609d-windows/http.jsonl)

프론트 프록시를 거친 보드·수집·보고서·원본 응답, AI에 직접 요청한 요약 응답을 `contracts/v1.schema.json`의 해당 정의로 확인했다. PrList 1, Board 21, Handoff 5, Evidence 23, SummaryOutput 1, EventReceipt 10, Error 3으로 **64/64건**이 일치했다. Health는 서비스 준비 단계에서 따로 확인했다.

## 화면 표시와 HTTP 시간

최종 실행의 첫 재실행 클릭은 **19:06:37.112 UTC**였다. 검토 가능 DOM은 **19:06:37.154**, 보고서 DOM은 **19:06:37.332**에 관찰했다. Chrome의 실제 입력 이벤트와 가시 DOM의 `requestAnimationFrame` 시각을 `performance.timeOrigin + performance.now()`로 비교했다. 검토 가능을 확인한 직후 보고서 링크를 눌렀다. 보고서 관찰에는 20ms 간격의 DOM 확인과 프레임 대기가 포함된다.

| 측정 구간 | 최초 완전 표본 | 최종 실행 표본 |
| --- | ---: | ---: |
| 재실행 클릭 → 검토 가능 DOM | 49.0ms | 42.2ms |
| 같은 클릭 → 보고서 DOM | 226.3ms | 220.5ms |
| 보고서 링크 클릭 → 보고서 DOM | 152.9ms | 149.5ms |

각 열은 새 DB와 1440×1000 Windows Chrome에서 얻은 한 번의 관찰이다. 초기 예비 클릭은 새 문서에서 보고서 시각을 확보하지 못해 미측정으로 남겼다. 첫 완전 표본은 18:59:54.381 UTC에 시작했다. [예비 실행과 계측 보정 기록](evidence/product/measurement-history.json)

HTTP 왕복은 검증 클라이언트의 전송 시작부터 JSON 본문을 다 읽을 때까지다. AI 정상 상태의 프론트 경유 보고서 조회는 초기 22.9ms, 재실행 후 29.4ms, AI 중단 중 1,014.4ms, 복구 후 24.4ms였다. 각 조건에서 1회 측정했고 AI 연결 제한은 1,000ms였다. 별도 정책 DB의 재실행 POST는 23.4ms였다. 다음 지연 측정 후보는 AI 중단 중 보고서 응답 시간의 반복 분포다.

## 영상과 재현

시연은 Windows Chrome의 실제 제품 탭에서 캡처한 무음 VP8 WebM이다. 화면 갱신 67회, 1152×800, 60.5초를 기록했다. **영상 단독 재검증**은 같은 제품 커밋의 저장 파일을 새 프로필에서 2026-12-02 04:08:56.692–04:09:01.384 KST에 16배속으로 끝까지 재생했다. 파일 SHA-256이 제품 실행 기록과 같았고 169프레임을 디코드했다. [영상 파일](evidence/product/2d7609d-windows/windows-pr42.webm) · [재생 SHA·시각·측정값](evidence/product/2d7609d-windows/replay.json)

다음 명령은 저장소 루트의 Windows PowerShell에서 실행한다. 설치된 Node, Python 3, PowerShell 7.5 이상, Git, Windows 기본 tar와 Chrome 또는 Edge를 사용한다. 녹화를 생략하면 영상 시작·재생 검사 2개는 스킵으로 표시한다. 새 검증은 기본적으로 `ops/evidence/product/<UTC 시각>/`에 기록한다.

```powershell
$target = '2d7609d355df4250ed5c041a60e9d41c12b82331'
node tests/e2e/run_product.mjs --target $target --record
```

특정 증상만 재현하려면 `--suite product`(보드·AI 복구), `--suite policy`(정책·원본·재전송), `--suite smoke`(실제 데모 실행기 두 모드)를 붙인다. 실행기 두 모드는 서로 다른 임시 DB에서 각각 종료 코드 0으로 끝났다. 영상이나 보관된 응답만 다시 확인할 때는 다음 명령을 사용한다.

```powershell
$proof = 'ops/evidence/product/2d7609d-windows'
node tests/e2e/replay_recording.mjs "$proof/windows-pr42.webm"
pwsh -NoProfile -File tests/e2e/Test-LiveContracts.ps1 -Trace "$proof/http.jsonl" -Schema contracts/v1.schema.json
```

## 수정 위치

| 바꿀 내용 | 검토할 파일 |
| --- | --- |
| 대상 커밋, 검사 순서, 실패·미실행 집계, 유한 실행 | [통합 실행기](../tests/e2e/run_product.mjs) |
| 서비스·포트·임시 DB 준비와 종료, HTTP 원본, 스키마 대조 | [프로세스와 HTTP](../tests/e2e/local-product.mjs) · [계약 검증](../tests/e2e/Test-LiveContracts.ps1) |
| 초기 보고서와 AI 중단 복구, 합성 이벤트 순서·재전송·원본 소실 | [실제 API 확인](../tests/e2e/live-api.mjs) · [정책 시나리오](../tests/e2e/policy-journey.mjs) |
| 사용자 동작·기대값·표시 시각, 격리 브라우저 입력과 캡처 | [보드 사용 경로](../tests/e2e/board-journey.mjs) · [Windows 브라우저](../tests/e2e/windows-browser.mjs) |
| 제품 탭 프레임 녹화와 디코딩, 저장 영상 단독 재생 | [녹화](../tests/e2e/live-recording.mjs) · [독립 재생](../tests/e2e/replay_recording.mjs) |

실 CI·실제 모델·외부 관측 대시보드·배포는 이번 검증 범위 밖이며 미실행이다. [승인 후 운영 인계](HANDOFF.md)

## RE-10 두 PR 전환과 재실행 격리

제품 `cdd5aae2474b6343a81edfae98b95d6998248036`을 2026-12-02 04:25:13–04:25:21 KST에 확인했다. Windows 10.0.26200(Win32NT), Chrome 158.0.8127.37, Node 26.13.1, Python 3.12.10에서 실제 프론트·백엔드·결정론적 AI 프로세스와 새 SQLite를 사용했다. `QA_ADDITIONAL_DEMOS_DIR=contracts/examples/additional-pr`에서 두 PR은 대상 SHA `2222222222222222222222222222222222222222`와 `checkout-flow` 검사 ID를 공유한다. **준비·종료 포함 9개 통과, 실패·스킵·미실행 0개, 8.230초**였다. [단계별 기록](evidence/product/multiple-pr/result.json)

| 실제 조작 | PR 42 | PR 43 |
| --- | --- | --- |
| 데스크톱에서 42 → 43 링크 선택 | 필수 결제 환경 차단·보류, 이력 8 | 필수 결제 통과·검토 가능, 이력 1 |
| 43 재실행 후 320px 화면 PR 선택기에서 ↑로 42 복귀 | 초기 보드 그대로, 이력 8 | 필수 결제 2차 실패·보류, 이력 2 |
| 42 재실행 두 번 후 43 재방문 | 검토 가능, 이력 9 | 실패·보류 유지, 이력 2 |

브라우저에서 관찰한 재실행 POST의 PR 번호는 43, 42, 42였다. 보드와 이력은 계약 이벤트와 대조했고 보고서 인용 원본 24회 조회에서 PR 번호·SHA·검사·원본 ID 불일치가 0건이었다. 같은 시간에 추가 PR 설정을 끈 별도 DB에서는 42만 처음 상태로 열렸고 이력은 8건, 43 직접 조회는 404였다. 두 PR DB의 이력은 계속 9/2건이었다. 프론트 경유 HTTP 응답 49건이 해당 계약 스키마와 일치했다. [PR 43 실패 보고서 화면](evidence/product/multiple-pr/windows-pr43-failed.png) · [HTTP 원본](evidence/product/multiple-pr/responses.jsonl)

다음 명령은 RE-10만 재현한다. 첫 예비 실행에서 제품 단계 8개가 통과했지만 종료 응답 전에 Chrome 연결이 닫혀 검증기가 오류를 기록했다. 최종 실행은 Chrome 종료 코드 0과 서비스 포트 반환까지 확인했다.

```powershell
node tests/e2e/multiple-pr.mjs --target cdd5aae
pwsh -NoProfile -File tests/e2e/Test-LiveContracts.ps1 -Trace ops/evidence/product/multiple-pr/responses.jsonl -Schema contracts/v1.schema.json
```

## RE-12 보드와 보고서 조회 사이에 검사 이벤트가 들어오는 경우

Windows Chrome이 보드를 읽은 뒤 보고서를 요청하면 로컬 중계기가 그 사이에 합성 이벤트 한 건을 백엔드에 실제 수집하고 보고서 요청을 전달한다. 스킵·통과·실패를 새 시도로 차례로 제출하며 마지막 시도에는 AI 프로세스를 중단한다. 각 보고서가 표시한 원본과 상단의 UTC 관찰 시각·검토 상태를 함께 대조한다.

```powershell
node tests/e2e/handoff-change.mjs --target 898df46 --legacy
node tests/e2e/handoff-change.mjs --target 1c6c121
```

기존 프론트에서는 보드의 10:06과 다른 시도의 11:45 원본이 함께 표시됐다. 수정한 프론트와 이전 백엔드에서는 3/3개가 최신 시각으로 표시됐고, 보드를 한 번 더 조회해 보고서와 일치하는지 확인했다. [수정 전](evidence/product/handoff-freshness-before.json) · [이전 서버와의 검증](evidence/product/handoff-freshness-legacy.json)

통합 제품 `1c6c121`에서는 Windows Chrome이 11:42 UTC 스킵·검토 보류, 11:43 통과·검토 가능, AI 종료 중 11:44 실패·검토 보류를 표시했다. 3/3개 모두 원본, 검토 상태와 표시 시각이 일치했고 보드·보고서를 각 한 번만 조회했다. 실패·스킵·미실행은 각각 0개다. [사례별 관측](evidence/product/handoff-freshness-after.json)

## RE-14 로컬 재실행 뒤 보이는 이벤트 수

Windows 브라우저에서 Tab으로 버튼을 선택하고 Space로 재실행한다. 새 SQLite에서 PR 42의 첫 재실행, 같은 버튼을 다시 누르는 경우, 재실행 이벤트가 없는 PR 44를 차례로 확인한다. 키보드 초점·상태 알림·브라우저의 API 요청과 서버 이력을 함께 기록한다.

```powershell
node tests/e2e/rerun-feedback.mjs --target ab6605e --baseline
node tests/e2e/rerun-feedback.mjs --target b1904ff
```

수정 전에는 이력이 8→9, 9→9, 0→0으로 바뀌는 세 경우가 같은 문구를 표시했다. 각 조작에 POST가 한 번 있었고 키보드 초점은 버튼에 유지됐다. [기준 결과](evidence/product/rerun-feedback-before.json)

통합 제품 `b1904ff`에서 신규·전체 건수는 각각 1/9, 0/9, 0/0이었다. 실제 새 이벤트가 없는 두 경우도 전체 이력 수로 구분됐다. 세 조작 모두 재실행 POST 한 번으로 알림을 표시했고 버튼 초점과 `role=status`를 유지했다. [세 알림과 요청](evidence/product/rerun-feedback-after.json)

## RE-15 필수 검사와 개별 원본의 관찰 시각

Windows에서 PR 42의 필수 결제 검사에 새 시도 4건을 차례대로 넣고 프론트 주소에서 보드, 보고서와 원본을 조회했다. `7dc5d12`에서는 65분 차이와 1µs 차이가 모두 검토 가능이었고 두 원본을 AI 요약이 인용했다. `f39c3ab`에서는 두 건 모두 미확인·검토 보류였고 잘못된 인용은 0건이었다. 이력에서 제출 시각과 원본을 계속 읽을 수 있었다. 같은 순간의 .125Z와 .125000Z, 그 다음 정상 시도는 통과했다. [수정 전](evidence/product/evidence-time-before.json) · [수정 후](evidence/product/evidence-time-after.json)

```powershell
py -3 -m unittest discover -s backend/tests -k observation_time -v
py -3 ops/ci/test_import_observed_at.py
```

로컬 CI 가져오기 CLI의 기존 11개 회귀와 시각 집중 4개가 통과했다. 통합 제품 `64e5e10`에서도 1µs 차이는 처음부터 거절돼 원본·이력 0건이었고, 같은 순간을 .544000Z와 .544Z로 적은 경우에는 원본 1건과 이력 1건이 생겨 검토 가능으로 표시됐다. [가져오기 수정 전](evidence/ci-to-board/time-before.json) · [통합 CLI 결과](evidence/ci-to-board/time-integrated.json)

## RE-16 여러 회차가 쌓인 검사 이력

Windows Chrome에서 새 합성 PR 45의 12개 검사에 각각 24개의 이벤트를 넣고, 390px 화면에서 검사별 행 수와 문서 높이를 읽는다. 각 검사의 앞선 6회는 이전 SHA다. 수정 전 보드의 288건이 모두 첫 화면의 DOM에 만들어졌고 문서 높이는 54,019px였다. [측정 조건과 행 수](evidence/product/long-history-before.json)

```powershell
node tests/e2e/long-history.mjs --target b26ab88 --baseline
node tests/e2e/long-history.mjs --target 7791843
```

통합 제품 `7791843`에서 첫 화면은 검사당 5행·전체 60행, 문서 높이는 12,808px로 줄었다. Tab과 Space로 첫 검사만 24행까지 열었고, 다시 줄이면 초점이 버튼에 남고 총 60행으로 돌아왔다. 세 번의 펼침·줄이기에서 API 요청은 0건이었다. 이전 SHA의 1차 실패를 선택했을 때만 원본을 한 번 가져왔다. [통합 원시 결과](evidence/product/long-history-after.json) · [390px 화면](../frontend/evidence/history/preview-390.png) · [이전 SHA 실패 원본](../frontend/evidence/history/evidence-390.png)

## RE-17 같은 검사 이벤트 재전송

로컬 수집기 원본 파일을 그대로 두고 이벤트 시각만 .544000Z와 .544Z로 바꿔 두 번 가져왔다. `29da027`에서 첫 요청은 수락, 두 번째는 중복이었다. 이력 1건·최초 시각 문자열·원본 파일 해시는 보존됐다. 같은 ID에서 실제 시각이 1µs 다른 요청은 409였다. [기존 충돌](evidence/ci-to-board/replay-time-before.json) · [수정 후 영수증](evidence/ci-to-board/replay-time-after.json)

```powershell
py -3 -m unittest discover -s backend/tests -p test_event_replay_time.py -v
```

## RE-18 새 계약 검사에서 보고서 인용과 원본 JSON까지

**제품 `29da02762f60615880101371889f83faaa816c8e`에서 새로 실행한 계약 검사 172개가 통과했고 실패·스킵은 0개였다.** 2026-12-02 05:24:18–05:24:28 KST에 Win32NT 10.0.26200, Chrome 158.0.8127.37(1440×1000), Node 26.13.1, Python 3.12.10, PowerShell 7.7.0에서 측정했다. 로컬 합성(synthetic local) PR 44의 대상 SHA와 필수 검사 `contracts`를 수집 전에 지정했다. 새 SQLite와 원본 폴더, 격리 브라우저 프로필, 실제 프론트·백엔드·데모 AI 프로세스를 사용했다. [수집기 실행 기록](evidence/product/ci-handoff/bundles/a6b5746e111a4b538c5caf5516cc247e/run.json) · [단계별 검증 결과](evidence/product/ci-handoff/result.json)

Chrome 큐에서 PR 42 다음의 PR 44를 선택하자 필수 검사 1개가 미실행·검토 보류로 표시됐다. 첫 영수증은 `accepted`였고, 새로고침 후 `contracts` 1차가 통과·검토 가능으로 바뀌었다. 보고서의 데모 요약 인용을 클릭하고 ‘원본 JSON 열기’를 누르자 수집기 파일과 같은 PR·전체 SHA·검사명·시도·순번·상태·관찰 시각·증빙 ID·172개 실행 메시지가 표시됐다. 관찰 시각은 `2026-12-01T20:24:23.896Z`였다. [초기 보류 화면](evidence/product/ci-handoff/windows-pr44-initial.png) · [보고서 인용에서 연 원본](evidence/product/ci-handoff/windows-pr44-source.png) · [해당 JSON](evidence/product/ci-handoff/bundles/a6b5746e111a4b538c5caf5516cc247e/evidence/ev-a6b5746e111a4b538c5caf5516cc247e.json)

| 도달한 단계 | 시작부터 누적 | 해당 조작에서 표시·응답까지 |
| --- | ---: | ---: |
| 세 서비스와 Chrome 준비 | 3,176.9 ms | — |
| PR 44의 초기 보류 화면 | 3,523.4 ms | — |
| 새 수집기 명령 종료 | 5,745.3 ms | 1,921.2 ms (수집기 내부 1,610 ms) |
| 가져오기 수락 영수증 | 6,720.0 ms | 966.2 ms |
| 새로고침 후 검토 가능 표시 | 6,839.4 ms | 116.0 ms |
| 보고서 탭 클릭 후 인용 표시 | 6,995.5 ms | 155.0 ms |
| 인용 클릭 후 원본 상세 표시 | 7,044.4 ms | 45.2 ms |
| ‘원본 JSON 열기’ 후 본문 표시 | **7,296.4 ms** | 55.9 ms |

N=1이며 실행기 시작부터 Node 단조시계로 측정했다. 누적값은 서비스 준비, 실제 Chrome 입력과 가시 DOM 확인, 화면 캡처 시간을 포함한다. **수집기 호출부터 JSON 본문까지는 3,472.3 ms**였다. 재전송 영수증은 `duplicate`였고 Chrome 이력에서 PR 44는 1건, PR 42는 처음과 같은 8개 이벤트였다. 준비 1개·제품 8개·정리 1개가 통과했고 각 그룹의 실패·스킵·미실행은 0개였다. Chrome 종료 코드 0 및 격리 포트 3개의 반환을 확인했다. 실 CI·외부 모델은 미실행이다. [첫 영수증](evidence/product/ci-handoff/receipts/first.json) · [재전송 영수증](evidence/product/ci-handoff/receipts/replay.json)

저장소 루트의 Windows PowerShell에서 다음 명령으로 같은 제품을 새로 검사한다. 실행기는 로컬 임시 체크아웃에서 `py -3 ops/ci/collect_contract_evidence.py --pr-number 44 --attempt 1`에 새 출력 경로를 주고, 생성된 묶음으로 `import_ci_bundle.py`를 두 번 호출한다. 기본 출력은 `tests/e2e/.qa-relay/ci-handoff-*`이며 각 실행의 경로를 출력한다. [보존한 증빙과 재현 명령](evidence/product/ci-handoff/README.md)

```powershell
node tests/e2e/ci-handoff.mjs --target 29da02762f60615880101371889f83faaa816c8e
```

## RE-19 인수인계 보고서의 검사별 원본

통합 제품 `7f0863a`에서 로컬 AI를 끄고 합성 PR 46 보고서를 열었다. 필수 단위 검사는 통과, 필수 결제 검사와 선택 보고서 검사는 실패였다. 390px 화면에서 필수 실패가 어느 검사인지 원본을 열기 전에 식별하고 그 원본 `ev-1bd52`만 조회했다. 이전 화면에서 표시 순서로 원본을 두 번 열었던 시나리오다. 같은 프론트와 이전 백엔드 `29da027`을 조합했을 때에는 일반 보고서와 원본이 열리고 같은 PR의 검사 보드로 이동해 실패를 확인했다. [이전 화면](evidence/product/handoff-checks-before.json) · [통합 측정](evidence/product/handoff-checks-after.json) · [320px 키보드 화면](../frontend/evidence/handoff/checks-320.png)

보고서 조회 중 검사 수집을 완료한 세 경우 모두 새 결과의 기준 시각과 근거를 표시했다. 상세 응답을 쓰면 보드·보고서를 한 번씩 조회한다. 시각 헤더와 상세 응답을 모두 제공하지 않는 이전 서버 조건에서도 세 경우 모두 기존 대조 절차를 통과했다. 새로 생성한 계약 실행이 포함된 PR 44의 수집부터 Chrome 원본 JSON까지도 제품 8단계, 준비·종료 각 1단계를 통과했다.

```powershell
node tests/e2e/handoff-checks.mjs --target 7f0863a
node tests/e2e/handoff-checks.mjs --target 7f0863a --backend-target 29da027
node tests/e2e/handoff-change.mjs --target 7f0863a
node tests/e2e/handoff-change.mjs --target 7f0863a --legacy
node tests/e2e/ci-handoff.mjs --target 7f0863a
```

## RE-21 실패한 계약 검사의 재개 위치

Windows에서 합성 PR 47의 필수 검사 원본을 실제로 열었다. 대상 Git 예제의 보드 초기 판정 한 값만 바꿨고, 검사 152개가 통과한 뒤 `initial review held`가 실패해 종료 코드 1을 반환했다. 보고서는 검토 보류로 유지됐다. AI를 끈 상태에서 원본에 표시된 `contracts/Test-Contracts.ps1:99`와 해당 예제의 실제 확인식을 대조했다. 이후 검사는 미확인이다. 이전 수집기 묶음도 같은 화면에서 실패로 표시되고 원래 메시지를 보존했다. [수집기 증빙](evidence/ci-to-board/failure-location-after/README.md) · [브라우저 검증](evidence/ci-to-board/failure-location-after/windows-report.json) · [원본 화면](evidence/ci-to-board/failure-location-after/windows-pr47-source.png)

재현 명령은 저장된 묶음을 새 SQLite에 가져온다. `--pr-sha`와 `--line`은 격리 Git 예제에서 독립적으로 확인한 값이다.

```powershell
node tests/e2e/ci-failure-source.mjs --target 48bdc96 --bundle ops/evidence/ci-to-board/failure-location-after/bundle --pr-sha 783619937bd3668289205bfbb95ae26fbc9cb188 --line 99
```

## RE-20 연이어 다른 검사 원본 열기

결제 원본의 정상 HTTP 200을 100 ms 늦추고, 앞 원본 닫기와 다음 원본 열기를 Windows Chrome에서 확인했다. 이전 제품은 같은 이벤트 루프 회차에 두 컨트롤을 작동시키면 1,200 ms 뒤에도 로딩 상태였다. 수정 후에는 그 경우와 실제 Escape 후 클릭 모두 선택한 결제 원본과 JSON 링크를 표시했다. [전환 전](evidence/product/source-switch-before.json) · [전환 후](evidence/product/source-switch-after.json)

```powershell
node tests/e2e/evidence-switch.mjs --target 29da027 --baseline
node tests/e2e/evidence-switch.mjs --target bb933af
```

## RE-24 검사 파일이 없는 커밋의 인수인계

Windows에서 같은 두 합성 커밋을 이전 수집기와 제품 `1f92a52`의 수집기로 검사했다. 계약 디렉터리가 없는 커밋은 수집 결과가 0개에서 미실행 묶음 1개가 됐다. 디렉터리에 README만 있는 커밋은 양쪽에서 모두 미실행 묶음 1개였다. 두 경우 모두 수집기 종료 코드는 1이고 검사 집계는 미측정이다. [커밋별 전후 결과](evidence/ci-to-board/absent-suite-after/collector.json)

새 SQLite의 PR 51에 각각 가져왔을 때 필수 `contracts`는 검토 보류였고, 이력에는 원본이 있는 미실행 관찰 한 건이 남았다. 같은 묶음을 다시 보내면 중복 영수증을 반환하고 이력은 한 건이었다. Windows Chrome에서 인수인계 보고서의 원본을 열어 실행 여부, 진입점이 없다는 메시지, 원본 JSON을 대조했다. [디렉터리가 없는 경우](evidence/ci-to-board/absent-suite-after/windows-report.json) · [README만 있는 경우](evidence/ci-to-board/absent-suite-after/windows-readme-only.json) · [Windows 화면](evidence/ci-to-board/absent-suite-after/windows-pr51-source.png)

```powershell
py -3 ops/ci/test_contract_evidence.py -v
node tests/e2e/ci-failure-source.mjs --target 1f92a52 --absent-suite --bundle ops/evidence/ci-to-board/absent-suite-after/bundle --pr-sha 812e98f93b6173d993423c1d36d9f08894c14ab7
node tests/e2e/ci-failure-source.mjs --target 1f92a52 --absent-suite --bundle ops/evidence/ci-to-board/absent-suite-after/readme-only-bundle --pr-sha ba58fb0fdff5e3fa78bf6a98b01718703d34e0b5
```

## RE-23 같은 PR의 대상 커밋 전환

Windows Chrome에서 PR 50의 A(`ed742b7`) 보고서 주소를 저장한 뒤, 같은 SQLite와 백엔드 포트에서 신뢰 대상을 B(`b0ee1c7`)로 바꾸고 필수 검사에 `unit-tests`를 추가했다. 같은 주소를 다시 열자 B는 검사 2개 미실행·검토 보류였다. B의 `contracts` 통과 뒤에 A의 11:00 UTC 통과를 수집해도 B 보고서는 10:10 UTC·검토 보류·B 인용 1건이었다. 뒤늦은 A 원본은 이력에서 열렸고, B의 두 번째 필수 검사가 통과하자 10:20 UTC·검토 가능·B 인용 2건으로 바뀌었다. 저장한 주소는 현재 보고서를 열며 이전 A 보고서를 선택할 링크는 보이지 않았다. [A 보고서](evidence/product/pr-target-change/windows-pr50-a-report.png) · [같은 주소의 B 보고서](evidence/product/pr-target-change/windows-pr50-b-report.png)

**열린 A 탭의 재실행은 B에 반영됐다.** A 탭에서 한 번 클릭한 POST는 HTTP 200을 반환했고, B용으로 준비한 `unit-tests` 2차 실패가 기록됐다. B의 이력은 4→5건, 판정은 검토 가능→보류였지만 A 탭에는 A의 검토 가능 표시와 ‘재실행 결과 미확인’, 현재 보드 다시 조회 링크가 남았다. 예전 탭의 조작을 표시된 SHA에 묶는 동작은 후속 검토 대상이다. [실제 POST·탭 안내·전후 보드](evidence/product/pr-target-change/result.json)

최종 제품 `b0ee1c7f01723f6d682190ecb0708e191da4df8d`에서 1회 실행했다. 준비 2개·제품 5개·별도 관찰 1개·정리 1개가 완료됐고 각 그룹의 실패·스킵·미실행은 0개다. 전체 경과는 6,149.5 ms였다. 다음 명령은 새 임시 DB·격리 Chrome 프로필·로컬 데모 AI로 같은 순서를 재현한다. [환경·시각·원본과 재현 조건](evidence/product/pr-target-change/README.md)

```powershell
node tests/e2e/pr-target-change.mjs --target b0ee1c7f01723f6d682190ecb0708e191da4df8d
```

## RE-25 이전 탭에서 다른 커밋의 재실행 방지

Windows Chrome에서 열린 PR 50의 A(`45b3748`) 탭이 보낸 `expectedHeadSha: A` 요청은 HTTP 412로 끝났다. 화면은 재실행이 적용되지 않았음을 알리고 현재 보드 링크를 표시했다. B(`f3453ed`)는 이력 4건·10:20 UTC·검토 가능을 유지했고, 두 필수 통과 원본의 내용과 파일 해시도 같았다. 사용자가 링크로 B를 확인한 뒤 다시 누르자 `expectedHeadSha: B`를 담은 POST 한 건이 HTTP 200을 받았다. B는 이력 5건·10:30 UTC·검토 보류로 바뀌었고, 현재 `unit-tests` 2차 실패 원본은 `ev-pr50-b-rerun-unit`이었다. [Chrome의 두 요청과 응답](evidence/product/pr-target-guard/integrated/rerun-http.json) · [412 안내 화면](evidence/product/pr-target-guard/integrated/windows-pr50-a-412.png) · [B에서 연 실패 원본](evidence/product/pr-target-guard/integrated/windows-pr50-b-failure-source.png)

같은 프론트와 이전 `b0ee1c7` 백엔드에서는 A 본문 한 건이 400을 받았다. 자동 재전송은 0건이었고 B의 이력 4건과 판정·원본이 보존됐다. 완주한 두 실행에서 준비 8개·제품 4개·정리 4개가 통과했고 실패·스킵·미실행은 0개였다. 첫 계측 시도의 오류 응답 본문 대기 시간 초과와 이후 보완, 기본 RE-23 명령의 호환 결과를 함께 기록했다. [이전 서버의 실제 요청](evidence/product/pr-target-guard/legacy-backend/rerun-http.json) · [환경·집계·재현 명령](evidence/product/pr-target-guard/README.md)

```powershell
$product = 'f3453ed90daa31f25f7bbf44131065e687d12320'
node tests/e2e/pr-target-change.mjs --guard --target $product
node tests/e2e/pr-target-change.mjs --guard --target $product --legacy-backend b0ee1c7f01723f6d682190ecb0708e191da4df8d
```

## RE-28 저장한 A 보고서와 같은 주소의 B 보고서

합성 PR 50에서 A 보고서를 키보드로 저장한 뒤 같은 주소 `/?pr=50&view=handoff`를 다시 열자 B의 현재 판정이 보였다. A는 필수 `contracts` 1차 통과·검토 가능이었다. B는 필수 `contracts` 통과·`unit-tests` 2차 실패로 검토 보류였고, 두 검사 모두 B의 원본을 열었다. 대상 전환 때 같은 SQLite와 백엔드 포트 64603을 사용했다. [A의 저장 버튼](evidence/product/saved-handoff/verified/windows-pr50-a-save.png) · [같은 주소의 B 화면](evidence/product/saved-handoff/verified/windows-pr50-b-current.png) · [B의 보고서 응답](evidence/product/saved-handoff/verified/b-response.json)

Windows Chrome에서 Tab 9회로 **보고서 저장**에 도달했다. Enter 한 번에 신뢰된 버튼 클릭 1회와 다운로드 1건이 발생했다. 파일 완료까지 201.9 ms, 입력부터 완료 후까지 1,215.2 ms를 관찰했다(N=1). 이 구간의 보고서 재조회, 원본 GET, 이벤트·재실행 POST는 모두 0건이었다. [Chrome 키 이벤트·다운로드 시작과 완료·요청 기록](evidence/product/saved-handoff/verified/download.json)

내려받은 파일은 863바이트의 UTF-8 텍스트다. A의 전체 SHA `b80f06cd6c76b96ed8ec8650eacb9d43983ff96a`, 판정 기준 `2026-01-12T10:00:00Z`, 생성 시각 `2026-12-01T22:24:16.565906Z`, 검사와 판정, 데모 요약·다음 단계·인용을 화면이 받은 응답과 대조했다. 파일에서 읽은 `/api/evidence/ev-pr50-a-contracts`를 B 전환 후 열어 PR 50·A SHA의 개별 원본 JSON을 확인했다. 세 서비스를 종료한 뒤에도 PowerShell로 파일을 읽었다. 다운로드 직후·B 전환 후·서비스 종료 후 SHA-256은 모두 `a9778a7d688250a3f0d4dc1e6327d3c1330043ddee6538a50065a59edae12463`이었다. [A 다운로드 원본](evidence/product/saved-handoff/verified/qa-relay-pr-50-b80f06cd6c76b96ed8ec8650eacb9d43983ff96a-20260112T100000Z.txt) · [A의 보고서 응답](evidence/product/saved-handoff/verified/a-response.json)

첫 시도에서는 기존 Chrome 헬퍼가 보낸 `rawKeyDown` Enter 뒤 8초간 파일이 나타나지 않아 B로 전환하기 전에 종료했다(준비 1통과·2미실행, 제품 1실패·2미실행, 정리 1통과, 스킵 0). 이때는 클릭과 다운로드 시작 이벤트를 수집하지 않았다. 같은 제품 A 버튼에서 다시 계측하자 이 입력에는 `keydown/keyup`만 있었고 500 ms 동안 클릭·다운로드 시작·파일이 모두 0건이었다. 문자 CR을 담은 `keyDown` Enter에는 `keypress`, 신뢰된 `click`, `downloadWillBegin`과 같은 GUID의 완료가 기록됐다. [최초 실패 기록](evidence/product/saved-handoff/initial/result.json) · [합성 버튼 입력 대조](evidence/product/saved-handoff/keyboard-probe.json) · [실제 제품 버튼의 raw Enter 기록](evidence/product/saved-handoff/verified/raw-enter.json)

최종 제품 `07436a7650c3e906a0e99d68a352ea593d9b1c80`에서 2026-12-02 07:24:14.195–07:24:22.155 KST에 실행했다. Windows NT 10.0.26200, Chrome 158.0.8127.107(1440×1000), Node 26.13.1, Python 3.12.10을 사용했다. 완주 1회에서 준비 3개·제품 3개·정리 1개가 통과했고 각 단계의 실패·스킵·미실행은 0개였다. 전체 경과는 7,960.0 ms였다. [시각·원본·PID·포트 반환·오프라인 결과](evidence/product/saved-handoff/verified/result.json)

다음 명령은 같은 제품의 세 서비스를 로컬 Git에서 꺼내 새 격리 환경에서 검증한다. 당시 기록 명령에는 `--output ops/evidence/product/saved-handoff/verified`를 붙였다. 출력 경로를 생략하면 새 임시 결과 폴더를 사용한다. `--compare-enter`를 생략하면 정상 Enter 입력으로만 검증한다.

```powershell
node tests/e2e/pr-target-change.mjs --save-report --compare-enter --target 07436a7650c3e906a0e99d68a352ea593d9b1c80
```

## RE-26·29 큰 이력과 재실행 응답

최종 제품 `bc7cec1175db4123f8d721134f786ae66db286ca`에서 PR 48의 첫 보고서는 전체 보드 GET 0건·이력 0행이었다. 이력 탭을 열자 2,052건이 표시됐고, 이전 SHA의 통과 원본 `ev-48-1-0-2`를 열 수 있었다. 실제 재실행 버튼이 표시 중인 SHA를 담아 보낸 POST는 1회였다. 이력 GET과 POST 응답은 각각 488,853바이트로 완주했고, 프록시가 읽고 쓴 바이트와 Chrome이 받은 바이트의 SHA-256이 모두 일치했다. [계측값과 조건부 요청](evidence/observability/board-transfer-browser/measured/result.json) · [Chrome이 받은 전체 Board](evidence/observability/board-transfer-browser/measured/pr48-board.json.gz)

별도 Chrome·DB·포트에서 네트워크 계측을 끈 뒤 한 번 더 확인했다. 재실행 후 새 이벤트 0건·현재 이력 2,052건·검토 가능이 화면에 남았다. 로컬 AI 비활성, 계측 8개·비계측 7개 통과, 각 실행 실패·스킵·미실행 0개다. Windows 재현 명령은 `node tests/e2e/report-open-cost.mjs --target bc7cec1 --transfer measured`와 `node tests/e2e/report-open-cost.mjs --target bc7cec1 --transfer screen`이다. [화면과 안내](evidence/observability/board-transfer-browser/screen/windows-pr48-rerun.png) · [측정 환경·시각·변경 전 표본·측정 한계](evidence/observability/README.md)

## RE-31 보고서 인용과 누적 기본 흐름

제품 `ec1e60b12c6fade297e3441b349ade30e9fc32d8`의 Windows Chrome에서 합성 PR 42 보고서를 열고 저장했다. 로컬 AI 대역이 요약 본문·미해결 항목·다음 단계에 이전 SHA의 `[ev-previous-checkout]`을 넣었다. 두 백엔드 조합 모두 **화면과 다운로드에서 이전 ID 0건, 현재 원본 7건, 요약 미제공**을 확인했다. 초기 데모 어댑터로 복구하자 화면에 데모 요약이 다시 나타났다. [변경 전 관찰](evidence/product/handoff-citations-before.json)

| 백엔드 | 일반 보고서 GET (HTTP 200) | 같은 프론트에서 관찰한 결과 |
| --- | --- | --- |
| 통합 제품 `ec1e60b` | `unavailable`, `summary: null`, 이전 인용 0건 | [화면·복구 기록](evidence/product/handoff-citations/current/result.json) · [일반 응답](evidence/product/handoff-citations/current/plain-report.json) · [Chrome 다운로드](evidence/product/handoff-citations/current/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |
| 이전 제품 `07436a7` | `demo`, 세 구역에 이전 인용 각 1건 | [화면·복구 기록](evidence/product/handoff-citations/previous-backend/result.json) · [일반 응답](evidence/product/handoff-citations/previous-backend/plain-report.json) · [Chrome 다운로드](evidence/product/handoff-citations/previous-backend/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |

PR의 대상 SHA는 `2222222222222222222222222222222222222222`였다. 두 조합의 일반 응답, 화면과 파일에서 검토 보류와 판정 기준 시각 `2026-01-12T10:06:00Z`가 일치했다. 현재 원본 7개는 각 조회 경로의 JSON에서 PR·전체 SHA·ID를 대조했다. 저장한 UTF-8 파일은 각각 1,080바이트이며 각 실행 기록에 SHA-256이 있다.

| 검증 단위 | 통과 | 실패 | 스킵 | 미실행 |
| --- | ---: | ---: | ---: | ---: |
| 인용·다운로드·복구 시나리오 (백엔드별 1회) | 2 | 0 | 0 | 0 |
| 기본 흐름의 개별 검사 (전체 1회) | 36 | 0 | 2 | 0 |

기본 흐름은 PR 42의 7가지 상태와 이전 SHA를 확인했다. 같은 SHA 재실행 후 검토 가능이 표시됐고 두 번째 클릭에서도 이력은 9건이었다. 동일 이벤트 재전송 2회는 모두 중복이었다. AI를 중단해도 판정과 원본 7개가 유지됐고 재기동 후 요약이 복구됐다. 백엔드 재기동 후 이력 16건을 복원했고 실제 HTTP 응답 64건이 7가지 계약을 통과했다. 이번 실행에서 스킵한 항목은 녹화 시작과 재생 두 가지다. [전체 실행·화면 해시](evidence/product/handoff-citations/full-flow/result.json) · [실제 HTTP 응답](evidence/product/handoff-citations/full-flow/http.jsonl) · [AI 중단 중 화면](evidence/product/handoff-citations/full-flow/windows-ai-stopped.png)

2026-12-02 07:47:21–07:47:57 KST에 Win32NT 10.0.26200, Chrome 158.0.8127.107, Node 26.13.1, Python 3.12.10, PowerShell 7.7.0에서 실행했다. 실행마다 별도 루프백 포트·SQLite·원본 사본·Chrome 프로필을 사용했다. 기본 흐름에서 재실행 클릭부터 검토 가능 표시까지 42.4 ms, 보고서 표시까지 184.2 ms였다(N=1). [클릭과 표시 시각](evidence/product/handoff-citations/full-flow/result.json)

재검증할 때는 저장소 루트의 PowerShell에서 아래 명령을 실행한다. 세 실행이 남기는 새 폴더에서 두 다운로드와 `full-flow/result.json`을 확인한다.

```powershell
$product = 'ec1e60b12c6fade297e3441b349ade30e9fc32d8'
$previousBackend = '07436a7650c3e906a0e99d68a352ea593d9b1c80'
$outputRoot = Join-Path '.qa-relay' ('re31-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null
node tests/e2e/handoff-citations.mjs --target $product --output (Join-Path $outputRoot 'current')
node tests/e2e/handoff-citations.mjs --target $product --backend-target $previousBackend --output (Join-Path $outputRoot 'previous-backend')
node tests/e2e/run_product.mjs --target $product --suite all --output (Join-Path $outputRoot 'full-flow')
```

## RE-33 PowerShell 버전이 부족한 검사

PR 53의 계약 본문은 PowerShell 7.8을 요구했다. 7.7.0에서 본문 진입은 0회였고, Windows Chrome의 필수 검사 행에는 ‘환경 차단’이 표시됐다. 원본에는 실행하지 않았다는 사실, 요구 버전과 실행 버전, 재개 방법이 있었다. 같은 묶음을 다시 보낸 후에도 이력은 한 건이고 검토는 보류였다. [수집 및 대조군](ci/README.md) · [실제 화면](evidence/ci-to-board/powershell-requirement-after/windows-pr53-source.png) · [제품 측정](evidence/ci-to-board/powershell-requirement-after/windows-report.json)

```powershell
$bundle = 'ops/evidence/ci-to-board/powershell-requirement-after/bundle'
node tests/e2e/ci-failure-source.mjs --target 87a5d774c38a3abd26c0e42d445c97d978f52d24 --pr-sha d448bc72f5d06256820d597e68e29b3baf14bc75 --bundle $bundle --required-pwsh 7.8 --observed-pwsh 7.7.0
```

## RE-39 검사 결과 탭의 첫 조회

Windows Chrome에서 통합 제품 `9cbb901145324bd95c5ef36a0832c7058d92a8c5`의 검사 탭은 목록 GET 한 번과 `?include=checks` GET 한 번으로 열렸다. PR 48의 첫 검사 응답은 **488,853 → 38,240바이트**로 92.18% 감소했다. 이력 행 0개와 이벤트 ID 2,052개를 받았다. PR 49는 1,973 → 1,056바이트, 이력 행 0개와 ID 4개였다. 같은 프론트에 이전 백엔드 `2463038282c7ecfbc153409e982f7f2a171f1cad`를 연결하면 같은 URL에서 전체 Board를 한 번 받아 두 PR의 네 검사 행을 표시했다. [통합 제품 기록](evidence/observability/checks-first-after/result.json) · [이전 백엔드 기록](evidence/observability/checks-first-previous-server/result.json)

두 조합 모두 화면을 연 뒤 PR 48의 이전 SHA 이벤트 한 건이 수집됐다. 버튼의 조건부 POST는 한 번이었고 화면은 새 이벤트 1건·총 2,053건을 표시했다. 전체 이력에서 연 `ev-48-1-0-2`는 이전 SHA의 PR 48 통과 원본이었다. 통합 제품에서 기본 PR 42의 일곱 상태와 검토 보류도 확인했다. 첫 응답 1,594바이트의 검사·원본 링크 및 이벤트 ID 8개가 전체 보드와 일치했다. [PR 42 화면](evidence/observability/checks-first-after/windows-initial.png)

준비 커밋은 `3845b7f`다. 최종 인수는 2026-12-02 09:02–09:03 KST, Win32NT 빌드 26200·Chrome 158.0.8127.107에서 수행했다. 합성 데이터와 격리한 포트·DB로 두 조합을 각각 1회 실행해 **2개 통과, 실패·스킵·미실행 0개**였다. PR 42는 통합 제품 실행에 포함됐다. [변경 전 실측](evidence/observability/checks-first-before.json) · [측정 범위와 Windows 재현](evidence/observability/README.md#re-39-검사-결과-탭의-첫-응답)

```powershell
$product = '9cbb901145324bd95c5ef36a0832c7058d92a8c5'
node tests/e2e/report-open-cost.mjs --target $product --checks-first after
node tests/e2e/report-open-cost.mjs --target $product --checks-first previous-server --backend-target 2463038
```

## RE-40 두 담당자에게 같은 검사 필터 주소 전달

통합 제품 `d525c6d74bd56f89a9ede4c3244834b4b64893ff`를 Windows 11의 Chrome 158에서 확인했다. 첫 프로필에서 키보드로 ‘필수만’과 ‘환경 차단’을 선택하자 PR 42의 결제 검사 한 행과 10:06 UTC의 검토 보류가 표시됐다. 선택 중 HTTP 요청과 추가 방문 기록은 각각 0건이었다. 새 프로필에서 같은 주소를 열었을 때 PR·SHA·필터·한 행이 일치했다. [송신자 화면](evidence/product/check-filter-link-after/windows-sender-selected.png) · [두 프로필의 요청과 화면값](evidence/product/check-filter-link-after/result.json)

별도 수집기가 결제 통과 이벤트를 보낸 뒤 수신자가 주소를 새로고침했다. 두 필터가 유지됐고, 화면에는 일치하는 검사 0건과 10:10 UTC의 검토 가능이 표시됐다. 새 방문과 새로고침에서 목록·검사 GET은 각각 한 번, 브라우저 쓰기 요청은 0건이었다. 전체 보드의 이력 9건과 수집 영수증을 대조했다. 준비·제품 흐름·정리 각 1개 통과, 실패·스킵·미실행 0개였다. [수신자 화면](evidence/product/check-filter-link-after/windows-recipient-refreshed.png) · [HTTP 원본](evidence/product/check-filter-link-after/responses.jsonl) · [변경 전](evidence/product/check-filter-link-before.json)

```powershell
node tests/e2e/multiple-pr.mjs --target d525c6d74bd56f89a9ede4c3244834b4b64893ff --filter-link after
```

## RE-41 보고서의 보류 판정과 요약 문구

PR 42에서 현재 원본 7건을 그대로 인용하면서 요약 본문의 한 줄만 `백엔드 판정 · 검토 가능`으로 바꾼 합성 응답을 사용했다. 권위 있는 판정은 `on_hold`였다. 최종 제품은 `5fecb5daddaee4c32c12a9b1b2c12a684aeaa020`이며, 두 번째 실행에서만 백엔드를 `e96125e086d8ccad4558564df397f7ac61db5df7`로 교체했다. **조합별 1회, 통과 2개 · 실패 0개 · 스킵 0개 · 미실행 0개**였다.

| 백엔드 | 2026-12-02 실행 시각 (KST) | 일반 HTTP 200의 요약과 반대 문구 | Chrome 화면의 반대 문구 | UTF-8 다운로드의 반대 문구 |
| --- | --- | --- | --- | --- |
| 최종 제품 | 13:45:48.598–13:45:53.626 | [`unavailable`, `summary: null`, 0건](evidence/product/handoff-citations/re41-5fecb5d-current/plain-report.json) | [0건](evidence/product/handoff-citations/re41-5fecb5d-current/result.json) | [0건](evidence/product/handoff-citations/re41-5fecb5d-current/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |
| 이전 백엔드 | 13:45:59.269–13:46:05.195 | [`demo`, 1건](evidence/product/handoff-citations/re41-5fecb5d-previous-backend/plain-report.json) | [0건](evidence/product/handoff-citations/re41-5fecb5d-previous-backend/result.json) | [0건](evidence/product/handoff-citations/re41-5fecb5d-previous-backend/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |

두 조합 모두 일반 응답, Chrome 보고서, ‘보고서 저장’으로 받은 파일에서 PR 42, 대상 SHA `2222222222222222222222222222222222222222`, 검토 보류, 판정 기준 `2026-01-12T10:06:00Z`, 현재 원본 ID 7건이 일치했다. 각 원본 경로에서 읽은 JSON의 PR·SHA·ID도 대조했다. 두 화면과 파일에는 ‘요약 미제공’이 표시됐다. 정상 어댑터를 다시 기동하자 두 화면 모두 처음의 ‘데모 요약’, 검사 7행, 판정, 시각, 원본 목록으로 복구됐다.

다운로드에 기존 Git 속성 `-text`가 적용됐다. 각 파일의 Git blob을 바이너리로 읽어 내려받은 바이트 및 실행 기록의 SHA-256과 대조했다. 둘 다 1,080바이트이며 UTF-8 BOM과 CRLF 20개를 보존했다.

| 다운로드 | 다운로드와 Git blob의 SHA-256 |
| --- | --- |
| 최종 제품 | `6e85c444485a7b1109b862fed0fa43e545309b5fea5c095f11bed34097fdc81f` |
| 이전 백엔드 조합 | `dc18db456be41d65bc4031274e9482b4cd08c63c99977bdb22e8886fc3e33612` |

Orca 독립 검증 워커가 Windows NT 10.0.26200 x64, PowerShell 7.7.0, Node 26.13.1, Python 3.12.10, 헤드리스 Chrome 158.0.8127.107 (1440×1000)에서 실행했다. 각 실행은 로컬 Git에서 꺼낸 세 서비스, 별도 루프백 포트·SQLite·원본 사본·Chrome 프로필을 사용했다. 아래는 실행한 두 명령이다. 재현할 때는 `--output`에 새 디렉터리 이름을 준다.

```powershell
node tests/e2e/handoff-citations.mjs --target 5fecb5daddaee4c32c12a9b1b2c12a684aeaa020 --review-statement after --output ops/evidence/product/handoff-citations/re41-5fecb5d-current
node tests/e2e/handoff-citations.mjs --target 5fecb5daddaee4c32c12a9b1b2c12a684aeaa020 --backend-target e96125e086d8ccad4558564df397f7ac61db5df7 --review-statement after --output ops/evidence/product/handoff-citations/re41-5fecb5d-previous-backend
```

이번 인수는 로컬 결정론적 어댑터와 요약 본문의 반대 표준 문구 1건을 다뤘다. 이전 백엔드의 일반 HTTP를 직접 읽는 소비자에게는 그 문구가 여전히 전달된다. RE-40 화면 재촬영, 누적 전체 회귀, 실 CI, 실제 모델, 외부 배포는 미실행이며 위 집계에서 제외했다.

## RE-42 큰 순번과 시도의 이력·원본

제품 `daa9655a38d795d847254ca6e1c9bbaf226c7a2a`의 Windows Chrome에서 합성 PR 42의 전체 이력과 특정 시도의 제출 이력을 열었다. 대상 SHA는 `2222222222222222222222222222222222222222`였다. **독립 인수 1회 통과, 실패 0 · 스킵 0 · 미실행 0**이다. [실행 시각·HTTP 정수·화면 행·링크·요청 기록](evidence/product/history-ranks-after.json) · [변경 전 기록](evidence/product/history-ranks-before.json)

| 확인 경로 | 관찰 결과 |
| --- | --- |
| `checkout-flow` 2차 전체·제출 이력 | HTTP에는 순번 `9007199254740992`, `9007199254740993`가 각각 도착했다. 양쪽 화면 모두 큰 순번의 **통과**를 먼저, 바로 전 순번의 **진행 중**을 다음에 표시했다. 통과 행에서 연 원본의 순번도 일치했고 이때 백엔드 판정은 검토 가능이었다. |
| `unit-tests` 전체 이력과 제출 이력 링크 | 순번 1인 두 행은 `9007199254740993`차, `9007199254740992`차 순으로 표시됐다. 검사 보드와 보고서의 링크는 둘 다 같은 PR·SHA·검사와 `attempt=9007199254740993`을 가리켰다. 보고서에서 링크를 열자 최신 시도 한 행이 표시됐다. |
| 최종 판정과 선택한 원본 | 최신 시도의 제출 원본 종류는 **상위 작업**이었다. 백엔드에서 필수 검사는 `unknown / not_check_result`, 판정 근거 ID와 경로는 null, 전체 이력은 12건이었다. 보드와 보고서 모두 **검토 보류**를 표시했다. |

Chrome에서 원본을 선택할 때 `ev-rank-seq-passed`와 `ev-rank-attempt-latest`에 대한 GET이 각각 한 번 발생했다. 브라우저 API 요청 14건 중 원본 자동 조회는 0건, POST는 0건이었다. 합성 입력 4건은 별도 검증 클라이언트가 제출했다.

2026-12-02 14:24:02.501–14:24:06.172 KST(3.671초)에 네이티브 Windows NT 10.0.26200 x64, PowerShell 7.7.0, Chrome 158.0.8127.107(헤드리스 1440×1000), Node 26.13.1, Python 3.12.10에서 실행했다. 루프백 프론트·백엔드, 격리한 SQLite·원본·브라우저 프로필을 사용했다. 실 호스팅 CI와 실제 모델은 미실행이다.

```powershell
node tests/e2e/evidence-switch.mjs --target daa9655a38d795d847254ca6e1c9bbaf226c7a2a --history-ranks after
```

## RE-44 빈 필터 결과에서 전체 검사로 복귀

Windows Chrome 158의 390px 화면에서 세 로컬 서비스를 기동해 PR 42의 결제 검사 통과를 먼저 수집했다. 전달받은 필수·환경 차단 주소에는 검사가 0개였다. 키보드로 **필터 해제**에 초점을 옮겨 Space를 한 번 누르자 `/?pr=42`에 전체 검사 7개가 나타났다. 이 동작의 API 요청과 추가 방문 기록은 0건이었다. 조작 전후 대상 SHA `2222222222222222222222222222222222222222`, 검토 가능 판정과 이력 9건이 일치했다. [제품 실행 기록](evidence/product/check-filter-reset-after.json) · [해제 버튼과 초점 화면](../frontend/README.md#빈-결과에서-전체-검사로-돌아가기)

이전 제품에서는 선택 상자 두 개를 각각 바꾸면 요청 0건, 현재 검사 탭을 한 번 누르면 GET 2건이었다. 2026-12-02 14:25 KST, Windows NT 10.0.26200과 Python 3.12.10에서 새 제품의 준비·사용자 조작·정리 3건 통과, 실패·스킵·미실행 0건을 확인했다. [이전 제품 측정](evidence/product/check-filter-reset-before.json)

```powershell
node tests/e2e/multiple-pr.mjs --target be05e3ff7712999401c49619e5f21709d06415be --filter-reset after
```

## RE-46 데모 기동 안내의 PR과 보고서 판정

일반 기동과 `--smoke`는 프론트 경유 `GET /api/prs`로 PR 42의 대상 SHA를 확인하고 `GET /api/prs/42/handoff`로 일반 보고서를 읽는다. 실행기는 보고서의 PR 번호와 전체 SHA를 대조하고, 그 응답의 `reviewState`와 `summaryMode`로 콘솔 한 줄을 만든다. 변경 전 제품 `1864e262bb06a05a107ca954537cc544bd9f8baa`에서 첫 조회는 새 DB에서 3,429바이트, 과거 관찰 2,048건을 더한 DB에서 491,173바이트였다. 두 GET 사이 결제 통과가 수집된 경우 콘솔은 `on_hold`, 실제 보고서는 `reviewable`이었다. [변경 전 세 사례](evidence/product/launcher-review-before.json) · [실행기](run_demo.py)

기준 커밋은 `d556a9cfe5fabae7bd0b2558d9993a01753b0e10`, 집중 검사 대상은 `53ced3bca7576f95aa7369d53efba73d6c6e28fc`다. 2026-12-02 14:52:16–14:52:23 KST, Win32NT 10.0.26200 x64, PowerShell 7.7.0, Python 3.12.10에서 아래 명령을 실행했다. **집중 검사 4개 통과, 실패 0, 스킵 0, 미실행 0**이다. 각 입력은 별도 Python 프로세스에서 실행기 CLI에 전달했다. 합성 루프백 HTTP 프론트에서 19회 모두 목록 GET 1회와 보고서 GET 1회를 관찰하고, 프로세스의 표준 출력·표준 오류·종료 코드를 대조했다. [집중 검사](test_run_demo.py)

```powershell
py -3 -m unittest -v ops.test_run_demo
```

| 입력 | 횟수 | 관찰 결과 |
| --- | ---: | --- |
| 일반 기동, 기본 smoke, `--without-ai` 또는 `QA_AI_ENABLED=0` smoke | 4 | 같은 SHA를 쓰는 PR 43 뒤의 PR 42를 찾았다. 보고서에 맞춰 `reviewable` 또는 `on_hold`와 ‘데모 요약’ 또는 ‘요약 미제공’을 표시했다. 일반 기동에서 ‘종료는 Ctrl+C’까지 확인했고 네 프로세스 모두 종료 코드 0이었다. |
| PR 42 누락, 보고서 PR·SHA 불일치나 누락, 짧은 SHA, 한 PR 번호의 상충하는 SHA, 잘못된 응답 형식 | 9 | 성공 안내 출력 없이 보고서 형식·대상 SHA 오류와 로그 경로를 표준 오류로 남기고 종료 코드 1을 반환했다. |
| 판정 또는 모드가 없거나 허용된 값에 속하지 않음 | 4 | 일반 기동과 smoke에서 형식 오류로 종료했다. 4건 모두 표준 출력이 비었고 종료 코드는 1이었다. |
| smoke에서 요청한 AI 설정과 유효한 보고서 모드가 서로 다름 | 2 | ‘요약 검증 실패’에 실제 모드와 로그 경로가 표시됐다. 두 프로세스 모두 종료 코드 1이었다. |

집중 검사에서는 서비스 기동을 합성 프론트로 대체했다. 총괄은 제품 `be0f0f9d3b3452186340e3fb16673035907b4812`에서 실제 실행기와 서비스를 사용해 2026-12-02 14:55 KST에 세 사례를 각 한 번 확인했다. 새 DB 8건과 기존 DB 2,056건에서 처음 읽는 PR 목록은 모두 229바이트였고, 두 번째 GET은 같은 SHA의 보고서였다. 두 경우 모두 이력 수와 검토 보류 판정이 유지됐다. AI를 끈 세 번째 DB에서는 두 GET 사이 별도 수집기의 결제 통과 1건이 HTTP 201을 받았다. 이력은 9건이 됐고 콘솔과 보고서는 모두 `reviewable`이었다. Windows 제품 인수는 3개 통과, 실패·스킵·미실행 0개다. 기동 소요 시간의 분포, 실 CI와 실제 모델은 미측정·미실행이다. [실제 응답 크기·콘솔·수집 영수증](evidence/product/launcher-review-after.json)

```powershell
py -3 tests/e2e/launcher-review.py --target be0f0f9d3b3452186340e3fb16673035907b4812 --phase after --output .qa-relay/launcher-review-repeat.json
```

## RE-47 단위 검사 통과 줄에 붙은 결제 차단 원본

**Windows 독립 인수 2회 통과, 실패 0, 스킵 0, 미실행 0.** 제품 `177e73d62fd83fb3df9d11ffbe60374e52af35dd`와 같은 프론트에 이전 백엔드 `1864e262bb06a05a107ca954537cc544bd9f8baa`를 붙인 조합을 각각 한 번 실행했다. 합성 요약 어댑터는 현재 원본 7개를 모두 선언하고 단위 검사 통과 줄의 `[ev-unit]`을 `[ev-checkout-blocked]`로 바꿨다. 변경 전 보관 자료에서는 이 줄이 일반 응답·화면·다운로드 세 곳에 모두 있었다. [변경 전 실행 기록](evidence/product/handoff-citations/re47-before/result.json)

| 제품 조합 | 2026-12-02 실행 시각(KST) | 일반 HTTP의 잘못된 줄 | Chrome 화면 | 실제 UTF-8 다운로드 |
| --- | --- | --- | --- | --- |
| 새 프론트·새 백엔드 | 15:08:15.639–15:08:21.465 | [0줄 · `unavailable`](evidence/product/handoff-citations/re47-177e73d-current/plain-report.json) | [0줄 · 요약 미제공](evidence/product/handoff-citations/re47-177e73d-current/result.json) | [0줄 · 요약 미제공](evidence/product/handoff-citations/re47-177e73d-current/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |
| 새 프론트·이전 백엔드 | 15:08:25.817–15:08:32.371 | [1줄 · `demo`](evidence/product/handoff-citations/re47-177e73d-previous-backend/plain-report.json) | [0줄 · 요약 미제공](evidence/product/handoff-citations/re47-177e73d-previous-backend/result.json) | [0줄 · 요약 미제공](evidence/product/handoff-citations/re47-177e73d-previous-backend/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) |

두 조합 모두 일반 응답·화면·파일에서 PR 42, 전체 SHA `2222222222222222222222222222222222222222`, 검토 보류, 판정 기준 `2026-01-12T10:06:00Z`와 현재 원본 7개의 ID가 일치했다. 각 원본 URL을 열어 PR·SHA·ID를 대조했다. `ev-unit`은 `unit-tests`의 `passed / executed=true`였고, 잘못 인용된 `ev-checkout-blocked`는 `checkout-flow`의 `environment_blocked / executed=false`였다.

화면을 열어 다운로드가 완료될 때까지 두 Chrome 탭은 각각 목록 `GET /api/prs`와 상세 보고서 `GET /api/prs/42/handoff?include=checks`를 한 번씩 보냈다. 추가 브라우저 API Fetch는 0건이었다. 합성 어댑터는 각 조합에서 일반 보고서와 상세 화면에 해당하는 `/v1/summaries` 2건을 받았다. 정상 어댑터를 다시 기동한 뒤 두 화면에서 ‘데모 요약’과 처음의 판정·시각·검사 7행·원본 7개가 복구됐다.

Git 속성 `-text`가 적용된 두 파일의 blob을 바이너리로 읽어 실제 다운로드 및 실행기 해시와 대조했다. 각각 1,080바이트이며 UTF-8 BOM과 CRLF 20개가 보존됐다. 두 파일 사이에는 보고서 생성 시각 한 줄만 차이가 있다.

| 다운로드 | 실제 파일·Git blob의 SHA-256 |
| --- | --- |
| 새 프론트·새 백엔드 | `067d4f63243fc34e10df0690234eef0b83a06defc86b8113d2f2fc7da3ac57c3` |
| 새 프론트·이전 백엔드 | `ac10597bd0ce26802d3ab9b65612e07f3c3c7d303194de43881da9e925b8dfa3` |

Win32NT 10.0.26200 x64, PowerShell 7.7.0, Node 26.13.1, Python 3.12.10, 헤드리스 Chrome 158.0.8127.107(1440×1000)에서 제품 커밋의 프론트·백엔드·결정론적 AI를 독립 프로세스로 기동했다. 아래는 검증기 커밋 `7640d0b3cb1f6237241573848f14cffc4d17fbee`에서 실행한 명령이다. 재현할 때는 `--output`에 새 폴더를 지정한다.

```powershell
node tests/e2e/handoff-citations.mjs --target 177e73d62fd83fb3df9d11ffbe60374e52af35dd --check-citation after --output ops/evidence/product/handoff-citations/re47-177e73d-current
node tests/e2e/handoff-citations.mjs --target 177e73d62fd83fb3df9d11ffbe60374e52af35dd --check-citation after --backend-target 1864e262bb06a05a107ca954537cc544bd9f8baa --output ops/evidence/product/handoff-citations/re47-177e73d-previous-backend
```

이번 인수는 검사별 원본을 바꿔 인용한 표준 줄 한 건을 다뤘다. 이전 백엔드의 일반 HTTP를 직접 읽는 소비자는 그 줄을 그대로 받는다. 실제 모델, 호스팅 CI, 운영자 승인 전 원격 게시는 미실행이다.

## RE-49 다음 단계에서 결제 검사 원본 열기

Windows Chrome 158의 390px 화면에서 기본 PR 42의 상세 보고서를 열었다. 제품 `177e73d`의 ‘다음 단계’ 여섯 줄은 링크가 없어 별도 인용 목록에서 결제 원본을 선택했다. 제품 `359c52e28bd0517da9d6130b5ca06a4a3acdbefe`에서는 여섯 줄 모두 각 검사의 현재 원본을 가리켰다. 결제 안내의 인용에 Tab으로 이동해 Enter를 누르자 `ev-checkout-blocked`의 ‘실행하지 않음’과 결제 픽스처 메시지가 보였다. Escape로 같은 인용에 초점이 돌아왔다. 선택 전 원본 GET 0건, 선택 후 해당 원본 GET 1건, 브라우저 POST 0건이었다. 두 화면에 같은 SHA, 검토 보류, 10:06 UTC가 표시됐다. [변경 전](evidence/product/next-step-sources-before/result.json) · [여섯 줄과 요청](evidence/product/next-step-sources-after/result.json) · [변경 후 화면](evidence/product/next-step-sources-after/next-steps.png)

결정론적 어댑터의 평가 5개와 AI 서버 회귀 23개가 통과했다. 제품 인수는 한 시나리오 통과, 실패·스킵·미실행 0개다. 실제 모델 호출과 호스팅 CI는 미실행이다. 아래 명령은 저장소 루트에서 새 결과 폴더를 사용한다. [서비스 평가 명령](../ai-server/README.md#re-49-다음-단계-근거-검증)

```powershell
node tests/e2e/report-inline-sources.mjs --target 359c52e28bd0517da9d6130b5ca06a4a3acdbefe --next-steps --output .qa-relay/next-step-sources-repeat
```

## RE-50 화면과 저장 파일의 요약 줄 구분

PR 42의 데모 요약은 대상 SHA와 시각, 검토 보류 판정, 검사 범위와 필수 검사 두 건으로 구성된다. 제품 `177e73d`에서는 응답과 저장 파일의 다섯 줄이 화면에서 한 문단으로 이어졌다. 제품 `33443d79df94e49b8a9e212917aa898d1367c045`의 Windows Chrome 158에서 1440px와 390px 화면 모두 원래 다섯 줄과 두 인용 링크를 보존했다. 좁은 화면에서 긴 SHA는 폭에 맞춰 줄바꿈했고 가로 넘침은 두 화면 모두 0px였다. [변경 전](evidence/product/summary-lines-before/result.json) · [변경 후 모바일 화면](evidence/product/summary-lines-after/summary-390.png)

같은 세션에서 다운로드한 UTF-8 파일은 2,693바이트였다. 파일에서 읽은 요약 다섯 줄이 응답 및 두 화면과 일치했다. 결제 원본을 선택하기 전 조회는 0건이었고, Enter로 여니 해당 원본 GET 1건이 발생했다. Escape로 같은 링크에 돌아왔다. 세 서비스 통합 시나리오 1건 통과, 실패·스킵·미실행 0건이다. 결정론적 로컬 어댑터를 사용했고 실제 모델과 호스팅 CI는 미실행이다. [원문·화면·파일의 줄과 요청 기록](evidence/product/summary-lines-after/result.json)

저장소 루트의 Windows PowerShell에서 새 출력 폴더를 지정한다.

```powershell
node tests/e2e/report-inline-sources.mjs --target 33443d79df94e49b8a9e212917aa898d1367c045 --summary-lines after --output .qa-relay/summary-lines-repeat
```

## RE-51 기본 여정에서 Chrome이 받은 검사·보고서 응답

PR 42의 첫 검사와 첫 보고서를 열 때 Chrome이 사용한 응답 두 건이 공통 스키마 검증을 통과했다. 검증을 위해 추가한 제품 GET·POST는 각각 0건이다. 변경 전 제품 `359c52e28bd0517da9d6130b5ca06a4a3acdbefe`의 기본 여정은 직접 HTTP 33건만 검사해 `CheckOverview`와 `HandoffWithChecks`가 각각 0건이었다. [변경 전 집계](evidence/product/browser-contracts-before/result.json) · [변경 전 HTTP](evidence/product/browser-contracts-before/http.jsonl)

검증기 `fb30934cab89fb976e348239dc801d373b1beb0a`에서 두 제품을 각각 한 번 실행했다. 환경은 Win32NT 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Python 3.12.10, Windows Chrome 158.0.8127.107이었다. 각 제품의 Git 커밋에서 서비스와 공통 계약을 꺼내 새 SQLite와 Chrome 프로필을 사용했다.

| 제품 커밋과 실행 | 2026-12-02 KST | 통과 | 실패 | 스킵 | 미실행 |
| --- | --- | ---: | ---: | ---: | ---: |
| [현재 전체 여정과 녹화](evidence/product/browser-contracts-current/result.json) · `33443d79df94e49b8a9e212917aa898d1367c045` | 16:07:14.767–16:08:35.341 | 38 | 0 | 0 | 0 |
| [이전 제품 여정](evidence/product/browser-contracts-legacy/result.json) · `2d7609d355df4250ed5c041a60e9d41c12b82331` | 16:08:43.638–16:08:56.139 | 17 | 0 | 2 | 0 |

각 화면에서 첫 Fetch는 `GET /api/prs`였다. 아래 요청은 모두 HTTP 200으로 끝났다. 기존 관찰기가 수신 완료한 요청 ID로 Chrome에 보관된 본문을 읽었다. `http.jsonl`의 `client=chrome` 행에는 그 ID, 경로, 메서드, 상태, 바이트 수, 원문 SHA-256과 검증한 JSON 본문이 있다. `result.json`의 `firstChecks.requests`와 `firstBrowserReport.requests`에서 같은 ID를 찾을 수 있다. [현재 HTTP 원본](evidence/product/browser-contracts-current/http.jsonl) · [이전 HTTP 원본](evidence/product/browser-contracts-legacy/http.jsonl)

| 제품·화면 | 목록 다음에 Chrome이 보낸 GET 순서 | 스키마로 검증한 요청 ID | 응답 형식 | 바이트 |
| --- | --- | --- | --- | ---: |
| 현재 검사 | `/api/prs/42?include=checks` | `29408.20` | CheckOverview | 1,594 |
| 현재 보고서 | `/api/prs/42/handoff?include=checks` | `29408.87` | HandoffWithChecks | 4,119 |
| 이전 검사 | `/api/prs/42` | `51116.15` | Board | 3,429 |
| 이전 보고서 | `/api/prs/42` → `/api/prs/42/handoff` | `51116.68` | Handoff | 2,703 |

두 제품에서 처음 표시한 검사와 보고서의 PR은 42, 대상 SHA는 `2222222222222222222222222222222222222222`, 판정은 `on_hold`였다. 현재 검사 응답에는 현재 행 7개와 이력 ID 8개가 있었고, 상세 보고서는 같은 검사 7행과 현재 원본 링크 7개를 담았다. 화면에는 단위 통과, 결제 환경 차단, 보고서 형식 실패, 접근성 건너뜀, 브라우저 호환 미실행, 시각 검사 진행 중, 커버리지 미확인이 보였다. 이전 검사는 전체 이력 8건, 이전 보고서는 일반 보고서 본문을 반환했다. 두 제품 모두 화면에 표시된 생성 시각이 해당 Chrome 응답의 생성 시각과 일치했다. [현재 검사 화면](evidence/product/browser-contracts-current/windows-initial.png) · [현재 보고서](evidence/product/browser-contracts-current/windows-initial-report.png) · [이전 검사 화면](evidence/product/browser-contracts-legacy/windows-initial.png) · [이전 보고서](evidence/product/browser-contracts-legacy/windows-initial-report.png)

| 스키마 집계 | PrList | Board | Handoff | Evidence | SummaryOutput | CheckOverview | HandoffWithChecks | Error | EventReceipt | 합계 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 변경 전 제품 여정 | 1 | 5 | 4 | 22 | 1 | 0 | 0 | 0 | 0 | 33 |
| 현재 제품 여정 | 1 | 5 | 4 | 22 | 1 | 1 | 1 | 0 | 0 | 35 |
| 현재 정책 여정 | 0 | 16 | 1 | 1 | 0 | 0 | 0 | 3 | 10 | 31 |
| 현재 전체 | 1 | 21 | 5 | 23 | 1 | 1 | 1 | 3 | 10 | 66 |
| 이전 제품 여정 | 1 | 6 | 5 | 22 | 1 | 0 | 0 | 0 | 0 | 35 |

대상 커밋의 계약이 각 응답의 기대 형식을 결정한다. 두 제품에서 실제 Chrome 본문 2건씩을 파일에서 다시 읽어 같은 `Test-LiveContracts.ps1`에 전달하자 모두 종료 0이었다. 현재 본문의 사본에서 각각 `historyEventIds`와 `checks`, 이전 본문에서 각각 `history`와 `scope`를 제거하자 원래 경로와 형식에서 4건 모두 거부됐다. 이 대조 입력은 위 HTTP 집계에서 제외했다. [현재 필수 필드 대조](evidence/product/browser-contracts-current/schema-controls.json) · [이전 필수 필드 대조](evidence/product/browser-contracts-legacy/schema-controls.json)

두 제품 모두 결제 재실행 후 검토 가능으로 바뀌었고, AI 종료 중 원본 7개를 유지한 다음 데모 요약을 복구했다. 현재 전체 여정은 백엔드 재기동과 데모·AI 비활성 스모크를 마쳤고 종료 시 포트 재바인딩을 확인했다. 현재 WebM은 1152×800, 60.4초, 677,547바이트다. 종료 뒤 새 Chrome 프로필에서 보관 파일의 SHA-256을 대조하고 167프레임을 끝까지 재생했다. [녹화 파일](evidence/product/browser-contracts-current/windows-pr42.webm) · [재생 결과와 해시](evidence/product/browser-contracts-current/replay.json)

Git에 추가한 증빙 27개(현재 15, 이전 12)의 blob은 모두 보관 파일과 바이트 단위로 일치했다. 이전 실행의 스킵 2건은 녹화 시작·재생이다. 이전 제품의 정책·스모크, RE-39 전용 여정, 호스팅 CI와 실제 모델은 이번 실행 범위 밖이다. 합성 PR과 루프백의 결정론적 요약 어댑터를 사용했다.

저장소 루트에서 실행한 명령이다. 다시 실행할 때는 보관 경로와 겹치지 않는 새 출력 폴더를 선택하고 후속 명령에 같은 경로를 지정한다.

```powershell
node tests/e2e/run_product.mjs --suite all --record --target 33443d79df94e49b8a9e212917aa898d1367c045 --output ops/evidence/product/browser-contracts-current
node tests/e2e/run_product.mjs --suite product --target 2d7609d355df4250ed5c041a60e9d41c12b82331 --output ops/evidence/product/browser-contracts-legacy
node tests/e2e/browser-response-controls.mjs --target 33443d79df94e49b8a9e212917aa898d1367c045 --trace ops/evidence/product/browser-contracts-current/http.jsonl --output ops/evidence/product/browser-contracts-current/schema-controls.json
node tests/e2e/browser-response-controls.mjs --target 2d7609d355df4250ed5c041a60e9d41c12b82331 --trace ops/evidence/product/browser-contracts-legacy/http.jsonl --output ops/evidence/product/browser-contracts-legacy/schema-controls.json
node tests/e2e/replay_recording.mjs ops/evidence/product/browser-contracts-current/windows-pr42.webm
```

## RE-52 결제 검사 상태와 요약 문장의 일치

합성 PR 42의 결제 원본 `ev-checkout-blocked`는 `checkout-flow`의 환경 차단(`environment_blocked`), 실행 여부 `false`였다. 합성 어댑터는 이 원본을 그대로 인용하고 표준 줄의 상태만 ‘환경 차단’에서 ‘통과’로 바꿨다. 변경 전 제품 `33443d79df94e49b8a9e212917aa898d1367c045`에서는 그 줄이 일반 HTTP·Chrome·저장 파일에 모두 남았다. [표준 검사 줄 계약](../contracts/README.md) · [변경 전 관찰](evidence/product/handoff-citations/re52-before/result.json)

최종 제품 `54761cb1968b501c30def6115b507b3bda006dc4`의 프론트에 새 백엔드와 이전 백엔드 `33443d79df94e49b8a9e212917aa898d1367c045`를 각각 연결했다. Windows 10.0.26200(Win32NT), PowerShell 7.7.0, Node 26.13.1, Python 3.12.10, Chrome 158.0.8127.107에서 조합별로 새 DB·브라우저 프로필과 세 서비스 프로세스를 사용했다. 두 실행 모두 종료 코드는 0이었다.

| 백엔드 | 2026-12-02 실행 시각(KST) | 일반 HTTP의 잘못된 표준 줄 | Chrome 화면 | 실제 다운로드 | 통과 | 실패 | 스킵 | 미실행 |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 새 백엔드 | 16:29:12.601–16:29:18.547 | [0줄 · `unavailable`](evidence/product/handoff-citations/re52-54761cb-current/plain-report.json) | [0줄 · 요약 미제공](evidence/product/handoff-citations/re52-54761cb-current/result.json) | [0줄 · 요약 미제공](evidence/product/handoff-citations/re52-54761cb-current/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) | 1 | 0 | 0 | 0 |
| 이전 백엔드 | 16:29:25.466–16:29:31.994 | [1줄 · `demo`](evidence/product/handoff-citations/re52-54761cb-previous-backend/plain-report.json) | [0줄 · 요약 미제공](evidence/product/handoff-citations/re52-54761cb-previous-backend/result.json) | [0줄 · 요약 미제공](evidence/product/handoff-citations/re52-54761cb-previous-backend/qa-relay-pr-42-2222222222222222222222222222222222222222-20260112T100600Z.txt) | 1 | 0 | 0 | 0 |

일반 응답은 두 조합 모두 HTTP 200이었다. 새 백엔드의 `summary`는 `null`이었다. 이전 백엔드의 일반 응답을 직접 읽는 소비자는 여전히 `필수 검사 checkout-flow · 통과 [ev-checkout-blocked]` 한 줄을 받는다. 두 조합의 일반 응답·화면·파일에서 PR 42, 전체 SHA `2222222222222222222222222222222222222222`, 검토 보류, 판정 기준 `2026-01-12T10:06:00Z`, 현재 원본 7개의 ID가 일치했다. 검증기가 원본 URL을 각각 열어 PR·SHA·ID를 대조했고, 비교한 단위 검사 원본 `ev-unit`은 `unit-tests` 통과(`passed`), 실행 여부 `true`였다.

각 조합에서 상세 화면을 열어 다운로드가 끝날 때까지 Chrome의 API 요청은 `GET /api/prs`와 `GET /api/prs/42/handoff?include=checks` 각 1건이었다. 선택하지 않은 원본 GET, 브라우저 POST, 추가 API 요청은 각각 0건이었다. 합성 어댑터는 일반 보고서와 상세 화면에서 `/v1/summaries`를 한 번씩 받아 조합별 2건을 기록했다. 정상 어댑터로 복구한 뒤 첫 화면 조회에서 두 조합 모두 ‘데모 요약’, 검토 보류, 검사 7행과 원본 7개가 복구 전 정상 화면과 일치했다.

두 파일은 각각 1,080바이트의 UTF-8 BOM·CRLF 텍스트다. 두 다운로드 사이에서 달라진 내용은 생성 시각 한 줄이었다. 원시 증빙 커밋 `f01f6076e66baf5731f2dc1c7bb560f65255df99`에서 Git 속성 `-text`가 적용된 다운로드 blob과 Chrome이 저장한 파일의 전체 바이트 및 SHA-256을 대조했다.

| 다운로드 | 실제 파일과 Git blob의 SHA-256 |
| --- | --- |
| 새 백엔드 | `c554d7bb6274daa3b910dc38be6f81a096b6077e2b5416ceea28dfe0cf1a83d7` |
| 이전 백엔드 | `c0c68699f37ca87d5ee1db32c1694102aa5b05781c82358f7f386998d5e29bd9` |

저장소 루트에서 실행한 명령이다. 재현 시에는 기존 증빙과 겹치지 않는 새 출력 경로를 지정한다.

```powershell
node tests/e2e/handoff-citations.mjs --check-result after --target 54761cb1968b501c30def6115b507b3bda006dc4 --output ops/evidence/product/handoff-citations/re52-54761cb-current
node tests/e2e/handoff-citations.mjs --check-result after --target 54761cb1968b501c30def6115b507b3bda006dc4 --backend-target 33443d79df94e49b8a9e212917aa898d1367c045 --output ops/evidence/product/handoff-citations/re52-54761cb-previous-backend
```

이번 독립 인수에서 바꾼 입력은 요약 본문의 결제 표준 상태 줄 한 곳이다. 미해결 항목·다음 단계의 별도 변형, 실제 모델, 호스팅 CI, 원격 게시는 미실행이다.

## RE-54 검사와 보고서 재실행의 HTTP 응답과 이력

PR 48 보고서에서 재실행을 한 번 눌렀을 때 최신 백엔드의 POST 응답은 38,240바이트였다. 이전 백엔드에 같은 프론트를 연결하면 같은 요청에 488,853바이트의 전체 보드가 왔다. 화면은 두 조합 모두 검토 가능, 이력 2,052건, 새 이벤트 0건을 표시했다. [새 백엔드 CDP 기록](evidence/observability/re54-eef3a7d-current/result.json) · [이전 백엔드 CDP 기록](evidence/observability/re54-eef3a7d-previous-backend/result.json)

제품은 `eef3a7d45e5909dcd8df6a3658f32a80976cdc50`, 비교 백엔드는 `36651876bd4a1ee79f7183c36d9d528f4c490f63`, 검증기는 `4d22e795b33dff6844f4a5bb145a3c3423eb0948`다. 2026-12-02 Win32NT 10.0.26200, PowerShell 7.7.0, Node 26.13.1, Python 3.12.10, Chrome 158.0.8127.107에서 각 세션을 새 SQLite·포트·Chrome 프로필로 실행했다. 변경 전 제품의 보고서·검사 POST와 PR 50 결과는 기존 원본을 사용했다. [변경 전 PR 48·49 보고서](evidence/observability/report-rerun-read-after/result.json) · [변경 전 PR 48 검사와 과거 원본](evidence/observability/checks-rerun-response-before/result.json) · [변경 전 PR 50](evidence/product/report-rerun-target-after/result.json)

### PR 48·49의 보고서, 검사, 이력 탭

각 보고서의 첫 클릭에서 Chrome은 `GET /api/prs/{n}?include=checks`, `POST /api/demo/prs/{n}/rerun?include=checks`, `GET /api/prs/{n}/handoff?include=checks`를 순서대로 한 번씩 보냈다. 모두 HTTP 200이었다. POST의 `expectedHeadSha`는 화면의 `7777777777777777777777777777777777777777`과 같았다. 표의 바이트 수는 Chrome이 수신한 JSON 본문의 크기다.

| 화면과 동작 | 직전 검사 GET (바이트) | 최신 POST (바이트) | 이전 백엔드 POST (바이트) | 전체 이력 ID | 화면에 새로 표시한 ID | 클릭 뒤 상세 GET (바이트) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| PR 48 보고서 첫 재실행 | 38,240 | 38,240 | 488,853 | 2,052 | 0 | 1,292 |
| PR 49 보고서 첫 재실행 | 1,056 | 1,056 | 1,973 | 4 | 0 | 1,292 |
| PR 48 검사 탭, 과거 SHA 이벤트 수집 직후 | 38,240 (탭을 열 때) | 38,271 | 489,099 | 2,053 | 1 | GET 0건 |

최신 POST는 `CheckOverview`에 검사 4개와 모든 SHA의 이력 ID를 수신 순서대로 담았다. 이전 백엔드는 같은 쿼리에 `Board` 한 건을 반환했고 프론트는 그 본문으로 화면을 갱신했다. 재전송은 0건이었다. PR 48·49의 첫 검사 탭 GET도 각각 38,240·1,056바이트였다. 각 PR의 실제 이력 탭에서 받은 전체 보드와 PR·대상 SHA·기준 시각·판정·검사 행 전체 및 이력 ID 순서를 대조했다. 두 PR의 현재 결과는 통과·통과·실패·건너뜀, 검토 가능, 기준 시각 `2026-01-12T11:00:00Z`였다.

PR 48 검사 탭을 연 뒤 `POST /api/events`로 이전 SHA `0000000000000000000000000000000000000001`의 `suite-0` 2차·순번 1 진행 중 이벤트 `re39-previous-sha-after-open`을 수집했다. 화면에 표시된 +1은 이 ID 하나였고, 현재 판정과 기준 시각은 유지됐다. 이어 이력 탭의 `GET /api/prs/48`과 해당 탭의 쿼리 없는 `POST /api/demo/prs/48/rerun`은 두 조합 모두 동일한 489,099바이트·2,053행의 전체 보드를 반환했다. 이력에서 연 293바이트 원본 `ev-48-1-0-2`의 소유자는 PR 48, 같은 이전 SHA, `suite-0` 1차·순번 2였고 `passed`·`executed=true`였다. [최신 검사 POST 원문](evidence/observability/re54-eef3a7d-current/body-f1ebd7854c484b1518c45239ede0824e6feb61b0a7dfdb76688f0aac6da9eb21.json.gz) · [전체 보드 원문](evidence/observability/re54-eef3a7d-current/body-fc8c1c09bb56bcb4aaad1e9164d612a7ea66c71fbd530c559f329cf4a57367b2.json.gz) · [선택한 원본](evidence/observability/re54-eef3a7d-current/body-6f561b0e6a3344a990790fa0794522a298d11e351cc10dc4af07687f41334e1a.json.gz)

### PR 50 대상 변경과 기본 제품 여정

PR 50의 A 보고서(`fe98ee4f0e4a0ea6a1288b0352ce51125db002ee`)를 열어 두고 같은 DB로 백엔드를 재기동해 B(최종 제품 SHA)로 바꿨다. 두 조합 모두 이전 보고서에서 누른 클릭은 현재 검사 GET 766바이트, POST 0건이었다. B 보고서를 열었을 때 이력 4건·검토 가능이었고, 사용자가 다시 누른 경우에만 B를 조건으로 POST 1건을 보냈다. 응답은 최신 801바이트(이력 ID 5개), 이전 서버 1,961바이트(전체 5행)였다. 이후 상세 GET 1,593바이트와 실제 보드에서 `event-pr50-b-rerun-unit` 한 건 추가, 검토 보류, 실패 원본 `ev-pr50-b-rerun-unit`의 귀속을 확인했다. 별도 **검사 탭** 회귀에서는 A 조건 POST가 412, B 조건 POST가 200이었다. [PR 50 최신 보고서](evidence/product/re54-pr50-eef3a7d-current/result.json) · [이전 백엔드 보고서](evidence/product/re54-pr50-eef3a7d-previous-backend/result.json) · [검사 탭의 두 HTTP 응답](evidence/product/re54-pr50-checks-guard-eef3a7d/rerun-http.json)

| 실행 | KST 시작–종료 | 통과 | 실패 | 스킵 | 미실행 |
| --- | --- | ---: | ---: | ---: | ---: |
| PR 48·49, 최신 백엔드 | 17:14:16–17:14:22 | 5 | 0 | 0 | 0 |
| PR 48·49, 이전 백엔드 | 17:14:28–17:14:35 | 5 | 0 | 0 | 0 |
| PR 50 보고서, 최신 백엔드 | 17:14:40–17:14:46 | 8 | 0 | 0 | 0 |
| PR 50 보고서, 이전 백엔드 | 17:14:51–17:14:58 | 8 | 0 | 0 | 0 |
| [최신 기본 여정·정책·스모크·녹화](evidence/product/re54-eef3a7d-windows/result.json) | 17:15:04–17:16:23 | 38 | 0 | 0 | 0 |
| [서로 다른 PR 42·43의 재실행](evidence/product/re54-multiple-pr-eef3a7d/result.json) | 17:16:40–17:16:52 | 9 | 0 | 0 | 0 |
| [PR 50 검사 탭 조건부 요청](evidence/product/re54-pr50-checks-guard-eef3a7d/result.json) | 17:16:58–17:17:06 | 9 | 0 | 0 | 0 |
| [새 ID 1개·중복 0개·빈 이력 안내](evidence/product/re54-rerun-feedback-eef3a7d.json) | 17:17:11–17:17:15 | 3 | 0 | 0 | 0 |

기본 여정에서 실제 HTTP 응답 68건(직접 64, Chrome 4)이 제품의 공통 스키마를 통과했다. `PrList` 1, `Board` 21, `Handoff` 5, `Evidence` 23, `SummaryOutput` 1, `CheckOverview` 3, `HandoffWithChecks` 1, `Error` 3, `EventReceipt` 10건이다. PR 42에서 두 조건부 POST(요청 ID `5816.114`, `5816.158`)는 각각 1,600바이트였다. 첫 클릭은 `event-checkout-pass`를 추가해 이력 8→9건, 검토 보류→가능이 됐다. 두 번째 클릭의 추가는 0건이었다. 두 POST의 현재 검사와 이력 ID를 같은 DB의 전체 보드와 대조했다. [HTTP 원본 68건](evidence/product/re54-eef3a7d-windows/http.jsonl) · [이력 화면](evidence/product/re54-eef3a7d-windows/windows-rerun-history.png) · [보고서 화면](evidence/product/re54-eef3a7d-windows/windows-rerun-report.png)

최신 기본 여정은 한 번 녹화했다. 첫 재실행 클릭에서 검토 가능 표시까지 65.7ms, 보고서 표시까지 263.6ms였다(N=1). WebM은 1152×800, 60.2초, 723,896바이트다. 저장 후 새 Chrome에서 보관 파일의 SHA-256과 167프레임 재생 완료를 확인했다. AI 중단 중 원본 7개 조회, 데모 요약 복구, 백엔드 재기동, AI 활성·비활성 스모크, 종료 후 포트 해제도 통과했다. [WebM](evidence/product/re54-eef3a7d-windows/windows-pr42.webm) · [독립 재생과 SHA-256](evidence/product/re54-eef3a7d-windows/replay.json)

PR 48·49는 조합마다 한 세션에서 각 조건을 한 번 측정했다. 각 조합에서 Chrome Fetch 23건, 명시적 POST 4건(보고서 2회·검사 1회·이력 1회)이었다. PR 50 보고서도 조합별 한 세션이다. 첫 실행 실패와 자동 재시도는 0건이었다. PR 50의 대상 교체 및 기본 여정의 AI 중단·복구는 계획된 검사 단계다. 원시 증빙 커밋 `0cd19619fe86326e158a737595471b4c636cdb17`의 파일 55개를 디스크와 바이트 단위로 대조했다. PR 48·49·50의 `result.json`에 실제 URL·CDP 요청 ID·상태·바이트·SHA-256·`rawBody` 경로가 있다. gzip 29개는 압축 해제 후 각 CDP 본문 해시와 일치했다. 합성 루프백 인수이며 이전 제품 전체 여정, 호스팅 CI, 외부 모델, 원격 push는 미실행이다.

### Windows 재현

저장소 루트에서 사용한 명령이다. 재실행 시 `--output`에는 아직 없는 새 폴더를 쓰고, 녹화 재생에는 그 폴더의 WebM을 지정한다. `rerun-feedback.mjs`는 새 측정 폴더를 만들고 결과 위치를 출력한다.

```powershell
$product = 'eef3a7d45e5909dcd8df6a3658f32a80976cdc50'
$previous = '36651876bd4a1ee79f7183c36d9d528f4c490f63'
node --test tests/e2e/rerun-response-contract.test.mjs
node tests/e2e/report-open-cost.mjs --target $product --rerun-response after --output ops/evidence/observability/re54-eef3a7d-current
node tests/e2e/report-open-cost.mjs --target $product --rerun-response previous-server --backend-target $previous --output ops/evidence/observability/re54-eef3a7d-previous-backend
node tests/e2e/pr-target-change.mjs --target $product --report-rerun --rerun-response after --output ops/evidence/product/re54-pr50-eef3a7d-current
node tests/e2e/pr-target-change.mjs --target $product --report-rerun --rerun-response previous-server --legacy-backend $previous --output ops/evidence/product/re54-pr50-eef3a7d-previous-backend
node tests/e2e/run_product.mjs --suite all --record --target $product --rerun-response after --output ops/evidence/product/re54-eef3a7d-windows
node tests/e2e/replay_recording.mjs ops/evidence/product/re54-eef3a7d-windows/windows-pr42.webm
node tests/e2e/multiple-pr.mjs --target $product --output ops/evidence/product/re54-multiple-pr-eef3a7d
node tests/e2e/pr-target-change.mjs --target $product --guard --rerun-response after --output ops/evidence/product/re54-pr50-checks-guard-eef3a7d
node tests/e2e/rerun-feedback.mjs --target $product
```

검증기 자체 회귀는 3건 통과, 실패·스킵·미실행 0건이었다. `--rerun-response after`는 쿼리 있는 POST와 `CheckOverview`, `previous-server`는 같은 URL과 전체 `Board`, `before`는 쿼리 없는 POST와 전체 `Board`를 검사한다. 프론트의 조건부 요청 본문 지원과 백엔드의 조건부 요청 지원은 각 버전의 스키마에서 독립적으로 읽는다. 이전 프론트·백엔드 한 쌍의 보고서와 검사 탭은 `node tests/e2e/report-open-cost.mjs --target $previous --rerun-response before`로 재현할 수 있다. 기존 `--checks-first` 및 `--report-rerun-read`의 단계·명령도 유지한다. [검증기 회귀](../tests/e2e/rerun-response-contract.test.mjs) · [RE-39·RE-53 명령과 이전 서버 조합](evidence/observability/README.md)

## RE-55 모듈이 준비되지 않은 계약 검사

Windows에서 합성 PR 58의 같은 커밋 `60b0fbe231a0fa3c656e596e1971575a2c2d175c`를 세 번 검사했다. 제품 `7b643e72b38826b2952b5ec461bda7df9b664def`의 수집기·가져오기·실제 백엔드 HTTP를 사용했다. [변경 전 Windows 기록](evidence/ci-to-board/module-requirement-before.json) · [변경 후 제출 원본·보고서·재전송](evidence/ci-to-board/module-requirement-after.json)

| 회차 | 실행 환경과 검사 | 원본 상태 | 실제 실행 | 배포 검토 |
| --- | --- | --- | --- | --- |
| 1 | 필수 모듈 `QARelayFixtureReceipt58` 부재 | 환경 차단 | 아니요 | 보류 |
| 2 | 모듈 준비 후 본문 진입, 집계 없이 종료 | 미확인 | 미확인 | 보류 |
| 3 | 같은 모듈에서 영수증 검사 1개 통과 | 통과 | 예 | 가능 |

첫 원본은 PowerShell의 모듈 요구사항과 같은 커밋에서 재개할 방법을 안내했다. 세 번째 검사 뒤 첫 묶음 재전송은 `duplicate`를 반환했고, 보드에는 이력 3건과 마지막 판정이 남았다. 운영 회귀 34개와 통합 시나리오 1개가 각각 통과했다. 실패·스킵·미실행은 0개였다. 검증에는 Windows 10.0.26200, PowerShell 7.7.0, Python 3.12.10과 자식 프로세스 전용 합성 모듈을 사용했다. 호스팅 CI와 실제 모델 호출은 미실행이다. [운영 회귀와 Windows 명령](ci/README.md)

```powershell
$product = '7b643e72b38826b2952b5ec461bda7df9b664def'
$result = Join-Path ([IO.Directory]::CreateTempSubdirectory('qa-relay-pr58-').FullName) 'result.json'
py -3 -B tests/e2e/ci-module-requirement.py --target $product --phase after --output $result
```

## RE-56 세 가지 HTTP 404와 서버 경로

Windows 통합 제품 `ee574a57d4a5041a36ebbf36d148c7bcf285d051`에서 프론트 경유 GET 7건을 한 번 실행했다. 등록되지 않은 PR의 404에는 `/api/prs/{number}`, 누락된 원본의 404에는 `/api/evidence/{id}`가 표시됐다. 미등록 주소의 404에는 `httpRoute`가 없었다. 원본 복구 뒤 원본과 PR 42 보드가 모두 200이었고 데이터는 처음과 일치했다. 기존 15개 span의 경로 추정은 0건이었다. 집중 회귀 9건, 제품 인수 1건, 보관 파일 비교 1건이 통과했고 실패·스킵·미실행은 각각 0건이다. [실제 HTTP와 타임라인](evidence/observability/http-route-after.json) · [구형 추적 비교](evidence/observability/http-route-legacy.json) · [Windows 환경과 재현 명령](observability/README.md#re-56-서버-요청의-http-경로)

## RE-57 두 담당자가 공유한 검사 화면의 필수 통과 수

제품 `ee574a57d4a5041a36ebbf36d148c7bcf285d051`을 Windows Chrome 두 프로필에서 열었다. PR 42의 대상 SHA와 주소는 같았다. 첫 담당자가 필수·환경 차단을 선택했을 때 결제 검사 한 행과 ‘필수 검사 2개 중 1개 통과 · 선택 검사 5개’가 보였다. 새 개별 원본을 수집한 뒤 다음 담당자가 새로고침했을 때 표는 비었고 ‘필수 검사 2개 중 2개 통과 · 선택 검사 5개’와 검토 가능이 표시됐다. 필터를 고르는 동안 요청 0회, 두 번째 프로필의 첫 조회와 새로고침은 각각 PR 목록 GET 1회와 검사 GET 1회였다. 브라우저 쓰기 0회, 전체 이력은 8건에서 9건으로 늘었다. [첫 담당자 화면](evidence/product/required-check-count-after/windows-sender-selected.png) · [다음 담당자의 새로고침](evidence/product/required-check-count-after/windows-recipient-refreshed.png) · [변경 전](evidence/product/required-check-count-before/result.json) · [실행 결과](evidence/product/required-check-count-after/result.json)

두 프로필에서 준비·제품·정리 3개가 통과했다. 같은 제품의 전체 Windows 시나리오 38개가 통과했고 실제 HTTP 응답 68개가 스키마에 맞았다. 실패·스킵·미실행은 각 실행에서 모두 0개였다. 기본 흐름과 필수 스킵, AI 중단·복구, 백엔드 재기동에 합성 원본과 결정론적 요약을 사용했다. 독립 Chrome 세션이 743,887바이트 WebM을 끝까지 재생했다(60.4초, 168프레임). 호스팅 CI와 실제 모델 호출은 미실행이다. [전체 실행과 파일 해시](evidence/product/re57-ee574a5-windows/result.json) · [재생 기록](evidence/product/re57-ee574a5-windows/replay.json) · [시연 영상](evidence/product/re57-ee574a5-windows/windows-pr42.webm)

```powershell
$product = 'ee574a57d4a5041a36ebbf36d148c7bcf285d051'
$results = [IO.Directory]::CreateTempSubdirectory('qa-relay-required-count-').FullName
node tests/e2e/multiple-pr.mjs --target $product --filter-link after --required-count --output (Join-Path $results 'two-profiles')
node tests/e2e/run_product.mjs --suite all --record --target $product --rerun-response after --output (Join-Path $results 'windows')
node tests/e2e/replay_recording.mjs (Join-Path $results 'windows/windows-pr42.webm')
```

## RE-58 일부 스킵된 필수 계약 검사의 재개

Windows에서 제품 `1e36d14634e41cda287fd7ee3648157955f11e6e`의 수집기와 가져오기 명령을 실행하고 실제 백엔드에서 보드, 상세 보고서와 제출 원본을 열었다. 합성 PR 57의 대상은 세 회차 모두 `0777251de0897002484e6286ccc524e13163e5cb`이었다. [변경 전 원본](evidence/ci-to-board/partial-skip-before.json) · [변경 후 세 회차와 재전송](evidence/ci-to-board/partial-skip-after.json)

| 회차 | 통과 / 실패 / 스킵 | 원본 상태 | 배포 검토 |
| --- | --- | --- | --- |
| 1 | 0 / 0 / 3 | 건너뜀 | 보류 |
| 2 | 2 / 0 / 1 | 전체 결과 미확인. 원본에 세 집계와 같은 커밋에서 건너뛴 검사를 포함해 다시 실행하는 방법을 표시 | 보류 |
| 3 | 3 / 0 / 0 | 통과 | 가능 |

2차 묶음 재전송은 `duplicate`였고 전체 이력은 3건이었다. 이후에도 세 원본이 모두 열렸다. 운영 집중 회귀 24개와 제품 인수 1개가 통과했고 실패·스킵·미실행은 각 0개였다. 표의 스킵은 합성 PR에 제출한 개별 검사 집계다. Windows 10.0.26200, PowerShell 7.7.0과 Python 3.12.10에서 실행했다. 호스팅 CI와 실제 모델 호출은 미실행이다. [수집기 분류와 Windows 회귀 명령](ci/README.md)

```powershell
$product = '1e36d14634e41cda287fd7ee3648157955f11e6e'
$result = Join-Path ([IO.Directory]::CreateTempSubdirectory('qa-relay-partial-skip-').FullName) 'result.json'
py -3 -B tests/e2e/ci-skipped-contracts.py --target $product --partial --phase after --output $result
```

## RE-59 요약에 적힌 PR·SHA·기준 시각

Windows 11 빌드 26200의 Chrome 158에서 제품 `ee6999c8fd908e1dde70e92339de278575474256`의 PR 42 보고서를 열고 저장했다. 같은 프론트에 이전 백엔드 `ee574a57d4a5041a36ebbf36d148c7bcf285d051`를 연결해서도 확인했다. 합성 어댑터는 현재 원본 일곱 개를 인용하면서 첫 줄의 SHA 또는 UTC 날짜를 바꿨다. [이전 SHA가 화면과 파일에 남은 첫 측정](evidence/product/handoff-citations/re59-before/result.json) · [2월 30일이 남은 중간 프론트](evidence/product/handoff-citations/re59-date-before/result.json)

| 합성 요약과 백엔드 | 일반 HTTP에 잘못된 줄 | 화면 | 실제 UTF-8 다운로드 |
| --- | ---: | ---: | ---: |
| 이전 SHA, 최신 백엔드 | 0 | 0 | 0 · 1,080바이트 |
| 이전 SHA, 이전 백엔드 | 1 | 0 | 0 · 1,080바이트 |
| 2월 30일, 이전 백엔드 | 1 | 0 | 0 · 1,080바이트 |

세 번 모두 같은 SHA·검토 보류·10:06 UTC·현재 원본 7개가 남았다. 브라우저는 저장까지 PR 목록과 상세 보고서를 각각 한 번 읽었다. 정상 어댑터가 돌아온 다음 같은 주소를 열자 데모 요약을 다시 읽을 수 있었다. 세 시나리오가 통과했고 실패·스킵·미실행은 각각 0개였다. 파일별 SHA-256을 다운로드 바이트와 대조했다. [최신 제품](evidence/product/handoff-citations/re59-ee6999c-current/result.json) · [이전 백엔드](evidence/product/handoff-citations/re59-ee6999c-previous-backend/result.json) · [이전 백엔드의 날짜](evidence/product/handoff-citations/re59-ee6999c-previous-date/result.json)

```powershell
$product = 'ee6999c8fd908e1dde70e92339de278575474256'
$previous = 'ee574a57d4a5041a36ebbf36d148c7bcf285d051'
$results = [IO.Directory]::CreateTempSubdirectory('qa-relay-handoff-target-').FullName
node tests/e2e/handoff-citations.mjs --target $product --report-target after --output (Join-Path $results current)
node tests/e2e/handoff-citations.mjs --target $product --backend-target $previous --report-target after --output (Join-Path $results previous)
node tests/e2e/handoff-citations.mjs --target $product --backend-target $previous --report-target after --invalid-target-date --output (Join-Path $results calendar)
```
