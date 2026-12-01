# 오프라인 운영 측정 비교

QA Relay에서 검토한 **The Bootstrap Authors의 Dashboard v5.3.8**을 적용한다. 원본의 어두운 navbar, main 컨테이너와 반응형 표를 사용한다. 표의 행은 지표, 열은 입력한 측정 폴더다. 좁은 화면에서는 표 안에서 가로로 이동하고 키보드로 표에 포커스를 둘 수 있다. [공식 Dashboard](https://getbootstrap.com/docs/5.3/examples/dashboard/) · [버전 고정 원본](https://github.com/twbs/bootstrap/blob/v5.3.8/site/src/assets/examples/dashboard/index.astro) · [공식 tables](https://getbootstrap.com/docs/5.3/content/tables/)

빌드 시 저장소의 [Bootstrap CSS](../../../frontend/src/vendor/bootstrap-5.3.8.min.css)와 [MIT 고지문](../../../docs/frontend-evidence/bootstrap-LICENSE.txt)을 HTML에 포함한다. Copyright (c) 2011–2025 The Bootstrap Authors. 로컬 파일 하나로 열람하며 생성과 열람에 네트워크나 웹 서버가 필요하지 않다. [프로젝트 출처 기록](../../../docs/frontend-design.md) · [Bootstrap MIT 원문](https://github.com/twbs/bootstrap/blob/v5.3.8/LICENSE)

## Windows에서 재현

저장소 루트의 PowerShell에서 실행한다.

```powershell
$root = 'ops/evidence/observability'
$output = "$root/dashboard/comparison.html"
py -3 -m ops.observability.dashboard.render "$root/before-tracing" "$root/with-tracing" "$root/ai-off-before" --output $output
Invoke-Item -LiteralPath $output
py -3 -m unittest ops.observability.dashboard.test_render
```

다른 합성 측정 폴더를 같은 명령의 위치 인자로 추가하면 새 열이 생긴다. 폴더마다 [flow_snapshot.snapshot](../flow_snapshot.py)을 한 번 호출한다. 표의 지연은 이벤트 전송 시작부터 각 응답 수신까지의 누적 밀리초다. 연결된 표본 수는 원본에서 확인한 부모 span 관계를 기준으로 한다. 원본 값이 없으면 ‘미측정’, 관측된 0은 숫자 0으로 표시한다. 읽을 수 없는 입력은 오류와 종료 코드 1을 반환하며 기존 결과 파일을 보존한다.

## RE-08 검증

통합 원본 `7201d92019828967582861be361979b48000589b`의 세 측정에서 표본은 순서대로 14·14·7개, 연결된 표본은 0·14·7개, 요약 오류는 미측정·0·7건이다. HTML의 20개 행 × 3열을 원본과 대조했다. 대시보드 회귀 4개와 기존 snapshot 회귀 4개가 통과했고 실패·스킵은 0개다. 네 번째 폴더 입력은 합성 자료로 검증했다. 후속 AI 미기동 개선판 실측은 이번 결과에 포함되지 않는다.

Windows Orca 브라우저가 생성한 HTML을 `file:`로 열었을 때 별도 자원 요청은 0건이었다. 1440×1024에서 세 조건을 동시에 확인했고, 390×844에서 Tab으로 세 열 제목에 차례로 포커스를 옮겼다. 표 내부 가로 위치는 1·209·411px로 바뀌고 문서 폭은 390px를 유지했다. [HTML](../../evidence/observability/dashboard/comparison.html) · [데스크톱 캡처](../../evidence/observability/dashboard/windows-desktop.png) · [좁은 화면 캡처](../../evidence/observability/dashboard/windows-narrow.png)
