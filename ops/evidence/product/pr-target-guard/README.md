# PR 50 이전 탭의 조건부 재실행

RE-23과 같은 로컬 합성(synthetic local) PR 50의 A 보드 탭을 열어 둔다. 같은 SQLite와 포트에서 백엔드를 B 설정으로 기동하고 이력 네 건과 필수 검사 두 개의 통과 원본을 준비한다. B에는 `unit-tests` 2차 실패 한 건을 재실행용으로 설정한다.

Windows Chrome의 A 탭에서 버튼을 한 번 누른 뒤 요청 본문, HTTP 상태와 응답, 화면 안내, 현재 보드 링크를 기록한다. B의 이력·기준 시각·판정·개별 원본을 클릭 전후로 대조하고, 사용자가 링크를 열어 B를 확인한 후 다시 한 번 눌렀을 때의 결과를 확인한다. 같은 프론트와 이전 백엔드 조합은 별도 임시 DB에서 400 뒤 추가 POST와 B 변경 여부를 관찰한다.

## Windows 결과

통합 제품은 `f3453ed90daa31f25f7bbf44131065e687d12320`이다. A는 첫 부모 `45b3748d9e5e5204dbefb1a3dad8d2cc80e3135d`, B는 통합 제품 SHA로 정했다. Windows 빌드 26200·Chrome 158.0.8127.107(1440×1000)·Node 26.13.1·Python 3.12.10에서 각 조합을 1회 완주했다. 아래 10:20과 10:30은 2026-01-12 UTC의 합성 관찰 시각이다.

| 실제 사용자 조작 | Chrome에서 보낸 본문과 받은 응답 | 같은 DB의 B |
| --- | --- | --- |
| 열린 A 탭에서 재실행 1회 | 표시 중인 A의 `expectedHeadSha`로 POST 1건, HTTP 412. ‘대상 커밋이 변경되어 이번 재실행이 적용되지 않았습니다.’와 ‘현재 보드 다시 조회’ 링크가 나타났다. | 이력 4건, 10:20, 검토 가능. 두 필수 통과 원본과 설정된 재실행 원본의 HTTP 내용 및 파일 해시가 클릭 전과 같았다. |
| 안내 링크로 B 보드 열기 | 표시 SHA와 `GET /api/prs/50` 응답이 B였다. 재실행 POST 누계는 여전히 1건이었다. | 이력 4건, 10:20, 검토 가능. 현재 원본은 `ev-pr50-b-contracts`와 `ev-pr50-b-unit`이었다. |
| B를 확인한 뒤 재실행 1회 | B의 `expectedHeadSha`로 POST 1건, HTTP 200. 받은 Board가 이후 보드 조회 응답과 일치했다. | `event-pr50-b-rerun-unit` 한 건이 추가돼 이력 5건, 10:30, 검토 보류가 됐다. |
| 같은 프론트와 이전 백엔드 `b0ee1c7`에서 A 탭으로 재실행 1회 | A를 담은 POST 1건, HTTP 400. 화면에 ‘재실행 결과 미확인’과 ‘HTTP 400’이 표시됐다. 추가 POST 0건이었다. | 이력 4건, 10:20, 검토 가능. 두 필수 통과 원본과 설정된 재실행 원본이 보존됐다. |

B 화면에서 `ev-pr50-b-rerun-unit`을 눌러 PR 50·전체 B SHA·`unit-tests` 2차·순번 1·실행함·실패를 확인했다. ‘원본 JSON 열기’로 읽은 값도 예제 원본과 같았다. [412 안내 화면](integrated/windows-pr50-a-412.png) · [B의 2차 실패 원본](integrated/windows-pr50-b-failure-source.png) · [이전 서버 400 화면](legacy-backend/windows-pr50-a-400.png)

Chrome의 POST 전송을 탭 이동 중에도 기록했다. 재실행 경로의 실제 응답은 Chrome이 헤더를 받은 시점에 본문을 읽고 그대로 전달했다. 오류 안내 후 최소 1초를 기다려 B의 보드와 원본을 다시 읽었다. 통합 제품에서는 사용자가 B를 열고 다시 클릭하기 직전까지, 이전 서버에서는 기록 종료까지 추가 전송이 0건이었다. 시간은 각각 캡처 시작 후 1,426.0 ms와 1,271.2 ms다. [통합 요청·응답 원문 필드와 시각](integrated/rerun-http.json) · [이전 서버 요청·응답과 시각](legacy-backend/rerun-http.json)

| 실행 | 준비 | 제품 | 정리 | 실패 / 스킵 / 미실행 | 전체 경과 |
| --- | ---: | ---: | ---: | --- | ---: |
| 통합 제품, 2026-12-02 06:44:55.807–06:45:03.286 KST | 4 통과 | 3 통과 | 2 통과 | 0 / 0 / 0 | 7,478.5 ms |
| 이전 백엔드 조합, 06:45:15.002–06:45:21.203 KST | 4 통과 | 1 통과 | 2 통과 | 0 / 0 / 0 | 6,200.6 ms |

두 실행 모두 Chrome과 검증 소유 백엔드가 종료 코드 0으로 끝났고 세 포트와 임시 DB·프로필을 정리했다. 각 행은 별도 SQLite와 로컬 데모 AI를 쓴 표본 1개다. 호스팅 CI·외부 모델은 미실행이다. [통합 결과와 원본 해시](integrated/result.json) · [이전 서버 결과와 원본 해시](legacy-backend/result.json)

첫 실행(06:42:46 KST)은 A 탭의 안내까지 도달했으나 초기 기록기가 애플리케이션이 읽지 않은 오류 본문의 완료를 기다리다 시간 초과했다. 그 기록은 준비 4개 통과, 제품 단계 계측 1개 실패·후속 2개 미실행, 정리 1개 통과·기록 저장 1개 실패다. 브라우저·포트·임시 폴더는 정리됐다. 같은 제품에서 응답 수집 시점을 보완한 뒤 위의 두 실행을 완료했다. [첫 실행 기록](initial-capture/result.json)

## Windows 재현

저장소 루트에서 실행한다. 두 명령은 각자 새 출력 폴더를 만든다. 여기에 보관한 실행에는 각각 `--output ops/evidence/product/pr-target-guard/integrated`와 `--output ops/evidence/product/pr-target-guard/legacy-backend`를 붙였다.

```powershell
$product = 'f3453ed90daa31f25f7bbf44131065e687d12320'
$oldBackend = 'b0ee1c7f01723f6d682190ecb0708e191da4df8d'
node tests/e2e/pr-target-change.mjs --guard --target $product
node tests/e2e/pr-target-change.mjs --guard --target $product --legacy-backend $oldBackend
```

기존 기본 명령 `node tests/e2e/pr-target-change.mjs --target b0ee1c7f01723f6d682190ecb0708e191da4df8d`도 별도로 실행했다. 본문 없는 POST 1건·HTTP 200·이력 4→5건·같은 실패 원본과 안내가 저장된 RE-23 기록과 일치했다. 준비 2개·제품 5개·별도 관찰 1개·정리 1개가 통과했고 실패·스킵·미실행은 0개였다. [기본 명령 비교](default-compatibility.json) · [기존 RE-23 원본](../pr-target-change/result.json)
