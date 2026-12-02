import json
import re
import sys
from datetime import datetime
from decimal import Decimal, InvalidOperation

from .settings import CONTRACTS


DEFINITIONS = json.loads((CONTRACTS / "v1.schema.json").read_text(encoding="utf-8"))["$defs"]
IDENTIFIER = re.compile(DEFINITIONS["Identifier"]["pattern"])
SHA = re.compile(DEFINITIONS["Sha"]["pattern"])
UTC_TIME = re.compile(DEFINITIONS["UtcTime"]["pattern"])
TARGET_LINE = re.compile(r"데모 요약 · PR #(\S+) · SHA (\S+) · (\S+)")
REVIEW_LINE_PREFIX = "백엔드 판정 · "
REVIEW_LABELS = {"on_hold": "검토 보류", "reviewable": "검토 가능"}
CITATION = re.compile(r"\[([^\[\]]+)\]")
CHECK_LINE_PREFIX = re.compile(r"(?:필수|선택)\s+검사\s+([^\s·]+)\s*·")
STATUS_BY_DEMO_LABEL = {
    "통과": "passed",
    "실패": "failed",
    "건너뜀": "skipped",
    "미실행": "not_run",
    "환경 차단": "environment_blocked",
    "결과 대기 중": "pending",
    "결과를 알 수 없음": "unknown",
}


class InvalidDocument(ValueError):
    pass


def decode_json(raw: bytes):
    def unique_fields(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise InvalidDocument("JSON 필드가 중복됩니다.")
            result[key] = value
        return result

    def invalid_number(_value):
        raise InvalidDocument("JSON 숫자 형식이 올바르지 않습니다.")

    try:
        return json.loads(
            raw.decode("utf-8-sig"), object_pairs_hook=unique_fields,
            parse_constant=invalid_number, parse_float=Decimal,
        )
    except (ValueError, InvalidOperation, RecursionError) as error:
        raise InvalidDocument("UTF-8 JSON 형식을 확인하세요.") from error


def validate_event(event):
    require_fields(event, "CheckEvent")
    validate_observation(event)
    if not is_identifier(event["eventId"]):
        raise InvalidDocument("eventId 형식을 확인하세요.")
    if event["evidenceId"] is not None and not is_identifier(event["evidenceId"]):
        raise InvalidDocument("evidenceId 형식을 확인하세요.")
    return event


def expected_rerun_sha(body):
    if not isinstance(body, dict) or body.keys() - DEFINITIONS["DemoRerunRequest"]["properties"].keys():
        raise InvalidDocument("재실행 본문에는 expectedHeadSha만 지정할 수 있습니다.")
    if "expectedHeadSha" in body and not is_sha(body["expectedHeadSha"]):
        raise InvalidDocument("expectedHeadSha에는 40자리 소문자 SHA가 필요합니다.")
    return body.get("expectedHeadSha")


def validate_pr(pr):
    require_fields(pr, "PullRequest")
    pr["number"] = positive_json_integer(pr["number"])
    if not isinstance(pr["title"], str) or not pr["title"]:
        raise InvalidDocument("PR 제목이 필요합니다.")
    if not is_sha(pr["headSha"]):
        raise InvalidDocument("PR 설정에는 전체 소문자 SHA가 필요합니다.")
    checks = pr["requiredChecks"]
    if not isinstance(checks, list) or not checks or not all(is_identifier(check) for check in checks):
        raise InvalidDocument("PR 설정에 필수 검사 ID가 필요합니다.")
    if len(checks) != len(set(checks)):
        raise InvalidDocument("PR 필수 검사 ID가 중복됩니다.")
    return pr


def validate_evidence(source):
    require_fields(source, "Evidence")
    validate_observation(source)
    rules = DEFINITIONS["Evidence"]["properties"]
    if not is_identifier(source["id"]) or source["kind"] not in rules["kind"]["enum"]:
        raise InvalidDocument("원본 ID 또는 종류가 올바르지 않습니다.")
    if source["executed"] is not None and type(source["executed"]) is not bool:
        raise InvalidDocument("원본의 실행 여부가 올바르지 않습니다.")
    if not isinstance(source["message"], str) or len(source["message"]) > rules["message"]["maxLength"]:
        raise InvalidDocument("원본 설명 형식을 확인하세요.")
    return source


def validate_summary(result, allowed_ids, review_state, *, evidence_by_check=None, status_by_check=None, prepared=None):
    require_fields(result, "SummaryOutput")
    require_version(result)
    if result["mode"] != "demo" or not isinstance(result["summary"], str) or not result["summary"]:
        raise InvalidDocument("데모 요약 형식을 확인하세요.")
    for field in ("unresolved", "nextSteps"):
        values = result[field]
        if not isinstance(values, list) or not all(isinstance(item, str) and item for item in values):
            raise InvalidDocument("요약 목록 형식을 확인하세요.")
    ids = result["evidenceIds"]
    if not isinstance(ids, list) or not all(is_identifier(item) and item in allowed_ids for item in ids):
        raise InvalidDocument("요약의 증빙 ID를 확인할 수 없습니다.")
    declared_ids = set(ids)
    if len(ids) != len(declared_ids):
        raise InvalidDocument("요약의 증빙 ID가 중복됩니다.")
    text = "\n".join([result["summary"], *result["unresolved"], *result["nextSteps"]])
    citations = CITATION.findall(text)
    if not declared_ids.issuperset(citations):
        raise InvalidDocument("요약 문장이 evidenceIds에 없는 증빙을 인용합니다.")
    expected_line = REVIEW_LINE_PREFIX + REVIEW_LABELS[review_state]
    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if prepared is not None:
            validate_target_line(line, prepared)
        if line.startswith(REVIEW_LINE_PREFIX) and line != expected_line:
            raise InvalidDocument("요약의 판정 문구가 백엔드 판정과 다릅니다.")
        check = CHECK_LINE_PREFIX.match(line)
        if not check or not is_identifier(check[1]):
            continue
        check_id = check[1]
        if evidence_by_check is not None:
            expected_id = evidence_by_check.get(check_id)
            if any(citation != expected_id for citation in CITATION.findall(line)):
                raise InvalidDocument("요약이 해당 검사의 현재 원본과 다른 증빙을 인용합니다.")
        if status_by_check is not None:
            stated = stated_check_status(line[check.end():])
            if stated is not None and stated != status_by_check.get(check_id):
                raise InvalidDocument("요약의 검사 결과가 해당 검사의 현재 상태와 다릅니다.")
    return result


def validate_target_line(line, prepared):
    match = TARGET_LINE.fullmatch(line)
    if match is None:
        return
    number, sha, stamp = match.groups()
    if (
        number.lstrip("0") != str(prepared["prNumber"])
        or sha != prepared["headSha"]
        or utc_instant(stamp) != utc_instant(prepared["reviewedAt"])
    ):
        raise InvalidDocument("요약의 대상 PR, SHA 또는 판정 기준 시각이 요청과 다릅니다.")


def stated_check_status(description):
    label, opening_bracket, remainder = description.partition("[")
    if CITATION.sub("", opening_bracket + remainder).strip():
        return None
    return STATUS_BY_DEMO_LABEL.get(label.strip())


def require_fields(value, name):
    if not isinstance(value, dict) or value.keys() != set(DEFINITIONS[name]["required"]):
        raise InvalidDocument(f"{name}의 필수 필드와 허용 필드를 확인하세요.")


def is_identifier(value):
    return isinstance(value, str) and IDENTIFIER.fullmatch(value) is not None


def is_sha(value):
    return isinstance(value, str) and SHA.fullmatch(value) is not None


def positive_json_integer(value):
    # JSON Schema의 integer에는 1.0처럼 정수값을 나타내는 표기도 포함된다.
    if isinstance(value, Decimal) and value == value.to_integral_value():
        digit_limit = sys.get_int_max_str_digits() or sys.int_info.default_max_str_digits
        if value.adjusted() < digit_limit:
            value = int(value)
    if type(value) is not int or value < 1:
        raise InvalidDocument("양의 정수가 필요합니다.")
    return value


def require_version(record):
    record["schemaVersion"] = positive_json_integer(record["schemaVersion"])
    if record["schemaVersion"] != 1:
        raise InvalidDocument("지원하는 schemaVersion은 1입니다.")


def validate_observation(record):
    require_version(record)
    for field in ("prNumber", "attempt", "sequence"):
        record[field] = positive_json_integer(record[field])
    if not is_identifier(record["checkId"]):
        raise InvalidDocument("checkId 형식을 확인하세요.")
    if not is_sha(record["headSha"]):
        raise InvalidDocument("전체 소문자 SHA가 필요합니다.")
    if record["status"] not in DEFINITIONS["Status"]["enum"]:
        raise InvalidDocument("검사 상태가 올바르지 않습니다.")
    utc_instant(record["observedAt"])


def utc_instant(stamp):
    if not isinstance(stamp, str) or not UTC_TIME.fullmatch(stamp):
        raise InvalidDocument("UTC 관찰 시각이 필요합니다.")
    try:
        return datetime.fromisoformat(stamp)
    except ValueError as error:
        raise InvalidDocument("유효한 UTC 관찰 시각이 필요합니다.") from error
