# QA Relay

QA 교대 때는 **결제 검사가 실패했는지, 환경 문제로 실행조차 못 했는지** 알아야 다음 작업을 정할 수 있다. QA Relay는 PR의 대상 커밋과 검사 회차를 기준으로 결과와 원본을 한 보드에 모은다.

**PR 42 · 결제 완료 화면의 영수증 링크.** 아래는 Windows Chrome에서 합성 입력으로 실행한 QA Relay의 실제 화면이다. 양쪽의 대상 커밋은 `2222222…`로 같다. 화면을 누르면 원본 크기로 열린다.

| 결제 1차 · 필수 1/2 통과 · **검토 보류** | 결제 2차 · 필수 2/2 통과 · **검토 가능** |
| --- | --- |
| `unit-tests`만 통과했다. 결제 테스트 환경이 준비되지 않아 `checkout-flow`를 실행하지 못했다. | 로컬 데모 재실행으로 같은 SHA의 결제 검사 원본이 추가됐다. 원본에서 개별 실행과 통과를 확인했다. |
| [![10:06 UTC 보드. 결제 1차는 환경 차단, 원본은 ev-checkout-blocked](docs/readme-assets/windows-initial.png)](docs/readme-assets/windows-initial.png) | [![10:10 UTC 보드. 결제 2차는 통과, 원본은 ev-checkout-pass](docs/readme-assets/windows-reviewable.png)](docs/readme-assets/windows-reviewable.png) |

두 화면 모두 선택 검사 `report-format`은 실패다. 다음 담당자는 이 검사의 날짜 형식 오류를 이어서 확인할 수 있다. 이전 SHA `1111111…`의 결제 통과는 이력에 남고, 백엔드는 대상 SHA의 최신 개별 원본으로 필수 통과 수를 계산한다. **검토 가능**은 배포 검토를 시작할 수 있다는 뜻이다. 배포 승인은 별도다. [60.5초 실제 시연](docs/readme-assets/windows-pr42.webm) · [결제 1차 원본](contracts/examples/evidence/ev-checkout-blocked.json) · [2차 원본](contracts/examples/evidence/ev-checkout-pass.json)

요약에서 검사별 원본으로 내려가는 순서는 GitLab을, 검사별로 재실행을 묶고 결과를 거르는 방식은 Buildkite를 참고했다. [GitLab Unit test reports](https://docs.gitlab.com/ci/testing/unit_test_reports/) · [Buildkite Test suites overview](https://buildkite.com/docs/pipelines/configure/tests/test-suites) · [화면 설계와 출처](docs/frontend-design.md)

## Windows에서 로컬 데모 실행

Python 3.12와 Node.js가 설치된 Windows에서 PowerShell로 **전체 제품 작업본의 루트**를 열고 실행한다. 기본 데이터는 합성 PR 42이며, 화면의 **데모 요약**은 비용 없는 결정론적 어댑터가 만든다.

```powershell
py -3 ops/run_demo.py
```

1. 콘솔의 주소(기본 `http://127.0.0.1:4173/`)에서 **검사 결과**를 연다. 새 DB에서는 `ev-checkout-blocked`에 실제 실행 여부가 `false`로 기록돼 있다.
2. **로컬 데모 재실행**을 누른 뒤 `ev-checkout-pass`를 연다. 결제 2차의 실행 여부는 `true`다. **재실행 이력**에서 결제 검사를 펼치면 이전 SHA의 통과, 현재 SHA의 1차 환경 차단과 2차 통과가 보인다. 같은 버튼을 다시 눌러도 이력은 9건이다.
3. **인수인계 보고서**에서 결과 SHA, 기준 시각, 검사 범위, 미확인 항목과 원본을 확인한다. **보고서 저장**은 현재 보고서를 UTF-8 텍스트로 보관한다. [Windows에서 저장한 보고서 예시](ops/evidence/product/saved-handoff/verified/qa-relay-pr-50-b80f06cd6c76b96ed8ec8650eacb9d43983ff96a-20260112T100000Z.txt)

`Ctrl+C`로 실행기가 시작한 서비스를 함께 종료한다. 같은 명령으로 재시작하면 기본 DB `.qa-relay/demo.sqlite3`의 이력을 이어 본다. 1차부터 다시 보려면 `--db-path`에 아직 없는 파일명을 지정한다.

```powershell
py -3 ops/run_demo.py --db-path .qa-relay/pr42-fresh.sqlite3
```

**AI를 끄고 실행**하려면 기존 데모를 종료하고 `py -3 ops/run_demo.py --without-ai`를 실행한다. `QA_AI_ENABLED=0`도 같은 모드다. 프론트와 백엔드만 기동하고 보고서에 **요약 미제공**을 표시한다. 판정, 검사별 원본, 재실행 이력은 계속 열린다.

## 다음 담당자에게 검사 위치 전달

1. 결제 1차 상태에서 **검사 결과 → 필수만 → 환경 차단**을 선택한다. 송신 화면에는 결제 검사 1행이 보인다. 주소 표시줄에서 `pr=42`, `scope=required`, `status=environment_blocked`가 담긴 주소를 복사한다. [송신자 화면](docs/readme-assets/windows-sender-selected.png)
2. 같은 로컬 데모에서 새 브라우저 프로필로 주소를 연다. 수신자의 390px 화면에도 같은 PR·SHA, 두 필터, 결제 1행이 보인다.
3. 검증에서는 별도 수집기가 결제 2차 통과 이벤트를 보냈다. 수신자가 새로고침하자 두 필터는 유지되고 **환경 차단 1행 → 0행**, 전체 검사 이력은 **8건 → 9건**이 됐다. [수신자 화면](docs/readme-assets/windows-recipient-refreshed.png) · [두 프로필의 실행 기록](ops/evidence/product/check-filter-link-after/result.json)

보고서를 읽을 때는 데모 요약의 증빙 ID를 눌러 원본을 연다. 키보드로는 Enter로 열고 Esc로 인용 위치에 돌아온다. 검사에 제출된 원본이 판정에서 제외됐다면 **제출 이력 보기**에서 해당 SHA의 시도와 원본을 확인한다. [요약 인용 화면](frontend/evidence/handoff/inline-citations/unresolved-citation-320.png) · [제출 이력 화면](frontend/evidence/history/submitted-attempt-320.png)

재실행 전 PR 42의 합성 요약에 판정이 ‘검토 가능’으로 잘못 적히자, 보고서 화면과 저장 파일 모두 **요약 미제공**을 표시했다. 두 곳에서 실제 판정인 **검토 보류**, 기준 시각(10:06 UTC), 현재 원본 7개를 확인할 수 있었고, 다음 정상 응답에서 데모 요약이 다시 보였다.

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

## Windows 테스트와 검증 범위

루트에서 PowerShell 7.5 이상으로 변경한 경로의 명령을 실행한다. 브라우저 검증에는 설치된 Windows Chrome 또는 Edge가 필요하다. `--smoke`는 로컬 서비스 기동과 프론트를 통한 보드·보고서 조회를 확인하고 종료한다.

```powershell
pwsh -NoProfile -File contracts/Test-Contracts.ps1
node --test --test-concurrency=1 (Get-ChildItem frontend/test -File -Filter '*.test.mjs').FullName
py -3 -m unittest discover -s backend/tests -v
py -3 -m unittest discover -s ai-server/tests -v
py -3 ops/run_demo.py --smoke
py -3 ops/run_demo.py --without-ai --smoke
```

아래는 각 **제품 커밋**의 Windows 기록이다. 화면의 `2222222…`는 검사 대상인 합성 PR의 SHA다.

| 검증한 범위 | 제품 SHA | 통과 / 실패 / 스킵 / 미실행 | 근거 |
| --- | --- | --- | --- |
| PR 42 보드·원본·재실행, AI 중단·복구, 정책·계약, 기동·영상 (RE-02~04) | `2d7609d355df4250ed5c041a60e9d41c12b82331` | 38 / 0 / 0 / 0 | [원본 캡처 해시와 결과](ops/evidence/product/2d7609d-windows/result.json) · [영상 재생 기록](ops/evidence/product/2d7609d-windows/replay.json) |
| PR 42 필터 주소 전달 (RE-40, 준비·제품 경로·정리) | `d525c6d74bd56f89a9ede4c3244834b4b64893ff` | 3 / 0 / 0 / 0 | [송신·수신 결과](ops/evidence/product/check-filter-link-after/result.json) |
| PR 42 보고서 판정과 요약 문구 (RE-41, 백엔드 조합별 1회) | `5fecb5daddaee4c32c12a9b1b2c12a684aeaa020` | 2 / 0 / 0 / 0 | [제품 백엔드 결과](ops/evidence/product/handoff-citations/re41-5fecb5d-current/result.json) · [이전 백엔드 결과](ops/evidence/product/handoff-citations/re41-5fecb5d-previous-backend/result.json) |

RE-41에서 제품 백엔드의 일반 HTTP 응답은 요약 미제공이었고, 이전 백엔드(`e96125e`)의 일반 응답에는 ‘검토 가능’ 문구가 1건 남았다. 두 조합 모두 Windows 화면과 다운로드한 보고서(각 1,080바이트)에서 이 문구는 0건이었다. [HTTP 응답과 다운로드 원본](ops/VERIFY.md#re-41-보고서의-보류-판정과-요약-문구)

같은 범위를 재현할 때는 검증한 제품 커밋을 지정한다. 통합 검증기는 Git과 Windows 기본 tar를 사용한다.

```powershell
node tests/e2e/run_product.mjs --target 2d7609d355df4250ed5c041a60e9d41c12b82331 --record
node tests/e2e/multiple-pr.mjs --target d525c6d74bd56f89a9ede4c3244834b4b64893ff --filter-link after
node tests/e2e/handoff-citations.mjs --target 5fecb5daddaee4c32c12a9b1b2c12a684aeaa020 --review-statement after
node tests/e2e/handoff-citations.mjs --target 5fecb5daddaee4c32c12a9b1b2c12a684aeaa020 --review-statement after --backend-target e96125e086d8ccad4558564df397f7ac61db5df7
```

RE-42·43이 사용자 흐름에 미치는 영향은 아직 확인하지 않았다. 호스팅 CI, 실제 모델 호출·평가, 외부 배포는 미실행이다. [프로젝트 상태](STATE.md) · [운영 인계](ops/HANDOFF.md)
