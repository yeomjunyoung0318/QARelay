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

### RE-26·29 최종 Windows Chrome 전송

제품 `bc7cec1175db4123f8d721134f786ae66db286ca`를 Windows NT 10.0.26200, Chrome 158.0.8127.107, Node 26.13.1, Python 3.12.10에서 확인했다. 2026-12-02 07:36:26.999–07:36:31.976 KST의 계측 세션은 프론트 50473·백엔드 50474를 사용했다. PR 48과 대조군 PR 49 모두 첫 보고서가 PR 목록 595바이트와 상세 보고서 1,292바이트만 읽었다. 전체 Board GET 0건, 이력 전송 0행이었다. PR 48 보고서가 나타나기까지 192.3 ms, PR 49는 207.3 ms였다. 두 화면 모두 검사 4건·검토 가능·요약 미제공을 표시했다. [Chrome 요청·프록시 기록·실행 환경](board-transfer-browser/measured/result.json)

| PR 48에서 한 번 수행한 조작 | 백엔드 → 프록시 | 프록시 → Chrome | Chrome에서 받은 본문과 결과 |
| --- | --- | --- | --- |
| 이력 탭의 GET | HTTP 200, `end`·`complete=true`, 488,853바이트 | `finish`·`writableFinished=true`, 488,853바이트 | `loadingFinished`, 488,853바이트·2,052행, 요청 시작부터 72.2 ms |
| 실제 버튼의 조건부 재실행 POST | HTTP 200, `end`·`complete=true`, 488,853바이트 | `finish`·`writableFinished=true`, 488,853바이트 | `loadingFinished`, 488,853바이트·2,052행, 요청 시작부터 65.8 ms |

프록시의 `finish`는 로컬 쓰기 완료를, Chrome의 `loadingFinished`와 수집한 원문은 실제 수신 완료를 보여 준다. GET과 POST 모두 세 지점의 본문 SHA-256이 `b2d09ee4c9f087ee3538ec2e0083048ffdf65eb34d8e441b17a0c5cd74133dee`였다. Chrome에서 받은 두 본문은 바이트 단위로 같았고, 기존 직접 HTTP 표본의 해시와도 일치했다. POST 원문 한 벌을 gzip으로 보존했다. 압축을 풀면 당시 Board JSON 전체를 읽을 수 있다. 변경 전 미완료 표본은 Chrome에서 456,960바이트·`loadingFailed`였다. [POST 원문](board-transfer-browser/measured/pr48-board.json.gz) · [기존 직접 HTTP 표본](../../../backend/examples/re29-board-transfer.json) · [변경 전 프록시·Chrome 미완료 표본](history-transfer-proxy-incomplete.json)

이력에서 연 `ev-48-1-0-2`는 PR 48의 이전 SHA `0000000000000000000000000000000000000001`에 속한 `suite-0` 1차·순번 2 통과였다. Chrome이 받은 293바이트 원본은 합성 입력과 일치했다. 이어진 버튼 클릭은 화면의 `expectedHeadSha` 값 `7777777777777777777777777777777777777777`을 담은 POST 1건을 보냈다. 빈 재실행 묶음을 적용한 뒤에도 이전 SHA 128개의 이력 2,048건과 현재 SHA 이력 4건이 유지됐다. 사용자에게는 “이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 2,052건입니다.”라고 표시됐다.

07:36:36.988–07:36:42.170 KST에는 새 DB·Chrome 프로필·제품 프로세스(프론트 51283·백엔드 51284)를 기동해 같은 화면 경로를 한 번 확인했다. 이 세션에서는 프록시 계측과 Chrome Network 수집을 모두 끄고 보고서·이력·이전 원본·버튼 안내를 화면에서 대조했다. 본문 크기·해시·요청 수는 계측 세션의 측정값이다. 두 세션 모두 로컬 AI가 비활성이었다. 계측 8개, 화면 확인 7개가 통과했고 각 실행의 실패·스킵·미실행은 0개였다. 각 조건 N=1로, 이 표본에서 장애 발생률이나 TCP ACK 시각을 추정할 수 없다. [계측 없는 화면 기록](board-transfer-browser/screen/result.json) · [실제 재실행 안내 화면](board-transfer-browser/screen/windows-pr48-rerun.png)

Windows 저장소 루트에서 다음 두 명령을 순서대로 실행한다. 각 명령은 새 환경을 준비하고 종료 때 소유한 포트와 임시 프로필을 반환한다. 최초 기록에는 각각 `--output ops/evidence/observability/board-transfer-browser/measured`와 `--output ops/evidence/observability/board-transfer-browser/screen`을 붙였다.

```powershell
$product = 'bc7cec1175db4123f8d721134f786ae66db286ca'
node tests/e2e/report-open-cost.mjs --target $product --transfer measured
node tests/e2e/report-open-cost.mjs --target $product --transfer screen
```

## 같은 SHA의 검사 시도와 보고서 메모리

PR 54는 같은 SHA와 네 검사에 과거 512회씩 총 2,048건, 최신 4건을 저장한다. PR 55는 최신 4건만 저장한다. 양쪽 모두 최신 행은 513차의 통과·통과·실패·스킵이다. PR 54의 1차 관찰 하나가 시간상 가장 늦어 두 보고서의 기준 시각은 서로 다르다.

`py -3 tests/e2e/report-history-cost.py --target 0a16cff --current-attempts --baseline`은 해당 커밋을 격리 폴더로 내보내 SQLite와 로컬 HTTP를 사용한다. 기본·상세 보고서와 전체 보드를 대조하고, Python 메모리 측정과 별도로 상세 HTTP 지연을 PR마다 7회 수집한다. 변경 전 PR 54의 최대 할당은 1,240,047바이트, PR 55는 23,504바이트였다. SQLite 내부 메모리는 계측 대상 밖이다. 수정본을 확인할 때 `--baseline`을 생략하면 310,049바이트 이하인지 검사한다. [동일 실행기로 고정한 기준](report-current-attempts-comparison-before.json) · [문제를 처음 관측한 값과 측정 범위](report-current-attempts-before.json)

Windows 통합 제품 `a26048d`에서 PR 54의 Python 최대 할당은 28,892바이트로 97.7% 감소했다. PR 55는 23,672바이트였다. 두 보고서가 읽은 이벤트 수는 각각 2,052건과 4건이다. PR 54의 상세 HTTP p50은 17.996→15.498 ms였다(각 7회). 다른 SHA에 과거 시도가 쌓인 PR 48에서도 보고서는 현재 SHA의 4행만 읽었고, 전체 보드의 2,052행과 이전 원본을 확인했다. [같은 SHA 실측](report-current-attempts-after.json) · [이전 SHA 회귀](report-current-attempts-prior-shas.json)

```powershell
py -3 tests/e2e/report-history-cost.py --target a26048da79ed36089f06cc0fbe281e789be97b31 --current-attempts
py -3 tests/e2e/report-history-cost.py --target a26048da79ed36089f06cc0fbe281e789be97b31
```

## RE-39 검사 결과 탭의 첫 응답

최종 제품 `9cbb901145324bd95c5ef36a0832c7058d92a8c5`의 Windows Chrome에서 PR 48의 첫 검사 응답은 **38,240바이트**였다. 변경 전 488,853바이트에서 450,613바이트(92.18%) 줄었고 계약 상한 48,885바이트를 충족했다. 새 프론트에 이전 백엔드 `2463038282c7ecfbc153409e982f7f2a171f1cad`를 연결해도 추가 GET 없이 같은 네 검사와 검토 가능 판정을 표시했다. [새 제품의 Chrome 요청과 응답](checks-first-after/result.json) · [이전 백엔드 조합](checks-first-previous-server/result.json) · [변경 전 실측](checks-first-before.json)

| 검사 탭을 연 제품 | 목록 다음의 GET | PR 48 본문 / 이력 행 / 이벤트 ID | PR 49 본문 / 이력 행 / 이벤트 ID |
| --- | --- | ---: | ---: |
| 변경 전 `2463038` | `/api/prs/{number}` | 488,853 B / 2,052 / 2,052 | 1,973 B / 4 / 4 |
| 통합 제품 `9cbb901` | `/api/prs/{number}?include=checks` | 38,240 B / 0 / 2,052 | 1,056 B / 0 / 4 |
| 통합 프론트 + 이전 백엔드 | `/api/prs/{number}?include=checks` | 488,853 B / 2,052 / 2,052 | 1,973 B / 4 / 4 |

각 화면은 목록 `GET /api/prs` 595바이트와 표에 표시한 검사 요청을 한 번씩 보냈다. 새 응답의 `historyEventIds`와 이전 서버가 보낸 전체 Board의 이력 ID를 각각 재실행 직전 화면의 기준으로 사용했다.

PR 48 화면을 연 뒤 버튼을 누르기 전에 이전 SHA의 `re39-previous-sha-after-open` 한 건을 별도의 `POST /api/events`로 수집했다(HTTP 201, `accepted`). 재실행용 데모 묶음은 비어 있었다. 두 조합에서 버튼은 표시 중인 SHA `7777777777777777777777777777777777777777`를 `expectedHeadSha`에 담아 한 번 POST했고, 화면은 “이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 2,053건입니다.”를 표시했다. 검토 가능 판정과 기준 시각 `2026-01-12T11:00:00Z`는 유지됐다.

이어 연 이력 탭의 전체 Board GET과 조건부 POST의 응답은 두 조합 모두 HTTP 200, 489,099바이트였다. 이력 ID는 처음의 2,052개에 수집한 ID 하나가 붙은 순서였고 두 응답의 SHA-256은 `fc8c1c09bb56bcb4aaad1e9164d612a7ea66c71fbd530c559f329cf4a57367b2`였다. 이력에서 연 293바이트 원본 `ev-48-1-0-2`는 PR 48, 이전 SHA `0000000000000000000000000000000000000001`, `suite-0` 1차·순번 2의 실제 통과였다. Chrome이 받은 JSON 전체가 해당 원본 파일과 일치했다.

통합 제품 세션에서는 기본 Windows 제품 검증의 `initialScreen`으로 사이트 루트도 열었다. PR 42는 검토 보류, 일곱 가지 상태, 현재 원본 링크 7개를 표시했다. Chrome의 검사 GET은 `/api/prs/42?include=checks` 한 번, 1,594바이트였다. PR·전체 SHA·기준 시각·판정·검사 행·원본 경로 및 수신 순서의 이벤트 ID 8개가 같은 DB의 전체 보드와 일치했다. 이 ID에는 이전 SHA의 `event-previous-checkout`도 포함된다. [PR 42 실제 화면](checks-first-after/windows-initial.png) · [Chrome 수신 본문과 일곱 상태](checks-first-after/result.json)

기본 화면 검증은 대상 커밋의 스키마에 `CheckOverview`가 있으면 검사 전용 경로와 응답을 요구한다. 이전 스키마에서는 쿼리 없는 GET과 전체 Board 본문을 대조한다. 보관된 PR 42 검사 응답 1개, 두 조합의 영수증 2개·원본 2개 및 수집 입력 2개도 통합 제품 스키마로 확인했다.

### 재현과 측정 범위

준비 커밋 `3845b7f`에서는 구문과 계약 예제를 확인했다. 최종 제품 실행은 2026-12-02 09:02:47–09:02:53 KST(새 백엔드), 09:02:58–09:03:03 KST(이전 백엔드)에 각각 한 번 수행했다. 두 명령 모두 통과했고 실패·스킵·미실행은 0개였다. PR 42 관찰은 첫 번째 실행에 포함된다. Windows NT 10.0.26200, Chrome 158.0.8127.107, Node 26.13.1, Python 3.12.10에서 각 실행에 새 SQLite·루프백 포트·격리 프로필을 사용했다. 두 번 모두 Chrome은 코드 0으로 종료했고 배정 포트와 임시 데이터 정리를 확인했다.

표의 수치는 로컬 합성 데이터(`synthetic local`)를 프론트 프록시를 통해 Chrome이 수신한 JSON 본문 크기다. AI는 비활성이고 표본은 각 조합 N=1이다. 변경 전 수치는 보관된 측정값을 사용했다.

```powershell
$product = '9cbb901145324bd95c5ef36a0832c7058d92a8c5'
node tests/e2e/report-open-cost.mjs --target $product --checks-first after
node tests/e2e/report-open-cost.mjs --target $product --checks-first previous-server --backend-target 2463038
```

보관된 명령에는 각각 `--output ops/evidence/observability/checks-first-after`와 `--output ops/evidence/observability/checks-first-previous-server`를 붙였다. 다음 실행은 위 명령처럼 출력 경로를 생략하면 새 폴더를 만든다. 이전 제품의 변경 전 경로는 `node tests/e2e/report-open-cost.mjs --target 2463038 --checks-first before`로 재현한다.

## RE-53 보고서에서 처음 재실행할 때의 대상 조회

Windows Chrome 158에서 합성 PR 48과 49의 상세 보고서를 직접 열고 재실행을 한 번 눌렀다. 각 보고서의 첫 화면은 PR 목록과 상세 보고서만 조회했다. 아래 수치는 클릭 직후, POST를 보내기 전에 대상 SHA와 비교할 이벤트 ID를 읽은 GET 응답의 본문 바이트다. 조합마다 새 DB와 브라우저 프로필을 사용했고 각 조건을 한 번 측정했다.

| PR | 이전 프론트·백엔드 | 새 프론트·백엔드 | 새 프론트·이전 백엔드 | 비교한 이벤트 ID |
| --- | ---: | ---: | ---: | ---: |
| 48 | 488,853 | 38,240 | 488,853 | 2,052개 |
| 49 | 1,973 | 1,056 | 1,973 | 4개 |

전후 제품과 이전 서버 조합 모두 두 PR의 판정은 검토 가능이었다. 클릭당 조건부 POST 한 건이 반환한 전체 보드는 PR 48에서 488,853바이트, PR 49에서 1,973바이트였다. 각 화면에 새 이벤트 0건이 표시됐고, 이후 상세 보고서 본문은 1,292바이트였다. [변경 전 응답](report-rerun-read-before/result.json) · [새 제품 응답](report-rerun-read-after/result.json) · [이전 서버 응답](report-rerun-read-previous-server/result.json)

같은 새 제품의 PR 50에서 예전 SHA의 보고서를 열어 둔 사이 대상이 바뀌었다. 그 보고서에서 누른 첫 클릭은 POST 0건이었고 새 대상의 이력 4건·검토 가능이 유지됐다. 현재 보고서를 열어 다시 누르자 현재 SHA 조건부 POST 1건이 HTTP 200을 반환했다. 화면에서 이력 5건·검토 보류와 실패 원본을 확인했다. 준비 4개·제품 3개·정리 1개 통과, 실패·스킵·미실행 0개였다. [두 클릭과 실제 응답](../product/report-rerun-target-after/result.json)

재현은 Windows PowerShell에서 각 명령에 새 출력 디렉터리를 지정해 실행한다. 전체 제품은 로컬 합성 데이터로 검증했다.

```powershell
node tests/e2e/report-open-cost.mjs --target 36651876bd4a1ee79f7183c36d9d528f4c490f63 --report-rerun-read after --output .qa-relay/re53-current
node tests/e2e/report-open-cost.mjs --target 36651876bd4a1ee79f7183c36d9d528f4c490f63 --report-rerun-read previous-server --backend-target 2463038282c7ecfbc153409e982f7f2a171f1cad --output .qa-relay/re53-previous
node tests/e2e/pr-target-change.mjs --target 36651876bd4a1ee79f7183c36d9d528f4c490f63 --report-rerun --output .qa-relay/re53-target
```

## RE-54 검사·보고서의 조건부 POST

PR 48 보고서의 첫 재실행에서 최신 서버가 반환한 본문은 38,240바이트였고, 같은 프론트에 이전 서버를 연결했을 때는 488,853바이트였다. 두 조합에서 모든 SHA의 이력 ID 2,052개와 현재 검사 행이 실제 이력 탭의 전체 보드와 일치했다. PR 49, PR 48의 과거 이벤트 수집, PR 50 대상 변경, 기본 여정 녹화와 Windows 재현 명령도 함께 보존했다. [인수 결과와 명령](../../VERIFY.md#re-54-검사와-보고서-재실행의-http-응답과-이력) · [최신 서버의 CDP 본문 목록](re54-eef3a7d-current/result.json) · [이전 서버의 CDP 본문 목록](re54-eef3a7d-previous-backend/result.json)

## RE-60 보고서 첫 행까지의 SQLite 작업

Windows 11, CPython 3.12.10, SQLite 3.49.1에서 일반·상세 HTTP 보고서가 실행한 SELECT를 기록하고 같은 시험 DB의 읽기 전용 연결에서 다시 실행했다. 각 SQL 명령의 진행 콜백 간격은 1이다. 첫 행 준비는 Python의 `execute` 반환 시점, 전체는 커서를 끝까지 읽은 시점이다. 별도 HTTP 7회에는 진행 콜백을 설치하지 않았다. [실제 SQL과 측정 결과](report-query-order-before.json)

| 합성 PR | 같은 SHA의 행 | 첫 행까지 호출 | 전체 호출 | 상세 HTTP p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| 54 | 2,052 | 30,809 | 55,423 | 19.746 / 31.814 ms |
| 55 | 4 | 88 | 126 | 9.825 / 10.608 ms |

변경 전 두 조회 계획은 수신 순서로 정렬하기 위해 임시 B-tree를 사용했다. DB는 4,096바이트 페이지 114개였다. 변경 후에도 현재 SHA에 한해 수신 순서로 한 번 읽고 전체 이력의 대상 SHA별 ID 순서·판정·원본이 일치하는지 확인한다. 이 환경의 PR 54에서 첫 행까지 호출 ≤ 7,702회, 전체 < 55,423회, PR 55에서 전체 ≤ 252회가 인수 기준이다. HTTP 표본, SQLite 페이지 수와 수집 시간은 함께 기록한다. SQLite가 정렬에 할당한 네이티브 메모리는 이 측정에서 수집하지 않았다. [SQLite의 임시 정렬 설명](https://www.sqlite.org/eqp.html#temporary_sorting_b_trees)

```powershell
py -3 -B tests/e2e/report-history-cost.py --target ee574a57d4a5041a36ebbf36d148c7bcf285d051 --sqlite-order --baseline
```

제품 `68e4323a35c94d5302a215239411ae4175b2b939`에서 같은 명령의 `--baseline`을 빼고 독립 실행했다. 두 보고서가 같은 SELECT를 한 번씩 사용했고 PR 54의 수신 순서 2,052건과 PR 55의 4건은 변경 전 ID 순서 해시와 일치했다. 기준 시각과 네 검사 원본도 같았다. 인수 1개가 통과했고 실패·스킵·미실행 0개였다. [변경 후 실제 조회·해시·HTTP 7회](report-query-order-after.json)

| PR | 첫 행까지 호출 | 전체 호출 | 상세 HTTP p50 전 → 후 | p95 전 → 후 |
| --- | ---: | ---: | ---: | ---: |
| 54 | 30 | 26,696 | 19.746 → 12.685 ms | 31.814 → 13.029 ms |
| 55 | 30 | 71 | 9.825 → 6.185 ms | 10.608 → 6.504 ms |

시험 DB는 114→141페이지로 110,592바이트 늘었다. 별도로 이전 DB를 그대로 열어 비교한 백엔드 회차에서는 PR 54 상세 HTTP p50이 13.773→23.465 ms로 늘었다. 인덱스로 줄어든 값은 수신 순서대로 읽는 SQLite 작업량이다. HTTP 지연은 표본마다 방향이 달랐다. 직렬 수집 32건을 7번씩 실행한 중앙값은 302.463→295.420 ms였다. [이전 DB 재기동·수집·중복·충돌 결과와 명령](../../../backend/README.md#re-60-현재-sha-보고서의-sqlite-수신-순서)

```powershell
py -3 -B tests/e2e/report-history-cost.py --target 68e4323a35c94d5302a215239411ae4175b2b939 --sqlite-order
```

## RE-61 수집·보드·보고서 중간에 멈춘 측정

Windows의 격리된 프론트·백엔드에서 PR 42에 네 회차를 보냈다. 처음 세 회차는 이벤트 전송 직전, 보드 조회 직전, 보고서 조회 직전에 각각 그 실행의 백엔드를 종료했다. 마지막 회차는 같은 DB에서 정상 완료했다. 프론트 HTTP는 순서대로 `502`, `201→502`, `201→200→502`, `201→200→200`을 반환했다. 복구 뒤 이력 11건, 이 측정에서 수락한 원본 3개를 확인했다. [변경 전 실제 응답과 운영 측정 행](flow-interruption-before.json)

변경 전에는 마지막 회차에서만 세 단계의 시간이 기록됐다. 단계별 지연은 이벤트 전송 시작부터 그 단계의 성공 응답 본문을 읽은 시점까지 잰다. 중간 실패 시 이미 확보한 단계별 지연은 각각의 p50·p95 표본에 넣는다. 실패한 요청의 단계는 `failedStage`에 `ack`, `board`, `report` 중 하나로 표시한다. HTTP 오류 응답을 실제 받았으면 그 정수 상태를 `httpStatus`에 기록한다. 네 회차에서 수집·보드·보고서의 기대 표본 수는 각각 3·2·1이고 전체 흐름은 성공 1·실패 3이다. 기존 `unmeasuredLatencies`는 보고서 응답까지 완료하지 못한 회차 수다.

```powershell
$result = Join-Path ([IO.Directory]::CreateTempSubdirectory('qa-relay-flow-').FullName) 'before.json'
py -3 -B tests/e2e/flow-interruption.py --target 03a71a603c59f218c7c10fd93f9b5d705f755a8e --phase before --output $result
```

제품 `0855f48fca612058e4bdccafad4a7cc11a35345a`에서 같은 네 회차를 독립 실행했다. 수집·보드·보고서의 시간 표본은 각각 3·2·1건이었다. 보고서 요청만 502였던 회차는 수집과 보드의 누적 시간을 모두 남겼다. 세 오류 행에 각각 실제 실패 단계와 HTTP 502가 기록됐다. 측정 흐름은 성공 1회, 의도한 중단 3회였고, 이를 대조한 인수 검사는 4개 통과·실패 0·스킵 0·미실행 0이었다. 같은 DB로 복구해 PR 42의 이력 11건, 검토 보류, 수락된 세 원본의 PR·SHA·시도·상태를 확인했다. [실제 HTTP, 단계별 p50·p95와 원본](flow-interruption-after.json)

```powershell
$result = Join-Path ([IO.Directory]::CreateTempSubdirectory('qa-relay-flow-').FullName) 'after.json'
py -3 -B tests/e2e/flow-interruption.py --target 0855f48fca612058e4bdccafad4a7cc11a35345a --phase after --output $result
```

## RE-64 추적을 선택하지 않은 기본 측정 읽기

Windows에서 `py -3 -B -m ops.observability.measure_flow --samples 3`을 실행했다. 세 회차 모두 수집·보드·보고서를 통해 완료됐고 시간 표본도 단계마다 3건이었다. `measurements.json`의 `traceRequested`는 false였으며 추적 파일과 디렉터리는 생성되지 않았다. 이 측정 폴더를 JSON 요약, Prometheus 텍스트 출력, HTML 비교 명령에 넣자 세 명령 모두 `traces.jsonl`을 찾다가 종료 코드 1을 반환했다. [원래 측정 파일](untraced-flow/input/measurements.json) · [세 명령의 실측](untraced-flow/before.json)

추적을 선택하지 않은 측정 파일은 원래의 성공 수와 p50·p95만으로도 열 수 있어야 한다. 이때 span과 확인된 연결은 0건이며 요약 호출·오류·환경 차단 표본은 미측정이다. 추적을 요청했는데 파일을 분실했거나 읽기에 실패한 경우에는 오류를 알려야 원본 누락을 구분할 수 있다. 이전 형식의 추적 파일과 독립 추적 조회 명령도 인수에 포함한다.

```powershell
$result = Join-Path ([IO.Directory]::CreateTempSubdirectory('qa-relay-snapshot-').FullName) 'before.json'
py -3 -B tests/e2e/untraced-snapshot.py --target 78b7727637b5e126ef448098f7010b0c94c0a4ee --phase before --output $result
```
