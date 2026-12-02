import re
from enum import Enum


class HttpRoute(Enum):
    HEALTH = "/health"
    PR_LIST = "/api/prs"
    BOARD = "/api/prs/{number}"
    HANDOFF = "/api/prs/{number}/handoff"
    EVIDENCE = "/api/evidence/{id}"
    EVENTS = "/api/events"
    RERUN = "/api/demo/prs/{number}/rerun"

    def __init__(self, template):
        # 경로에 연결한 뒤 핸들러가 번호와 ID를 검증해야 기존 400 응답을 보존한다.
        parts = [r"([^/]+)" if part in ("{number}", "{id}") else re.escape(part)
                 for part in template.split("/")]
        self.pattern = re.compile("/".join(parts))

    def match(self, path, server_span):
        match = self.pattern.fullmatch(path)
        if match:
            server_span.attributes["http.route"] = self.value
        return match
