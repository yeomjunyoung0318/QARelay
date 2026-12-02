# 작업 백로그

완료 기준과 측정 방법을 먼저 만들고 기능을 개선한다. 준비 단계의 문서나 예시는 실행 성공으로 세지 않는다.

- [x] RE-01 상태·이벤트·보고서 계약과 예제 작성. 통과, 실패, 스킵, 미실행, 환경 차단, 진행 중, 알 수 없음 및 구버전 SHA를 각 1건 이상 포함. [계약과 검증 명령](contracts/README.md)
- [x] RE-02 세 서비스의 실제 프로세스와 보드·보고서·원본 이동을 Windows Chrome에서 확인. HTTP 계약 64/64. [독립 검증](ops/VERIFY.md)
- [x] RE-03 필수 통과 1/2 보류에서 재실행 후 2/2 검토 가능. AI 중단·복구 전후 판정·원본 7건 보존. [실제 시연](ops/evidence/product/2d7609d-windows/windows-pr42.webm)
- [x] RE-04 이전 SHA·낮은 시도/순번·미실행·원본 누락 등 9건에서 잘못된 통과 0건. 같은 이벤트 두 번 재전송의 추가 반영 0건, 백엔드 재기동 후 이력 16건 복구. [케이스별 원본](ops/evidence/product/2d7609d-windows/result.json)
- [x] RE-05 수동 GitHub Actions 워크플로 작성, Windows 로컬 개별 이벤트·증빙·검사 집계 생성 및 검증. 호스팅 CI는 승인 대기·미실행. [인계와 실행 증빙](ops/HANDOFF.md)
- [x] RE-06 로컬 OTLP에서 이벤트 수집, 상태 판정, 보고서·요약 호출을 연결했다. Windows 합성 14/14개 흐름에서 112개 span의 부모 관계 확인. Prometheus 게이지 산출·지연/요약 오류/환경 차단 쿼리 준비. 실제 Prometheus·Grafana 기동은 승인 대기·미실행. [로컬 원본](ops/evidence/observability/README.md) · [승인 후 검증](ops/HANDOFF.md)
- [x] RE-07 합성 평가 세트 고정. 로컬 데모 5건의 사실·다음 조치·근거·판정 오류 집계. [측정 결과](ops/evidence/ai-demo.json). 실제 모델 평가와 외부 관측 서비스는 승인 대기·미실행.
- [x] RE-08 [장애 복구](ops/RECOVERY.md), [로컬 전후 측정과 운영 화면](ops/evidence/observability/README.md), [Windows 제품 화면·60.5초 시연과 검증 범위](ops/VERIFY.md)를 기록했다. 실 운영 Grafana 화면은 승인 대기다.
- [x] RE-09 명시적 AI 비활성의 연결 대기 제거. Windows 7개 상태에서 요약 호출 7→0건, 보고서 p50 1063.032→52.264 ms. 판정·원본 보존 7/7. 활성 중 중단·재시작 후 요약 복구도 확인. [전후 측정](ops/evidence/observability/README.md)
- [x] RE-10 같은 SHA·검사 ID를 쓰는 PR 42·43을 독립적으로 인수했다. Windows Chrome 검증 9/9, 인용 원본 24조회 귀속 오류 0, HTTP 계약 49/49. 43 재실행 후 42 이력 보존, 반복 후 9/2건. [실제 화면과 결과](ops/VERIFY.md#re-10-두-pr-전환과-재실행-격리)
- [x] RE-11 실행 중 AI 종료 시 보고서 GET p95 1030.1→279.6 ms. 원본 7/7 유지, AI 복구 첫 조회 데모 요약. 450 ms 뒤 반환되는 연결된 정상 응답도 전체 시간 한도 내에 수신했다. [중단 측정 전](ops/evidence/observability/unexpected-ai-outage-before.json) · [후](ops/evidence/observability/unexpected-ai-outage-after.json)
- [x] RE-12 보고서를 여는 사이 새 이벤트가 들어와도 판정·원본·기준 시각이 같은 평가를 가리킨다. Windows Chrome에서 스킵, 통과, AI 중단 중 실패 3/3개 일치. 새 서버는 보드·보고서를 각 한 번 조회했고 이전 서버 호환도 3/3개 통과했다. [통합 결과](ops/evidence/product/handoff-freshness-after.json) · [기존 동작](ops/evidence/product/handoff-freshness-before.json)
- [x] RE-13 로컬 계약 검사 묶음을 한 명령으로 반영한다. 정상·중복·충돌·중단 복구 등 Windows 집중 11/11개 통과. 통합 제품에서 PR 44의 이력은 첫 수집·재전송 후 각 1건이었고 데모 요약이 원본을 인용했다. [재현 명령](ops/ci/README.md) · [통합 증빙](ops/evidence/ci-to-board/integrated.json)
- [x] RE-14 Windows Chrome에서 재실행 후 새로 보이는 이벤트와 현재 이력을 첫 클릭 1/9건, 반복 0/9건, 빈 PR 0/0건으로 구분했다. 각 POST 1회, 추가 GET 0회, 키보드 초점 유지. [수정 전](ops/evidence/product/rerun-feedback-before.json) · [수정 후](ops/evidence/product/rerun-feedback-after.json)
- [x] RE-15 필수 이벤트와 원본의 UTC 관찰 시각을 대조한다. 65분 및 1µs 차이의 잘못된 검토 가능·인용은 각 2→0건이었고 같은 시점의 다른 표기와 다음 유효 시도는 통과했다. 로컬 CI 가져오기에서도 같은 시점은 설치·이력 각 1건, 1µs 차이는 각 0건이었다. [제품 전후](ops/VERIFY.md#re-15-필수-검사와-개별-원본의-관찰-시각) · [가져오기 실측](ops/evidence/ci-to-board/time-integrated.json)

- [x] RE-16 긴 이력의 첫 화면을 288→60행, 390px 문서 높이를 54,019→12,808px로 줄였다. 키보드로 한 검사만 24행까지 펼쳐 이전 SHA의 실패 원본을 열었고 다른 검사는 5행씩 유지됐다. 펼침·줄이기 API 요청 0건, 원본 열기 1건. [화면](frontend/evidence/history/preview-390.png) · [통합 측정](ops/evidence/product/long-history-after.json)
- [x] RE-17 같은 이벤트의 UTC 소수 자릿수만 달라진 재전송을 200 중복으로 처리했다. PR 44의 최초 시각 표기와 이력 1건·원본 바이트가 보존됐고 실제 1µs 차이는 409였다. Windows 백엔드 집중 4개, 전체 56개 통과. [수정 전](ops/evidence/ci-to-board/replay-time-before.json) · [통합 CLI 결과](ops/evidence/ci-to-board/replay-time-after.json)
- [x] RE-18 Windows에서 제품 `29da027`의 새 계약 검사 172개가 통과했다. PR 44의 보류 화면에서 시작해 보고서 인용을 거쳐 원본 JSON까지 확인했다. 준비 포함 7.30초(N=1), 제품 단계 8/8개 통과, 재전송 후 이력은 PR 44가 1건, PR 42가 8건이었다. [화면·수집 원본·재현 명령](ops/evidence/product/ci-handoff/README.md)

- [x] RE-19 AI가 꺼진 PR 46 보고서에서 필수 통과·필수 실패·선택 실패를 확인하고 실패한 결제 검사의 원본만 한 번 열었다. Windows Chrome에서 보고서 조회 중 새 관찰 3/3개와 구버전 백엔드 호환을 확인했다. [수정 전](ops/evidence/product/handoff-checks-before.json) · [통합 결과](ops/evidence/product/handoff-checks-after.json) · [320px 화면](frontend/evidence/handoff/checks-320.png)

- [x] RE-20 원본을 닫자마자 다음 원본을 열어도 선택한 자료가 표시된다. Windows Chrome에서 Escape 후 클릭과 같은 회차의 닫기·열기 두 경우 모두 두 번째 원본과 JSON 링크를 확인했다. 새 404와 늦은 첫 응답도 분리됐다. [수정 전](ops/evidence/product/source-switch-before.json) · [수정 후](ops/evidence/product/source-switch-after.json)

- [x] RE-21 합성 PR 47에서 152개 통과 뒤 첫 실패를 수집했다. Windows 보고서의 필수 실패 원본에서 검사한 파일의 99행을 확인했고 첫 실패 이후의 결과는 미확인으로 표시됐다. 이전 묶음의 원본 바이트도 보존됐다. [수집기와 실제 HTTP](ops/evidence/ci-to-board/failure-location-after/README.md) · [인수인계 화면](ops/evidence/ci-to-board/failure-location-after/windows-pr47-source.png)

- [x] RE-22 누적 이력 2,052건의 PR 48에서 일반·상세 보고서가 현재 SHA의 4건만 읽었다. 전체 보드와 이전 SHA 원본은 보존됐고, Windows 상세 보고서 p50은 7개 표본에서 15.174→6.853 ms였다. [원시값과 p95](ops/evidence/observability/README.md#re-22-이력이-누적된-pr의-보고서-조회)

- [x] RE-23 독립 Windows Chrome에서 PR 50의 대상 커밋과 필수 검사 목록을 바꿨다. 이전 통과의 오승인과 뒤늦은 이전 SHA 원본의 잘못된 인용은 각각 0건이었다. 새 필수 검사 두 개의 통과 후 검토 가능, 과거 원본 보존을 확인했다. [주소 재방문·화면·단계별 검증](ops/evidence/product/pr-target-change/README.md)

- [x] RE-24 계약 폴더가 없는 합성 PR 51에서 수집기가 미실행 묶음 1개를 남긴다. README만 있는 비교 커밋도 포함해 두 경우 모두 Windows 보고서에서 필수 검사 보류와 원본을 확인했고 재전송 뒤 이력은 1건이었다. [개선 전](ops/evidence/ci-to-board/absent-suite-before.json) · [두 커밋의 수집·화면 검증](ops/VERIFY.md#re-24-검사-파일이-없는-커밋의-인수인계)

- [x] RE-25 열린 이전 보드에서 누른 재실행은 HTTP 412로 거절돼 새 SHA의 이력 4건과 검토 가능 판정을 보존했다. 새 보드를 열고 명시적으로 눌렀을 때만 실패 원본 한 건이 추가됐다. 이전 백엔드의 400 뒤 자동 재전송은 0건이었다. [변경 전](ops/evidence/product/pr-target-change/README.md#열어-둔-a-보드에서-재실행한-결과) · [독립 Windows 검증](ops/evidence/product/pr-target-guard/README.md)

- [x] RE-26 PR 48의 보고서 첫 화면은 490,740→1,887바이트, 이력 전송은 2,052→0건이었다. 이력 탭을 열면 2,052건과 이전 원본을 읽을 수 있었고, 구버전 보고서의 시각과 근거도 대조했다. [기존 보고서](ops/evidence/observability/report-open-before.json) · [현재·구버전](ops/evidence/product/report-first-compatibility.json) · [최종 인수](ops/evidence/observability/board-transfer-browser/measured/result.json)

- [x] RE-27 로컬 수집기의 새 실행은 PR·SHA·검사별 회차를 예약한다. 같은 SHA에서 두 번 실행한 PR 52의 1·2차가 모두 수락됐고, 두 묶음을 재전송한 뒤에도 이력은 2건이었다. Windows Chrome에서 두 원본을 열었고 현재 보고서는 2차를 인용했다. [변경 전 409](ops/evidence/ci-to-board/fresh-attempt-before.json) · [두 회차의 화면](ops/evidence/ci-to-board/fresh-attempt-after/windows-pr52-history.png)

- [x] RE-28 Windows에서 PR 50 A의 보고서를 UTF-8 파일로 저장했다. 같은 주소에서 B의 검토 보류와 두 원본을 본 뒤에도 A의 기준 시각·검토 가능·원본 ID가 보존됐다. 863바이트 파일은 세 서비스 종료 뒤에도 읽혔고 세 시점의 SHA-256이 일치했다. [실제 다운로드](ops/evidence/product/saved-handoff/verified/qa-relay-pr-50-b80f06cd6c76b96ed8ec8650eacb9d43983ff96a-20260112T100000Z.txt) · [재현과 첫 입력 실패](ops/VERIFY.md#re-28-저장한-a-보고서와-같은-주소의-b-보고서)

- [x] RE-29 Windows 백엔드의 대형 응답 송신 동작을 수정했다. PR 48 이력 GET과 조건부 재실행 POST에서 각각 488,853바이트·2,052행을 수신했고 프록시 양 끝과 Chrome의 해시가 일치했다. 별도 비계측 세션에서도 이전 원본과 새 이벤트 0건을 확인했다. [중단 전송](ops/evidence/observability/history-transfer-incomplete.json) · [수정 후 제품 검증](ops/VERIFY.md#re-2629-큰-이력과-재실행-응답)

- [x] RE-30 데스크톱과 320px에서 다른 PR을 선택해도 보고서·이력·검사 탭을 유지한다. 두 보고서 전환은 API 4→2회, 전체 보드 1→0회, 추가 클릭 1→0회였다. 같은 SHA를 쓰는 PR 42·43의 판정·원본 귀속과 기존 9개 흐름을 확인했다. [변경 전](ops/evidence/product/pr-view-switch-before.json) · [변경 후](ops/evidence/product/pr-view-switch-after.json)

- [x] RE-31 새 백엔드가 이전 SHA를 인용한 합성 요약을 미제공으로 처리한다. 현재·이전 백엔드 조합 모두 Windows 화면과 저장 파일에 과거 인용 0건, 현재 원본 7건이었고 정상 요약 복구를 확인했다. [이전 증상](ops/evidence/product/handoff-citations-before.json) · [두 조합과 전체 제품 검증](ops/VERIFY.md#re-31-보고서-인용과-누적-기본-흐름)

- [x] RE-32 PR 46의 시각 불일치·상위 작업 결과 두 건에서 ‘제출 이력 보기’가 같은 SHA와 2차 시도의 원본으로 연결됐다. 키보드 초점은 세 검사 중 해당 검사에 놓였고, 원본 요청은 선택 전 0건·선택 후 1건이었다. 두 원본 모두 현재 판정과 보고서 인용에서 제외됐다. [전](ops/evidence/product/submitted-history-before.json) · [후](ops/evidence/product/submitted-history-after.json)
- [x] RE-33 PowerShell 7.8이 필요한 합성 PR 53을 7.7.0에서 수집하자 Windows 보고서와 원본에 환경 차단·실행하지 않음·두 버전이 표시됐다. 재전송 후 이력은 1건, 필수 검토는 보류였다. 본문이 시작된 뒤 집계를 남기지 않은 대조군은 미확인을 유지했다. [이전 수집](ops/evidence/ci-to-board/powershell-requirement-before.json) · [제품 화면과 원본](ops/VERIFY.md#re-33-powershell-버전이-부족한-검사)
- [x] RE-34 Windows에서 원본을 일시적으로 읽을 수 없으면 보고서가 ‘현재 원본 확인 불가’를 표시한다. 잠금을 풀고 같은 대화상자에서 한 번 다시 조회해 371바이트 원본을 열었다. 이력 9건과 원본 해시가 보존됐고, 큰 순번 두 건도 서로 다른 값과 JSON 링크를 표시했다. [잠금 복구](ops/evidence/product/busy-original-after.json) · [순번 호환성](ops/evidence/product/large-sequence-after.json)
- [x] RE-35 PR 54의 네 검사에 같은 SHA 관찰 2,052건이 쌓인 상태에서 보고서 평가의 Python 최대 할당이 1,240,047→28,892바이트로 줄었다. 일반·상세 보고서에서 513차의 결과와 더 늦게 관찰된 1차의 기준 시각이 일치했고, 전체 이력 2,052건과 이전 SHA 조회 분리도 유지됐다. [동일 입력 전후 측정](ops/evidence/observability/README.md#같은-sha의-검사-시도와-보고서-메모리)

후속 과제는 실제 관측에 따라 판정 회귀, 장애 복구, 보고서 정확성, 지연, 접근성·사용성 순으로 등록한다.

- [x] RE-36 잘못된 AI 기한 또는 포트·주소가 남아 있어도 `--without-ai`와 `QA_AI_ENABLED=0`으로 데모가 시작됐다. Windows에서 두 경우 모두 이력 8건, 현재 원본 7개, 검토 보류를 확인했다. 보고서 네 건의 요약 호출은 0건이고 활성 대조군은 1건이었다. [변경 전 두 시작 실패](ops/evidence/product/disabled-ai-settings-before.json) · [7개 조건의 독립 인수](ops/evidence/product/disabled-ai-settings/README.md)

- [x] RE-37 평가기가 통과한 검사를 미해결 목록에 넣은 경우와 같은 미해결 행을 두 번 넣은 경우를 각각 초과 한 행으로 검출했다. 정상 데모는 5/5, 두 추가 오류와 원래 항목 누락은 각각 4/5·종료 1, 미측정 0건이었다. [이전 오판](ops/evidence/ai-evaluation-sections-before.json) · [네 가지 Windows HTTP 평가](ops/evidence/ai-evaluation-sections-after.json)

- [x] RE-38 PR 42의 미해결 항목 6개 모두 해당 문장에서 원본을 열 수 있다. Windows에서 결제 검사 인용을 Enter로 열면 같은 PR·SHA의 환경 차단 원본을 한 번 조회하고 Escape로 해당 인용에 돌아왔다. 이전 서버의 잘못된 인용은 화면·파일 모두 0개였다. [변경 전](ops/evidence/product/inline-citations-before.json) · [세 서비스 인수](ops/evidence/product/inline-citations-after.json) · [이전 서버](ops/evidence/product/inline-citations-previous-server.json)

- [x] RE-39 PR 48의 검사 첫 응답이 488,853→38,240바이트, PR 49는 1,973→1,056바이트가 됐다. Windows에서 새 서버와 이전 서버 모두 화면을 연 뒤 수집된 이전 SHA 이벤트 1건을 재실행 결과에 반영했고, 전체 이력 2,053건에서 이전 원본을 열었다. 기본 PR 42의 일곱 상태와 검토 보류도 일치했다. [변경 전](ops/evidence/observability/checks-first-before.json) · [새 제품](ops/evidence/observability/checks-first-after/result.json) · [이전 서버](ops/evidence/observability/checks-first-previous-server/result.json)

- [x] RE-40 같은 필터 주소를 새 Windows Chrome 프로필에서 열면 PR 42의 필수 환경 차단 검사 한 행이 표시됐다. 다른 수집기가 통과를 보낸 뒤 같은 주소를 새로고침하자 일치하는 행은 0개, 검토 상태는 검토 가능이었다. 필터 선택 중 요청·추가 방문 기록은 0건이고 최종 이력은 9건이었다. [변경 전](ops/evidence/product/check-filter-link-before.json) · [두 화면과 HTTP 인수](ops/VERIFY.md#re-40-두-담당자에게-같은-검사-필터-주소-전달)

- [x] RE-41 PR 42의 필수 판정과 데모 요약의 표준 판정 줄이 어긋나면 보고서와 저장 파일에 요약 미제공이 표시된다. Windows 두 조합 모두 반대 판정 문구 0건, 검토 보류·기준 시각·원본 7개 유지, 정상 어댑터 복구를 확인했다. 이전 백엔드의 일반 HTTP에는 반대 문구 한 줄이 남고 새 백엔드는 요약을 미제공으로 반환한다. [변경 전 관찰](ops/evidence/product/summary-review-statement-before.json) · [두 조합의 실제 응답·다운로드](ops/VERIFY.md#re-41-보고서의-보류-판정과-요약-문구)

- [x] RE-42 PR 42의 전체·제출 이력에서 순번 9007199254740993 통과가 9007199254740992 진행 중보다 먼저 표시됐다. 최신 시도의 상위 작업 원본을 정확한 주소에서 열었고 보드·보고서는 검토 보류였다. 선택한 원본 2개를 각각 한 번 조회했고 자동 원본 조회 및 브라우저 POST는 0건이었다. [변경 전](ops/evidence/product/history-ranks-before.json) · [Windows 독립 인수](ops/evidence/product/history-ranks-after.json)

- [x] RE-43 Windows에서 PowerShell 경고와 안내를 출력한 PR 56의 같은 SHA를 두 번 검사했다. 1차 199개 통과는 검토 가능, 2차 198개 통과·1개 실패는 검토 보류였고 원본에 첫 실패 173행이 남았다. 한 회차에 검사 본문을 한 번 실행했다. 여러 줄로 반환한 집계 한 문서도 읽었다. [변경 전](ops/evidence/ci-to-board/diagnostic-streams-before.json) · [수집·보드·원본](ops/evidence/ci-to-board/diagnostic-streams-after.json)

- [x] RE-44 환경 차단이 해소된 PR 42의 빈 필터 결과에서 ‘필터 해제’를 Space로 한 번 눌러 전체 검사 7개로 돌아왔다. 추가 API·방문 기록은 0건이었고 같은 SHA·검토 가능 판정·이력 9건을 유지했다. [변경 전 두 복귀 경로](ops/evidence/product/check-filter-reset-before.json) · [Windows 제품 인수](ops/evidence/product/check-filter-reset-after.json)

- [x] RE-45 운영 CLI에서 PR 42 보고서를 만들 때 요약 서버가 반환한 503, 잘못된 인용을 담은 200, 응답 전 연결 종료, 복구 후 정상 200을 확인했다. 연결이 끝난 경우 HTTP 상태는 비어 있었다. 보고서 4건은 모두 HTTP 200·검토 보류·현재 원본 7개였고 이전 파일의 추적 15개도 열렸다. [변경 전](ops/evidence/observability/summary-upstream-status-before.json) · [Windows 네 사례의 실제 추적](ops/evidence/observability/summary-upstream-status-after.json)

- [x] RE-46 PR 42의 기동 중 결제 통과가 수집되자 콘솔과 보고서에 모두 검토 가능이 표시됐다. 새 DB 8건과 기존 이력 2,056건에서 실행기의 최초 GET은 각각 3,429·491,173바이트에서 모두 229바이트로 줄었다. 두 DB의 기존 이력은 유지됐고 독립 수집을 한 DB만 8건에서 9건이 됐다. [변경 전](ops/evidence/product/launcher-review-before.json) · [Windows 제품 검증 세 사례](ops/evidence/product/launcher-review-after.json)

- [x] RE-47 단위 검사 통과 줄에 결제 환경 차단 원본을 인용한 보고서를 두 Windows 제품 조합에서 확인했다. 잘못된 줄은 일반 응답에서 새 서버 0줄·이전 서버 1줄, 두 화면과 다운로드에서 각각 0줄이었다. 검토 보류와 현재 원본 7개가 유지됐고 다음 정상 요약이 표시됐다. [변경 전](ops/evidence/product/handoff-citations/re47-before/result.json) · [새 제품](ops/evidence/product/handoff-citations/re47-177e73d-current/result.json) · [이전 백엔드 조합](ops/evidence/product/handoff-citations/re47-177e73d-previous-backend/result.json)

- [x] RE-48 합성 PR 57에서 개별 검사 3개를 전부 스킵한 회차의 필수 행과 원본이 `unknown`에서 `skipped`로 바뀌었다. 실제 실행 0건, 수집기 종료 1, 검토 보류였다. 같은 SHA의 다음 회차에 실제 3개가 통과해 검토 가능이 됐고, 첫 묶음 재전송 후에도 이력 2건과 첫 원본이 보존됐다. [변경 전](ops/evidence/ci-to-board/explicit-skip-before.json) · [두 회차와 재전송](ops/evidence/ci-to-board/explicit-skip-after.json)

- [x] RE-49 PR 42 보고서의 ‘다음 단계’ 여섯 줄에서 같은 검사 원본으로 가는 링크가 0개에서 6개가 됐다. 결제 안내에서 Enter로 실제 미실행 환경 차단 원본을 열고 Escape로 돌아왔다. 선택 전 원본 GET 0건, 선택 후 1건, POST 0건이었다. 원본 없는 안내와 검토 보류도 유지됐다. [변경 전](ops/evidence/product/next-step-sources-before/result.json) · [Windows 제품 검증](ops/evidence/product/next-step-sources-after/result.json)

- [x] RE-50 PR 42의 요약에서 대상, 판정, 범위와 필수 검사 두 건이 Windows Chrome 1440px와 390px 모두에서 원문과 같은 다섯 줄로 구분됐다. 두 인용 링크와 UTF-8 다운로드의 다섯 줄을 확인했다. [변경 전](ops/evidence/product/summary-lines-before/result.json) · [변경 후 화면](ops/evidence/product/summary-lines-after/summary-390.png) · [응답·화면·파일 대조](ops/evidence/product/summary-lines-after/result.json)

- [x] RE-51 Windows 기본 여정에서 Chrome이 실제로 받은 첫 검사와 첫 보고서의 본문을 같은 요청 ID로 공통 계약과 대조했다. 현재 제품의 계약 검사 66건에 `CheckOverview`와 `HandoffWithChecks`가 각 1건 포함됐다. 전체 여정 38개가 통과했고 60.4초 영상 167프레임이 재생됐다. 이전 제품은 `Board`·`Handoff`를 포함해 35건을 검증했다. 그 회차의 17개 통과와 녹화·재생 2개 스킵을 구분했다. [변경 전](ops/evidence/product/browser-contracts-before/result.json) · [현재 제품](ops/evidence/product/browser-contracts-current/result.json) · [이전 제품](ops/evidence/product/browser-contracts-legacy/result.json)

- [x] RE-52 PR 42의 결제 환경 차단 원본을 인용하면서 ‘통과’라고 적은 합성 요약을 확인했다. 잘못된 줄은 일반 HTTP 응답에서 새 백엔드 0줄·이전 백엔드 1줄이었고, 새 프론트의 상세 보고서와 실제 저장 파일에는 두 조합 모두 0줄이었다. 검토 보류와 현재 원본 7개가 유지됐고 정상 어댑터로 복구한 뒤 첫 조회에서 데모 요약이 돌아왔다. [변경 전](ops/evidence/product/handoff-citations/re52-before/result.json) · [새 제품](ops/evidence/product/handoff-citations/re52-54761cb-current/result.json) · [이전 백엔드 조합](ops/evidence/product/handoff-citations/re52-54761cb-previous-backend/result.json)

- [x] RE-53 보고서의 첫 재실행에서 대상 확인 GET이 PR 48은 488,853→38,240바이트, PR 49는 1,973→1,056바이트로 줄었다. 같은 프론트가 이전 서버의 전체 보드도 한 번의 응답으로 읽었다. PR 50의 열린 보고서에서 대상이 바뀌자 POST는 0건이었고, 새 보고서에서 직접 누른 뒤에만 1건이었다. [변경 전](ops/evidence/observability/report-rerun-read-before/result.json) · [최신 조합](ops/evidence/observability/report-rerun-read-after/result.json) · [이전 서버](ops/evidence/observability/report-rerun-read-previous-server/result.json) · [대상 변경](ops/evidence/product/report-rerun-target-after/result.json)

- [x] RE-54 검사·보고서에서 재실행하면 현재 검사와 전체 이벤트 ID를 한 번에 받는다. Windows Chrome에서 PR 48 보고서의 2,052건 응답은 488,853→38,240바이트였다. 검사 탭에서 이전 SHA의 이벤트가 추가되자 각각 489,099→38,271바이트, 새 이벤트 1건·이력 2,053건이었다. 이력 탭의 전체 응답과 구형 서버의 결과도 확인했다. PR 50의 대상이 바뀐 보고서는 POST 0건, 새 보고서에서 누르면 1건이었다. [두 서버의 요청·본문·이력](ops/VERIFY.md#re-54-검사와-보고서-재실행의-http-응답과-이력) · [Windows 기본 여정 38개](ops/evidence/product/re54-eef3a7d-windows/result.json)

- [x] RE-55 PR 58의 같은 SHA에서 필수 모듈 부재로 시작하지 못한 첫 검사는 `environment_blocked`·실행 안 함으로 표시했다. 모듈이 준비된 뒤 집계 없이 끝난 두 번째는 `unknown`, 실제 영수증을 검사한 세 번째는 `passed`·검토 가능이었다. 첫 묶음 재전송은 중복 영수증과 이력 3건을 유지했다. [변경 전](ops/evidence/ci-to-board/module-requirement-before.json) · [변경 후 세 회차와 재전송](ops/evidence/ci-to-board/module-requirement-after.json)

- [x] RE-56 운영 CLI에서 같은 404가 난 PR 조회와 제출 원본 조회를 공개 경로 패턴으로 구분했다. Windows 프론트 경유 GET 7회 중 미등록 주소에는 경로가 생략됐고 복구한 PR 42 원본은 처음과 바이트가 같았다. 기존 15개 span의 시간순 출력과 집계도 보존됐다. [실제 404 세 건](ops/evidence/observability/http-route-after.json) · [이전 파일 대조](ops/evidence/observability/http-route-legacy.json)

- [x] RE-57 두 Windows Chrome 프로필이 같은 필수·환경 차단 주소에서 결제 1차의 필수 2개 중 1개 통과와 2차의 2개 통과를 읽었다. 표가 1행에서 0행이 되어도 검사 범위가 유지됐다. 필터 조작 요청 0회, 기본 여정 38개 통과, 실제 HTTP 응답 스키마 68개 일치. [변경 전](ops/evidence/product/required-check-count-before/result.json) · [두 프로필과 화면](ops/evidence/product/required-check-count-after/result.json) · [Windows 시연](ops/evidence/product/re57-ee574a5-windows/windows-pr42.webm)

- [x] RE-58 PR 57의 부분 실행 원본에서 담당자가 통과 2개·실패 0개·스킵 1개를 확인하고 같은 커밋의 남은 검사를 다시 실행할 수 있다. 필수 검사는 보류였고, 다음 회차에 3개가 모두 통과하자 검토 가능으로 바뀌었다. 부분 실행 묶음을 재전송한 뒤에도 이력은 3건이었다. [변경 전](ops/evidence/ci-to-board/partial-skip-before.json) · [세 회차의 실제 원본·보고서·재전송](ops/evidence/ci-to-board/partial-skip-after.json)

- [x] RE-59 PR 42의 이전 결제 SHA를 가리키는 표준 요약 줄은 일반 HTTP에서 최신 백엔드 0건·이전 백엔드 1건, 두 Windows 화면과 다운로드에서 모두 0건이었다. 이전 서버가 보낸 2월 30일도 화면과 파일에서 제외됐다. 세 사례에서 검토 보류·원본 7개와 정상 어댑터 복구를 확인했다. [변경 전 응답과 다운로드](ops/evidence/product/handoff-citations/re59-before/result.json) · [제품 인수와 재현](ops/VERIFY.md#re-59-요약에-적힌-prsha기준-시각)

- [x] RE-60 같은 SHA의 관찰 2,052건에서 일반·상세 보고서의 SQLite 진행 콜백이 첫 행까지 30,809→30회, 끝까지 55,423→26,696회로 줄었다. 이전 DB의 수신 순서와 두 보고서의 기준 시각·검사 결과·원본이 일치했다. 인덱스 추가로 시험 DB는 110,592바이트 커졌다. HTTP 지연은 회차에 따라 증가와 감소가 모두 관찰됐다. [변경 전](ops/evidence/observability/report-query-order-before.json) · [통합 후](ops/evidence/observability/report-query-order-after.json) · [저장·수집 비용](backend/README.md#re-60-현재-sha-보고서의-sqlite-수신-순서)

- [x] RE-61 수집·보드·보고서 직전의 502 세 건과 정상 한 회차에서 단계별 지연 표본은 각각 3·2·1건이었다. 변경 전에는 각 1건이었다. 오류 행에 실제 요청 단계와 상태가 남았고, 같은 DB를 다시 연 뒤 PR 42의 이력 11건과 수락된 원본 3건을 확인했다. [변경 전](ops/evidence/observability/flow-interruption-before.json) · [변경 후 실제 HTTP와 측정 행](ops/evidence/observability/flow-interruption-after.json)

- [ ] RE-62 PR 46의 보고서에서 필수 결제 검사 2차의 제출 이력을 열자 390px 창에 순번 120행이 모두 만들어졌고 문서 높이는 22,724px였다. 최신 다섯 행과 수신 건수를 먼저 보여 주고, 같은 시도의 과거 순번과 원본은 키보드로 펼쳐 확인할 수 있게 한다. [변경 전 화면](ops/evidence/product/long-submitted-history-before-windows/submitted-history-390.png) · [실제 HTTP·화면·순서](ops/evidence/product/long-submitted-history-before-windows/result.json)
- [ ] RE-63 PR 42의 필수 결제 검사가 선택으로 적힌 데모 요약, 필수 2·선택 5를 1·6으로 적은 요약이 각각 일반 응답·Windows 화면·인계 파일에 실렸다. 검사별 구분과 개수를 확인해 잘못된 요약만 제외하고 같은 보고서의 판정·원본과 다음 정상 요청의 복구를 대조한다. [검사 구분](ops/evidence/product/handoff-citations/re63-before-role/result.json) · [검사 개수](ops/evidence/product/handoff-citations/re63-before-counts/result.json)
- [ ] RE-64 추적을 켜지 않은 기본 측정에서 세 HTTP 흐름이 모두 성공했지만 JSON 요약, Prometheus 텍스트, 오프라인 HTML 비교가 없는 추적 파일을 요구해 종료 코드 1이 됐다. 이 폴더에서 성공 수와 지연을 읽게 하고, 추적으로만 알 수 있는 값은 미측정으로 둔다. [실제 측정 입력](ops/evidence/observability/untraced-flow/input/measurements.json) · [세 명령의 종료 코드](ops/evidence/observability/untraced-flow/before.json)

## 측정할 항목
- 합성 검증 세트에서 필수 검사 스킵·미실행·이전 SHA를 잘못 통과시킨 건수 / 대상 건수
- 같은 CI 이벤트를 중복 전달했을 때 중복 반영 건수 / 이벤트 건수
- 평가 세트에서 근거 누락·잘못된 판정 서술 건수 / 요약 건수
- 같은 입력과 환경에서 이벤트 수신부터 화면 반영 및 보고서 준비까지의 시간. 샘플 수와 환경을 함께 남긴다.

## 실제 운영 사례
- GitHub Actions와 Argo CD: https://tech.kakao.com/posts/516
- 분산 추적: https://tech.kakao.com/posts/747
- AI 서빙의 Grafana 및 Sentry: https://techblog.woowahan.com/19548/
- AI 호출 관측의 Langfuse와 Grafana: https://techblog.woowahan.com/27890/
이 사례는 선택 근거이며 우리 프로젝트의 적용 완료 증빙은 아니다.
