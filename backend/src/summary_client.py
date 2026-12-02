import json
import logging
import socket
import time
from contextlib import closing
from http.client import HTTPConnection, HTTPException
from threading import Timer

from .wire_format import InvalidDocument, decode_json, validate_summary


MAX_SUMMARY_BYTES = 65536


def request_summary(settings, prepared, *, traceparent=None, span_attributes=None):
    evidence_by_check = {row["checkId"]: row["evidenceId"] for row in prepared["checks"] if row["evidenceId"]}
    status_by_check = {row["checkId"]: row["status"] for row in prepared["checks"]}
    body = json.dumps(prepared, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if traceparent is not None:
        headers["traceparent"] = traceparent
    # Windows Python 3.12에서도 밀리초 단위의 남은 시간을 계산할 수 있는 단조 시계다.
    deadline = time.perf_counter() + settings.ai_timeout
    connect_timeout = min(settings.ai_connect_timeout, settings.ai_timeout)
    connection = HTTPConnection(settings.ai_host, settings.ai_port, timeout=connect_timeout)
    try:
        with closing(connection):
            connection.connect()
            remaining = deadline - time.perf_counter()
            if remaining <= 0:
                raise TimeoutError("데모 AI 응답 기한 초과")
            connection.sock.settimeout(remaining)
            # 소켓 기본 타임아웃은 읽기마다 갱신된다. 조금씩 도착하는 응답에도 전체 기한을 적용한다.
            timer = Timer(max(0, deadline - time.perf_counter()), interrupt_read, args=(connection.sock,))
            timer.start()
            try:
                connection.request("POST", "/v1/summaries", body, headers)
                with connection.getresponse() as response:
                    if span_attributes is not None:
                        span_attributes["http.response.status_code"] = response.status
                    if response.status != 200:
                        raise InvalidDocument("데모 AI 응답 상태 오류")
                    raw = response.read(MAX_SUMMARY_BYTES + 1)
                    if len(raw) > MAX_SUMMARY_BYTES or response.length not in (0, None):
                        raise InvalidDocument("데모 AI 응답 크기 오류")
                    result = validate_summary(
                        decode_json(raw), set(evidence_by_check.values()), prepared["reviewState"],
                        evidence_by_check=evidence_by_check, status_by_check=status_by_check, prepared=prepared,
                    )
                    if time.perf_counter() >= deadline:
                        raise TimeoutError("데모 AI 응답 기한 초과")
                    return result
            finally:
                timer.cancel()
    except (OSError, HTTPException, InvalidDocument) as error:
        logging.getLogger(__name__).warning("데모 요약 미제공 (%s)", type(error).__name__)
        return None


def interrupt_read(sock):
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        # 기한과 응답 종료가 겹칠 때는 소켓이 이미 닫혀 있을 수 있다.
        pass
