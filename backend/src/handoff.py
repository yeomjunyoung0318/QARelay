def summary_input(board):
    return {
        "schemaVersion": 1,
        "prNumber": board["pr"]["number"],
        "headSha": board["pr"]["headSha"],
        "reviewedAt": board["reviewedAt"],
        "reviewState": board["reviewState"],
        "checks": [
            {key: row[key] for key in ("checkId", "required", "status", "evidenceId")}
            for row in board["checks"]
        ],
    }


def build_handoff(board, summary, generated_at):
    checks = board["checks"]
    links = {row["evidenceId"]: row["sourceUrl"] for row in checks if row["evidenceId"]}
    return {
        "schemaVersion": 1,
        "prNumber": board["pr"]["number"],
        "headSha": board["pr"]["headSha"],
        "generatedAt": generated_at,
        "reviewState": board["reviewState"],
        "scope": [row["checkId"] for row in checks],
        "unverified": [row["checkId"] for row in checks if row["status"] not in ("passed", "failed")],
        "evidence": [{"id": evidence_id, "sourceUrl": url} for evidence_id, url in links.items()],
        "summaryMode": "demo" if summary is not None else "unavailable",
        "summary": summary,
    }
