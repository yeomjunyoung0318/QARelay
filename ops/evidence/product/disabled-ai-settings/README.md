# RE-36 Windows 데모에서 AI를 끈 상태로 보고서 열기

통합 제품 `3b23f9b584d298ad7131ece60e7a3a1e35bdd8c7`에서 기존 AI 연결 설정이 잘못되어 있어도 두 비활성 옵션 모두 PR 42를 열었다. 두 보고서는 검토 보류와 현재 원본 7개를 표시했다. 비활성 상태에서 만든 보고서 4건의 OTLP 요약 CLIENT는 0건이었다. 기본 활성 상태의 데모 보고서 1건에서는 성공한 요약 CLIENT 1건이 기록됐다. 최종 고유 사례는 통과 7, 실패 0, 스킵 0, 미실행 0이다. [사례별 집계와 실행 기록 연결](acceptance.json)

변경 전에는 비활성 설정에서도 잘못된 요약 기한이 백엔드 종료 1로, 잘못된 AI 포트가 실행기 종료 2로 이어졌다. [변경 전 기동 기록](../disabled-ai-settings-before.json)

## PR 42의 보드와 원본

합성 데이터(`synthetic local`)의 PR 대상은 `2222222222222222222222222222222222222222`다. 두 설정에서 프론트를 거친 보드는 판정 기준 시각 `2026-01-12T10:06:00Z`, `on_hold`, 검사 7개, 이전 SHA를 포함한 이력 8건을 반환했다. 검증기는 이력의 각 이벤트와 검사별 결과를 제품 사본의 보드 예제와 대조했다. 보고서는 같은 PR·SHA에서 `summaryMode=unavailable`, `summary=null`을 반환했다. [Chrome이 받은 보드·보고서·원본](live-cases/flag-off-responses.json) · [환경변수로 비활성화한 프론트 HTTP 응답](live-cases/env-off-responses.json)

Chrome에서 검사 화면의 ‘인수인계 보고서’를 누르고 필수 검사 `checkout-flow`의 원본을 열었다. 원본 `ev-checkout-blocked`는 같은 PR·SHA의 1차 검사이며 관찰 시각은 `2026-01-12T10:01:00Z`였다. 화면의 ‘환경 차단’, ‘실행하지 않음’, 결제 픽스처 미준비 메시지가 `GET /api/evidence/ev-checkout-blocked` 응답과 일치했다. [보고서 화면](live-cases/windows-report.png) · [원본 창](live-cases/windows-original.png)

| 데모 실행 조건 | 실행기와 사용자가 관찰한 결과 | 보고서 생성 / 요약 CLIENT |
| --- | --- | --- |
| `--without-ai`, 기존 `QA_AI_ENABLED=1`, `QA_AI_TIMEOUT_MS=250ms` | 프론트와 백엔드 기동. Chrome에 ‘요약 미제공’과 원본 표시 | 2 / 0 |
| `QA_AI_ENABLED=0`, `QA_AI_PORT=unset`, `QA_AI_URL=http://127.0.0.1:invalid/v1/summaries` | 프론트와 백엔드 기동. 프론트를 통한 보드·보고서·원본 조회 성공 | 2 / 0 |
| 기본 활성 `--smoke`, 정상 설정 | 로컬 데모 어댑터를 포함한 세 서비스 기동. ‘데모 요약’, 종료 0 | 1 / 1 |
| 활성 `QA_AI_TIMEOUT_MS=250ms` | 백엔드가 1–60000 범위 정수를 요구하고 종료. 실행기 종료 1 | 보드 열기 전 종료 |
| 활성 `QA_AI_PORT=unset` | 실행기가 AI 포트 번호를 요구하고 종료 2. 서비스 로그 0개 | 기동 전 종료 |
| `--without-ai`, `QA_FRONTEND_PORT=0` | 서비스 포트 허용 범위 1–65535 위반으로 종료 1. 서비스 로그 0개 | 기동 전 종료 |
| `QA_AI_ENABLED=0`, `QA_BACKEND_PORT=unset` | 백엔드 포트 정수 변환 오류로 종료 2. 서비스 로그 0개 | 기동 전 종료 |

비활성 두 사례는 각각 준비 확인과 사용자 조회에서 보고서를 한 번씩 생성했다. 네 `qa.handoff.build` 모두 `qa.summary.enabled=false`, `qa.summary.mode=unavailable`이었다. 각 실행기 자식 PID와 서비스 로그에서 확인한 제품 프로세스는 프론트·백엔드 두 개였다. 기본 활성 대조군의 CLIENT는 같은 trace에서 보고서 생성 span을 부모로 가리켰다. [옵션 비활성 OTLP](live-cases/flag-off-otlp.jsonl) · [환경변수 비활성 OTLP](live-cases/env-off-otlp.jsonl) · [기본 활성 OTLP](active-default-otlp.jsonl)

## 실행 환경과 최초 기록

2026-12-02 08:27–08:28 KST에 Win32NT 빌드 26200, Python 3.12.10, Node 26.13.1, 설치된 Windows Chrome 158.0.8127.107(1440×1000)에서 확인했다. 검증기는 대상 Git 커밋의 제품을 임시 위치로 내보내고 그 사본의 `ops/run_demo.py`를 실행한다. 사례마다 새 SQLite·원본 사본·루프백 포트를 할당하며, 브라우저 1회에는 임시 Chrome 프로필을 사용한다.

전체 명령의 첫 실행은 대조 사례 5개를 통과했다. 비활성 두 데모도 준비 문구까지 출력했지만, 검증기가 Windows 콘솔 호스트를 미등록 자식으로 처리해 두 사례의 후속 검사를 수행하기 전에 멈췄다. 독립 프로세스에서 `conhost.exe` 생성을 확인한 뒤 검증기에 콘솔 호스트의 이름과 PID를 별도로 보존했다. 같은 제품 SHA로 두 비활성 사례만 다시 실행해 모두 통과했다. [첫 실행 원본과 진단](result.json) · [재검증한 두 사례의 Chrome·프로세스·종료 기록](live-cases/result.json)

각 실행에서 종료 뒤 배정 포트의 재바인딩과 임시 폴더 삭제가 성공했다. 상시 데모는 검증을 마치고 검증기가 소유한 실행기 트리를 종료해 코드 1을 기록했다. 재검증에서는 두 데모의 제품 자식 4개와 콘솔 호스트 2개의 PID가 모두 종료됐다.

## Windows 재현

저장소 루트에서 다음 명령을 한 번 실행하면 7개 사례와 정리 결과를 새 `.qa-relay/disabled-ai-<시각>` 폴더에 기록한다. 프론트·백엔드 포트 오류 사례는 의도한 입력 거부를 확인해야 통과한다.

```powershell
$product = '3b23f9b584d298ad7131ece60e7a3a1e35bdd8c7'
node tests/e2e/disabled-ai-settings.mjs --target $product
```

아래는 보관된 최초 실행과 선별 재검증의 인수다. 다른 위치에 결과를 보관하려면 `--output`에 새 폴더 이름을 지정한다.

```powershell
node tests/e2e/disabled-ai-settings.mjs --target $product --output ops/evidence/product/disabled-ai-settings
node tests/e2e/disabled-ai-settings.mjs --target $product --case flag-off --case env-off --output ops/evidence/product/disabled-ai-settings/live-cases
```
