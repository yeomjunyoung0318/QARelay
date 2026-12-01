# Windows 이벤트 반영과 요약 장애 측정

Windows 네이티브, PowerShell 7.7.0, Python 3.12.10, Node.js 26.13.1에서 수행했다. 각 행은 새 DB와 원본 사본을 사용했다. 프론트에 일곱 상태의 새 이벤트를 한 번 또는 두 번씩 제출하고 보드·보고서를 연속 조회했다. 시간은 이벤트 제출부터 응답 수신까지의 누적 ms다. `before-tracing`은 파일 계측 추가 전, `with-tracing`은 동일 입력 순서에 계측을 켠 경우다. `ai-off-before`는 실행기가 AI를 기동하지 않고 백엔드가 연결을 시도하던 버전이다.

| 코드·조건 | 성공/시도 | 수집 p50 / p95 | 보드 p50 / p95 | 보고서 p50 / p95 | 연결된 시도 | 요약 호출 / 오류 | 환경 차단 시도 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `7e9f2b7` 계측 전 | 14/14 | 18.614 / 41.076 | 31.913 / 54.105 | 53.906 / 78.663 | 0/14 | 미측정 | 미측정 |
| `e7ff610` 계측 후 | 14/14 | 18.654 / 22.672 | 32.693 / 38.230 | 55.503 / 80.873 | 14/14 | 14 / 0 | 2 |
| `e7ff610` AI 미기동 | 7/7 | 20.205 / 39.236 | 34.850 / 71.785 | 1063.032 / 1093.285 | 7/7 | 7 / 7 | 1 |
| `d9cefde` AI 명시적 비활성 | 7/7 | 21.249 / 34.143 | 35.111 / 55.693 | 52.264 / 69.761 | 7/7 | 0 / 0 | 1 |

네 조건 모두 실패·스킵·미측정 지연 0건이다. 합성 PR의 SHA는 `2222222222222222222222222222222222222222`다. 각 상태에 맞는 필수 검사 판정과 같은 증빙 ID가 보고서에 나타났다. RE-09 이전에는 AI 미기동 중에도 일곱 번 연결 기한을 기다렸다. 이후 일곱 보고서 모두 명시적 비활성을 기록했고 요약 연결은 0번이었다. 같은 Windows 환경에서 보고서 p50이 1,010.768 ms 줄었다. 표본 수와 프로세스 부하에 따라 백분위는 달라진다.

- 계측 전 [시도별 HTTP 응답 검증](before-tracing/measurements.json). 당시 생성된 추적 파일은 0개였다.
- 계측 후 [시도별 HTTP 응답 검증](with-tracing/measurements.json) · [OTLP 원본](with-tracing/traces.jsonl). 샘플에 속한 span은 112개다.
- AI 미기동 [시도별 HTTP 응답 검증](ai-off-before/measurements.json) · [OTLP 원본](ai-off-before/traces.jsonl). 샘플에 속한 span은 56개다.
- AI 명시적 비활성 [시도별 HTTP 응답 검증](ai-off-after/measurements.json) · [OTLP 원본](ai-off-after/traces.jsonl). 샘플에 속한 span은 49개다. 7개 보고서 span 모두 `qa.summary.enabled=false`다.

운영 지표는 `py -3 -m ops.observability.flow_snapshot ops/evidence/observability/ai-off-before`로 다시 집계할 수 있다. [측정 도구](../../observability/README.md)

네 조건의 원본 집계를 나란히 비교할 수 있다. [오프라인 비교표](dashboard/comparison.html) · [Windows 화면](dashboard/windows-desktop.png)
