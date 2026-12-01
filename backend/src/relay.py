from collections import Counter
from datetime import UTC, datetime

from .evidence import read_evidence
from .handoff import build_handoff, summary_input
from .ingest.event_store import EventConflict, EventStore
from .otlp_file import LocalTraceFile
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
        self.traces = LocalTraceFile(settings.otlp_dir)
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
        return self.collect_events([event], "event")[0]

    def rerun(self, number):
        self.require_pr(number)
        self.collect_events(self.rerun_events, "demo_rerun")
        return self.board(number)

    def collect_events(self, events, source):
        with self.traces.span("qa.events.collect") as span:
            span.attributes["qa.ingest.source"] = source
            try:
                receipts = self.events.collect(events)
            except EventConflict:
                span.attributes["qa.ingest.result"] = "conflict"
                raise
            counts = Counter(receipt["result"] for receipt in receipts)
            span.attributes.update({
                "qa.ingest.accepted": counts["accepted"],
                "qa.ingest.duplicate": counts["duplicate"],
                "qa.ingest.result": "mixed" if len(counts) > 1 else next(iter(counts), "empty"),
            })
            return receipts

    def board(self, number):
        self.require_pr(number)
        with self.traces.span("qa.release.evaluate") as span:
            history = self.events.history(number)
            latest, reviewed_at = latest_for_target(history, self.pr["headSha"])
            ids = {event["evidenceId"] for event in latest.values() if event["evidenceId"]}
            originals = {key: read_evidence(self.settings.evidence_dir, key) for key in ids}
            rows, review_state = evaluate_release(self.pr, latest, originals)
            span.attributes["qa.review.state"] = review_state
            span.attributes["qa.checks.environment_blocked"] = sum(row["status"] == "environment_blocked" for row in rows)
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
        with self.traces.span("qa.handoff.build") as report_span:
            report_span.attributes["qa.summary.enabled"] = self.settings.ai_enabled
            board = self.board(number)
            summary = None
            if self.settings.ai_enabled:
                prepared = summary_input(board)
                with self.traces.span("qa.summary.request") as ai_span:
                    summary = request_summary(self.settings, prepared, traceparent=ai_span.traceparent)
                    ai_span.failed = summary is None
                    ai_span.attributes["qa.summary.mode"] = "unavailable" if ai_span.failed else "demo"
            report = build_handoff(board, summary, utc_now())
            report_span.attributes["qa.summary.mode"] = report["summaryMode"]
            return report

    def require_pr(self, number):
        if number != self.pr["number"]:
            raise NotFound("PR을 찾을 수 없습니다.")


def utc_now():
    return datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
