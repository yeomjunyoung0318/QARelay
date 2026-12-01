from datetime import UTC, datetime

from .evidence import read_evidence
from .handoff import build_handoff, summary_input
from .ingest.event_store import EventStore
from .release_policy import EvidenceIssue, evaluate_release, latest_for_target
from .settings import EXAMPLES
from .summary_client import request_summary
from .wire_format import InvalidDocument, decode_json, validate_event, validate_pr


class NotFound(Exception):
    pass


class InvalidEvidence(Exception):
    pass


class EvidenceUnavailable(Exception):
    pass


class Relay:
    def __init__(self, settings):
        self.settings = settings
        demo = decode_json((EXAMPLES / "demo.json").read_bytes())
        self.pr = validate_pr(demo["pr"])
        self.rerun_events = demo["rerunEvents"]
        for event in [*demo["initialEvents"], *self.rerun_events]:
            validate_event(event)
            if event["prNumber"] != self.pr["number"]:
                raise InvalidDocument("시드 이벤트의 PR 번호가 설정과 일치해야 합니다.")
        self.events = EventStore(settings.db_path)
        self.events.seed(demo["initialEvents"])

    def pr_list(self):
        return {"schemaVersion": 1, "prs": [self.pr]}

    def collect(self, body):
        event = validate_event(body)
        self.require_pr(event["prNumber"])
        return self.events.collect([event])[0]

    def rerun(self, number):
        self.require_pr(number)
        self.events.collect(self.rerun_events)
        return self.board(number)

    def board(self, number):
        self.require_pr(number)
        history = self.events.history(number)
        latest, reviewed_at = latest_for_target(history, self.pr["headSha"])
        ids = {event["evidenceId"] for event in latest.values() if event["evidenceId"]}
        originals = {key: read_evidence(self.settings.evidence_dir, key) for key in ids}
        rows, review_state = evaluate_release(self.pr, latest, originals)
        return {
            "schemaVersion": 1, "pr": self.pr, "reviewedAt": reviewed_at or utc_now(),
            "reviewState": review_state, "checks": rows, "history": history,
        }

    def evidence(self, evidence_id):
        source = read_evidence(self.settings.evidence_dir, evidence_id)
        if source is EvidenceIssue.MISSING:
            raise NotFound("원본 증빙을 찾을 수 없습니다.")
        if source is EvidenceIssue.INVALID:
            raise InvalidEvidence("저장된 원본의 형식 또는 ID가 올바르지 않습니다.")
        if source is EvidenceIssue.UNREADABLE:
            raise EvidenceUnavailable("원본 파일을 읽을 수 없습니다.")
        return source

    def handoff(self, number):
        board = self.board(number)
        summary = request_summary(self.settings, summary_input(board))
        return build_handoff(board, summary, utc_now())

    def require_pr(self, number):
        if number != self.pr["number"]:
            raise NotFound("PR을 찾을 수 없습니다.")


def utc_now():
    return datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
