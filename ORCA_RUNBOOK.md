# Orca 실행 가이드

## 시작 전
Windows Orca에서 이 프로젝트 폴더를 열고, **Windows 호스트 Codex**로 새 세션을 만든다. Ubuntu용 Codex 프로필을 선택하지 않는다. 프로젝트가 아직 Git 저장소가 아니면 첫 실행 전에 여기에서만 Git을 초기화하고 아래 MD 파일을 로컬 초기 커밋으로 남긴다. 원격 저장소를 만들거나 push하지 않는다. worktree는 초기 커밋 이후에 생성한다.

총괄은 UI에서 **GPT-6.2 Astra / Max**를 선택하고 세션 표시에서 실제 설정을 확인한다. 모든 구현·리뷰·검증 워커 역시 **gpt-6.2-astra / max**만 허용한다. 다른 모델이나 더 낮은 추론으로 대체하지 않는다. 제품의 AI 요약 모델에는 이 조건을 적용하지 않는다.

## 오르카 명령 확인
- PowerShell에서 orca status --json과 orca orchestration worker-start --help를 확인한다. PATH에 없으면 설치된 Orca resources/bin의 orca.exe를 사용한다. CLI가 실행 중인 Orca에 연결되지 않으면 연결을 해결하기 전에는 오케스트레이션이 실행됐다고 기록하지 않는다.
- 설치된 CLI에서 orca skills get orchestration --full을 읽고 해당 버전의 run-create / worker-start / check 명령을 따른다. 원격 환경·전역 설정·계정은 변경하지 않는다.
- 새 워커를 띄울 때 항상 --agent codex --model gpt-6.2-astra --effort max 옵션을 명시한다. 기존 터미널 재사용으로 설정 확인을 생략하지 않는다. launch.requested와 launch.effective 또는 실행 세션의 실제 표시를 확인 기록한다. 일치하지 않거나 확인할 수 없으면 해당 워커를 계속 쓰지 말고 차단으로 처리한다.
- Run을 프로젝트 전용으로 만들고 task/dispatch 상태를 확인한다. 결과 메시지는 처리한 뒤 확인 처리하고, 회차와 작업 번호를 남긴다. 시작 응답이 불확실할 경우 새 워커를 또 시작하기 전에 기존 dispatch가 생성됐는지 확인한다. 전체 오르카 상태를 reset하지 않는다.

## 역할과 순서
1. 총괄: 테스트 상태·이벤트 스키마·예제·HTTP 계약, 테스트 기준과 초기 커밋을 먼저 확정한다. 한 워커가 맡을 파일과 인수 기준을 좁게 지정한다.
2. 프론트 / 백엔드 / AI 서버: 계약을 공유한 뒤 별도 Git worktree에서 병렬 구현한다. 각 워커는 자기 경로만 수정하고 테스트 명령, 결과, 로컬 커밋, 남은 문제를 제출한다. 워커가 별도 모델로 헬퍼를 무단 생성하지 않도록 한다.
3. 총괄: 작업 diff 및 증빙을 확인한 뒤 검증용 브랜치에 통합한다. 같은 파일 충돌은 총괄이 정리하고 실패한 변경을 통과로 기록하지 않는다.
4. 검증·운영: 통합본에서 로컬 데모, 회귀, 장애 상황, 대시보드와 추적 경로를 확인한다. 실패는 담당에게 돌리고, 검증 워커는 서비스 구현을 조용히 덮어쓰지 않는다.
5. 총괄: 회차가 끝날 때마다 STATE.md를 갱신하고 다음 BACKLOG 항목을 고른다. 개별 워커 완료가 전체 종료가 아니다. MVP 이후에도 확실한 개선 과제가 남으면 한도 및 권한 범위 안에서 이어 간다.

## 반복·중지·재개
- 정상 제품 회귀와 운영 점검만으로 개선한다. 같은 오류가 반복되면 동일 시도를 반복하지 말고 원인을 기록한 뒤 해결 가능한 다른 과제로 전환한다.
- 한도 차단, Astra/Max 설정 불일치, 사용자 중지, 공통 실행 환경 차단, 또는 의미 있는 작업 소진 시 새 모델 작업을 배정하지 않는다. 한도 우회나 유료 API 전환은 하지 않는다.
- 차단이 오기 전 매 dispatch 전과 결과 처리 후 STATE.md에 대상 SHA, 실행 ID, 완료·미완료, 다음 명령을 저장한다. 완전한 한도 차단 뒤에 마지막 저장을 할 수 있다고 전제하지 않는다.
- Run은 자동 스케줄러가 아니다. 활성 총괄이 루프를 돌린다. 세션이 끊겼으면 같은 Run과 STATE.md를 확인해 완료 작업을 재실행하지 않는다. 주기 재시작·백그라운드 예약은 이 세팅에서 활성화하지 않는다.

## 시작 프롬프트
이 프로젝트에서 QA Relay 오르카 총괄로 시작해. AGENTS.md, ORCA_RUNBOOK.md, BACKLOG.md, STATE.md를 읽고 Windows 호스트와 총괄·워커 전원의 GPT-6.2 Astra / Max가 확인될 때만 워커를 시작해. 처음에는 공통 계약과 합성 데모를 잡고, 프론트·백엔드·AI 서버를 각자 worktree에 배정한 뒤 별도 검증·운영 워커가 통합 흐름을 확인하게 해. 회차마다 증빙과 다음 작업을 STATE.md에 남기고, MVP 뒤에도 다음 과제로 이어가. Pro 한도 차단 또는 중지 신호에는 새 작업을 배정하지 말고 이미 남긴 재개 지점을 보존해.

참고: https://orca.dev/docs/cli/orchestration

## Overnight continuation
- While the owner leaves Orca and Windows running, keep one coordinator active. Finishing a worker, milestone, or MVP is not a reason to end the coordinator turn or wait for approval on an already authorized backlog item.
- Before each round, choose the highest-value unblocked item and write the next action to STATE.md. Implement, verify, and record evidence, then start the next item. If blocked, record why and switch to other authorized work. After the initial backlog, use actual verification findings to queue meaningful follow-up work: reliability, evidence quality, regression coverage, accessibility, reproducibility, and performance measurement.
- Never launch a duplicate coordinator. Do not use scheduled jobs as a liveness mechanism unless their guards are verified separately. If the coordinator or host exits, restart recovery is not guaranteed by this document.
- Stop new model calls on an explicit ChatGPT usage-limit block or user stop; do not switch account, model, or billing method. Do not assume a measured 0% is available or retry an exhausted quota. Otherwise keep going while there is useful work that can be done inside the project scope.

프론트 배정에는 ARCHITECTURE.md의 웹 레퍼런스, 템플릿·라이선스 기록과 화면 증빙을 통합 전 필수 조건으로 넣는다.
- Accept a Figma Community template as a design source only when the handoff identifies the original file and author, records reuse terms and attribution, and maps it to actual QA Relay screens. Otherwise keep UI implementation blocked while contracts and API work continue.
