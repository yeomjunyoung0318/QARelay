"""검증된 로컬 CI 원본을 설치하고 루프백 백엔드에 대응 이벤트를 제출한다."""

import argparse
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from ci_bundle import InvalidBundle, decode, directory, load_bundle, read_bytes


class SourceConflict(Exception):
    pass


class SubmissionError(Exception):
    pass


def same_source(existing, expected):
    # Python의 True == 1 규칙을 JSON 원본 비교에 적용하지 않는다.
    return existing == expected and all(isinstance(existing[key], bool) == isinstance(value, bool)
                                        for key, value in expected.items())


def install_source(directory_path, bundle):
    destination = directory_path / (bundle.source["id"] + ".json")
    descriptor, name = tempfile.mkstemp(dir=directory_path, prefix=".import-", suffix=".tmp")
    stage = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(bundle.source_bytes)
            handle.flush()
            os.fsync(handle.fileno())
        try:
            # Windows rename과 동일 볼륨 hard link는 기존 이름을 교체하지 않는다.
            if os.name == "nt":
                os.rename(stage, destination)
            else:
                os.link(stage, destination)
            return "installed"
        except FileExistsError:
            try:
                existing = decode(read_bytes(destination))
            except InvalidBundle as error:
                raise SourceConflict("같은 이름의 기존 원본을 보존했습니다.") from error
            if not same_source(existing, bundle.source):
                raise SourceConflict("같은 ID의 기존 원본이 달라 보존했습니다.")
            return "reused"
    finally:
        stage.unlink(missing_ok=True)


def submit(port, bundle):
    connection = HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        # 다른 원본 폴더를 지정했을 때 이벤트만 수락되고 보드는 보류되는 일을 방지한다.
        connection.request("GET", "/api/evidence/" + bundle.source["id"])
        source_response = connection.getresponse()
        if source_response.status != 200:
            raise SubmissionError(f"서비스 원본 조회 HTTP {source_response.status}. QA_EVIDENCE_DIR를 확인하세요.")
        visible_source = source_response.read(65537)
        if len(visible_source) > 65536 or not same_source(decode(visible_source), bundle.source):
            raise SubmissionError("백엔드에 보이는 원본이 다릅니다. QA_EVIDENCE_DIR를 확인하세요.")
        connection.request("POST", "/api/events", body=bundle.event_bytes,
                           headers={"Content-Type": "application/json; charset=utf-8"})
        response = connection.getresponse()
        expected = {201: "accepted", 200: "duplicate"}.get(response.status)
        if expected is None:
            raise SubmissionError(f"이벤트 API가 HTTP {response.status}로 응답했습니다.")
        body = response.read(65537)
        if len(body) > 65536:
            raise SubmissionError("이벤트 영수증이 너무 큽니다.")
        receipt = decode(body)
        if (receipt.keys() != {"schemaVersion", "eventId", "result"}
                or type(receipt["schemaVersion"]) is not int or receipt["schemaVersion"] != 1
                or receipt["eventId"] != bundle.event["eventId"] or receipt["result"] != expected):
            raise SubmissionError("HTTP 상태·이벤트 ID와 일치하는 v1 영수증을 받지 못했습니다.")
        return receipt
    except (OSError, HTTPException, InvalidBundle) as error:
        raise SubmissionError("로컬 이벤트 응답을 확인할 수 없습니다.") from error
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path, help="run.json과 event.json이 있는 로컬 폴더")
    parser.add_argument("--evidence-dir", required=True, type=Path, help="실행 중인 백엔드의 QA_EVIDENCE_DIR")
    parser.add_argument("--port", required=True, type=int, help="127.0.0.1의 백엔드 포트")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port 범위는 1~65535입니다.")
    report = {"publication": "unconfirmed"}
    try:
        bundle = load_bundle(args.bundle)
        target = directory(args.evidence_dir)
        report.update(eventId=bundle.event["eventId"], evidenceId=bundle.source["id"])
        report["source"] = install_source(target, bundle)
        receipt = submit(args.port, bundle)
        report.update(publication=receipt["result"], receipt=receipt)
        print(json.dumps(report))
        return 0
    except InvalidBundle as error:
        code, message = 2, str(error)
    except SourceConflict as error:
        code, message = 3, str(error)
    except SubmissionError as error:
        code, message = 4, str(error)
    except (OSError, subprocess.TimeoutExpired) as error:
        code, message = 1, f"로컬 파일 또는 검사 환경을 확인하세요 ({type(error).__name__})."
    print(json.dumps(dict(report, error=message)), file=sys.stderr)
    return code


if __name__ == "__main__":
    sys.exit(main())
