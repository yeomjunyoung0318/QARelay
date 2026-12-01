import json
import re
from datetime import datetime
from decimal import Decimal
from pathlib import Path


SCHEMA_PATH = Path(__file__).resolve().parents[3] / "contracts" / "v1.schema.json"
DEFINITIONS = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))["$defs"]
INPUT = DEFINITIONS["SummaryInput"]
OUTPUT = DEFINITIONS["SummaryOutput"]
CHECK = INPUT["properties"]["checks"]["items"]
VERSION = INPUT["properties"]["schemaVersion"]["const"]


def validate_input(request: dict) -> None:
    require_fields(request, INPUT, "요약 요청")
    if not is_integer(request["schemaVersion"]) or request["schemaVersion"] != VERSION:
        raise ValueError("schemaVersion이 지원하는 버전과 일치해야 합니다.")
    if not is_integer(request["prNumber"]) or request["prNumber"] < 1:
        raise ValueError("prNumber는 양의 정수여야 합니다.")
    require_pattern(request["headSha"], "Sha", "headSha")
    timestamp = request["reviewedAt"]
    require_pattern(timestamp, "UtcTime", "reviewedAt")
    try:
        datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("reviewedAt에 유효한 UTC 일시가 필요합니다.") from None
    if request["reviewState"] not in DEFINITIONS["ReviewState"]["enum"]:
        raise ValueError("reviewState가 계약에 없습니다.")
    if not isinstance(request["checks"], list):
        raise ValueError("checks는 배열이어야 합니다.")

    check_ids = set()
    evidence_ids = set()
    for index, check in enumerate(request["checks"]):
        location = f"checks[{index}]"
        require_fields(check, CHECK, location)
        require_unique_id(check["checkId"], check_ids, f"{location}.checkId")
        if not isinstance(check["required"], bool):
            raise ValueError(f"{location}.required는 불리언이어야 합니다.")
        if check["status"] not in DEFINITIONS["Status"]["enum"]:
            raise ValueError(f"{location}.status가 계약에 없습니다.")
        if check["evidenceId"] is not None:
            require_unique_id(check["evidenceId"], evidence_ids, f"{location}.evidenceId")


def validate_output(output: dict, request: dict) -> None:
    require_fields(output, OUTPUT, "요약 응답")
    if type(output["schemaVersion"]) is not int or output["schemaVersion"] != VERSION:
        raise ValueError("응답 버전이 일치하지 않습니다.")
    if output["mode"] != OUTPUT["properties"]["mode"]["const"] or not is_text(output["summary"]):
        raise ValueError("데모 표시와 요약 본문이 필요합니다.")
    for field in ("unresolved", "nextSteps"):
        if not isinstance(output[field], list) or not all(is_text(item) for item in output[field]):
            raise ValueError(f"응답 {field} 형식이 잘못되었습니다.")

    allowed = {check["evidenceId"] for check in request["checks"] if check["evidenceId"] is not None}
    cited = output["evidenceIds"]
    if not isinstance(cited, list) or not all(isinstance(item, str) and item in allowed for item in cited):
        raise ValueError("응답의 evidenceIds는 입력에서 제공한 근거만 인용할 수 있습니다.")
    if len(cited) != len(set(cited)):
        raise ValueError("응답에서 같은 근거를 중복 인용했습니다.")
    sections = [output["summary"], *output["unresolved"], *output["nextSteps"]]
    inline_citations = re.findall(r"\[([^\[\]]+)\]", "\n".join(sections))
    if not set(inline_citations).issubset(cited):
        raise ValueError("본문에서 인용한 근거가 evidenceIds에 없습니다.")


def require_fields(value, definition, location):
    if not isinstance(value, dict) or value.keys() != set(definition["required"]):
        raise ValueError(f"{location}의 필수 필드가 누락되었거나 계약 밖의 필드가 있습니다.")


def require_pattern(value, definition, location):
    if not isinstance(value, str) or not re.fullmatch(DEFINITIONS[definition]["pattern"], value):
        raise ValueError(f"{location} 형식이 계약과 일치하지 않습니다.")


def require_unique_id(value, seen, location):
    require_pattern(value, "Identifier", location)
    if value in seen:
        raise ValueError(f"{location}에 중복 ID가 있습니다.")
    seen.add(value)


def is_integer(value):
    # JSON Schema에서 1.0도 정수다. JSON의 true와 숫자 1은 서로 다른 값이다.
    return type(value) is int or isinstance(value, Decimal) and value == value.to_integral_value()


def is_text(value):
    return isinstance(value, str) and bool(value.strip())
