REVIEW_LABELS = {"on_hold": "검토 보류", "reviewable": "검토 가능"}

STATUS_GUIDANCE = {
    "passed": ("통과", None),
    "failed": ("실패", "원본에서 실패한 항목을 확인하세요."),
    "skipped": ("건너뜀", "검사를 건너뛴 이유를 확인하세요."),
    "not_run": ("미실행", "같은 SHA에서 검사를 실행할 준비가 되었는지 확인하세요."),
    "environment_blocked": ("환경 차단", "검사에 필요한 환경 조건을 확인하세요."),
    "pending": ("결과 대기 중", "완료 결과가 기록되면 확인하세요."),
    "unknown": ("결과를 알 수 없음", "원본에서 실행 여부와 결과를 확인하세요."),
}


def create_demo_summary(request: dict) -> dict:
    checks = request["checks"]
    required_count = sum(check["required"] for check in checks)
    summary = [
        f"데모 요약 · PR #{request['prNumber']} · SHA {request['headSha']} · {request['reviewedAt']}",
        f"백엔드 판정 · {REVIEW_LABELS[request['reviewState']]}",
        f"필수 검사 {required_count}개, 선택 검사 {len(checks) - required_count}개.",
    ]
    unresolved = []
    next_steps = []
    evidence_ids = []
    for check in checks:
        check_id, status, evidence = check["checkId"], check["status"], check["evidenceId"]
        role = "필수" if check["required"] else "선택"
        check_label = f"{role} 검사 {check_id}"
        label, step = STATUS_GUIDANCE[status]
        if evidence is None:
            observation = "실행 근거가 없어 결과를 알 수 없음"
            if status not in ("passed", "failed", "unknown"):
                observation = f"기록상 {label}. {observation}"
            step = f"{check_id} · 같은 SHA의 개별 검사 원본을 확보하세요."
        else:
            citation = f"[{evidence}]"
            observation = f"{label} {citation}"
            evidence_ids.append(evidence)
            if step is not None:
                step = f"{check_label} · {step} {citation}"

        detail = f"{check_label} · {observation}"
        if check["required"] or step is None:
            summary.append(detail)
        if step is not None:
            unresolved.append(detail)
            next_steps.append(step)

    if not checks:
        unresolved.append("검사 목록이 없어 검사 범위와 결과를 알 수 없음")
        next_steps.append("백엔드에서 대상 SHA의 검사 목록을 확인하세요.")
    elif not unresolved:
        next_steps.append("같은 SHA의 원본 근거를 다음 담당자에게 인계하세요.")

    return {
        "schemaVersion": 1,
        "mode": "demo",
        "summary": "\n".join(summary),
        "unresolved": unresolved,
        "nextSteps": next_steps,
        "evidenceIds": evidence_ids,
    }
