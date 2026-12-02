"""Windows 루프백에서 보드 쓰기 반환, 소켓 종료, 클라이언트 본문과 EOF를 대조한다."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.client import HTTPException, HTTPResponse
import json
from pathlib import Path
from queue import Queue
import shutil
import socket
import subprocess
import sys
import tempfile
from threading import Thread
from time import perf_counter


ROOT = Path(__file__).resolve().parents[2]
LARGE = "/api/prs/48"
SMALL = "/api/prs/49"
RERUN = "/api/demo/prs/48/rerun"
ORIGINAL = "/api/evidence/ev-48-1-0-2"


class ObservedSocket:
    def __init__(self, connection, closed):
        self.connection = connection
        self.closed = closed
        self.started = perf_counter()
        self.body = False
        self.stats = {"acceptedAt": self.started, "written": 0, "writes": 0,
                      "initialSendBuffer": connection.getsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF)}

    def __getattr__(self, name):
        return getattr(self.connection, name)

    def elapsed(self):
        return round((perf_counter() - self.started) * 1000, 2)

    def sendall(self, data):
        if not self.body:
            return self.connection.sendall(data)
        self.stats["bodySendBuffer"] = self.connection.getsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF)
        self.stats["bodyTimeout"] = self.connection.gettimeout()
        try:
            self.connection.sendall(data)
        except OSError as error:
            self.stats["writeError"] = type(error).__name__
            raise
        self.stats["written"] += len(data)
        self.stats["writes"] += 1
        self.stats["writeMs"] = self.elapsed()

    def shutdown(self, how):
        try:
            self.connection.shutdown(how)
            self.stats["shutdown"] = int(how)
        except OSError as error:
            self.stats["shutdownError"] = type(error).__name__
            raise
        finally:
            self.stats["shutdownMs"] = self.elapsed()

    def close(self):
        self.connection.close()
        self.stats["handleClosed"] = self.connection.fileno() == -1
        self.stats["closeMs"] = self.elapsed()
        self.closed.put(self.stats)


def observe_server(relay):
    from backend.src.http_api import RelayHandler, RelayHTTPServer

    closed = Queue()

    class ObservedHandler(RelayHandler):
        def send_header(self, keyword, value):
            if keyword == "Content-Length":
                self.request.stats["declared"] = int(value)
            return super().send_header(keyword, value)

        def end_headers(self):
            super().end_headers()
            self.request.stats["sample"] = self.headers["X-Sample"]
            self.request.body = True

    class ObservedServer(RelayHTTPServer):
        def get_request(self):
            connection, address = super().get_request()
            return ObservedSocket(connection, closed), address

    server = ObservedServer(relay)
    server.RequestHandlerClass = ObservedHandler
    return server, closed


def read_response(port, item):
    name, method, path = item
    start = perf_counter()
    sample = {"sample": name, "method": method, "path": path, "eof": False}
    body = bytearray()
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
            sample["receiveBuffer"] = sock.getsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF)
            headers = (f"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                       f"Connection: close\r\nX-Sample: {name}\r\n")
            sock.sendall((headers + "\r\n").encode("ascii"))
            with HTTPResponse(sock, method=method) as response:
                response.begin()
                sample.update(status=response.status, length=int(response.getheader("Content-Length", "")),
                              encoding=response.getheader("Content-Encoding"),
                              transfer=response.getheader("Transfer-Encoding"))
                if name == "abort":
                    body.extend(response.read1(4096))
                    sample["lastDataAt"] = perf_counter()
                    sample["terminal"] = "client_abort"
                else:
                    while len(body) < sample["length"]:
                        chunk = response.read1(min(65536, sample["length"] - len(body)))
                        if not chunk:
                            break
                        body.extend(chunk)
                        sample["lastDataAt"] = perf_counter()
                    sample["eof"] = sock.recv(1) == b""
                    if sample["eof"]:
                        sample["eofAt"] = perf_counter()
                    complete = len(body) == sample["length"] and sample["eof"]
                    sample["terminal"] = "complete" if complete else "framing_error"
                    if sample["terminal"] == "complete":
                        document = json.loads(body)
                        sample["sha256"] = sha256(body).hexdigest()
                        if "history" in document:
                            sample["rows"] = len(document["history"])
                            if path in (LARGE, RERUN):
                                sample["oldEvidenceLinked"] = any(
                                    event["evidenceId"] == "ev-48-1-0-2" and event["headSha"] != document["pr"]["headSha"]
                                    for event in document["history"]
                                )
                        if path == ORIGINAL:
                            sample["original"] = document["id"]
                            sample["originalSha"] = document["headSha"]
    except (OSError, HTTPException, ValueError) as error:
        sample["terminal"] = type(error).__name__
    sample["received"] = len(body)
    sample["clientMs"] = round((perf_counter() - start) * 1000, 2)
    return sample


def client_samples(port):
    samples = [read_response(port, ("small", "GET", SMALL))]
    for index in range(8):
        method, path = ("GET", LARGE) if index % 2 == 0 else ("POST", RERUN)
        samples.append(read_response(port, (f"serial-{index + 1}", method, path)))
    parallel = [(f"concurrent-{i + 1}", "GET", path) for i, path in enumerate((LARGE, SMALL, LARGE, LARGE))]
    with ThreadPoolExecutor(max_workers=len(parallel)) as clients:
        samples.extend(clients.map(lambda item: read_response(port, item), parallel))
    samples.extend(read_response(port, item) for item in
                   (("abort", "GET", LARGE), ("after-abort", "GET", SMALL), ("original", "GET", ORIGINAL)))
    return samples


def expected_delivery(sample):
    if sample.get("status") != 200:
        return False
    if sample["sample"] == "abort":
        return sample["terminal"] == "client_abort" and 0 < sample["received"] < sample["length"]
    if sample["terminal"] != "complete" or sample["received"] != sample["length"]:
        return False
    if sample["path"] in (LARGE, RERUN):
        return (sample["received"], sample.get("rows")) == (488853, 2052)
    if sample["path"] == SMALL:
        return (sample["received"], sample.get("rows")) == (1973, 4)
    return sample.get("original") == "ev-48-1-0-2"


def prepare_fixtures(originals, demos):
    subprocess.run([sys.executable, str(ROOT / "tests/e2e/report_history_fixture.py"),
                    str(originals), str(demos)], check=True)


def measure_node(source):
    from local_service import BackendProcessTest

    case = BackendProcessTest()
    case.setUp()
    try:
        demos = case.temp / "prs"
        prepare_fixtures(case.evidence_dir, demos)
        case.entry = source / "backend/server.py"
        case.start_backend(ai_enabled="0", additional_demos_dir=demos)
        client = Path(__file__).with_name("board_transfer_node.mjs")
        return json.loads(subprocess.check_output(["node", str(client), str(case.port)], text=True, timeout=60))
    finally:
        case.doCleanups()


def measure(source=ROOT):
    from backend.src.relay import Relay
    from backend.src.settings import Settings

    base = ROOT / "backend/.qa-relay"
    base.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="board-transfer-", dir=base) as work:
        scratch = Path(work)
        originals, demos = scratch / "evidence", scratch / "prs"
        shutil.copytree(source / "contracts/examples/evidence", originals)
        prepare_fixtures(originals, demos)
        relay = Relay(Settings(0, scratch / "events.sqlite3", originals, "127.0.0.1", 4311,
                               ai_timeout=1, ai_enabled=False, additional_demos_dir=demos))
        server, closed = observe_server(relay)
        with server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
            thread.start()
            try:
                output = subprocess.check_output([sys.executable, __file__, "--client", str(server.server_port)],
                                                 text=True, timeout=90)
                clients = json.loads(output)
                writes = {entry["sample"]: entry for entry in (closed.get(timeout=6) for _ in clients)}
                for client in clients:
                    entry = writes[client["sample"]]
                    accepted = entry.pop("acceptedAt")
                    for tick, field in (("lastDataAt", "lastDataMs"), ("eofAt", "eofMs")):
                        if tick in client:
                            client[field] = round((client.pop(tick) - accepted) * 1000, 2)
                    client["server"] = entry
                return clients
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT)
    parser.add_argument("--node", action="store_true", help="독립 backend/server.py를 Node HTTP 클라이언트로 직접 조회")
    parser.add_argument("--client", type=int, help=argparse.SUPPRESS)
    options = parser.parse_args()
    if options.client:
        print(json.dumps(client_samples(options.client)))
    else:
        source = options.source.resolve()
        sys.path.insert(0, str(source))
        data = measure_node(source) if options.node else measure(source)
        print(json.dumps(data))
        sys.exit(not all(expected_delivery(row) for row in data))
