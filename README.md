# QA Relay

PR의 대상 커밋에서 어떤 검사를 실행했는지, 어떤 증빙이 있는지, 다음 담당자가 어디서 재개할지 확인하는 로컬 QA 보드다.

## 작업 위치

| 경로 | 담당 |
| --- | --- |
| `contracts/` | 서비스 간 스키마, HTTP 경로, 검토 기준, 합성 PR 42와 원본 증빙 |
| `frontend/` | PR 보드, 검사·근거·이력 조회 및 로컬 재실행 |
| `backend/` | 검사 수집, 중복 방지, 같은 SHA의 필수 검사 판정, 보고서 조립 |
| `ai-server/` | 정제된 검사 정보를 받아 근거 ID를 반환하는 결정론적 데모 어댑터 |
| `tests/e2e/`, `ops/` | Windows 통합 검증과 운영 인수인계 |

## Windows에서 공통 계약 검증

저장소 루트에서 PowerShell 7.5 이상으로 실행한다.

```powershell
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

## 로컬 데모 실행

Python 3.12와 Node.js가 있는 Windows에서 저장소 루트를 열고 실행한다.

```powershell
py -3 ops/run_demo.py
```

콘솔에 표시되는 로컬 주소를 연다. 기본 주소는 `http://127.0.0.1:4173/`이다. 화면에서 PR 42의 필수 검사, 원본과 이전 SHA의 이력을 확인하고 로컬 재실행을 선택한다. Ctrl+C로 실행기가 시작한 프로세스를 함께 종료한다. 재시작하면 같은 DB의 이력을 이어서 본다. 새 데모는 `--db-path`에 다른 파일을 지정한다.

두 PR에서 같은 SHA와 같은 검사 ID의 결과가 어떻게 다른지 보려면 다음 명령을 별도 PowerShell 창에서 실행한다. PR 43만 재실행하면 해당 PR의 2차 실패를 볼 수 있다.

```powershell
$env:QA_ADDITIONAL_DEMOS_DIR = (Resolve-Path contracts/examples/additional-pr).Path
py -3 ops/run_demo.py --frontend-port 4174 --backend-port 4320 --ai-port 4321 --db-path .qa-relay/multiple-demo.sqlite3
```

```powershell
py -3 ops/run_demo.py --smoke
py -3 ops/run_demo.py --without-ai --smoke
```

`--smoke`는 각 프로세스의 상태와 프론트 주소를 통한 보드·보고서 조회를 확인한 뒤 종료한다. `--without-ai` 또는 `QA_AI_ENABLED=0`으로 실행하면 프론트와 백엔드만 기동하고 요약 연결 대기 없이 현재 판정·원본을 표시한다. 이 모드에서 실행기에 지정할 포트는 `--frontend-port`와 `--backend-port` 두 개다. 서버를 따로 실행할 때는 세 PowerShell 창에서 다음 명령을 하나씩 사용한다.

```powershell
py -3 ai-server/server.py
py -3 backend/server.py
node frontend/server.mjs
```

검증 SHA와 측정값은 [프로젝트 상태](STATE.md), 포트와 요청 예제는 [서비스 계약](contracts/README.md), 호스팅 CI 승인 항목은 [운영 인계](ops/HANDOFF.md)에 있다.

Windows에서 실행한 계약 검사 묶음을 보드에 넣을 때는 원본 디렉터리와 로컬 백엔드 포트를 지정한다. 같은 명령을 다시 실행하면 기존 원본과 이벤트를 재사용한다. [PR 44 준비와 가져오기 명령](ops/ci/README.md)

검사 결과에서 **필수만**과 **환경 차단**을 고르면 현재 PR과 두 조건이 브라우저 주소에 담긴다. 같은 로컬 데모에서 그 주소를 열면 다음 담당자가 현재 차단된 검사만 볼 수 있다. 검사가 통과한 뒤 새로고침하면 해당 행이 목록에서 빠진다. [필터가 적용된 검사 화면](frontend/evidence/filters/required-blocked-320.png)

인수인계 보고서에서는 필수·선택 검사별 결과와 원본을 한 행에서 확인한다. AI를 끈 상태에서도 실패한 검사 옆의 원본을 열 수 있다. 다른 PR을 선택하면 그 PR의 보고서로 이동한다. **보고서 저장**을 누르면 지금 표시된 커밋의 판정·시각·원본 ID를 UTF-8 파일로 보관할 수 있다. [320px 화면](frontend/evidence/handoff/checks-320.png) · [Windows에서 저장한 보고서](ops/evidence/product/saved-handoff/verified/qa-relay-pr-50-b80f06cd6c76b96ed8ec8650eacb9d43983ff96a-20260112T100000Z.txt)

데모 요약을 읽다가 대괄호 안의 증빙 ID를 선택하면 해당 문장의 원본이 열린다. 키보드로는 Enter로 열고 Escape로 읽던 인용에 돌아온다. [미해결 항목에서 원본 열기](frontend/evidence/handoff/inline-citations/unresolved-citation-320.png)

검사에 제출한 원본이 판정에서 제외된 경우 **제출 이력 보기**로 그 커밋의 검사 회차를 확인한다. 예를 들어 개별 이벤트와 원본 시각이 다르거나 상위 작업 결과만 제출된 경우, QA 담당자는 보류된 이유와 제출 원본을 함께 확인할 수 있다. [320px 제출 이력](frontend/evidence/history/submitted-attempt-320.png)

합성 검사 이벤트를 보내고 같은 프론트 주소에서 최신 보드와 인수인계 보고서가 준비될 때까지 걸린 시간을 측정할 수 있다. [로컬 측정 명령과 지표](ops/observability/README.md)

Windows에서 실제 보드 사용과 장애 복구를 재현하거나 저장된 결과를 볼 수 있다. [제품 인수 검사](ops/VERIFY.md) · [60.5초 시연](ops/evidence/product/2d7609d-windows/windows-pr42.webm) · [운영 비교 화면](ops/evidence/observability/dashboard/comparison.html)

## 변경한 서비스 확인

저장소 루트의 Windows PowerShell에서 담당 경로에 해당하는 명령을 실행한다. 프론트 보고서 검증은 설치된 Windows 브라우저를 사용한다.

```powershell
node --test --test-concurrency=1 (Get-ChildItem frontend/test -File -Filter '*.test.mjs').FullName
py -3 -m unittest discover -s backend/tests -v
py -3 -m unittest discover -s ai-server/tests -v
```

프론트 출처와 라이선스는 [화면 출처](docs/frontend-design.md), 저장·판정·요약의 수정 위치는 [코드 구조](ARCHITECTURE.md), 서비스별 환경변수와 실제 응답 예시는 [프론트](frontend/README.md) · [백엔드](backend/README.md) · [AI 서버](ai-server/README.md)에 있다.
