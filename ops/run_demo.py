"""QA Relay의 세 로컬 프로세스를 시작하고 함께 종료한다."""

import argparse
from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener
import uuid


ROOT = Path(__file__).resolve().parents[1]
LOCAL_HTTP = build_opener(ProxyHandler({}))
DEMO_PR = 42


def read_json(port, path, timeout=1):
    with LOCAL_HTTP.open(f"http://127.0.0.1:{port}{path}", timeout=timeout) as response:
        return json.load(response)


def validate_ports(ports):
    if len(set(ports)) != len(ports) or not all(1 <= port <= 65535 for port in ports):
        raise ValueError("실행하는 서비스마다 서로 다른 1~65535 포트를 지정하세요.")
    for port in ports:
        with socket.socket() as probe:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            try:
                probe.bind(("127.0.0.1", port))
            except OSError as error:
                raise RuntimeError(f"루프백 포트 {port}를 사용할 수 없습니다.") from error


def stop_child(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=3)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def check_services(children, logs):
    for name, process in list(children.items()):
        if process.poll() is not None:
            if name == "ai":
                print(f"AI 서버가 종료되어 요약 없이 계속합니다. 로그 {logs / 'ai.log'}", flush=True)
                del children[name]
                continue
            raise RuntimeError(f"{name} 종료 코드 {process.returncode}. 로그 {logs / (name + '.log')}")


@contextmanager
def running_demo(frontend_port, backend_port, ai_port, db_path, without_ai=False, extra_env=None):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("프론트 실행에 필요한 Node.js가 PATH에 없습니다.")
    env = {
        **os.environ, **(extra_env or {}),
        "QA_FRONTEND_PORT": str(frontend_port), "QA_BACKEND_PORT": str(backend_port),
        "QA_BACKEND_URL": f"http://127.0.0.1:{backend_port}",
        "QA_DB_PATH": str(db_path.resolve()), "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1",
    }
    without_ai = without_ai or env.get("QA_AI_ENABLED") == "0"
    services = {}
    if without_ai:
        env["QA_AI_ENABLED"] = "0"
    else:
        services["ai"] = (ai_port, [sys.executable, "ai-server/server.py"])
        env.update(QA_AI_PORT=str(ai_port), QA_AI_URL=f"http://127.0.0.1:{ai_port}")
    services["backend"] = (backend_port, [sys.executable, "backend/server.py"])
    services["frontend"] = (frontend_port, [node, "frontend/server.mjs"])
    validate_ports([port for port, _ in services.values()])
    for _, command in services.values():
        if not (ROOT / command[1]).is_file():
            raise RuntimeError(f"진입점이 없습니다: {command[1]}")
    db_path.resolve().parent.mkdir(parents=True, exist_ok=True)
    logs = ROOT / ".qa-relay" / "demo-logs" / uuid.uuid4().hex
    logs.mkdir(parents=True)
    print(f"로컬 프로세스 로그 {logs}", flush=True)
    children = {}
    with ExitStack() as cleanup:
        for name, (_, command) in services.items():
            log = cleanup.enter_context((logs / f"{name}.log").open("wb"))
            child = subprocess.Popen(command, cwd=ROOT, env=env, stdout=log,
                                     stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
            children[name] = child
            cleanup.callback(stop_child, child)

        waiting = set(services)
        deadline = time.monotonic() + 15
        while waiting and time.monotonic() < deadline:
            check_services(children, logs)
            waiting.intersection_update(children)
            for name in list(waiting):
                try:
                    health = read_json(services[name][0], "/health")
                except (URLError, OSError, ValueError):
                    continue
                if isinstance(health, dict) and health.get("status") == "ok":
                    waiting.remove(name)
            if waiting:
                time.sleep(0.1)
        if waiting == {"ai"}:
            print(f"AI 준비가 늦어 보드부터 엽니다. 로그 {logs / 'ai.log'}", flush=True)
        elif waiting:
            raise RuntimeError(f"준비 시간 초과: {', '.join(sorted(waiting))}. 로그 {logs}")
        check_services(children, logs)
        yield children, logs


def read_startup_status(frontend_port, logs):
    listing = read_json(frontend_port, "/api/prs")
    report = read_json(frontend_port, f"/api/prs/{DEMO_PR}/handoff", timeout=6)
    invalid_report = f"보고서 형식 또는 대상 SHA를 확인할 수 없습니다. 로그 {logs}"
    prs = listing.get("prs") if isinstance(listing, dict) else None
    if not isinstance(prs, list) or not isinstance(report, dict):
        raise RuntimeError(invalid_report)

    target_shas = [pr.get("headSha") for pr in prs if isinstance(pr, dict) and pr.get("number") == DEMO_PR]
    sha = report.get("headSha")
    if (report.get("prNumber") != DEMO_PR or target_shas != [sha]
            or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{40}", sha)):
        raise RuntimeError(invalid_report)
    review_state = report.get("reviewState")
    mode = report.get("summaryMode")
    if review_state not in ("on_hold", "reviewable") or mode not in ("demo", "unavailable"):
        raise RuntimeError(invalid_report)
    return review_state, mode


def run(args):
    with running_demo(args.frontend_port, args.backend_port, args.ai_port, args.db_path, args.without_ai) as (children, logs):
        review_state, mode = read_startup_status(args.frontend_port, logs)
        expected_mode = "unavailable" if args.without_ai else "demo"
        if args.smoke and mode != expected_mode:
            raise RuntimeError(f"요약 검증 실패: {mode}. 로그 {logs}")
        label = "데모 요약" if mode == "demo" else "요약 미제공"
        print(f"http://127.0.0.1:{args.frontend_port}/  PR {DEMO_PR} · {review_state} · {label}", flush=True)
        if not args.smoke:
            print("종료는 Ctrl+C", flush=True)
            while True:
                time.sleep(0.5)
                check_services(children, logs)


def main():
    # Windows 파이프로 수집하는 한국어 실행 증빙도 UTF-8로 보존한다.
    for stream in (sys.stdout, sys.stderr):
        if not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-port", type=int, default=os.environ.get("QA_FRONTEND_PORT", "4173"))
    parser.add_argument("--backend-port", type=int, default=os.environ.get("QA_BACKEND_PORT", "4310"))
    parser.add_argument("--ai-port", type=int, help="AI 실행 포트 (기본 QA_AI_PORT 또는 4311)")
    parser.add_argument("--db-path", type=Path, default=os.environ.get("QA_DB_PATH", str(ROOT / ".qa-relay" / "demo.sqlite3")))
    parser.add_argument("--smoke", action="store_true", help="세 서버와 데이터 경로를 확인한 뒤 종료")
    parser.add_argument("--without-ai", action="store_true", default=os.environ.get("QA_AI_ENABLED") == "0",
                        help="AI를 기동하지 않고 백엔드의 요약 호출도 끔")
    args = parser.parse_args()
    if args.ai_port is None and not args.without_ai:
        try:
            args.ai_port = int(os.environ.get("QA_AI_PORT", "4311"))
        except ValueError:
            parser.error("QA_AI_PORT에는 로컬 AI 서버 포트 번호를 지정하세요.")
    try:
        run(args)
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError, ValueError, KeyError) as error:
        sys.exit(str(error))


if __name__ == "__main__":
    main()
