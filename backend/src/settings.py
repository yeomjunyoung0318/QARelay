import ipaddress
import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit


BACKEND = Path(__file__).resolve().parents[1]
CONTRACTS = BACKEND.parent / "contracts"
EXAMPLES = CONTRACTS / "examples"
LOOPBACK = "127.0.0.1"
DEFAULT_AI_PORT = 4311
DEFAULT_AI_TIMEOUT_MS = 1000
DEFAULT_AI_CONNECT_TIMEOUT_MS = 250


@dataclass(frozen=True)
class Settings:
    port: int
    db_path: Path
    evidence_dir: Path
    ai_host: str
    ai_port: int
    ai_timeout: float
    otlp_dir: Path | None = None
    ai_enabled: bool = True
    additional_demos_dir: Path | None = None
    ai_connect_timeout: float = DEFAULT_AI_CONNECT_TIMEOUT_MS / 1000

    @classmethod
    def from_env(cls):
        port = positive_integer("QA_BACKEND_PORT", 4310, maximum=65535)
        ai_enabled_value = os.getenv("QA_AI_ENABLED", "1")
        if ai_enabled_value not in ("0", "1"):
            raise ValueError("QA_AI_ENABLED 값은 0 또는 1이어야 합니다.")
        ai_enabled = ai_enabled_value == "1"
        host, ai_port = LOOPBACK, DEFAULT_AI_PORT
        timeout_ms = DEFAULT_AI_TIMEOUT_MS
        connect_timeout_ms = DEFAULT_AI_CONNECT_TIMEOUT_MS
        if ai_enabled:
            url = os.environ.get("QA_AI_URL")
            if url is None:
                ai_port = positive_integer("QA_AI_PORT", DEFAULT_AI_PORT, maximum=65535)
            else:
                host, ai_port = local_ai_address(url)
            timeout_ms = positive_integer("QA_AI_TIMEOUT_MS", DEFAULT_AI_TIMEOUT_MS, maximum=60000)
            connect_timeout_ms = positive_integer("QA_AI_CONNECT_TIMEOUT_MS", DEFAULT_AI_CONNECT_TIMEOUT_MS,
                                                  maximum=60000)
        trace_directory = os.environ.get("QA_OTLP_DIR")
        additional_directory = os.environ.get("QA_ADDITIONAL_DEMOS_DIR")
        return cls(
            port=port,
            db_path=Path(os.getenv("QA_DB_PATH", BACKEND / ".qa-relay/events.sqlite3")),
            evidence_dir=Path(os.getenv("QA_EVIDENCE_DIR", EXAMPLES / "evidence")),
            ai_host=host,
            ai_port=ai_port,
            ai_timeout=timeout_ms / 1000,
            ai_connect_timeout=connect_timeout_ms / 1000,
            otlp_dir=Path(trace_directory) if trace_directory else None,
            ai_enabled=ai_enabled,
            additional_demos_dir=Path(additional_directory) if additional_directory else None,
        )


def positive_integer(key, default, maximum):
    raw = os.getenv(key, str(default))
    if raw.isascii() and raw.isdecimal():
        value = int(raw)
        if 1 <= value <= maximum:
            return value
    raise ValueError(f"{key} 값은 1–{maximum} 범위의 정수여야 합니다.")


def local_ai_address(url):
    try:
        address = urlsplit(url)
        host = LOOPBACK if address.hostname == "localhost" else address.hostname
        is_loopback = host is not None and ipaddress.ip_address(host).is_loopback
        port = address.port if address.port is not None else 80
    except ValueError:
        raise ValueError("QA_AI_URL의 호스트와 포트 형식을 확인하세요.") from None
    if (
        address.scheme == "http"
        and is_loopback
        and port > 0
        and address.username is None
        and not address.query
        and not address.fragment
        and address.path.rstrip("/") in ("", "/v1/summaries")
    ):
        return host, port
    raise ValueError("QA_AI_URL에는 로컬 데모 AI의 루프백 HTTP 주소를 지정하세요.")
