# PR 47 첫 계약 실패에서 재개하기

2026-12-02 05:45:20.575–05:45:26.719 KST에 Windows 11 빌드 26200, PowerShell 7.7.0, Python 3.12.10으로 실행한 로컬 합성(synthetic local) 검증이다. 제품 `6be546f0cb17f1aadf8fbf333cfddb6f5a0606cc`에서 추출한 `contracts` 트리로 독립적인 임시 Git 저장소를 만들었다. 예제의 기준 커밋 `695c339ffaff4167fd7aa7bb92ea5f54a3cca6b1`에서는 계약 검사 181개 통과, 실패 0개, 스킵 0개였다.

PR 47의 대상 `783619937bd3668289205bfbb95ae26fbc9cb188`에는 `contracts/examples/board.json`의 초기 `reviewState`를 `on_hold`에서 `reviewable`로 바꾼 한 줄만 추가·삭제됐다. 예제의 검사 스크립트 Git blob `74e1c4507178bef30491e0973aa26246025f44c4`는 제품 커밋과 같다. 이 SHA와 필수 검사 `contracts`를 빈 SQLite 보드에 먼저 지정했다. [측정 환경과 예제 차이](result.json)

| 단계 | 실제 결과 |
| --- | --- |
| 직접 검사와 수집기 | 둘 다 종료 1, 152개 통과·1개 실패·0개 스킵. 첫 실패 행은 99이고 이후 검사 결과는 미확인이다. 수집기 경과는 1,416 ms였다. |
| 원본 설치와 이벤트 | 가져오기 종료 0, `installed / accepted`. PR 47은 `not_run / on_hold`, 이력 0건에서 동일 SHA의 `failed / on_hold`, 이력 1건이 됐다. 가져오기 경과는 870.9 ms였다. |
| 현재 원본과 인수인계 | 보드와 보고서가 같은 ID `ev-5608ee6b647a4dc1b0c59a9e1491fb17`를 가리켰다. 원본의 HTTP 응답은 PR 47, `contracts`, `executed: true`였고 재개 위치는 `contracts/Test-Contracts.ps1:99`였다. |

원본의 99행에서 초기 검토 상태를 확인하는 `Confirm-Check` 호출을 찾을 수 있다. 이전 기준본에서는 같은 검사가 97행에 있었고 원본에는 실패 사실만 있었다. 설치 파일의 SHA-256은 이번 수집기 원본과 같았다. 준비부터 HTTP 인수인계 확인까지 단조시계 경과는 6,143.8 ms(N=1)였다. [수정 전 기록](../failure-location-before.json) · [수집 기록](bundle/run.json) · [이벤트](bundle/event.json) · [개별 원본](bundle/evidence/ev-5608ee6b647a4dc1b0c59a9e1491fb17.json) · [영수증·HTTP 응답·원본 해시](result.json)

## Windows 재현

저장소 루트에서 실행한다. 첫 명령은 독립 Git 예제·임시 SQLite·로컬 백엔드를 준비하고 수집, 가져오기와 HTTP 조회를 마치면 정리한다. 이번 측정에서는 첫 명령에 `--record ops/evidence/ci-to-board/failure-location-after`를 붙였다. 새 기록은 `--record`에 아직 없는 디렉터리를 지정한다.

```powershell
py -3 ops/ci/test_failure_location_handoff.py --target 6be546f0cb17f1aadf8fbf333cfddb6f5a0606cc
py -3 -m unittest discover -s ops/ci -p test_contract_evidence.py -v
py -3 -m unittest discover -s ops/ci -p test_import_ci_bundle.py -k board_install_and_replay -v
```

PR 47 인수 1개, 수집기 경계 8개, 기존 PR 44 정상 가져오기·재전송 1개가 통과했다. 이 집중 검증의 실패·스킵·미실행은 각각 0개다. 호스팅 CI는 미실행이다.
