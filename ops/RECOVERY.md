# 로컬 검증과 인계 재개

## 네트워크 복구 후 기존 작업 확인

2026-12-02 03:14 KST에 총괄은 연결이 복구됐다는 사용자 입력을 받고 다음 순서로 복구 지점을 확인했다.

```powershell
orca orchestration run-current --environment local --json
orca orchestration run-show --environment local --id run_3da2740439dd --json
orca orchestration task-list --environment local --run run_3da2740439dd --brief --json
orca orchestration worker-list --environment local --run run_3da2740439dd --json
git status --short --branch
git worktree list --porcelain
Get-Content STATE.md -Encoding utf8
```

기존 Run에 총괄이 연결돼 있었다. 계약 SHA `0c59df3`의 RE-01은 완료였고, 서비스별 Dispatch 세 개는 각자 별도 작업공간에서 `live / in_progress`였다. 각 워커의 최근 작업을 `orca orchestration worker-read --environment local --dispatch <기존 ID>`로 확인했다. 세 워커가 같은 배정에서 구현을 이어갔다. 당시 미커밋 런북의 Git blob은 `5257a80`이었다.

프로세스의 생존 여부가 불명확하면 기존 Dispatch의 `worker-show --full`과 보존된 증빙을 확인한다. 정상적으로 끝난 Task는 커밋·검사 결과를 이어받는다. 사용자 중지 및 명시적 사용량 한도 차단은 즉시 적용하며 재개 지점은 [STATE.md](../STATE.md)에 둔다.

## 증빙 확인 위치

| 확인할 내용 | 근거 |
| --- | --- |
| 사용자 결정 | 로컬 개발·검증 허용, 원격 푸시·PR·배포·유료 API 금지. 호스팅 운영은 별도 승인 |
| Orca 총괄 실행 | 계약·예제 작성, 132개 단언, 세 워커 모델·호스트 확인 및 배정. 대상 SHA와 실행 ID는 [회차 기록](../STATE.md) |
| 로컬 CI 수집 | [실행 집계](evidence/ci-contracts/run.json)와 [개별 이벤트](evidence/ci-contracts/event.json) |
| 승인 뒤 인계 | [운영 도구와 호스팅 CI](HANDOFF.md) |

## 제품 장애에서 재개하기

아래 명령은 Git의 지정 커밋을 임시 작업 공간에 내보내고 별도 루프백 포트, SQLite와 원본 사본에서 실행한다. 평소 쓰는 데모 DB에 재실행 이벤트를 넣지 않는다.

```powershell
$testedSha = '2d7609d355df4250ed5c041a60e9d41c12b82331'
node tests/e2e/run_product.mjs --target $testedSha --suite product
node tests/e2e/run_product.mjs --target $testedSha --suite policy
```

| 상황 | 사용자가 볼 증상과 복구 확인 | Windows에서 관측한 결과 |
| --- | --- | --- |
| 요약 프로세스 중단 | 같은 PR·SHA의 보고서에서 요약 미제공과 원본 링크를 확인한다. AI가 다시 준비되면 같은 보고서를 열어 데모 요약을 확인한다. | 중단·복구 모두 검토 가능, 원본 7건. 복구 뒤 검사 범위 7개, 미확인 4개 |
| 현재 필수 검사의 원본 소실 | 최신 결제 시도는 `unknown / evidence_missing`으로 보류된다. 해당 시도의 원본을 복구한 후 동일 화면을 조회한다. | 다른 SHA의 통과를 대신 쓰지 않았고, 같은 원본이 돌아오자 검토 가능 상태가 복구됐다. |
| 원본 파일을 다른 프로세스가 일시적으로 사용 중 | 보고서에서 **현재 원본 확인 불가**를 확인한다. 해당 원본 대화상자의 HTTP 503에서 파일 사용이 끝난 후 **원본 다시 조회**를 누른다. | 같은 ID의 503→200, 추가 조작 한 번. 이력 9건과 371바이트 파일의 SHA-256이 같았다. [실제 Windows 잠금](evidence/product/busy-original-after.json) |
| 백엔드 프로세스 중단 | 프록시의 오류를 확인한다. 동일한 DB로 백엔드를 다시 열고 이력과 현재 판정을 조회한다. | 중단 중 HTTP 502, 재기동 뒤 저장 이벤트 16건 복구 |
| AI를 처음부터 끈 데모 | `py -3 ops/run_demo.py --without-ai --smoke`로 운영자 선택을 재현한다. | RE-09 적용 후 별도 7개 시도에서 AI 연결 0회, 보고서 p50 52.264 ms, 판정과 근거 유지 |
| 이전 설정의 AI 주소·포트·기한이 잘못된 환경 | `--without-ai` 또는 `QA_AI_ENABLED=0`으로 데모를 열고 보고서와 원본을 조회한다. AI를 켤 때 사용할 연결 설정은 그때 유효해야 한다. | 두 비활성 진입점에서 이력 8건·원본 7개·요약 호출 0건. 기본 활성 보고서는 1회 호출. [Windows 제품 경로와 운영 명령](evidence/product/disabled-ai-settings/README.md) |
| 실행 중단 때마다 보고서가 1초씩 기다림 | `node tests/e2e/measure-ai-outage.mjs --target b44ae6e --samples 7`로 장애와 복구 첫 요청을 확인한다. | RE-11에서 연결·응답 기한을 분리해 보고서 GET p95가 1030.1→279.6 ms로 줄고 7/7에서 판정과 원본이 유지됐다. |

사용자가 정한 운영 승인 범위에서 Orca가 합성 데이터를 만들고 검사를 실행했다. 외부 서비스 계정과 배포 권한, 실제 운영의 배포 결정은 사용자에게 있다. 화면에서 재실행을 눌렀을 때 검토 가능 표시까지 42.2 ms, 보고서 표시까지 220.5 ms였다. 브라우저 프레임 실측 표본은 1개다. [독립 시험과 실제 시연](VERIFY.md) · [윈도우 HTTP 전후 측정](evidence/observability/README.md) · [운영 비교 화면](evidence/observability/dashboard/comparison.html)
