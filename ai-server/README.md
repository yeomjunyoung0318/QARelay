# QA 인수인계 데모 요약 서버

백엔드가 현재 PR의 검사 목록과 판정을 정제해서 보내면 다음 QA 담당자가 볼 한국어 요약, 미해결 항목, 다음 단계, 근거 ID를 반환한다. 같은 입력은 항상 같은 결과를 만든다. Python 표준 라이브러리만 사용한다.

## 입력부터 응답까지

1. `server.py`가 루프백에서 `POST /v1/summaries`의 UTF-8 JSON 본문을 읽는다.
2. `src/handoff_summary/contract.py`가 공통 스키마의 `SummaryInput` 필드, 식별자, 시각, 상태를 확인한다. 검사 ID는 행마다 고유해야 하고 한 근거 ID를 두 검사에 연결할 수 없다. 여러 검사에서 근거가 누락된 경우에는 각각 `null`을 허용한다. 원본 로그·명령·URL 등 계약 밖의 필드와 중복 JSON 키는 400이다.
3. `src/providers/demo.py`가 PR, SHA, 기준 시각과 백엔드의 `reviewState`를 표시하고 필수·선택 검사와 원본 ID를 연결한다. 통과·실패 기록에 개별 근거가 없으면 실행 결과를 알 수 없다고 쓴다. 다음 단계는 담당자가 확인할 항목이다.
4. 응답 전 `contract.py`가 `SummaryOutput`의 필드와 인용 ID를 입력에 대조한다. 어댑터가 잘못된 응답을 만들면 500이고, 백엔드가 요약 미제공 상태를 처리한다. 원본 링크는 백엔드 보고서가 제공한다.

운영 코드와 집중 회귀를 먼저 검토할 수 있게 묶고, RE-07 고정 평가 세트와 측정은 별도 변경으로 분리한다. 서비스 간 인터페이스는 [공통 계약](../contracts/README.md)을 따른다.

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
Invoke-RestMethod "$base/v1/summaries" -Method Post -ContentType 'application/json; charset=utf-8' -InFile contracts/examples/summary-input.json
py -3 -m unittest discover -s ai-server/tests -v
```
