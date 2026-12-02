import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime


class EventConflict(Exception):
    pass


class EventStore:
    def __init__(self, path):
        self.path = path

    def seed(self, events, rerun_events=()):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            # PR·시도·순번은 계약에 상한이 없어 정확한 십진 정수 문자열로 저장한다.
            db.execute("""
                CREATE TABLE IF NOT EXISTS check_events (
                    eventId TEXT PRIMARY KEY NOT NULL,
                    prNumber TEXT NOT NULL,
                    headSha TEXT NOT NULL,
                    checkId TEXT NOT NULL,
                    attempt TEXT NOT NULL,
                    sequence TEXT NOT NULL,
                    status TEXT NOT NULL,
                    observedAt TEXT NOT NULL,
                    evidenceId TEXT,
                    UNIQUE (prNumber, headSha, checkId, attempt, sequence)
                )
            """)
            self._insert_events(db, events)
            # 버튼을 누르기 전에는 재실행을 저장하지 않고 기존 DB와의 키 충돌만 확인한다.
            for event in rerun_events:
                is_replay(db, event, sqlite_params(event))
            # 같은 PR·SHA의 인덱스 항목은 rowid 순이므로 보고서가 첫 수신 행부터 읽을 수 있다.
            db.execute("CREATE INDEX IF NOT EXISTS check_events_by_pr_sha ON check_events (prNumber, headSha)")

    def collect(self, events):
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            return self._insert_events(db, events)

    def history(self, pr_number, *, head_sha=None):
        with self.read_history(pr_number, head_sha=head_sha) as events:
            return list(events)

    @contextmanager
    def read_history(self, pr_number, *, head_sha=None):
        with closing(self._connect()) as db, read_events(db, pr_number, head_sha) as events:
            yield events

    @contextmanager
    def read_overview_events(self, pr_number, *, head_sha):
        with closing(self._connect()) as db, db:
            # 두 조회 사이에 수집이 완료돼도 이력 ID와 검사 판정은 같은 스냅샷을 본다.
            db.execute("BEGIN")
            with closing(db.execute("SELECT eventId FROM check_events WHERE prNumber = ? ORDER BY rowid",
                                    (str(pr_number),))) as rows:
                event_ids = [row["eventId"] for row in rows]
            with read_events(db, pr_number, head_sha) as events:
                yield events, event_ids

    def _connect(self):
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        return db

    @staticmethod
    def _insert_events(db, events):
        receipts = []
        for event in events:
            params = sqlite_params(event)
            if is_replay(db, event, params):
                result = "duplicate"
            else:
                db.execute("""
                    INSERT INTO check_events (eventId, prNumber, headSha, checkId, attempt,
                                              sequence, status, observedAt, evidenceId)
                    VALUES (:eventId, :prNumber, :headSha, :checkId, :attempt,
                            :sequence, :status, :observedAt, :evidenceId)
                """, params)
                result = "accepted"
            receipts.append({"schemaVersion": 1, "eventId": event["eventId"], "result": result})
        return receipts


@contextmanager
def read_events(db, pr_number, head_sha):
    query = "SELECT * FROM check_events WHERE prNumber = ?"
    parameters = [str(pr_number)]
    if head_sha is not None:
        query += " AND headSha = ?"
        parameters.append(head_sha)
    # 관찰 시각이 같을 때의 표기와 선택 검사 순서는 최초 수신 순서를 따른다.
    with closing(db.execute(query + " ORDER BY rowid", parameters)) as rows:
        yield (event_from_row(row) for row in rows)


def sqlite_params(event):
    return dict(event, prNumber=str(event["prNumber"]),
                attempt=str(event["attempt"]), sequence=str(event["sequence"]))


def is_replay(db, event, params):
    row = db.execute("""
        SELECT * FROM check_events WHERE eventId = :eventId OR
            (prNumber = :prNumber AND headSha = :headSha AND checkId = :checkId
             AND attempt = :attempt AND sequence = :sequence)
    """, params).fetchone()
    if row is None:
        return False
    if row["eventId"] != event["eventId"]:
        raise EventConflict("같은 검사 시도와 순번에 다른 이벤트가 있습니다.")
    if replay_fields(event_from_row(row)) != replay_fields(event):
        raise EventConflict("같은 이벤트 ID에 다른 내용이 있습니다.")
    return True


def replay_fields(event):
    return dict(event, observedAt=datetime.fromisoformat(event["observedAt"]))


def event_from_row(row):
    return dict(row, schemaVersion=1, prNumber=int(row["prNumber"]),
                attempt=int(row["attempt"]), sequence=int(row["sequence"]))
