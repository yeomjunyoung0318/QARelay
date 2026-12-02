# 승인 대기 운영 작업

## GitHub 문서 브랜치 게시 · 승인 대기

README는 로컬에서 검토한다. 원격 게시에는 저장소 소유자의 `yeomjunyoung0318/QARelay` 내 `docs/readme-live` 브랜치 상시 문서 push 승인과 총괄의 게시본 검토가 필요하다. 허용 경로는 루트 `README.md`와 `docs/readme-assets/`다. 승인된 기존 Git 인증과 해당 브랜치 쓰기 권한을 사용한다. 로컬 증빙은 [같은 SHA의 재실행 전후](VERIFY.md)와 [두 Windows 프로필의 필터 전달](evidence/product/check-filter-link-after/)이다.

승인 후 전담 워커가 아래 순서로 진행한다.

1. `git remote get-url origin`으로 저장소를 대조하고 `git fetch origin` 후 게시 브랜치의 최신 커밋을 확인한다. 첫 게시에는 원격 기본 브랜치의 최신 커밋을 사용한다. 이 커밋을 `$publishBase`로 기록하고 그 지점에서 문서 게시용 작업 트리를 연다.
2. 총괄이 확인한 로컬 문서 커밋을 `$reviewedDocs`로 지정한다. 게시용 작업 트리에서 `git restore --source $reviewedDocs -- README.md docs/readme-assets/`로 문서를 옮긴다. 원격에 아직 없는 제품 경로나 명령은 로컬 검증 범위로 표시하고 게시본의 이미지·링크를 확인한다. `git add -- README.md docs/readme-assets/` 후 `git diff --cached --name-status`로 경로를 검토한다. 변경이 있을 때만 문서 커밋을 만든다.
3. `git log --oneline "$publishBase..HEAD"`와 `git log --name-status --format= "$publishBase..HEAD"`로 모든 새 커밋의 경로를 확인한다. 검토를 마친 뒤 `git push origin HEAD:refs/heads/docs/readme-live`로 게시한다. 정상 push가 거절되면 최신 원격 기준과 문서 변경을 다시 검토한다.
4. `git ls-remote origin refs/heads/docs/readme-live`의 SHA와 게시 커밋을 대조하고 GitHub에서 README 이미지와 링크를 연다. 원복 시 같은 게시 브랜치에서 `git revert <게시-커밋>`으로 취소 커밋을 검토한 뒤 같은 방식으로 push한다.

## RE-05 호스팅 CI 실행 · 승인 대기·미실행

GitHub Actions 수동 워크플로는 Windows 실행기에서 계약 검사를 실행하고 개별 검사 이벤트·증빙·집계를 보관한다. 로컬 대안은 같은 커밋과 같은 수집기를 Windows에서 실행하는 것이다. 현재 호스팅 실행·원격 게시·계정 연결은 미실행이다.

사용자와 Dot이 승인할 사항은 새 샘플 저장소, 대상 PR·ref·SHA, 누가 워크플로를 게시하고 수동 실행할지, 호스팅 분·산출물 보관 비용 한도다. 실행자에게 해당 저장소의 워크플로 실행 권한이 필요하다. 워크플로의 저장소 권한은 `contents: read`이고 별도 제품 토큰이나 고객 데이터는 사용하지 않는다. 산출물 보관 기간은 7일이다.

### 로컬 증빙

Windows PowerShell 7.7.0 / Python 3.12.10에서 실행했다.

보존한 로컬 실행의 PR 44 묶음은 명령 한 번에 원본을 설치하고 검사 이벤트를 수집한다. 두 번째 가져오기 후에도 보드 이력은 1건이고 프론트 보고서의 인용이 설치한 원본과 일치했다. [가져오기와 중단 복구](ci/README.md) · [통합 확인](evidence/ci-to-board/integrated.json)

```powershell
py -3 ops/ci/collect_contract_evidence.py --pr-number 42 --attempt 1
py -3 -m unittest discover -s ops/ci -p 'test_*.py' -v
```

- 대상 `e38f25abcc6113893c5b6ca3ebd18230c2352798`, 수집 ID `91f6c6095df2488ba86ea556820ac28f`, 940 ms. 개별 확인 132개 통과, 실패 0, 스킵 0. [로컬 실행 집계](evidence/ci-contracts/run.json) · [이벤트](evidence/ci-contracts/event.json) · [개별 검사 원본](evidence/ci-contracts/evidence/ev-91f6c6095df2488ba86ea556820ac28f.json).
- 이벤트와 원본을 v1 JSON 스키마로 각각 검증했고 증빙 ID 일치를 확인했다. 수집기 회귀 3개 통과. 개별 집계가 없던 이전 SHA `0c59df3`는 `unknown`으로 보존했다.

### 승인 후 실행과 확인

1. 승인한 샘플 저장소의 기본 브랜치에 워크플로가 있고, 실행할 ref에 검사·수집 코드가 있는지 확인한다. 해당 SHA를 기록한다. 아래 변수에는 사용자가 승인한 저장소와 ref, 샘플 PR·시도 번호를 사용한다.
2. 승인된 GitHub CLI 세션에서 실행한다. 같은 PR·SHA에서 새 검사를 실행할 때는 시도 번호를 증가시킨다.

```powershell
gh workflow run qa-relay-contracts.yml -R $approvedRepo --ref $approvedRef -f pr_number=$prNumber -f attempt=$attempt
gh run list -R $approvedRepo --workflow qa-relay-contracts.yml --branch $approvedRef --limit 5 --json databaseId,headSha,status,conclusion
gh run view $runId -R $approvedRepo
gh run download $runId -R $approvedRepo --dir $downloadDirectory
```

3. 선택한 Run의 SHA·시도와 내려받은 `event.json`, `evidence/<id>.json`, `run.json`을 대조한다. 계약 검사 집계와 check_result의 실제 실행·상태를 확인한 뒤 결과를 기록한다. 파일 누락·SHA 불일치·검사 미실행은 통과에서 제외한다.
4. 잘못된 ref나 허용 비용 초과가 발견되면 진행 중인 실행은 `gh run cancel $runId -R $approvedRepo`로 중단한다. 추가 실행 차단은 `gh workflow disable qa-relay-contracts.yml -R $approvedRepo`로 처리하고 필요한 경우 게시 변경을 새 revert 커밋으로 되돌린다. 기존 원본 증빙은 보존한다.

공식 구성 자료는 [checkout](https://github.com/actions/checkout), [upload-artifact](https://github.com/actions/upload-artifact), [워크플로 컨텍스트](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts)에 있다.

## 실제 모델과 원격 평가 · 승인 대기·미실행

현재 데모의 로컬 비용은 모델 호출 0건이다. 통합 SHA와 5개 고정 사례의 실제 데모 측정은 [평가 집계](evidence/ai-demo.json)에 있다. 다음 명령은 별도 PowerShell 창에서 데모 서버를 실행한 뒤 로컬 기준을 재현한다.

```powershell
py -3 ai-server/server.py
# 두 번째 PowerShell
py -3 ai-server/evaluate.py
```

실제 제공자를 비교하려면 사용자와 Dot이 모델 버전, 합성 입력의 전송 범위, 계정·권한, 호출 및 비용 상한을 먼저 승인한다. 승인 후 제공자 어댑터와 별도 모드의 요청·응답 계약, 평가 명령을 확정한다. 현재 제공자 전용 실행 명령은 구현 전이다. 검증은 같은 고정 사례에서 입력 밖의 인용, 잘못된 다음 조치와 판정 서술을 집계하고 데모 결과와 별도 파일에 보관한다. 원복은 제공자 구성을 해제한 뒤 위 명령으로 로컬 5개 사례와 기본 보드의 근거 조회를 재확인한다. 비밀 값은 결과에 적지 않는다.

## Prometheus와 Grafana 로컬 운영 · 승인 대기·미실행

Windows 기본 데모는 OTLP 파일과 Python 집계만으로 구간별 시간과 요약 장애를 확인한다. 정상 14건에서 요약 호출 오류는 0건, AI 미기동 7건에서는 7건이었다. 운영 화면에서 최근 합성 측정의 보고서 지연, 요약 호출 오류, 환경 차단을 함께 확인할 때 Prometheus와 Grafana를 사용한다. 외부 수집기·클라우드 계정은 이 로컬 경로에 필요하지 않다. [집계와 원본](evidence/observability/README.md)

사용자와 Dot이 Windows용 Prometheus 3.x·Grafana OSS의 버전과 바이너리 출처, 설치 위치, 포트 9464·9090·3000, 로컬 디스크 보관량, Grafana 로컬 관리자 설정을 승인한다. 기본 제품 실행에는 설치하거나 등록할 서비스가 없다. 아래 명령은 **승인 후** 각기 별도 PowerShell 창에서 사용한다.

1. 저장소 루트에서 승인된 측정 한 건을 고른다. 메트릭 파일만 담는 새 디렉터리를 만들고 루프백에 연다. 합성 기록이 바뀌면 같은 명령으로 지표 파일을 갱신한다.

```powershell
$snapshotPath = 'ops/evidence/observability/ai-off-before'
$metricsDir = New-Item -ItemType Directory (Join-Path '.qa-relay' ('metrics-' + [guid]::NewGuid().ToString('N')))
py -3 -m ops.observability.flow_snapshot $snapshotPath --prometheus > (Join-Path $metricsDir.FullName 'metrics.txt')
py -3 -m http.server 9464 --bind 127.0.0.1 --directory $metricsDir.FullName
```

2. 저장소 루트의 두 번째 창에서 승인한 실행 파일로 설정을 검사한 뒤 샘플 전용 TSDB를 기동한다. 메트릭과 원본 파일은 별도로 보관한다.

```powershell
promtool.exe check config ops/observability/prometheus.local.yml
prometheus.exe --config.file=ops/observability/prometheus.local.yml --web.listen-address=127.0.0.1:9090 --storage.tsdb.path=.qa-relay/prometheus-sample --storage.tsdb.retention.time=1d
```

3. 승인한 Grafana 배포본의 루트에서 해당 창에만 적용할 주소와 포트를 설정한다. 시작 후 로컬 계정으로 접속해 Prometheus 데이터 소스 URL을 `http://127.0.0.1:9090`으로 지정한다.

```powershell
$env:GF_SERVER_HTTP_ADDR = '127.0.0.1'
$env:GF_SERVER_HTTP_PORT = '3000'
.\bin\grafana.exe server
```

4. Prometheus의 Targets에서 `qa-relay-snapshot`이 UP이고, Grafana Explore의 다음 즉시 쿼리가 이 기록과 일치하면 성공이다. 보드에 세 쿼리를 각각 Stat 패널로 저장하고 지연 단위를 초로 선택한다. 이 게이지의 한 표본은 측정 한 회차다.

| 운영 화면에서 볼 값 | PromQL | AI 미기동 기록의 기대값 |
| --- | --- | ---: |
| 보고서까지 p95 | `qa_relay_snapshot_http_seconds{stage="report",statistic="p95"}` | 1.093285초 |
| 요약 호출 오류 | `qa_relay_snapshot_summary_errors` | 7 |
| 환경 차단이 관측된 시도 | `qa_relay_snapshot_blocked_samples` | 1 |

원복은 이 세 창에서 Ctrl+C로 해당 프로세스를 종료하고 이번에 추가한 Grafana 보드와 데이터 소스의 연결을 해제한다. 원본 JSONL·측정 JSON·기존 제품 DB를 보존하고 `py -3 ops/run_demo.py --smoke`로 기본 보드를 확인한다. 실제 Prometheus 스크레이프, Grafana 로그인·대시보드 확인은 승인 전 미실행이다. [Prometheus 설정](https://prometheus.io/docs/prometheus/latest/configuration/configuration/) · [텍스트 지표 형식](https://prometheus.io/docs/instrumenting/exposition_formats/) · [Grafana Windows 기동](https://grafana.com/docs/grafana/latest/setup-grafana/start-restart-grafana/)
