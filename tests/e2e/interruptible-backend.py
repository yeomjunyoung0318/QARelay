"""검증 전용 표준입력으로 실제 백엔드의 KeyboardInterrupt 정상 종료 경로를 사용한다."""

import _thread
from pathlib import Path
import runpy
import signal
import sys
import threading


def wait_for_stop():
    if sys.stdin.readline() == "stop\n":
        _thread.interrupt_main()


if __name__ == "__main__":
    entry = Path.cwd() / "backend" / "server.py"
    sys.path.insert(0, str(entry.parent))
    signal.signal(signal.SIGINT, signal.default_int_handler)
    threading.Thread(target=wait_for_stop, daemon=True).start()
    runpy.run_path(str(entry), run_name="__main__")
