from datetime import datetime
from enum import Enum, auto
from operator import itemgetter


class EvidenceIssue(Enum):
    MISSING = auto()
    UNREADABLE = auto()
    INVALID = auto()


def latest_for_target(history, target_sha):
    latest = {}
    reviewed_at = None
    latest_instant = None
    position = itemgetter("attempt", "sequence")
    for event in history:
        if event["headSha"] != target_sha:
            continue
        check_id = event["checkId"]
        previous = latest.get(check_id)
        if previous is None or position(event) > position(previous):
            latest[check_id] = event
        observed_at = event["observedAt"]
        instant = datetime.fromisoformat(observed_at)
        if latest_instant is None or instant > latest_instant:
            reviewed_at = observed_at
            latest_instant = instant
    return latest, reviewed_at


def evaluate_release(pr, latest, originals):
    required = set(pr["requiredChecks"])
    check_ids = dict.fromkeys([*pr["requiredChecks"], *latest])
    rows = []
    for check_id in check_ids:
        event = latest.get(check_id)
        source = originals.get(event["evidenceId"]) if event else None
        status, reason, evidence_id = evaluate_check(pr, event, source)
        rows.append({
            "checkId": check_id,
            "required": check_id in required,
            "status": status,
            "reason": reason,
            "attempt": event["attempt"] if event else None,
            "evidenceId": evidence_id,
            "sourceUrl": f"/api/evidence/{evidence_id}" if evidence_id else None,
        })
    reviewable = all(row["status"] == "passed" for row in rows if row["required"])
    return rows, "reviewable" if reviewable else "on_hold"


def evaluate_check(pr, event, source):
    if event is None:
        return "not_run", "missing_event", None
    if source is None or source in (EvidenceIssue.MISSING, EvidenceIssue.UNREADABLE):
        return "unknown", "evidence_missing", None
    if source is EvidenceIssue.INVALID:
        return "unknown", "evidence_mismatch", None
    fields = ("prNumber", "headSha", "checkId", "attempt", "sequence", "status")
    if (
        source["id"] != event["evidenceId"]
        or source["prNumber"] != pr["number"]
        or source["headSha"] != pr["headSha"]
        or any(source[field] != event[field] for field in fields)
        or datetime.fromisoformat(source["observedAt"]) != datetime.fromisoformat(event["observedAt"])
    ):
        return "unknown", "evidence_mismatch", None
    if source["kind"] != "check_result":
        return "unknown", "not_check_result", None
    if event["status"] in ("passed", "failed") and source["executed"] is not True:
        return "unknown", "not_executed", source["id"]
    return event["status"], "observed", source["id"]
