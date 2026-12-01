import sqlite3
from contextlib import closing


class EventConflict(Exception):
    pass


class EventStore:
    def __init__(self, path):
        self.path = path

    def seed(self, events):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as db, db:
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

    def collect(self, events):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            return self._insert_events(db, events)

    def history(self, pr_number):
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute("SELECT * FROM check_events WHERE prNumber = ? ORDER BY rowid", (str(pr_number),))
            return [event_from_row(row) for row in rows]

    @staticmethod
    def _insert_events(db, events):
        db.row_factory = sqlite3.Row
        receipts = []
        for event in events:
            existing = db.execute("SELECT * FROM check_events WHERE eventId = ?", (event["eventId"],)).fetchone()
            if existing is not None:
                if event_from_row(existing) != event:
                    raise EventConflict("같은 이벤트 ID에 다른 내용이 있습니다.")
                result = "duplicate"
            else:
                params = dict(event, prNumber=str(event["prNumber"]),
                              attempt=str(event["attempt"]), sequence=str(event["sequence"]))
                try:
                    db.execute("""
                        INSERT INTO check_events (eventId, prNumber, headSha, checkId, attempt,
                                                  sequence, status, observedAt, evidenceId)
                        VALUES (:eventId, :prNumber, :headSha, :checkId, :attempt,
                                :sequence, :status, :observedAt, :evidenceId)
                    """, params)
                except sqlite3.IntegrityError as error:
                    if error.sqlite_errorcode != sqlite3.SQLITE_CONSTRAINT_UNIQUE:
                        raise
                    raise EventConflict("같은 검사 시도와 순번에 다른 이벤트가 있습니다.") from error
                result = "accepted"
            receipts.append({"schemaVersion": 1, "eventId": event["eventId"], "result": result})
        return receipts


def event_from_row(row):
    return dict(row, schemaVersion=1, prNumber=int(row["prNumber"]),
                attempt=int(row["attempt"]), sequence=int(row["sequence"]))
