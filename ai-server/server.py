import json
import sys
from decimal import Decimal, DecimalException
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from src.handoff_summary.contract import VERSION, validate_input, validate_output
from src.providers.demo import create_demo_summary
from src.settings import HOST, configured_port


class SummaryHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            self.respond(200, {"status": "ok"})
        else:
            self.reject(404, "요청한 경로가 없습니다.")

    def do_POST(self):
        try:
            body = self.read_body()
            if self.path != "/v1/summaries":
                self.reject(404, "요청한 경로가 없습니다.")
                return
            request = self.decode_json(body)
            validate_input(request)
        except ValueError as error:
            self.reject(400, str(error))
            return
        try:
            output = create_demo_summary(request)
            validate_output(output, request)
        except Exception as error:
            print(f"Demo summary failed ({type(error).__name__})", file=sys.stderr, flush=True)
            self.reject(500, "검증된 데모 요약을 생성하지 못했습니다.")
            return
        self.respond(200, output)

    def read_body(self):
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdecimal():
            raise ValueError("유효한 Content-Length가 필요합니다.")
        if "Transfer-Encoding" in self.headers:
            raise ValueError("이 경로는 Content-Length로 본문을 받습니다.")

        # Windows에서 정상 길이의 본문을 남긴 채 닫으면 오류 응답 대신 TCP 재설정이 전달될 수 있다.
        body = bytearray()
        length = int(lengths[0])
        while len(body) < length:
            chunk = self.rfile.read(min(65536, length - len(body)))
            if not chunk:
                raise ValueError("본문 길이가 Content-Length와 다릅니다.")
            body.extend(chunk)
        return body

    def decode_json(self, body):
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Content-Type은 application/json이어야 합니다.")
        if self.headers.get_content_charset("utf-8") not in ("utf-8", "utf8"):
            raise ValueError("본문 인코딩은 UTF-8이어야 합니다.")
        try:
            return json.loads(
                body.decode("utf-8"), object_pairs_hook=unique_object,
                parse_float=Decimal, parse_constant=reject_non_json_number,
            )
        except (ValueError, DecimalException, RecursionError):
            raise ValueError("본문은 키가 중복되지 않는 UTF-8 JSON이어야 합니다.") from None

    def respond(self, status, document):
        body = json.dumps(document, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def reject(self, status, message):
        self.respond(status, {"schemaVersion": VERSION, "error": message})

    def send_error(self, code, message=None, explain=None):
        # 표준 처리기의 오류 메시지에는 클라이언트가 보낸 경로와 메서드가 포함될 수 있다.
        self.reject(code, HTTPStatus(code).phrase)

    def log_message(self, format, *args):
        # 요청 행에는 임의의 텍스트가 있을 수 있어 접근 로그에 남기지 않는다.
        pass


def unique_object(pairs):
    document = dict(pairs)
    if len(document) != len(pairs):
        raise ValueError("중복 JSON 키")
    return document


def reject_non_json_number(value):
    raise ValueError("JSON에 없는 숫자 표기입니다.")


def main():
    try:
        with ThreadingHTTPServer((HOST, configured_port()), SummaryHandler) as server:
            print(f"QA Relay demo summary server http://{HOST}:{server.server_port}", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        return
    except (ValueError, OSError) as error:
        sys.exit(str(error))


if __name__ == "__main__":
    main()
