import os


HOST = "127.0.0.1"


def configured_port():
    try:
        port = int(os.environ.get("QA_AI_PORT", "4311"))
        if 1 <= port <= 65535:
            return port
    except ValueError:
        pass
    raise ValueError("QA_AI_PORT에는 1–65535 사이의 정수가 필요합니다.")
