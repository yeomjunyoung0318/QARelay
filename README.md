# QA Relay

PR의 대상 커밋에서 어떤 검사를 실행했는지, 어떤 증빙이 있는지, 다음 담당자가 어디서 재개할지 확인하는 로컬 QA 보드다.

## 작업 위치

| 경로 | 담당 |
| --- | --- |
| `contracts/` | 서비스 간 스키마, HTTP 경로, 검토 기준, 합성 PR 42와 원본 증빙 |
| `frontend/` | PR 보드, 검사·근거·이력 조회 및 로컬 재실행 |
| `backend/` | 검사 수집, 중복 방지, 같은 SHA의 필수 검사 판정, 보고서 조립 |
| `ai-server/` | 정제된 검사 정보를 받아 근거 ID를 반환하는 결정론적 데모 어댑터 |
| `tests/e2e/`, `ops/` | Windows 통합 검증과 운영 인수인계 |

## Windows에서 공통 계약 검증

저장소 루트에서 PowerShell 7.5 이상으로 실행한다.

```powershell
pwsh -NoProfile -File contracts/Test-Contracts.ps1
```

서비스 진입점은 프론트 `frontend/server.mjs`, 백엔드 `backend/server.py`, AI `ai-server/server.py`로 합의했다. 구현·실행 증빙은 [프로젝트 상태](STATE.md)에 기록한다. 기본 포트와 요청 예제는 [서비스 계약](contracts/README.md)에서 확인할 수 있다.
