# 로컬 CI 묶음을 보드로 가져오기

실행 중인 로컬 백엔드에 수집기 묶음 하나를 반영하는 명령이다. `$bundle`은 수집기가 출력한 `artifact` 경로, `$sourceDir`은 그 백엔드의 `QA_EVIDENCE_DIR`과 같은 로컬 디렉터리, `$port`는 `QA_BACKEND_PORT`다. Windows의 저장소 루트에서 Python 3.12와 PowerShell 7.5 이상으로 실행한다.

```powershell
py -3 ops/ci/import_ci_bundle.py --bundle $bundle --evidence-dir $sourceDir --port $port
```

성공하면 표준 출력의 JSON에 `publication`, `eventId`, `evidenceId`, `source`와 서버 영수증 `receipt`가 담긴다. `source`는 새로 설치한 `installed` 또는 기존 파일을 재사용한 `reused`다. 검토 가능 여부는 백엔드가 계산한다. 사용자가 선택한 `failed`·`skipped` 등의 관찰이나 이전 SHA도 이력으로 가져올 수 있다. [로컬 CI 산출물 계약](../../contracts/README.md#로컬-ci-산출물-가져오기)

## PR 44로 재현하기

첫 번째 PowerShell 창에서 대상 SHA와 필수 검사를 지정한 뒤 백엔드를 시작한다. 이 예제의 SHA는 보존한 Windows 수집기 실행에 대응한다. SQLite, 원본과 PR 설정은 새 임시 폴더에 둔다.

```powershell
$demoRoot = [IO.Directory]::CreateTempSubdirectory('qa-relay-ci-').FullName
$env:QA_DB_PATH = Join-Path $demoRoot 'board.sqlite3'
$env:QA_EVIDENCE_DIR = (New-Item -ItemType Directory (Join-Path $demoRoot 'evidence')).FullName
$env:QA_ADDITIONAL_DEMOS_DIR = (New-Item -ItemType Directory (Join-Path $demoRoot 'boards')).FullName
$env:QA_AI_ENABLED = '0'
$targetSha = (git rev-parse 'c47b154^{commit}').Trim()
@{
    schemaVersion = 1
    pr = @{ number = 44; title = '로컬 CI 계약 검사'; headSha = $targetSha; requiredChecks = @('contracts') }
    initialEvents = @()
    rerunEvents = @()
} | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8NoBOM (Join-Path $env:QA_ADDITIONAL_DEMOS_DIR 'pr-44.json')
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$env:QA_BACKEND_PORT = [string]$listener.LocalEndpoint.Port
$listener.Stop()
Write-Host "원본 폴더 $env:QA_EVIDENCE_DIR"
Write-Host "백엔드 포트 $env:QA_BACKEND_PORT"
py -3 backend/server.py
```

두 번째 PowerShell 창에서 첫 창에 표시된 경로·포트를 입력한다. 보드를 가져온 뒤 `checks`, `reviewState`, `history`를 확인한다. 첫 창의 Ctrl+C로 백엔드를 종료할 수 있다.

```powershell
$sourceDir = Read-Host '원본 폴더'
$port = [int](Read-Host '백엔드 포트')
$bundle = 'ops/evidence/ci-to-board/before'
py -3 ops/ci/import_ci_bundle.py --bundle $bundle --evidence-dir $sourceDir --port $port
Invoke-RestMethod "http://127.0.0.1:$port/api/prs/44" | Select-Object reviewState, checks, history
```

새 커밋을 검사하려면 첫 창에서 `$targetSha = (git rev-parse HEAD).Trim()`으로 대상을 먼저 정한다. 같은 체크아웃의 두 번째 창에서 아래 명령으로 `$bundle`을 구해 가져온다. 수집기의 종료 코드 1은 비통과 검사 결과도 담을 수 있다. 결과를 확인한 뒤 반영할 묶음을 선택한다. [수집기](collect_contract_evidence.py)

```powershell
$outputRoot = Join-Path (Split-Path $sourceDir) 'bundles'
$run = py -3 ops/ci/collect_contract_evidence.py --pr-number 44 --output-root $outputRoot | ConvertFrom-Json
$run | Select-Object attempt, status, headSha, counts, artifact
$bundle = $run.artifact
py -3 ops/ci/import_ci_bundle.py --bundle $bundle --evidence-dir $sourceDir --port $port
```

### 새 검사와 재전송

같은 `$outputRoot`에서 수집 명령을 다시 실행하면 해당 PR·전체 SHA·검사명의 새 회차를 검사한다. 첫 자동 번호는 1이다. 수집기는 검사 전에 출력 폴더의 `.qa-relay-attempts.sqlite3`에 번호를 예약한다. 자동 번호는 이전 버전이 발행한 묶음의 `event.json`과 지금까지 예약한 가장 큰 번호를 모두 넘는다. 먼저 시작한 검사가 나중에 끝나도 처음 받은 번호를 사용한다. 중단된 회차는 비어 있을 수 있고, 완성된 묶음이 있어야 가져올 수 있다.

이미 실행한 결과를 다시 보내려면 처음 출력된 `$run.artifact`로 `import_ci_bundle.py`만 실행한다. 같은 묶음의 이벤트 ID는 그대로여서 수락 후 재전송은 `duplicate`다. 다른 폴더의 새 실행을 같은 보드로 합칠 때는 소스가 정한 양수 `--attempt N`을 명시한다. 이미 사용한 번호를 다른 실행에 명시하면 기존의 HTTP 409 충돌 검사가 적용된다. 호스팅 워크플로는 입력받은 회차를 그대로 전달한다.

아래 예는 위의 첫 실행을 보낸 뒤 같은 PR·SHA에서 두 번째 검사를 시작하고, 이후 첫 결과의 전송을 재시도한다. 회차와 실행 ID는 수집기 표준 출력에, 장기 보관할 세 문서는 각 `artifact` 폴더에 있다.

```powershell
$first = $run
$fresh = py -3 ops/ci/collect_contract_evidence.py --pr-number 44 --output-root $outputRoot | ConvertFrom-Json
$first, $fresh | Select-Object attempt, runId, status, artifact
py -3 ops/ci/import_ci_bundle.py --bundle $fresh.artifact --evidence-dir $sourceDir --port $port
py -3 ops/ci/import_ci_bundle.py --bundle $first.artifact --evidence-dir $sourceDir --port $port
```

출력 폴더를 이전하거나 백업할 때는 실행 중인 수집기를 종료한 뒤 예약 DB와 발행한 묶음을 함께 보존한다. 예약 DB 또는 기존 묶음의 회차를 읽지 못하면 자동 수집은 검사 전에 오류로 종료한다. 그 경우 출력 경로와 원래 파일을 확인하고 복구한 뒤 같은 수집 명령을 실행한다.

## 입력, 설치와 응답 확인

대상 커밋에 `contracts/Test-Contracts.ps1`이 없으면 수집기는 종료 코드 1과 `not_run` 묶음 경로를 출력한다. 원본의 `executed`는 false이고 개별 검사 수는 미측정이다. 출력한 묶음을 가져오면 필수 계약 검사는 보류로 유지되고 이력에서 미실행 원본을 열 수 있다. `contracts/` 폴더 전체가 없는 경우에도 같은 절차를 쓴다. Git 트리 읽기 오류로 묶음을 만들 수 없으면 먼저 체크아웃을 확인한다.

계약 검사가 첫 실패에서 멈추면 개별 원본의 `message`에 재개 위치를 표시한다. 수집기는 실패 종료와 개별 실패 집계를 확인하고, 검사에 사용한 Git 스냅샷의 `contracts/Test-Contracts.ps1`에서 보고된 행에 `Confirm-Check` 호출이 하나인지 대조한다. 행 정보가 없거나 모호하면 실패 상태를 보존하고 위치를 미확인으로 표시한다. 첫 실패 이후의 검사 결과도 미확인이다.

`collect_contract_evidence.py`의 `run_contract_file`은 지정 SHA의 스크립트를 `pwsh -File`로 한 번 실행하고 그 프로세스의 종료 코드를 보존한다. 자식 프로세스 전용 세션 구성(`.pssc`)의 `Out-Default`가 성공 출력 문자열을 파일에 모은다. 들여쓴 JSON을 `Get-Content`로 한 줄씩 출력해도 한 문서로 읽는다. `classify_result`는 종료 코드와 개별 집계를 대조한다. 경고·호스트 안내·오류 메시지는 집계에서 제외한다. 성공 출력에 여러 문서나 자유 문구가 섞이면 `unknown`이다. 성공 출력이 비고 엔진이 진입점의 필수 버전·모듈 때문에 시작을 거부한 경우에는 `environment_blocked`를 기록한다. 집계와 차단 근거가 모두 없으면 `unknown`이다.

PowerShell이 종료 코드 0으로 끝나고 성공 스트림의 단일 집계에 `checkId=contracts`, `status=skipped`, 통과 0개·실패 0개·스킵 1개 이상이 있으면 모두 건너뛴 회차다. 세 개수는 음수가 아닌 JSON 정수여야 한다. 수집기는 이벤트와 원본에 `skipped`, 원본에 `executed=false`를 쓰고 `run.json`에 세 개수를 보존한 뒤 종료 코드 1을 반환한다. 혼합 집계에서 실패가 명시되고 실패 수가 양수이며 프로세스가 실패 종료했다면 기존 `failed`가 유지된다. 빈 집계·0/0/0·상태나 종료 코드의 불일치는 `unknown`이고, 다른 검사명이나 잘못된 타입으로는 스킵을 확정할 수 없다.

1. `ci_bundle.py`는 `run.json`과 `event.json`, 실행 ID에 대응하는 `evidence/ev-<runId>.json`만 UTF-8 JSON으로 읽는다. 수집기 실행 ID, 로컬 출처, 플랫폼, 상태, 시간, 개별 검사 집계와 SHA·이벤트 ID·원본 ID를 확인한다. `Test-BundleShapes.ps1`은 저장소의 v1 `CheckEvent`·`Evidence` 정의를 사용한다.
2. 이 수집기가 실행한 `contracts`의 개별 원본인지 확인한다. PR 번호·SHA·검사명·시도·순번·상태와 원본 ID를 대조한다. 두 `observedAt`은 v1 UTC 형식(`Z`, 소수 초 생략 또는 1–6자리)과 달력에서 유효해야 한다. 같은 날의 `19:27:49.544Z`와 `19:27:49.544000Z`는 같은 순간이다. 1µs라도 다르면 원본 설치와 HTTP 전송 전에 종료 코드 2를 반환한다. 수락한 이벤트와 원본은 각각 입력의 시각 표기를 유지한다. `passed`와 `failed`에는 실행 근거가 필요하다. 입력의 텍스트·URL은 JSON 값으로만 처리한다.
3. `import_ci_bundle.py`는 검증한 원본 바이트를 `$sourceDir`의 임시 파일에 끝까지 기록하고 동기화한 뒤 `<evidenceId>.json` 이름으로 설치한다. Windows의 이름 변경은 기존 이름을 교체하지 않는다. 먼저 설치된 원본이 같은 JSON이면 기존 바이트를 재사용한다. 내용이 다르면 충돌을 보고한다.
4. `127.0.0.1`의 지정 포트에서 `GET /api/evidence/{id}`로 서버에 보이는 원본과 입력을 대조한 뒤 `POST /api/events`를 보낸다. v1 영수증의 이벤트 ID와 HTTP 상태를 함께 확인한다. 신규 수락은 `201 accepted`, 재전송은 `200 duplicate`다.

## 종료 코드와 재시도

| 코드 | 의미 | 다음 조치 |
| --- | --- | --- |
| 0 | 수락 또는 중복 영수증 확인 | 보드의 현재 검사·원본·이력을 확인한다. |
| 1 | 로컬 파일을 읽거나 쓸 수 없음, 검사기 실행 환경 오류 | 세 JSON 위치, 폴더 권한, `pwsh` 버전을 확인하고 같은 명령을 실행한다. |
| 2 | 인자, 스키마, 실행 기록 또는 개별 관찰 불일치 | 포트는 1–65535 범위다. 입력 세 문서를 대조한다. 이 경우 원본 설치와 이벤트 전송은 0건이다. |
| 3 | 같은 원본 ID에 이미 다른 자료가 있음 | 기존 원본과 수집기의 원본을 대조한다. 실제 새 실행이면 수집기가 발급한 고유 ID의 묶음을 선택한다. |
| 4 | 원본 조회, 이벤트 전송 또는 영수증 확인 실패 | `source`와 오류를 확인한다. 백엔드의 포트·원본 폴더·SQLite를 확인한 뒤 보존된 묶음으로 같은 명령을 실행한다. HTTP 409면 이력의 같은 ID 또는 검사 시도·순번을 먼저 대조한다. |

중단 뒤에는 기존 `$bundle`과 `$sourceDir`을 그대로 쓴다. 설치된 원본이 있고 전송이 끝나기 전이었다면 재사용 후 `accepted`가 돌아온다. 서버가 이미 이벤트를 기록한 뒤 응답이 유실됐다면 `duplicate`가 돌아온다. 두 경우 모두 이력은 1건이다. 재시도용 명령은 맨 위의 가져오기 명령이다.

## Windows에서 확인한 결과

2026-12-02 04:44:17.601–04:44:58.110 KST, Windows NT 10.0.26200·PowerShell 7.7.0·Python 3.12.10에서 집중 검사 **11개 통과, 실패 0, 스킵 0, 미실행 0**. 제품 커밋은 `c0e81e11524074134f6cd1cce1ea7b2ea69ec151`, PR 44에 사전 등록한 대상은 `c47b154ddeb376a0ab928290c486e5772b3ccd98`, 필수 검사는 `contracts`다. 검사명 귀속은 `058c750`에 명시된 계약을 적용했다. 각 사례는 임시 SQLite·원본 폴더·루프백 포트를 사용했다. [실제 보드·원본 HTTP 응답, 영수증, 사례별 측정](../evidence/ci-to-board/after/result.json)

수집기가 2026-12-01 19:27:49.544 UTC에 남긴 원본을 그대로 사용했다. 당시 계약 검사 결과는 170 통과·0 실패·0 스킵, 수집 시간은 1,010 ms다. 기준 실행에서는 이벤트만 제출했을 때 `unknown / evidence_missing`이었고, 원본을 수동 복사한 뒤 검토 가능으로 바뀌었다. [수집 기록](../evidence/ci-to-board/before/run.json) · [개별 검사 원본](../evidence/ci-to-board/before/evidence/ev-f172300443b0488fba1796ed1253d052.json) · [기준 보드](../evidence/ci-to-board/before/result.json)

| 관찰 | 이번 실행에서 확인한 결과 |
| --- | --- |
| 첫 명령과 재전송 | `not_run / on_hold`, 이력 0에서 `installed + accepted` 후 `passed / reviewable`, 이력 1이 됐다. 같은 명령은 `reused + duplicate`, 이력 1이었다. CLI 전체 경과는 각각 878.7 ms와 796.1 ms로 각 1회 측정했다. |
| 현재 원본 | `ev-f172300443b0488fba1796ed1253d052`의 HTTP 응답은 PR 44·동일 SHA·`executed: true`였다. 설치 파일은 수집기 원본과 바이트 단위로 같았다. |
| 동시 실행과 충돌 | 동일 묶음을 두 프로세스에서 동시에 제출해 수락 1·중복 1, 원본 1·이력 1을 확인했다. 동일 ID에 다른 기존 원본을 두면 종료 3, 기존 바이트 보존, 이력 0이었다. |
| 입력 불일치 | 개별 필드·실행 기록·정수 정밀도 등을 바꾼 입력 22개 모두 종료 2, 설치 0·이력 0이었다. 별도 사례에서 이벤트와 원본의 검사명을 둘 다 `unit-tests`로 바꿔도 설치·이력 0이었고, 이어서 원래 `contracts` 묶음을 제출하자 이력 1로 검토 가능해졌다. |
| 중단 후 재개 | 서버 중단 시 종료 4, 원본 보존, 이력 0. 서버 재기동 후 같은 명령은 `reused + accepted`였다. 별도 시험에서 서버가 수락한 뒤 첫 POST 영수증만 끊자 종료 4였고, 재시도는 `reused + duplicate`, 이력 1이었다. |
| 보류와 HTTP 확인 | 6가지 비통과 관찰을 각각 보존했고, 이전 SHA 통과는 이력 1·현재 `not_run / on_hold`였다. 다른 원본 디렉터리를 지정하면 GET 404·이력 0이었다. 루프백 시험 응답의 잘못된 ID 및 HTTP 상태/결과 조합 3개도 모두 종료 4였다. |

측정 명령은 `py -3 ops/ci/test_import_ci_bundle.py --record ops/evidence/ci-to-board/after`였다. 다음 검증은 저장소 루트에서 아래처럼 실행한다. 새 기록이 필요하면 `--record`에 새 폴더를 지정한다. 실 CI·클라우드 실행은 미실행이다.

```powershell
py -3 ops/ci/test_import_ci_bundle.py
```

### RE-15 관찰 시각

2026-12-02 05:03:11.241–05:03:23.550 KST, Win32NT 10.0.26200·Python 3.12.10·PowerShell 7.7.0에서 UTC 집중 검사 **4개 통과, 실패 0, 스킵 0, 미실행 0**. 기준 제품은 `b26ab88c29e07e423d5f7160f62f3bb6a316fc7e`, 검사한 PR 44의 대상은 `c47b154ddeb376a0ab928290c486e5772b3ccd98`이다. 사례마다 새 SQLite와 원본 폴더로 백엔드를 기동했고, 실제 CLI 영수증·보드 이력·원본 바이트와 백엔드의 로컬 HTTP 기록을 대조했다. [수정 전 결과](../evidence/ci-to-board/time-before.json) · [수정 후 영수증·시각·해시](../evidence/ci-to-board/time-after/result.json)

| 입력 또는 조작 | 실제 결과 |
| --- | --- |
| 이벤트 `.544000Z`, 원본 `.544Z` | 이전에는 종료 2였던 묶음을 941.3 ms에 `201 accepted`로 반영했다(1회). 이력 1건은 여섯 자리, 원본 HTTP 응답은 세 자리였다. 설치 파일과 수집기 원본의 SHA-256도 일치했다. |
| 이벤트 `.544001Z`, 원본 `.544Z` | 종료 2. 원본 0·POST 0·이력 0이었다. |
| 2026년 2월 29일, 소수 초 일곱 자리, `+00:00` 표기 | 잘못된 입력 조합 여섯 개 모두 종료 2. 원본 0·POST 0·이력 0이었다. |
| 같은 묶음 재전송 | 2024년 2월 29일의 `08:15:20Z`와 `08:15:20.000000Z`를 같은 순간으로 받아들였다. 기존 원본은 재사용했고 첫 POST는 201, 재전송은 200 `duplicate`, 이력은 1건이었다. 이후 같은 원본 ID에 시각 표기를 바꾼 파일을 넣으려 하자 종료 3이었고, 기존 파일의 BOM·공백까지 보존됐다. |

측정 명령은 `py -3 ops/ci/test_import_observed_at.py --record ops/evidence/ci-to-board/time-after`였다. 다음 실행은 `py -3 ops/ci/test_import_observed_at.py`로 같은 네 가지 검사를 임시 환경에서 재현한다. 기존 가져오기 회귀 `py -3 ops/ci/test_import_ci_bundle.py`도 39.347초에 11개가 모두 통과했다. 여기에는 ID와 문서 불일치, 원본 충돌, 중단 뒤 재개가 포함된다.

### RE-21 첫 계약 실패의 재개 위치

PR 47의 필수 검사 `contracts`가 실패하면 보드나 인수인계 보고서에서 해당 원본을 연다. 원본의 `headSha`에서 `message`가 가리키는 행을 열면 실패 조건과 관련 예제를 확인할 수 있다. 이번 합성 실행의 위치는 `contracts/Test-Contracts.ps1:99`다. 이 행은 초기 보드가 검토 보류인지 확인한다. 구버전 집계, 주석·문자열, 한 행의 복수 호출 등으로 재개 위치가 불명확할 때에도 실행된 개별 실패는 보드에 남는다. [수정 전 원본](../evidence/ci-to-board/failure-location-before.json) · [수정 후 원본](../evidence/ci-to-board/failure-location-after/bundle/evidence/ev-5608ee6b647a4dc1b0c59a9e1491fb17.json)

Windows 11에서 제품 `6be546f`의 계약을 그대로 실행하면 181개가 통과했다. 독립 Git 예제에서 `board.json`의 초기 `reviewState` 한 값만 바꾼 PR 47은 152개 통과·1개 실패·0개 스킵으로 중단됐다. 이후 검사 결과는 미확인이다. 수집기 종료 코드 1의 묶음을 가져오자 `accepted` 영수증과 같은 SHA의 `failed / on_hold`, 이력 1건을 확인했다. 집중 검증은 수집기 8개·PR 47 인수 1개·기존 PR 44 가져오기 1개가 통과했고 실패·스킵·미실행은 각각 0개였다. [측정값과 HTTP 영수증](../evidence/ci-to-board/failure-location-after/result.json) · [Windows 재현 명령](../evidence/ci-to-board/failure-location-after/README.md)

### RE-27 새 검사 회차와 재전송

2026-12-02 07:04:23.755–07:04:58.086 KST에 Windows NT 10.0.26200, PowerShell 7.7.0, Python 3.12.10에서 집중 검사 **8개 통과, 실패 0, 스킵 0, 미실행 0**을 기록했다. 수집기 변경은 `394b559`, 실제 인수 대상은 `2e077764b658ae72a7883e0f54663072321bfdb7`이다. 합성 로컬 PR 52에 이 SHA와 필수 `contracts`를 미리 지정하고 새 DB·원본 폴더·루프백 백엔드를 사용했다. 앞선 버전에서는 새 실행도 1회차여서 두 번째 제출이 HTTP 409였다. [수정 전 기록](../evidence/ci-to-board/fresh-attempt-before.json) · [수정 후 HTTP 이력·영수증·원본·회귀 결과](../evidence/ci-to-board/fresh-attempt-after/result.json)

| PR 52에서 수행한 작업 | 수집 시간 | 이벤트 응답 | 보드에서 확인한 결과 |
| --- | ---: | --- | --- |
| 첫 계약 검사 후 가져오기 | 1,177 ms | 201 `accepted` | 1회차, 188개 통과, 검토 가능, 이력 1건 |
| 첫 묶음 재전송 | — | 200 `duplicate` | 같은 원본과 이력 1건 |
| 같은 명령으로 새 계약 검사 후 가져오기 | 1,541 ms | 201 `accepted` | 2회차, 188개 통과, 검토 가능, 이력 2건 |
| 두 번째 묶음과 첫 묶음을 차례로 재전송 | — | 200 `duplicate` 두 번 | 2회차 원본과 이력 2건 유지 |

두 실행 모두 실패·스킵 0개였고, 수집 시간은 회차별 1회 측정값이다. 각 원본의 HTTP 응답과 설치 파일을 수집기 원본에 대조했고 두 묶음의 세 문서 모두 재전송 전후 바이트가 같았다. [1회차 수집기 출력](../evidence/ci-to-board/fresh-attempt-after/collector-first.json) · [2회차 수집기 출력](../evidence/ci-to-board/fresh-attempt-after/collector-fresh.json) · [실제 두 묶음](../evidence/ci-to-board/fresh-attempt-after/bundles)

임시 Git의 한 항목짜리 PowerShell 검사에서는 1회차 통과가 2회차 실패보다 늦게 도착해도 보드가 2회차 실패·검토 보류를 유지했다. 검사 중 프로세스를 종료했을 때는 원본·이력이 모두 0건이었고, 같은 수집 명령을 다시 실행하자 2회차 한 건이 수락됐다. 세 프로세스의 동시 자동 예약은 1·2·3을 한 번씩 받았다. 명시한 12회차가 실행 중일 때 다음 자동 번호는 13이었고, 다른 실행에 12를 다시 지정하면 HTTP 409였다. 구버전 묶음과 나중에 복사한 묶음, 다른 PR·SHA·검사·출력 폴더, 모의 호스팅 입력도 확인했다. 실제 호스팅 CI는 미실행이다.

기존 회귀도 수집기 분류·산출물 10개, 구버전 PR 44 묶음의 가져오기·재전송 1개, UTC 표기 보존 1개가 통과했다. 각각 `test_contract_evidence.py`, `test_import_ci_bundle.py`의 `test_board_install_and_replay`, `test_import_observed_at.py`의 `test_same_instant_keeps_both_spellings`에서 재현할 수 있다.

저장소 루트의 Windows PowerShell에서 다음 명령으로 재현한다. 첫 줄은 위 SHA의 깨끗한 체크아웃에서 실행한 기록 명령이다. `--record`에는 새 폴더가 필요하다. 둘째 줄은 현재 체크아웃을 임시 폴더에서 검사하고 정리한다.

```powershell
py -3 ops/ci/test_fresh_attempt_handoff.py --target 2e077764b658ae72a7883e0f54663072321bfdb7 --record ops/evidence/ci-to-board/fresh-attempt-after
py -3 ops/ci/test_fresh_attempt_handoff.py
```

같은 입력 SHA를 변경 전 측정과 대조한 통합 인수도 진행했다. Windows Chrome에서 1차와 2차 원본이 각각 열렸고, 두 묶음의 재전송 후에도 이력은 2건, 현재 보고서의 인용은 2차 원본 한 건이었다. 수집기와 가져오기는 통합 제품에서, 검사 대상은 지정한 로컬 Git 커밋에서 읽는다. [회차별 영수증·해시](../evidence/ci-to-board/fresh-attempt-after/integrated-screen.json) · [Windows 이력 화면](../evidence/ci-to-board/fresh-attempt-after/windows-pr52-history.png)

```powershell
node tests/e2e/ci-attempt-history.mjs --target dab7b99e1e01d8bcc426aecac2992dbcd116df46 --contract-target f3453ed90daa31f25f7bbf44131065e687d12320
```

### RE-33 계약 본문 시작 전 PowerShell 버전 차단

필수 `contracts`가 **환경 차단**이면 원본에서 요구 버전과 실행 환경의 PowerShell 버전을 확인한다. 요구 버전을 충족하는 환경에서 같은 커밋의 수집기를 다시 실행한 뒤, 새로 출력된 `artifact`를 가져온다. 기존 차단 묶음의 재전송은 같은 이벤트에 대한 `duplicate` 영수증을 반환한다. [PR 53 원본](../evidence/ci-to-board/powershell-requirement-after/bundle/evidence/ev-1b117853c22c4502972d7945c2bd1d1f.json)

RE-33 당시 수집기는 진입점에서 읽은 `#requires -Version`만 담은 임시 스크립트로 엔진의 `ScriptRequiresUnmatchedPSVersion`을 확인했다. 현재 수집기는 원래 `-File` 호출에서 그 오류를 직접 확인하고, 검사한 SHA에서 추출한 요구 버전과 실제 버전을 원본에 남긴다. 검사 본문이 시작된 뒤 집계가 사라졌거나 구문 오류로 원인을 확정할 수 없으면 `unknown`, 진입점이 없으면 `not_run`이다. [수집기](collect_contract_evidence.py) · [버전 회귀](test_powershell_requirement.py)

Windows 11 빌드 26200, PowerShell 7.7.0, Python 3.12.10에서 수집기 `6f38d0a5b3c5f1a45664d704099540d317dff185`를 검증했다. PR 53의 신뢰 설정에 합성 커밋 `d448bc72f5d06256820d597e68e29b3baf14bc75`와 필수 `contracts`를 먼저 등록했다. 그 커밋은 7.8을 요구하며, 임시 Git 작업본에서 요구 선언을 지운 뒤에도 수집 결과는 커밋의 선언을 따랐다. [이전 수집기의 미확인 원본](../evidence/ci-to-board/powershell-requirement-before.json) · [수정 후 실행 기록](../evidence/ci-to-board/powershell-requirement-after/bundle/run.json)

| PR 53에서 확인한 경로 | 관찰값 |
| --- | --- |
| 새 로컬 DB에서 수집하기 전 | 필수 검사 `not_run`, 검토 보류, 이력 0건 |
| 7.8 요구 / 7.7.0 실행 | 수집기 종료 1, 본문 진입 0회, `environment_blocked`, `executed: false`, `counts: null` |
| 최초 가져오기와 보고서 | `accepted`, 환경 차단·검토 보류, 이력 1건. 보고서의 미확인 검사는 `contracts`이고 인용은 차단 원본 1건 |
| 같은 묶음 재전송 | `duplicate`, 같은 이벤트 ID, 이력 1건. 설치 파일과 수집기 원본의 SHA-256 일치 |

2026-12-02 08:08:54.639–08:08:59.721 KST에 실제 CLI와 루프백 백엔드를 사용했다. 차단 수집은 1,622 ms였다(N=1). 7.7 요구를 충족한 대조군은 본문에 한 번 진입해 1개 통과·종료 0이었고, 같은 본문이 집계 없이 종료한 경우 한 번 진입해 `unknown / executed: null`·종료 1이었다. [보드·보고서·영수증](../evidence/ci-to-board/powershell-requirement-after/result.json) · [정상·집계 누락 대조군](../evidence/ci-to-board/powershell-requirement-after/controls.json)

최종 회귀 **18건 통과, 실패 0, 스킵 0, 미실행 0**이다. PR 53과 버전 분류·YAML 명령 4건, 수집기 분류·보존 11건, 한 파일만 복사한 호스팅 입력·회차 역전 2건, 실제 정상·첫 실패 위치 1건을 확인했다. PR 47의 첫 실패는 기존처럼 `contracts/Test-Contracts.ps1:99`를 가리켰다. 별도 로컬 YAML 모의 실행의 첫 시도는 Windows가 다른 `python` 명령을 선택해 종료 0을 반환했다. 테스트 자식의 PATH에서 Python 3.12.10을 우선한 뒤 같은 YAML 명령은 지정한 9회차의 차단 묶음을 `ci-artifacts/`에 쓰고 종료 1을 반환했다. 실제 호스팅 CI와 외부 모델 호출은 미실행이다. [검사별 집계와 첫 시도](../evidence/ci-to-board/powershell-requirement-after/regressions.json) · [로컬 YAML 명령·종료 코드](../evidence/ci-to-board/powershell-requirement-after/local-workflow.json)

저장소 루트의 Windows PowerShell에서 다음 명령으로 재현한다. 첫 명령은 새 Git 예제, SQLite, 원본 폴더와 루프백 포트를 사용하고 종료 시 정리한다. `--record`를 생략하면 보관 파일도 임시 폴더에만 남았다가 정리된다.

```powershell
$outputRoot = Join-Path '.qa-relay' ('re33-' + [guid]::NewGuid().ToString('N'))
py -3 -B ops/ci/test_powershell_requirement.py --record $outputRoot
py -3 -B -m unittest discover -s ops/ci -p test_contract_evidence.py -v
py -3 -B ops/ci/test_failure_location_handoff.py --target 6f38d0a5b3c5f1a45664d704099540d317dff185
Push-Location ops/ci
try {
    py -3 -B -m unittest -v test_fresh_attempts.FreshAttemptTests.test_hosted_inputs_remain_owned_by_workflow test_fresh_attempts.FreshAttemptTests.test_older_success_finishes_and_arrives_after_newer_failure
} finally {
    Pop-Location
}
```

### RE-43 경고와 호스트 안내가 있는 계약 검사

합성 PR 56의 두 회차에서 `Write-Warning`, `Write-Host`로 안내를 출력했다. 각 회차의 계약 본문은 한 번씩 실행됐다. 검증기는 본문이 직접 기록한 집계가 회차마다 한 건씩 늘어나는지 확인하고, 수집한 묶음을 가져온 뒤 격리 SQLite를 쓰는 보드와 개별 원본을 HTTP로 조회했다. 변경 전에는 같은 두 집계가 모두 `unknown`으로 수집됐다. [변경 전](../evidence/ci-to-board/diagnostic-streams-before.json) · [변경 후 집계·보드·원본](../evidence/ci-to-board/diagnostic-streams-after.json)

| 회차 | 실제 집계 (통과 / 실패 / 스킵) | 수집기 종료 | 가져오기 | 필수 검사와 검토 상태 | 이력 |
| --- | --- | ---: | --- | --- | ---: |
| 1 | 199 / 0 / 0 | 0 | `accepted` | `passed` · 검토 가능 | 1 |
| 2 | 198 / 1 / 0 | 1 | `accepted` | `failed` · 검토 보류 | 2 |

두 원본의 PR, 전체 SHA, 검사명 `contracts`, 회차, 원본 ID가 해당 보드 행과 일치했고 `executed`는 모두 true였다. 2차 원본에는 해당 SHA의 첫 실패 위치 `contracts/Test-Contracts.ps1:173`과 이후 결과 미확인이 기록됐다. 두 원본 모두 경고나 호스트 안내 문구를 포함하지 않았다.

| 재현에 쓰인 커밋 | SHA |
| --- | --- |
| 작업 시작 기준 | `6b28672cf6e3b70e080ed2925e8d8cabd730ff59` |
| 변경 후 수집기·가져오기·백엔드를 꺼낸 제품 | `04f5c6d562b508036f591e7459ac83c9fa3f9bf9` |
| 변경 전후 공통 검증기 `ci-diagnostic-streams.py`를 추가한 커밋 | `a77ca399ede378187b6e600ff14d714663b69761` |
| 검증기가 합성 계약을 만들 때 사용한 기준 | `c7c3b09dfbafa14a8d9cd594eef888e11d3ce4f1` |
| 변경 전후 두 회차가 실제로 검사한 동일 PR 56 SHA | `ff41a60320cf5a928cb75c0bc3b0669eba40690d` |

Orca 검증·운영 워커가 2026-12-02 14:17:37.157–14:17:43.947 KST에 Windows NT 10.0.26200 x64, PowerShell 7.7.0, Python 3.12.10, Git 2.48.1.windows.1에서 통합 시나리오 1건을 완주했다. **집중 회귀 29건과 통합 시나리오 1건 통과, 실패·스킵·미실행 각 0건**이다. 표의 2차 실패 1건은 보드가 보류해야 하는 합성 계약 결과다.

집중 회귀는 성공·진단 스트림 6건, 기존 수집기 분류와 첫 실패 위치 11건, PowerShell 버전 차단 및 로컬 워크플로 명령 4건, 회차 예약·역순 수신·중단·호스팅 입력 7건, 구버전 묶음의 수락·재전송 1건이다. 일반 `Get-Content` 및 진단을 곁들인 `Get-Content`는 각각 들여쓴 JSON 한 문서를 읽어 3개 통과를 복원했다. 여러 문서, 자유 문구, 진단에만 있는 집계는 미확인이었다. 하위 명령의 종료 17 뒤 정상 복귀, 검사 자체의 종료 17, 예외 종료도 구분했다. 호스팅 입력은 로컬에서 모의 실행했다. 실 CI·원격 게시·배포는 미실행이다.

저장소 루트의 Windows PowerShell에서 실행한다. 마지막 명령은 고정한 제품과 공통 계약 기준에서 두 회차를 만들고 결과 파일의 경로를 출력한다.

```powershell
py -3 -B ops/ci/test_diagnostic_streams.py
py -3 -B -m unittest discover -s ops/ci -p test_contract_evidence.py -v
py -3 -B ops/ci/test_powershell_requirement.py
py -3 -B ops/ci/test_fresh_attempts.py
Push-Location ops/ci
try {
    py -3 -B -m unittest -v test_import_ci_bundle.ImportTests.test_board_install_and_replay
} finally {
    Pop-Location
}
py -3 -B tests/e2e/ci-diagnostic-streams.py --target 04f5c6d562b508036f591e7459ac83c9fa3f9bf9 --fixture-target c7c3b09dfbafa14a8d9cd594eef888e11d3ce4f1 --phase after
```

### RE-48 전부 스킵한 계약 검사의 원본

작업 기준 `bcd6094b15093dc5fe9b10d56003b12e805c2439`에서 수집기의 `classify_result`를 수정했다. 변경 전 PR 57의 첫 집계는 0/0/3이었지만 원본에 `unknown / executed=null`이 기록됐다. 수집기 커밋 `1ebf27745730424652633f7ad88e82ba5bd5b979`에서 같은 합성 SHA를 한 번 수집하니 계약 본문 진입 1회, 실행된 개별 검사 0개였다. 원본 메시지는 ‘개별 계약 검사 3개를 모두 건너뛰어 실행한 검사가 없다.’였다. [변경 전 기록](../evidence/ci-to-board/explicit-skip-before.json) · [수집기](collect_contract_evidence.py) · [집중 회귀](test_contract_evidence.py)

| 실제 수집한 대상 SHA | 개별 통과 / 실패 / 스킵 | 수집기 종료 | 이벤트·원본 상태 | 원본 `executed` |
| --- | ---: | ---: | --- | --- |
| PR 57 선택 제외 `9f631e88c1b23f627aa69caf11a4ce7b2985dedc` | 0 / 0 / 3 | 1 | `skipped` | false |
| 제품의 기존 계약 검사 `1ebf27745730424652633f7ad88e82ba5bd5b979` | 198 / 0 / 0 | 0 | `passed` | true |

2026-12-02 15:24:12–15:24:17 KST, Win32NT 10.0.26200 x64, PowerShell 7.7.0, Python 3.12.10, Git 2.48.1.windows.1에서 두 묶음의 CLI 출력과 저장된 집계·이벤트·원본을 대조했다. 통합 제품 `f716c6dfe95c982b65153b147b3696715a13c7be`에서는 같은 PR 57의 첫 회차가 스킵·검토 보류이고 두 번째 회차는 3개 통과·검토 가능이었다. 첫 묶음 재전송은 duplicate였다. 이력은 2건이고 첫 회차 원본의 실행 여부는 계속 false였다. 독립 HTTP 인수 시나리오 1개 통과, 실패·스킵·미실행 0개다. [두 회차의 원본·보고서와 영수증](../evidence/ci-to-board/explicit-skip-after.json)

저장소 루트에서 아래 명령을 실행하면 [PR 57 검증기](../../tests/e2e/ci-skipped-contracts.py)가 지정한 커밋의 수집기와 별도 로컬 백엔드로 두 회차를 재현한다. `--output`은 새 파일 경로를 사용한다.

```powershell
py -3 -B tests/e2e/ci-skipped-contracts.py --target f716c6dfe95c982b65153b147b3696715a13c7be --phase after --output .qa-relay/pr57-skipped-repeat.json
```

같은 환경에서 15:23:07–15:23:36 KST에 **집중 회귀 22개 통과, 실패 0, 스킵 0, 미실행 0**을 확인했다. 수집기 분류와 CLI 14개, 성공·진단 스트림 6개, 기존 묶음 가져오기·재전송과 비통과 상태 구분 2개다. CLI 회귀는 임시 Git에 세 검사명을 커밋한 뒤 작업 파일을 바꿔도 커밋의 세 건만 집계되는지, 경고 스트림에 통과 JSON이 있어도 스킵 원본이 보존되는지 확인한다. 저장소 루트의 Windows PowerShell에서 아래 명령으로 재현한다.

```powershell
Push-Location ops/ci
try {
    py -3 -B -m unittest -v test_contract_evidence test_diagnostic_streams test_import_ci_bundle.ImportTests.test_board_install_and_replay test_import_ci_bundle.ImportTests.test_nonpassing_observations_remain_distinct
} finally {
    Pop-Location
}
```

검증에는 합성 PR과 Windows 로컬 프로세스를 사용했다. 호스팅 CI와 원격 게시는 미실행이다.

### RE-55 PowerShell 필수 모듈과 검사 본문 진입

합성 PR 58의 변경 전 첫 회차는 필수 모듈 `QARelayFixtureReceipt58`이 없어 본문 진입 0회였고, 원본은 `unknown`·`executed=null`이었다. 모듈을 제공한 뒤 본문에서 집계를 남기지 않은 다음 회차도 같은 상태였다. [변경 전 세 회차](../evidence/ci-to-board/module-requirement-before.json) · [로컬 CI 계약](../../contracts/README.md#로컬-ci-산출물-가져오기)

현재 수집기는 실제 `pwsh -File`이 종료 1이고 성공 출력이 비었을 때 시작 오류를 확인한다. `Out-Default`에 들어온 원래 `ScriptRequiresException`의 오류 레코드에서 `ScriptRequiresMissingModules`, `ResourceUnavailable`, 진입점 파일명, 호출 위치와 스택의 부재를 대조한다. 같은 이름의 하위 스크립트에서 난 오류에는 호출 위치가 있다. 구문 분석에 성공한 Git 스냅샷의 `#requires -Modules` 선언까지 확인되면 수집기는 종료 1, 이벤트·원본 `environment_blocked`, `executed=false`, `counts=null`을 기록한다. 현재 본문의 단일 집계가 있으면 기존 성공·실패·스킵 규칙을 적용한다.

원본에는 다음 담당자가 확인할 모듈 이름과 파서가 확인한 버전·GUID를 표시한다. 파일 경로 형식의 선언은 생략하고, 목록이 원본 메시지의 2,048자 한도를 넘으면 들어가는 선언과 재개 안내를 남긴다. 복수 선언에서는 일부 모듈이 이미 초기화됐을 수 있다. 원본에서 안내한 진입점의 요구사항을 확인하고 같은 커밋에서 새 회차를 수집한다. 첫 차단 묶음을 다시 가져오면 기존 원본을 재사용한다. [수집기](collect_contract_evidence.py) · [단일·복합 모듈과 실제 CLI 회귀](test_module_requirement.py)

Windows PowerShell에서 아래 명령으로 합성 진입점, 자식 프로세스 전용 모듈, 같은 이름의 하위 스크립트, 한 파일만 복사한 로컬·호스팅 모의 수집과 첫 묶음의 중복 영수증을 검증한다. `--record`는 기존 디렉터리 안의 새 파일 경로를 받는다.

```powershell
$out = [IO.Directory]::CreateTempSubdirectory('qa-relay-re55-').FullName
py -3 -B ops/ci/test_module_requirement.py --record (Join-Path $out 'focused.json')
Push-Location ops/ci
try {
    py -3 -B -m unittest -v test_powershell_requirement test_diagnostic_streams test_contract_evidence test_fresh_attempts.FreshAttemptTests.test_hosted_inputs_remain_owned_by_workflow
} finally {
    Pop-Location
}
```

수집기 `85719df2953241b99b8e0356ab751dfee0fde1ed`에서 2026-12-02 17:50:10–17:50:45 KST에 Win32NT 10.0.26200, PowerShell 7.7.0, Python 3.12.10으로 **집중 회귀 34건 통과, 실패·스킵·미실행 각 0건**을 확인했다. 모듈·수집·재전송 9건과 기존 회귀 25건(버전 차단 4, 성공·진단 스트림 6, 수집기 분류·CLI 14, 호스팅 입력 모의 1)이다. [최종 모듈 회귀와 실제 실행 횟수](../evidence/ci-to-board/module-requirement-final-windows.json) · [기존 회귀 25건의 개별 결과](../evidence/ci-to-board/module-requirement-final-regressions.json)

| 합성 입력 | 실제 `-File` 종료 | 모듈 초기화 / 검사 본문 진입 | 이벤트 상태 / 원본 `executed` | 집계 (통과/실패/스킵) |
| --- | ---: | ---: | --- | --- |
| 필수 모듈 1개 부재 | 1 | 0 / 0 | `environment_blocked` / false | null |
| 첫 모듈 준비, 둘째 모듈 `RequiredVersion=2.0` 미충족 | 1 | 1 / 0 | `environment_blocked` / false | null |
| 모듈 준비, 본문에서 집계 없이 종료 | 1 | 1 / 1 | `unknown` / null | null |
| 같은 이름의 하위 스크립트 요구 실패 또는 본문 안에서 모듈 가져오기 실패 (각각) | 1 | 1 / 1 | `unknown` / null | null |
| 구문 오류와 미충족 모듈 선언 동시 발생 | 1 | 0 / 0 | `unknown` / null | null |
| 영수증 통과 / 실패 (각각) | 0 / 17 | 각각 1 / 1 | `passed` / true, `failed` / true | 1/0/0, 0/1/0 |

단일 모듈의 경로형 선언은 원본에서 경로를 생략했다. 일반 이름 8개와 `#requires -Version 7.5`가 함께 있으면 8개를 모두 안내했다. 본문이 오류 레코드를 데이터로 내놓은 경우도 `unknown`이었다. 성공 출력의 여러 줄 JSON, 경고와 호스트 안내, 서로 다른 두 집계, 빈 집계, 명시적 종료 17을 확인했다. 기존 `run_suite_summary` 호출은 종료 코드와 성공 출력 두 값을 그대로 받는다.

수집기 한 파일만 복사한 합성 커밋 `ff36cfb257b41fb3ad19317aa9cb9f8c3fc2b28d`에서 PR 58의 로컬 1회차와 호스팅 모의 argv의 지정 9회차가 모두 종료 1·환경 차단이었다. 로컬 묶음은 `201 accepted`, 재전송은 같은 이벤트 ID의 `200 duplicate`였고, 이력 1건·검토 보류·원본 바이트가 유지됐다. 최초 구현 `50c09e7b96a1d23fc954bb0af9ac12600104e6a4`의 모듈 회귀 8건과 기존 회귀 25건도 별도로 보존했다. [최초 모듈 회귀](../evidence/ci-to-board/module-requirement-focused-windows.json) · [최초 기존 회귀](../evidence/ci-to-board/module-requirement-regressions.json)

세 회차의 보드·보고서·원본을 잇는 제품 인수는 총괄이 최종 통합 커밋의 루트에서 아래 명령으로 실행한다. 이 워커의 검증은 자식 프로세스 전용 합성 모듈과 루프백 백엔드를 사용했다. 호스팅 CI, 외부 모델, 원격 게시는 미실행이다.

```powershell
$product = (git rev-parse HEAD).Trim()
$result = Join-Path ([IO.Directory]::CreateTempSubdirectory('qa-relay-pr58-').FullName) 'after.json'
py -3 -B tests/e2e/ci-module-requirement.py --target $product --phase after --output $result
```

### RE-58 일부를 건너뛴 계약 검사의 원본

`pwsh -File`이 종료 코드 0으로 끝나고 성공 스트림의 단일 `contracts` 집계가 `status=passed`, 통과 1개 이상·실패 0개·스킵 1개 이상이면, 수집기는 이벤트와 원본에 `unknown`, 원본에 `executed=null`을 기록하고 종료 코드 1을 반환한다. 원본을 연 담당자는 통과·실패·스킵 수를 확인하고, 건너뛴 검사를 포함하도록 검사 대상을 선택한 뒤 같은 커밋에서 원래 PR 번호와 출력 폴더로 수집기를 다시 실행한다. 같은 출력 폴더에서는 새 시도 번호가 발급된다.

변경 전 합성 PR 57의 두 번째 회차는 통과 2개·실패 0개·스킵 1개였다. 실행 기록에는 세 개수가 있었고, 보드가 연결한 원본에는 “완전한 계약 검사 결과를 확인할 수 없다.”는 문장만 있었다. [변경 전 세 회차의 원본과 집계](../evidence/ci-to-board/partial-skip-before.json)

저장소 루트의 Windows PowerShell에서 다음 명령으로 부분 스킵의 집계와 개별 원본, 종료 코드 불일치, 첫 실패 위치 및 기존 묶음 재전송을 확인한다.

```powershell
Push-Location ops/ci
try {
    py -3 -B -m unittest -v test_contract_evidence test_diagnostic_streams test_failure_location_handoff test_import_ci_bundle.ImportTests.test_board_install_and_replay
} finally {
    Pop-Location
}
```

수집기 커밋 `3d87771e7b68e15b66e77d154f8118e0d9216b46`에서 2026-12-02 18:25:04–18:25:33 KST에 위 명령을 실행했다. Win32NT 10.0.26200, PowerShell 7.7.0, Python 3.12.10에서 **24건 통과, 실패 0건, 스킵 0건, 미실행 0건**이었다. 수집기·CLI 16건, 성공·진단 스트림 6건, 첫 실패 위치와 HTTP 원본 1건, 기존 묶음 재전송 1건이다.

합성 PR 57의 `-File` 본문은 1회 실행돼 통과 2개·실패 0개·스킵 1개를 보고하고 종료 0을 반환했다. 수집기는 종료 1이었고, `run.json`의 집계와 v1 이벤트·원본의 `unknown`, 원본의 `executed=null`을 확인했다. 원본 문장은 “개별 계약 검사 집계는 통과 2개, 실패 0개, 스킵 1개다. 건너뛴 검사를 포함해 같은 커밋에서 수집기를 다시 실행한다.”였다. 분류 회귀에서는 통과 7개·실패 0개·스킵 3개에도 실제 개수가 표시됐고, 합성 입력의 검사명과 스킵 사유가 원본에 들어간 횟수는 0건이었다. [분류·CLI 회귀](test_contract_evidence.py)

최종 제품에서 PR 57의 세 회차와 부분 스킵 묶음 재전송을 확인하는 `tests/e2e/ci-skipped-contracts.py --partial` 인수 1건은 총괄이 별도로 실행한다. 호스팅 CI·실제 모델·원격 게시는 이번 검증에서 미실행이다.
