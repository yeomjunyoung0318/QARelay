# PR 44 로컬 합성 계약 검사 인수인계

Windows Chrome에서 확인한 `synthetic local` 실행이다. 독립 설정으로 제품 `29da02762f60615880101371889f83faaa816c8e`를 PR 44의 대상으로 지정했다. 새 계약 검사 172개가 통과했고 실패·스킵은 0개였다. 화면에서 선택한 보고서 인용은 PR 44의 `contracts` 원본을 열었다. 시작부터 JSON 본문 표시까지 7,296.4 ms였다(N=1). [단계별 결과·시간](result.json) · [초기 보류 화면](windows-pr44-initial.png) · [보고서 인용에서 연 원본](windows-pr44-source.png)

수집기 실행 ID는 `a6b5746e111a4b538c5caf5516cc247e`, 관찰 시각은 `2026-12-01T20:24:23.896Z`다. 첫 가져오기는 `accepted`, 같은 묶음 재전송은 `duplicate`를 반환했다. 재전송 뒤 PR 44 이력은 1건, 인접 PR 42 이력은 8건이었다. [실행 기록](bundles/a6b5746e111a4b538c5caf5516cc247e/run.json) · [이벤트](bundles/a6b5746e111a4b538c5caf5516cc247e/event.json) · [개별 원본](bundles/a6b5746e111a4b538c5caf5516cc247e/evidence/ev-a6b5746e111a4b538c5caf5516cc247e.json) · [첫 영수증](receipts/first.json) · [재전송 영수증](receipts/replay.json)

Windows PowerShell에서 저장소 루트를 기준으로 실행한다. 실행기는 해당 제품 커밋의 로컬 임시 체크아웃에서 수집기를 한 번 호출한다. 새 실행 ID와 포트를 사용하고 결과를 `tests/e2e/.qa-relay/ci-handoff-*`에 보관한다.

```powershell
node tests/e2e/ci-handoff.mjs --target 29da02762f60615880101371889f83faaa816c8e
```

탭 유지 기능이 추가된 제품 `ec1e60b`에서 새 계약 검사 188개가 통과했지만, 첫 실행의 마지막 이웃 PR 확인은 검사 탭 주소만 찾다가 실패했다. 검증기가 화면에 있는 PR 링크로 이동하고 필요할 때 이력 탭을 선택하도록 수정했다. 같은 제품과 위의 이전 제품 모두 준비 1개·제품 8개·정리 1개가 통과했다. 두 경우 모두 PR 44의 이력은 재전송 후 1건이고, PR 42의 원래 이력 8건은 그대로였다. [첫 실패·두 제품의 영수증과 이력](tab-compatibility.json)
