from collections import Counter
from contextlib import contextmanager
from datetime import UTC, datetime

from .evidence import read_evidence
from .handoff import build_handoff, summary_input
from .ingest.event_store import EventConflict, EventStore
from .local_demos import load_local_demos
from .otlp_file import LocalTraceFile
from .release_policy import EvidenceIssue, evaluate_release, latest_for_target
from .settings import EXAMPLES
from .summary_client import request_summary
from .wire_format import validate_event


class NotFound(Exception):
    pass


class RerunTargetChanged(Exception):
    pass


class InvalidEvidence(Exception):
    pass


class EvidenceUnavailable(Exception):
    pass


class Relay:
    def __init__(self, settings):
        self.settings = settings
        self.traces = LocalTraceFile(settings.otlp_dir)
        self.demos, self.event_owners = load_local_demos(EXAMPLES / "demo.json", settings.additional_demos_dir)
        self.events = EventStore(settings.db_path)
        self.events.seed(
            (event for demo in self.demos.values() for event in demo["initialEvents"]),
            (event for demo in self.demos.values() for event in demo["rerunEvents"]),
        )

    def pr_list(self):
        return {"schemaVersion": 1, "prs": [demo["pr"] for demo in self.demos.values()]}

    def collect(self, body):
        event = validate_event(body)
        self.registered_demo(event["prNumber"])
        return self.collect_events([event], "event")[0]

    def rerun(self, number, *, expected_head_sha=None, include_checks=False):
        demo = self.registered_demo(number)
        if expected_head_sha is not None and demo["pr"]["headSha"] != expected_head_sha:
            raise RerunTargetChanged("PR의 대상 커밋이 변경되어 재실행하지 않았습니다. 현재 보드를 확인하세요.")
        self.collect_events(demo["rerunEvents"], "demo_rerun")
        if include_checks:
            return self.check_overview(number)
        return self.board(number)

    def collect_events(self, events, source):
        with self.traces.span("qa.events.collect") as span:
            span.attributes["qa.ingest.source"] = source
            try:
                receipts = self.events.collect(self.validate_event_owners(events))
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

    def validate_event_owners(self, events):
        for event in events:
            number = event["prNumber"]
            if self.event_owners.get(event["eventId"], number) != number:
                raise EventConflict("다른 PR에 등록된 이벤트 ID입니다.")
            yield event

    def board(self, number):
        return self._evaluate_board(number, history_field="history")

    def check_overview(self, number):
        return self._evaluate_board(number, history_field="historyEventIds")

    @contextmanager
    def _board_observations(self, pr, history_field):
        number = pr["number"]
        if history_field == "history":
            events = self.events.history(number)
            yield events, {"history": events}
        elif history_field == "historyEventIds":
            with self.events.read_overview_events(number, head_sha=pr["headSha"]) as (events, event_ids):
                yield events, {"historyEventIds": event_ids}
        else:
            with self.events.read_history(number, head_sha=pr["headSha"]) as events:
                yield events, {}

    def _evaluate_board(self, number, *, history_field=None):
        pr = self.registered_demo(number)["pr"]
        target_sha = pr["headSha"]
        with self.traces.span("qa.release.evaluate") as span:
            with self._board_observations(pr, history_field) as (events, history):
                latest, reviewed_at = latest_for_target(events, target_sha)
            ids = {event["evidenceId"] for event in latest.values() if event["evidenceId"]}
            originals = {key: read_evidence(self.settings.evidence_dir, key) for key in ids}
            rows, review_state = evaluate_release(pr, latest, originals)
            span.attributes["qa.review.state"] = review_state
            span.attributes["qa.checks.environment_blocked"] = sum(row["status"] == "environment_blocked" for row in rows)
        return {
            "schemaVersion": 1, "pr": pr, "reviewedAt": reviewed_at or utc_now(),
            "reviewState": review_state, "checks": rows, **history,
        }

    def evidence(self, evidence_id):
        source = read_evidence(self.settings.evidence_dir, evidence_id)
        if source is EvidenceIssue.MISSING:
            raise NotFound("원본 증빙을 찾을 수 없습니다.")
        if source is EvidenceIssue.INVALID:
            raise InvalidEvidence("저장된 원본의 형식 또는 ID가 올바르지 않습니다.")
        if source is EvidenceIssue.UNREADABLE:
            raise EvidenceUnavailable("원본 파일을 읽을 수 없습니다.")
        self.registered_demo(source["prNumber"])
        return source

    def handoff(self, number):
        report, _ = self.handoff_with_reviewed_at(number)
        return report

    def handoff_with_reviewed_at(self, number, *, include_checks=False):
        with self.traces.span("qa.handoff.build") as report_span:
            report_span.attributes["qa.summary.enabled"] = self.settings.ai_enabled
            board = self._evaluate_board(number)
            summary = None
            if self.settings.ai_enabled:
                prepared = summary_input(board)
                with self.traces.span("qa.summary.request") as ai_span:
                    trace_options = {"traceparent": ai_span.traceparent}
                    if ai_span.traceparent is not None:
                        trace_options["span_attributes"] = ai_span.attributes
                    summary = request_summary(self.settings, prepared, **trace_options)
                    ai_span.failed = summary is None
                    ai_span.attributes["qa.summary.mode"] = "unavailable" if ai_span.failed else "demo"
            report = build_handoff(board, summary, utc_now())
            report_span.attributes["qa.summary.mode"] = report["summaryMode"]
            if include_checks:
                return {"schemaVersion": 1, "report": report, "checks": board["checks"]}, board["reviewedAt"]
            return report, board["reviewedAt"]

    def registered_demo(self, number):
        if number not in self.demos:
            raise NotFound("PR을 찾을 수 없습니다.")
        return self.demos[number]


def utc_now():
    return datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
