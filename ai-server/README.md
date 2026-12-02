# QA 인수인계 데모 요약 서버

백엔드가 현재 PR의 검사 목록과 판정을 정제해서 보내면 다음 QA 담당자가 볼 한국어 요약, 미해결 항목, 다음 단계, 근거 ID를 반환한다. 같은 입력은 항상 같은 결과를 만든다. Python 표준 라이브러리만 사용한다.

## 입력부터 응답까지

1. `server.py`가 루프백에서 `POST /v1/summaries`의 UTF-8 JSON 본문을 읽는다.
2. `src/handoff_summary/contract.py`가 공통 스키마의 `SummaryInput` 필드, 식별자, 시각, 상태를 확인한다. 검사 ID는 행마다 고유해야 하고 한 근거 ID를 두 검사에 연결할 수 없다. 여러 검사에서 근거가 누락된 경우에는 각각 `null`을 허용한다. 원본 로그·명령·URL 등 계약 밖의 필드와 중복 JSON 키는 400이다.
3. `src/providers/demo.py`가 PR, SHA, 기준 시각과 백엔드의 `reviewState`를 표시하고 필수·선택 검사와 원본 ID를 연결한다. 통과·실패 기록에 개별 근거가 없으면 실행 결과를 알 수 없다고 쓴다. 다음 단계는 담당자가 확인할 항목이다.
4. 응답 전 `contract.py`가 `SummaryOutput`의 필드와 인용 ID를 입력에 대조한다. 어댑터가 잘못된 응답을 만들면 500이고, 백엔드가 요약 미제공 상태를 처리한다. 원본 링크는 백엔드 보고서가 제공한다.

공통 필드와 경로는 [서비스 계약](../contracts/README.md)에 정의되어 있다.

검사에 현재 원본이 있으면 다음 단계 한 줄에 필수·선택 여부, 검사 ID, 확인할 내용과 같은 검사의 근거 ID를 담는다. 예를 들어 PR 42의 결제 검사는 `필수 검사 checkout-flow · 검사에 필요한 환경 조건을 확인하세요. [ev-checkout-blocked]`로 표시한다. 요약·미해결 항목·다음 단계가 같은 원본을 인용하면 `evidenceIds`에는 그 ID를 한 번만 담는다. 원본 확보, 빈 검사 목록 확인, 전체 통과 후 인계처럼 특정 원본을 가리키지 않는 안내는 인용 없이 표시한다.

## Windows에서 실행

저장소 루트에서 실행한다. 기본 주소는 `http://127.0.0.1:4311`이다. `QA_AI_PORT`에는 1–65535 사이의 정수를 지정할 수 있다. `Ctrl+C`로 종료한다.

```powershell
py -3 ai-server/server.py
```

다른 PowerShell에서 프로세스 상태와 합성 PR 42의 요약을 확인한다.

```powershell
$port = if ($env:QA_AI_PORT) { $env:QA_AI_PORT } else { 4311 }
$base = "http://127.0.0.1:$port"
Invoke-RestMethod "$base/health"
$demo = Invoke-RestMethod "$base/v1/summaries" -Method Post -ContentType 'application/json; charset=utf-8' -InFile contracts/examples/summary-input.json
$demo.nextSteps
$demo.evidenceIds
py -3 -m unittest discover -s ai-server/tests -v
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

## RE-07 합성 데모 평가

서버를 실행한 상태에서 저장소 루트에서 다음 명령을 실행한다. 평가 클라이언트도 `QA_AI_PORT`를 사용한다.

```powershell
py -3 ai-server/evaluate.py
```

고정 입력은 [계약의 합성 PR 42](../contracts/examples/summary-input.json)에 [시나리오별 변경값](evaluation/cases.json)의 `overrides`를 적용해 만든다. 각 `expected`에는 대상 판정, 검사 범위, 요약에 들어갈 관찰, 미해결 항목, 다음 단계, 인용할 근거 ID가 있다.

| 시나리오 | 확인할 내용 |
| --- | --- |
| 초기 보드 | 필수 결제 검사의 환경 차단, 선택 검사의 실패 등 일곱 상태를 구분한다. |
| 검토 가능과 선택 검사 실패 | 결제 검사와 단위 검사의 통과 근거를 인용하고 선택 검사의 실패를 미해결 항목에 남긴다. |
| 실행 근거 누락 | 근거가 없는 통과·실패는 결과 미확인으로, 미실행 기록은 실행 근거의 부재와 함께 표시한다. |
| 빈 검사 목록 | 검사 범위와 결과를 알 수 없다고 표시하고 목록 확인을 요청한다. |
| 백엔드 보류 유지 | 요약 입력의 유일한 검사가 통과해도 백엔드가 보낸 보류를 그대로 표시한다. |

`evaluate.py`는 요약과 미해결 항목을 각각 해당 구역의 기대 문구와 대조한다. 실제 등장 횟수가 기대보다 많으면 초과한 행 수를 `unsupportedFactLines`에, 적으면 부족한 행 수를 `missingFactLines`에 더한다. 예를 들어 통과한 검사를 미해결 목록에 추가하면 초과 1행이다. 필수 검사의 실패가 두 구역에 한 번씩 예정되어 있으면 양쪽에 한 번씩 있어야 한다. 구역 안에서 행 순서는 자유이고, 문구는 정확히 일치해야 한다.

판정, 다음 단계, 근거 ID의 오류도 각각 집계한다. 연결 불가는 `unmeasured`에 기록하고, 실패나 미측정 사례가 있으면 종료 코드 1을 반환한다. 서버를 기동하지 않고 합성 응답의 구역 오류·중복·누락과 종료 코드를 확인하려면 다음 집중 회귀를 실행한다.

```powershell
py -3 -m unittest discover -s ai-server/tests -p test_demo_evaluation.py -v
```

### RE-49 다음 단계 근거 검증

2026-12-02 06:29 UTC, Windows 네이티브 Python 3.12.10에서 `809b33a` 기반 변경을 확인했다. PR 42의 실제 HTTP 응답에서 다음 단계 6줄 모두가 해당 검사의 현재 원본을 인용했고, `evidenceIds`는 서로 다른 ID 7개였다. [변경 전 다음 단계 화면과 측정값](../ops/evidence/product/next-step-sources-before/result.json)

기본 평가 5/5건이 통과했고 미측정은 0건이었다. 안내 12건 중 7건은 해당 검사의 원본을 인용했고, 원본 확보·목록 확인·인계 안내 5건은 기존 문구와 일치했다. 결제 안내의 인용을 단위 검사의 `[ev-unit]`으로 교체하거나 인용만 제거하면 각각 4/5건 통과, 종료 코드 1이었다. 두 변형 모두 잘못된 안내 1건과 누락된 기대 안내 1건으로 집계됐다.

다음 명령으로 HTTP 응답과 두 변형의 회귀를 확인할 수 있다. 이 2개를 포함해 AI 서버 테스트 23개가 통과했고 실패·스킵은 0개였다.

```powershell
py -3 -m unittest discover -s ai-server/tests -k next_step -v
```

### RE-37 구역별 평가 결과

2026-12-01 23:31 UTC, Windows와 Python 3.12.10에서 `e0581f3` 기반 변경을 검증했다. 정상 데모와 두 구역의 순서만 뒤집은 응답은 각각 5/5건 통과, 종료 코드 0이었다. 실제 HTTP 응답을 채점 직전에 변형한 결과는 다음과 같다.

| 미해결 목록에 적용한 변경 | 초과 행 | 누락 행 | 통과한 시나리오 | 종료 코드 |
| --- | ---: | ---: | ---: | ---: |
| 통과한 `unit-tests` 추가 | 1 | 0 | 4/5 | 1 |
| 실패한 `report-format` 중복 | 1 | 0 | 4/5 | 1 |
| 실패한 `report-format` 누락 | 0 | 1 | 4/5 | 1 |

평가기 집중 회귀 8개를 포함해 AI 서버 테스트 21개가 통과했다. 실패와 스킵은 0개다. [수정 전 측정 기록](../ops/evidence/ai-evaluation-sections-before.json)

### RE-07 초기 측정

2026-12-01 18:31 UTC에 Windows 네이티브, Python 3.12.10, PowerShell 7.7.0에서 서비스 커밋 `0be5977`과 계약 `0c59df3`을 사용했다. 대상은 합성 PR 42의 SHA `2222222222222222222222222222222222222222`다.

| 항목 | 결과 |
| --- | --- |
| 고정 시나리오 | 측정 5, 통과 5, 실패 0, 미측정 0 |
| 요약·미해결 서술 | 33행에서 기대 범위 밖 0행, 누락 0행, 판정 오류 0/5건 |
| 다음 단계 | 기대 12건 중 12건 일치, 잘못된 조치 0건 |
| 근거 ID | 시나리오별 기대 11건 중 11건 인용, 입력 밖 0건 |
| 독립 스키마 검증 및 반복 요청 | PowerShell `Test-Json`으로 입력·응답 5쌍 확인, 동일 입력의 HTTP 응답 본문 5쌍 일치 |
| 집중 회귀 | 17개 통과, 실패 0, 스킵 0 |
| 기존 계약 검사 | 132개 통과, 실패 0, 스킵 0 |

실제 모델 평가와 실 CI 연결은 미실행이다. 통합본에서는 백엔드가 보낸 검사 목록과 판정으로 같은 두 HTTP 경로를 검증한다.
