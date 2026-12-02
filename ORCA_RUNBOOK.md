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
5. README·게시: 검증된 사용자 영향 변경을 README에 반영한다. 검토 및 허용 범위 확인 뒤 게시하며, 실패·대기는 개발을 막지 않는다.
6. 총괄: 회차마다 STATE.md를 갱신하고 다음 BACKLOG 항목을 고른다. 워커·MVP·백로그 완료 또는 ‘충분히 완벽하다’는 판단은 종료 사유가 아니다. 백로그가 비면 실제 증빙을 점검해 다음 개선 과제를 만들고 이어 간다.

## 오케스트레이션 실행 흐름

총괄은 공통 계약과 인수 기준을 확정한 뒤에만 구현 워커를 배정한다. 세 구현 워커는 각각 별도 Git worktree를 사용한다.

```mermaid
flowchart TB
    C["총괄 · 회차 과제 선택<br/>공통 계약·인수 기준 확정 및 STATE.md 기록"]
    F["프론트 워커<br/>출처·라이선스 확인 후 UI 구현"]
    B["백엔드 워커<br/>CI 증빙 수집 · 같은 SHA의 검토 판정"]
    A["AI 서버 워커<br/>근거 ID를 포함한 인수인계 요약"]
    G{"총괄 · 변경·테스트 증빙 검토<br/>유지보수 기준 충족?"}
    I["총괄 · 검증 브랜치에 통합"]
    V{"검증·운영 워커<br/>Windows 데모·회귀·장애 검증 통과?"}
    R["담당 워커 · 원인 수정<br/>테스트 후 재제출"]
    P["README·게시 워커<br/>검증 근거로 문서 변경 · 승인 범위 안에서만 게시"]
    S["총괄 · STATE.md에 결과와 재개 지점 기록"]
    D{"사용자 중단·사용량 차단 또는<br/>공통 실행 불가?"}
    N{"진행 가능한 승인 범위 과제가 있는가?"}
    E["검증 증빙 점검 · 측정 가능한 개선 과제 추가"]
    X["종료 · 새 모델 호출 없음"]

    C --> F & B & A
    F --> G
    B --> G
    A --> G
    G -->|충족| I
    G -->|보완 필요| R
    I --> V
    V -->|실패| R
    R --> G
    V -->|통과| S
    S -. 검증된 사용자 영향 변경 .-> P
    S --> D
    D -->|예| X
    D -->|아니오| N
    N -->|있음| C
    N -->|백로그 소진 또는 승인 대기뿐| E
    E --> C
```

- 중단 조건은 아래 반복·중단·재개 규칙을 따른다. 사용자 중단 요청이나 명시적인 사용량 한도 차단은 **회차 도중에도 즉시 적용**한다. 다음 검증이나 회차 종료까지 기다리지 말고 새 배정·모델 호출을 멈춘다. 추가 모델 호출 없이 가능하면 `STATE.md`에 대상 SHA, 실행 ID, 완료·미완료, 재개 지점을 남긴다.
- 사용량 한도에 걸렸을 때 다른 계정·모델·결제 수단으로 바꾸거나 자동으로 다시 시작하지 않는다.

## README·게시 워커

- 총괄은 기존 Run에서 전담 워커 한 명만 둔다. Windows 네이티브 / GPT-6.2 Astra Max 실제 설정을 확인하고 별도 worktree로 배정한다. 쓰기 범위는 루트 `README.md`와 `docs/readme-assets/`뿐이다. 제품 코드, CI 설정, 다른 워커의 worktree는 수정하지 않는다.
- 최초에는 확인된 내용으로 README 초안을 만든다. 이후 총괄은 **사용자에게 보이는 변경이 통합·검증될 때마다** 대상 SHA와 근거, 확인된 실행 명령, 미검증 범위를 넘긴다. 변경이 없으면 실행·커밋·push하지 않는다. 연속 변경은 가장 최신 검증 SHA로 묶고, 실패·승인 대기는 개발 루프를 막지 않는다.
- 첫 화면은 GitLab Test Summary의 결과·근거 배치와 Buildkite의 실행·재실행 흐름을 참고한다. 첫 30초 안에 제품 문제, QA Relay 화면, 검토 보류→같은 SHA의 실제 재실행 통과→검토 가능 흐름을 보여준다. 실제 화면이 없으면 합성 데모라고 명시한다. 출처는 기존 `docs/frontend-design.md`를 우선 참고하고, 추가 출처는 README에 링크한다. 타사 화면·이미지·로고를 그대로 가져오지 않는다.
- 루트 README에는 세 서비스 진입점, Windows 실행·테스트 절차, 검증 범위와 제한을 둔다. 실제로 돌린 검사와 미실행을 구분한다. 링크·이미지 경로, 스크린샷 내 개인정보·비밀값, 내용과 기준 SHA 일치를 확인하고 README와 관련 에셋만 커밋한다.
- GitHub 게시 대상은 `yeomjunyoung0318/QARelay`의 `docs/readme-live` 브랜치로 고정한다. 소유자가 **이 브랜치에 대한 상시 문서 push 범위를 승인하고 총괄이 확인한 경우에만**, 총괄 검토 직후 전담 워커가 정상 push한다. 승인 전에는 로컬 문서 커밋까지만 하고 게시 대기로 기록한다. 로컬 통합 브랜치를 그대로 push하지 말고, 원격 게시 브랜치(최초에는 원격 기본 브랜치)에서 시작해 README와 관련 에셋만 반영한다. 원격 대비 새 커밋 및 변경 경로 전체를 확인하며, 강제 push·main 직접 push·PR·병합·배포·권한 변경은 하지 않는다. 원격에 없는 기능·명령은 로컬 검증 또는 예정으로 표기한다.
- 워커는 총괄에 검증 SHA, 문서 커밋, 게시 성공 시 원격 링크, 실패·게시 대기 시 이유를 돌려준다. 총괄은 이를 `STATE.md`에 기록한다. README 작업 때문에 총괄을 중복 실행하거나 별도 예약 작업을 만들지 않는다.

## 반복·중지·재개
- 정상 제품 회귀와 운영 점검만으로 개선한다. 같은 오류가 반복되면 동일 시도를 반복하지 말고 원인을 기록한 뒤 해결 가능한 다른 과제로 전환한다.
- 종료 사유는 사용자 중지, 명시적인 사용량 한도 차단, 또는 호스트·필수 모델 설정 문제로 승인 범위 안의 어떤 과제도 실행할 수 없는 경우다. MVP/백로그 완료, 개별 검사 통과, ‘이미 충분히 좋다’는 판단은 종료 사유가 아니다. 한도 우회나 유료 API 전환은 하지 않는다.
- 백로그가 비거나 승인 대기 항목만 남으면 계약·판정 회귀, 장애 복구, AI 근거 누락, 재현성, 지연, 접근성·사용성을 실제 테스트·로그·데모 결과로 점검한다. 측정 가능한 개선을 발견하면 기준과 재검증 방법을 백로그에 적고 상위 항목부터 바로 진행한다. 한 영역에서 개선할 점이 없으면 미검증 영역이나 시나리오로 옮긴다. 같은 검사를 결과 변화 없이 반복하거나 목적 없는 기능·도구를 추가하지 않는다.
- 차단이 오기 전 매 dispatch 전과 결과 처리 후 STATE.md에 대상 SHA, 실행 ID, 완료·미완료, 다음 명령을 저장한다. 완전한 한도 차단 뒤에 마지막 저장을 할 수 있다고 전제하지 않는다.
- Run은 자동 스케줄러가 아니다. 활성 총괄이 루프를 돌린다. 세션이 끊겼으면 같은 Run과 STATE.md를 확인해 완료 작업을 재실행하지 않는다. 주기 재시작·백그라운드 예약은 이 세팅에서 활성화하지 않는다.

## 승인 필요한 운영 도구 인계

- 운영 도구의 설치·서비스 기동, 실 CI·클라우드 연결, 계정·토큰·권한 사용, 외부 공개 또는 비용이 사용자 승인을 필요로 하면 Orca는 실행하지 않는다. Jenkins는 예시이며 도입 확정이 아니다. 이미 허용된 로컬 구현·합성 증빙 검증은 이어간다.
- 해당 항목은 `승인 대기·미실행`으로 표시하고 `ops/HANDOFF.md`에 도구명·선택 이유와 대안, 필요한 계정·권한·비용, 승인할 항목, 승인 후 실행할 명령·절차, 성공·원복 방법, 현재 로컬 증빙을 적는다. 비밀 값은 남기지 않는다. 사용자와 Dot이 나중에 승인 후 이어서 진행하며, Orca는 답을 기다리지 않고 다른 승인 범위 과제로 넘어간다.

## 시작 프롬프트
이 프로젝트에서 QA Relay 오르카 총괄로 시작해. AGENTS.md, ORCA_RUNBOOK.md, BACKLOG.md, STATE.md를 읽고 Windows 호스트와 총괄·워커 전원의 GPT-6.2 Astra / Max가 확인될 때만 워커를 시작해. 처음에는 공통 계약과 합성 데모를 잡고, 프론트·백엔드·AI 서버를 각자 worktree에 배정한 뒤 별도 검증·운영 워커가 통합 흐름을 확인하게 해. 검증된 사용자 영향 변경은 README·게시 전담 워커에게 보내. 회차마다 증빙과 다음 작업을 STATE.md에 남겨. MVP나 백로그를 끝냈다는 이유로 멈추지 말고, 증빙에서 다음 개선 과제를 찾아 이어가. 승인이 필요한 운영 도구는 ops/HANDOFF.md에만 인계하고 다른 작업으로 넘어가. Pro 한도 차단 또는 중지 신호에는 새 작업을 배정하지 말고 이미 남긴 재개 지점을 보존해.

참고: https://orca.dev/docs/cli/orchestration

## Overnight continuation
- While the owner leaves Orca and Windows running, keep one coordinator active. Finishing a worker, milestone, or MVP is not a reason to end the coordinator turn or wait for approval on an already authorized backlog item.
- Before each round, choose the highest-value unblocked item and write the next action to STATE.md. Implement, verify, and record evidence, then start the next item. If blocked, record why and switch to other authorized work. After the initial backlog, use actual verification findings to queue meaningful follow-up work: reliability, evidence quality, regression coverage, accessibility, reproducibility, and performance measurement.
- Never launch a duplicate coordinator. Do not use scheduled jobs as a liveness mechanism unless their guards are verified separately. If the coordinator or host exits, restart recovery is not guaranteed by this document.
- Stop new model calls on an explicit ChatGPT usage-limit block or user stop; do not switch account, model, or billing method. Do not assume a measured 0% is available or retry an exhausted quota. Milestone completion, an empty backlog, and a subjective quality judgment are not stop conditions. If the queue is empty, use the documented evidence review to create the next measurable improvement. Approval-gated operations go into ops/HANDOFF.md without execution.

프론트 배정에는 ARCHITECTURE.md의 웹 레퍼런스, 템플릿·라이선스 기록과 화면 증빙을 통합 전 필수 조건으로 넣는다.
- Accept a Figma Community template as a design source only when the handoff identifies the original file and author, records reuse terms and attribution, and maps it to actual QA Relay screens. Otherwise keep UI implementation blocked while contracts and API work continue.
