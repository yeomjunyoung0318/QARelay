"""로컬 수집기의 세 JSON 문서를 읽고 같은 개별 검사 관찰인지 확인한다."""

import ctypes
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


class InvalidBundle(ValueError):
    pass


@dataclass(frozen=True)
class Bundle:
    event: dict
    source: dict
    event_bytes: bytes
    source_bytes: bytes


def require(condition, message):
    if not condition:
        raise InvalidBundle(message)


def directory(path):
    path = Path(os.path.abspath(path))
    if os.name == "nt":
        require(not path.drive.startswith("\\\\"), "로컬 드라이브 경로가 필요합니다.")
        require(ctypes.windll.kernel32.GetDriveTypeW(path.anchor) != 4, "네트워크 드라이브는 사용할 수 없습니다.")
    for part in (*reversed(path.parents), path):
        check_object(part, stat.S_ISDIR)
    return path


def check_object(path, expected_type):
    info = path.lstat()
    reparse = getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    require(not reparse and expected_type(info.st_mode), "일반 로컬 디렉터리와 JSON 파일만 사용할 수 있습니다.")


def read_bytes(path):
    check_object(path, stat.S_ISREG)
    return path.read_bytes()


def decode(raw):
    def unique_fields(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, "JSON 필드가 중복됩니다.")
            result[key] = value
        return result

    def invalid_number(_):
        raise InvalidBundle("표준 JSON 숫자가 필요합니다.")

    try:
        value = json.loads(raw.decode("utf-8-sig"), parse_float=Decimal,
                           object_pairs_hook=unique_fields, parse_constant=invalid_number)
    except (ValueError, InvalidOperation, RecursionError) as error:
        raise InvalidBundle("유효한 UTF-8 JSON 객체가 필요합니다.") from error
    require(isinstance(value, dict), "JSON 객체가 필요합니다.")
    return value


def validate_shapes(event_bytes, source_bytes):
    # 원문 숫자를 문자열로 전달해 스키마 검증 전에 반올림·날짜 변환이 일어나지 않게 한다.
    documents = {"CheckEvent": event_bytes.decode("utf-8-sig"), "Evidence": source_bytes.decode("utf-8-sig")}
    script = Path(__file__).with_name("Test-BundleShapes.ps1")
    process = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-File", str(script)],
                             input=json.dumps(documents).encode("ascii"), capture_output=True, timeout=15)
    if process.returncode == 2:
        definition = process.stdout.decode("ascii", errors="replace").strip()
        raise InvalidBundle(f"{definition} v1 스키마와 일치하지 않습니다.")
    if process.returncode:
        raise OSError("PowerShell 7.5 이상의 계약 검증기를 실행할 수 없습니다.")


def validate_run(run):
    fields = {"origin", "runId", "headSha", "platform", "durationMs", "counts", "status", "eventId", "evidenceId"}
    require(run.keys() == fields, "run.json의 필드를 확인하세요.")
    require(run["origin"] == "local", "로컬 수집기의 실행 기록이 필요합니다.")
    run_id = run["runId"]
    require(isinstance(run_id, str) and re.fullmatch(r"[0-9a-f]{32}", run_id), "수집기 runId가 올바르지 않습니다.")
    require(run["eventId"] == f"event-{run_id}" and run["evidenceId"] == f"ev-{run_id}",
            "실행 ID와 수집기의 이벤트·증빙 ID가 다릅니다.")
    require(isinstance(run["platform"], str) and run["platform"].strip(), "실행 플랫폼이 필요합니다.")
    require(type(run["durationMs"]) is int and run["durationMs"] >= 0, "실행 시간은 음수가 아닌 정수여야 합니다.")
    counts = run["counts"]
    if counts is not None:
        require(isinstance(counts, dict) and counts.keys() == {"passed", "failed", "skipped"}
                and all(type(n) is int and n >= 0 for n in counts.values()), "개별 검사 집계 형식이 다릅니다.")
    if run["status"] == "passed":
        require(counts and counts["passed"] > 0 and counts["failed"] == counts["skipped"] == 0,
                "통과 기록과 개별 검사 집계가 다릅니다.")
    if run["status"] == "failed":
        require(counts and counts["failed"] > 0, "실패 기록에 실패한 개별 검사가 없습니다.")


def validate_observation_values(event, source):
    # Test-Json은 긴 소수를 반올림할 수 있고 정규식의 $는 마지막 개행 직전에도 일치한다.
    require(event["schemaVersion"] == source["schemaVersion"] == 1, "정확한 스키마 버전 1이 필요합니다.")
    for field in ("prNumber", "attempt", "sequence"):
        value = event[field]
        if isinstance(value, Decimal):
            limit = sys.get_int_max_str_digits() or sys.int_info.default_max_str_digits
            require(value.adjusted() < limit and value == value.to_integral_value(),
                    f"{field}에 정확한 양의 정수가 필요합니다.")
        require(value >= 1, f"{field}에 양의 정수가 필요합니다.")
    for field in ("headSha", "observedAt"):
        require(not event[field].endswith("\n"), f"{field} 끝에 줄바꿈이 있습니다.")


def load_bundle(path):
    root = directory(path)
    run = decode(read_bytes(root / "run.json"))
    validate_run(run)
    event_bytes = read_bytes(root / "event.json")
    require(len(event_bytes) <= 65536, "이벤트가 백엔드 본문 한도 64 KiB를 넘습니다.")
    event = decode(event_bytes)
    for field in ("eventId", "evidenceId", "headSha", "status"):
        require(event.get(field) == run[field], f"run.json과 event.json의 {field}가 다릅니다.")
    source_bytes = read_bytes(directory(root / "evidence") / (run["evidenceId"] + ".json"))
    source = decode(source_bytes)
    validate_shapes(event_bytes, source_bytes)
    require(source["id"] == run["evidenceId"], "원본 ID가 실행 기록과 다릅니다.")
    require(source["kind"] == "check_result", "개별 검사 원본이 필요합니다.")
    require(event["checkId"] == "contracts", "이 로컬 수집기가 실행한 검사는 contracts입니다.")
    for field in ("prNumber", "headSha", "checkId", "attempt", "sequence", "status"):
        require(event[field] == source[field], f"이벤트와 원본의 {field}가 다릅니다.")
    validate_observation_values(event, source)
    try:
        event_time = datetime.fromisoformat(event["observedAt"])
        source_time = datetime.fromisoformat(source["observedAt"])
    except ValueError as error:
        raise InvalidBundle("실제 UTC 관찰 시각이 필요합니다.") from error
    require(event_time == source_time, "이벤트와 원본의 observedAt이 다른 UTC 시각입니다.")
    if event["status"] in ("passed", "failed"):
        require(source["executed"] is True, "개별 검사 집계와 원본의 실행 여부가 다릅니다.")
    return Bundle(event, source, event_bytes, source_bytes)
