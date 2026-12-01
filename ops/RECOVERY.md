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
