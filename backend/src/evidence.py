import stat
from pathlib import PureWindowsPath

from .release_policy import EvidenceIssue
from .wire_format import InvalidDocument, decode_json, is_identifier, validate_evidence


def read_evidence(directory, evidence_id):
    if not is_identifier(evidence_id):
        raise InvalidDocument("증빙 ID 형식을 확인하세요.")
    filename = evidence_id + ".json"
    if PureWindowsPath(filename).is_reserved():
        return EvidenceIssue.MISSING
    path = directory / filename
    try:
        # 원본 폴더 안의 일반 파일만 읽어 다른 위치를 가리키는 링크를 따르지 않는다.
        if not stat.S_ISREG(path.lstat().st_mode):
            return EvidenceIssue.INVALID
        source = validate_evidence(decode_json(path.read_bytes()))
    except FileNotFoundError:
        return EvidenceIssue.MISSING
    except OSError:
        return EvidenceIssue.UNREADABLE
    except InvalidDocument:
        return EvidenceIssue.INVALID
    if source["id"] != evidence_id:
        return EvidenceIssue.INVALID
    return source
