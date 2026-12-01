# 승인 대기 운영 작업

## RE-05 호스팅 CI 실행 · 승인 대기·미실행

GitHub Actions 수동 워크플로는 Windows 실행기에서 계약 검사를 실행하고 개별 검사 이벤트·증빙·집계를 보관한다. 로컬 대안은 같은 커밋과 같은 수집기를 Windows에서 실행하는 것이다. 현재 호스팅 실행·원격 게시·계정 연결은 미실행이다.

사용자와 Dot이 승인할 사항은 새 샘플 저장소, 대상 PR·ref·SHA, 누가 워크플로를 게시하고 수동 실행할지, 호스팅 분·산출물 보관 비용 한도다. 실행자에게 해당 저장소의 워크플로 실행 권한이 필요하다. 워크플로의 저장소 권한은 `contents: read`이고 별도 제품 토큰이나 고객 데이터는 사용하지 않는다. 산출물 보관 기간은 7일이다.

### 로컬 증빙

Windows PowerShell 7.7.0 / Python 3.12.10에서 실행했다.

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
