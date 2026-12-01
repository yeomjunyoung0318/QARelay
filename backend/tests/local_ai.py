import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from local_service import example


class DemoAIHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        stub = self.server
        size = int(self.headers["Content-Length"])
        stub.traceparents.append(self.headers.get_all("traceparent", []))
        stub.received.append((self.path, json.loads(self.rfile.read(size))))
        try:
            time.sleep(stub.header_delay)
            self.send_response(stub.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(stub.body) + stub.missing_bytes))
            self.end_headers()
            if stub.chunk_delay:
                for offset in range(0, len(stub.body), 16):
                    self.wfile.write(stub.body[offset:offset + 16])
                    self.wfile.flush()
                    time.sleep(stub.chunk_delay)
            else:
                self.wfile.write(stub.body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def log_message(self, format, *args):
        pass


class DemoAIServer(ThreadingHTTPServer):
    connections = 0

    def get_request(self):
        connection = super().get_request()
        self.connections += 1
        return connection


def start_demo_ai(test, port=0):
    stub = DemoAIServer(("127.0.0.1", port), DemoAIHandler)
    test.ai_port = stub.server_port
    stub.received = []
    stub.traceparents = []
    stub.status = 200
    stub.missing_bytes = 0
    stub.header_delay = 0
    stub.chunk_delay = 0
    stub.body = json.dumps(example("summary-output.json")).encode("utf-8")
    thread = Thread(target=stub.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
    thread.start()

    def stop():
        stub.shutdown()
        stub.server_close()
        thread.join(timeout=2)

    test.addCleanup(stop)
    return stub
