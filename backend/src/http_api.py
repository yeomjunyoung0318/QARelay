import json
import logging
import re
import socket
import sqlite3
import sys
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

from .http_routes import HttpRoute
from .ingest.event_store import EventConflict
from .relay import EvidenceUnavailable, InvalidEvidence, NotFound, RerunTargetChanged
from .settings import LOOPBACK
from .wire_format import InvalidDocument, decode_json, expected_rerun_sha


LARGE_BODY_BYTES = 64 * 1024
ERROR_STATUS = {
    InvalidDocument: 400,
    NotFound: 404,
    EventConflict: 409,
    RerunTargetChanged: 412,
    InvalidEvidence: 500,
    EvidenceUnavailable: 503,
}


@dataclass(frozen=True)
class JsonResponse:
    status: int
    document: dict
    reviewed_at: str | None = None


class RelayHTTPServer(ThreadingHTTPServer):
    def __init__(self, relay):
        self.relay = relay
        super().__init__((LOOPBACK, relay.settings.port), RelayHandler)


class RelayHandler(BaseHTTPRequestHandler):
    timeout = 5

    def do_GET(self):
        self.respond(self.get_resource)

    def do_POST(self):
        self.respond(self.post_resource)

    def get_resource(self, path, span):
        path, _, query = path.partition("?")
        relay = self.server.relay
        if HttpRoute.HEALTH.match(path, span):
            return JsonResponse(200, {"status": "ok"})
        if HttpRoute.PR_LIST.match(path, span):
            return JsonResponse(200, relay.pr_list())
        match = HttpRoute.BOARD.match(path, span)
        if match:
            number = pr_number(match[1])
            if includes_checks(query):
                return JsonResponse(200, relay.check_overview(number))
            return JsonResponse(200, relay.board(number))
        match = HttpRoute.HANDOFF.match(path, span)
        if match:
            number = pr_number(match[1])
            document, reviewed_at = relay.handoff_with_reviewed_at(number, include_checks=includes_checks(query))
            return JsonResponse(200, document, reviewed_at=reviewed_at)
        match = HttpRoute.EVIDENCE.match(path, span)
        if match:
            return JsonResponse(200, relay.evidence(match[1]))
        raise NotFound("경로를 찾을 수 없습니다.")

    def post_resource(self, path, span):
        path, _, query = path.partition("?")
        relay = self.server.relay
        if HttpRoute.EVENTS.match(path, span):
            receipt = relay.collect(self.read_json())
            return JsonResponse(201 if receipt["result"] == "accepted" else 200, receipt)
        match = HttpRoute.RERUN.match(path, span)
        if match:
            number = pr_number(match[1])
            expected_sha = expected_rerun_sha(self.read_json(optional=True))
            board = relay.rerun(number, expected_head_sha=expected_sha, include_checks=includes_checks(query))
            return JsonResponse(200, board)
        raise NotFound("경로를 찾을 수 없습니다.")

    def read_json(self, optional=False):
        lengths = self.headers.get_all("Content-Length", [])
        if "Transfer-Encoding" in self.headers or len(lengths) > 1:
            raise InvalidDocument("하나의 Content-Length로 JSON을 보내세요.")
        raw_size = lengths[0] if lengths else "0"
        if not re.fullmatch(r"[0-9]{1,10}", raw_size) or int(raw_size) > 65536:
            raise InvalidDocument("요청 본문 한도는 64 KiB입니다.")
        size = int(raw_size)
        if not size and optional:
            return {}
        try:
            raw = self.rfile.read(size)
        except TimeoutError as error:
            raise InvalidDocument("요청 본문 수신 시간이 지났습니다.") from error
        if len(raw) != size:
            raise InvalidDocument("요청 본문이 중단됐습니다.")
        return decode_json(raw)

    def respond(self, route):
        with self.server.relay.traces.request(self.headers.get_all("traceparent", [])) as span:
            span.attributes["http.request.method"] = self.command
            response = self.route_response(route, span)
            span.attributes["http.response.status_code"] = response.status
            sent = self.write_json(response)
            span.failed = response.status >= 400 or not sent

    def route_response(self, route, span):
        try:
            return route(self.path, span)
        except tuple(ERROR_STATUS) as error:
            return JsonResponse(ERROR_STATUS[type(error)], error_document(str(error)))
        except sqlite3.OperationalError as error:
            unavailable = (error.sqlite_errorcode & 0xff) in {
                sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED, sqlite3.SQLITE_CANTOPEN,
                sqlite3.SQLITE_IOERR, sqlite3.SQLITE_FULL, sqlite3.SQLITE_READONLY,
            }
            return JsonResponse(503 if unavailable else 500, error_document("검사 저장소를 사용할 수 없습니다."))
        except Exception as error:
            logging.getLogger(__name__).error("요청 처리 실패 (%s)", type(error).__name__)
            return JsonResponse(500, error_document("요청을 처리할 수 없습니다."))

    def send_error(self, code, message=None, explain=None):
        # 기본 HTTP 파서 오류에는 요청 문자열이 섞일 수 있다.
        self.write_json(JsonResponse(code, error_document("지원하지 않는 HTTP 요청입니다.")))

    def write_json(self, response):
        raw = json.dumps(response.document, separators=(",", ":")).encode("utf-8")
        try:
            self.send_response(response.status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            if response.reviewed_at is not None:
                self.send_header("QA-Reviewed-At", response.reviewed_at)
            self.end_headers()
            if self.command != "HEAD":
                # Windows 루프백에서 기본 송신 버퍼로 큰 본문의 끝이 도착하지 않은 경우가 있었다.
                if sys.platform == "win32" and len(raw) > LARGE_BODY_BYTES:
                    self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 0)
                self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return False
        return True

    def log_message(self, format, *args):
        # 경로·요청 원문은 로컬 로그에 남기지 않는다.
        pass


def error_document(message):
    return {"schemaVersion": 1, "error": message}


def includes_checks(query):
    return parse_qs(query, keep_blank_values=True).get("include") == ["checks"]


def pr_number(value):
    if not re.fullmatch(r"[0-9]+", value):
        raise InvalidDocument("PR 번호는 양의 정수여야 합니다.")
    try:
        number = int(value)
    except ValueError as error:
        raise InvalidDocument("PR 번호의 길이를 확인하세요.") from error
    if number < 1:
        raise InvalidDocument("PR 번호는 양의 정수여야 합니다.")
    return number
