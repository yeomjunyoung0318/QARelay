import sqlite3
import sys

from src.http_api import RelayHTTPServer
from src.ingest.event_store import EventConflict
from src.relay import Relay
from src.settings import LOOPBACK, Settings


def main():
    settings = Settings.from_env()
    relay = Relay(settings)
    with RelayHTTPServer(relay) as server:
        print(f"QA Relay backend http://{LOOPBACK}:{settings.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error, EventConflict) as error:
        sys.exit(f"백엔드 시작 실패 ({type(error).__name__}): {error}")
