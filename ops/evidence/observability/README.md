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

## RE-22 이력이 누적된 PR의 보고서 조회

이전 128개 SHA에 2,048건, 현재 SHA에 4건이 있는 PR 48과 현재의 동일한 검사 4건만 있는 PR 49를 비교했다. Windows 11, Python 3.12.10, 로컬 AI 비활성 환경이다. SQLite 행을 Python 이벤트로 변환하는 횟수와 별도로 상세 보고서의 실제 HTTP 지연을 각 PR당 7회씩 교대로 측정했다.

| PR | 전체 보드 이력 | 상세 보고서가 읽은 과거 행 | 상세 보고서 p50 전 → 후 | p95 전 → 후 |
| --- | ---: | ---: | ---: | ---: |
| 48 | 2,052 | 2,048 → 0 | 15.174 → 6.853 ms | 21.781 → 21.797 ms |
| 49 | 4 | 0 → 0 | 8.542 → 6.559 ms | 10.380 → 10.599 ms |

통합 제품 `b0ee1c7`에서 기본 보고서와 상세 보고서는 각각 현재 행 4건으로 동일한 판정·근거·기준 시각을 반환했다. 전체 보드에서는 2,052건을 읽을 수 있고 가장 오래된 SHA의 통과 원본도 열렸다. 이전 제품 `7f0863a`의 상세 보고서 원시 표본과 통합본의 두 경로 측정값을 보존했다. [개선 전](report-history-before.json) · [개선 후](report-history-after.json)

백엔드 워커의 별도 Windows 측정에서는 약 481 kB인 전체 보드·재실행 응답을 Python 기본 수신 버퍼로 읽을 때 5초 제한에서 변경 전 6/12건과 변경 후 3/12건이 시간 초과였다. 같은 DB에서 1 MiB 수신 버퍼는 양쪽 모두 12/12건, 변경 후 PowerShell은 4/4건을 완전히 받았다. [표본 조건과 검증 명령](../../../backend/README.md)

총괄은 통합본에서 Windows 기본 수신 버퍼 65,536바이트와 Python `HTTPResponse.read1(65536)`, 읽기 제한 7초로 직접 경로와 프론트 프록시 경로를 대조했다. PR 48에서는 488,853바이트 전체 본문과 이력 2,052건을 경로별 3/3회 수신했다. PR 49 대조군도 각각 3/3회였다. 이 12개 표본에서 시간 초과는 재현되지 않았다. [경로별 본문 길이·이력 수·시간](board-http-transfer.json)

```powershell
py -3 tests/e2e/report-history-cost.py --target 7f0863a --baseline
py -3 tests/e2e/report-history-cost.py --target b0ee1c7
```

### RE-26 보고서 전송량과 RE-29 이력 읽기

Windows Chrome 158에서 같은 PR 48 보고서의 네 검사 상태와 판정은 같았다. 첫 화면의 API 본문 합계는 490,740바이트에서 1,887바이트로 줄었다. 최신 제품의 두 응답은 PR 목록 595바이트와 보고서 1,292바이트였다. 이전 이력이 없는 비교 PR 49도 1,887바이트였다. 화면이 뜨기까지 걸린 시간은 각 실행의 개별 표본이다. [변경 전](report-open-before.json) · [변경 후 전체 수신 표본](report-open-after.json)

사용자가 이력 탭을 열면 별도로 전체 보드가 필요하다. 완주한 표본은 488,853바이트, 이력 2,052건을 받았고 이전 SHA 원본까지 열렸다. 같은 제품의 다른 표본에서는 Chrome이 456,960바이트에서 멈췄다. 프론트에서 계측한 백엔드 응답 헤더는 488,853바이트였고, 프론트가 상류에서 읽은 양과 브라우저에 쓴 양은 각각 456,960바이트였다. 3초 시점 프론트의 송신 대기는 0바이트였으며 15초에 상류 요청이 중단됐다. RE-29에서 마지막 31,893바이트를 수신하지 못한 원인을 다룬다. [Chrome 실패 기록](history-transfer-incomplete.json) · [같은 실패의 프록시 양방향 기록](history-transfer-proxy-incomplete.json)

현재 제품과 이전 보고서 형태의 시차 6개는 모두 표시 시각·판정·원본이 일치했다. 첫 화면 전체 보드 조회는 현재 서버 0회, 기준 시각 헤더 없는 서버 1회였다. 열린 A 보고서에서 클릭할 때 B를 발견하면 POST 0회, 다시 연 B 보고서에서 명시적으로 누르면 B를 담은 POST 1회였다. [현재·구버전 실제 응답](../product/report-first-compatibility.json) · [A/B 클릭과 원본](../product/report-rerun.json)

```powershell
node tests/e2e/report-open-cost.mjs --target cd536cdcb4a729959fcc7e599625e9d40c0bb274 --trace-proxy
node tests/e2e/pr-target-change.mjs --report-rerun --target cd536cdcb4a729959fcc7e599625e9d40c0bb274
```

첫 명령은 임시 제품 프로세스 안에서 PR 48 응답의 양방향 바이트·완료를 관측한다. 기존 7초 화면 인수가 실패하면 실패를 남기고 네트워크 종결 시각만 추가로 관찰한다.
