import stat

from .wire_format import InvalidDocument, decode_json, require_fields, require_version, validate_event, validate_pr


def load_local_demos(default_path, additional_dir):
    default = read_demo(default_path)
    extras = []
    if additional_dir is not None:
        # iterdir는 지정한 폴더를 열 수 없으면 오류를 내므로 빈 데모 목록과 구별할 수 있다.
        for path in additional_dir.iterdir():
            if path.match("*.json"):
                mode = path.lstat().st_mode
                if stat.S_ISREG(mode):
                    extras.append(read_demo(path))
                elif not stat.S_ISDIR(mode):
                    raise InvalidDocument(f"{path.name}: 로컬 데모는 일반 파일이어야 합니다.")

    demos = {}
    event_owners = {}
    positions = set()
    for demo in [default, *sorted(extras, key=lambda item: item["pr"]["number"])]:
        number = demo["pr"]["number"]
        if number in demos:
            raise InvalidDocument(f"로컬 데모 PR 번호 {number}가 중복됩니다.")
        demos[number] = demo
        for group in ("initialEvents", "rerunEvents"):
            for event in demo[group]:
                event_id = event["eventId"]
                position = (number, event["headSha"], event["checkId"], event["attempt"], event["sequence"])
                if event_id in event_owners:
                    raise InvalidDocument(f"PR {number}: 로컬 데모 이벤트 ID {event_id}가 중복됩니다.")
                if position in positions:
                    raise InvalidDocument(f"PR {number}: 이벤트 {event_id}의 검사 시도와 순번이 중복됩니다.")
                event_owners[event_id] = number
                positions.add(position)
    return demos, event_owners


def read_demo(path):
    try:
        demo = decode_json(path.read_bytes())
        require_fields(demo, "LocalDemo")
        require_version(demo)
        pr = validate_pr(demo["pr"])
        for group in ("initialEvents", "rerunEvents"):
            if not isinstance(demo[group], list):
                raise InvalidDocument(f"{group}는 배열이어야 합니다.")
            for event in demo[group]:
                validate_event(event)
                if event["prNumber"] != pr["number"]:
                    raise InvalidDocument(f"{group} 이벤트의 PR 번호가 설정과 일치해야 합니다.")
        return demo
    except InvalidDocument as error:
        raise InvalidDocument(f"{path.name}: {error}") from error
