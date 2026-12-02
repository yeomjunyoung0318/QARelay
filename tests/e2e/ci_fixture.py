"""지정한 제품 파일을 읽고 로컬 계약 검증용 커밋을 재현한다."""

import os
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[2]


def frozen_tree(destination, target, *paths):
    if not re.fullmatch("[0-9a-f]{7,40}", target):
        raise ValueError("검증할 커밋 SHA가 필요합니다.")
    sha = subprocess.check_output(["git", "rev-parse", "--verify", target + "^{commit}"], cwd=ROOT, text=True).strip()
    archive = destination / "tree.zip"
    subprocess.run(["git", "archive", "--format=zip", "-o", str(archive), sha, *paths], cwd=ROOT, check=True)
    with ZipFile(archive) as snapshot:
        snapshot.extractall(destination)
    return sha


def commit_contract_fixture(repo, message):
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GITHUB_ACTIONS="false",
               GIT_AUTHOR_NAME="QA Fixture", GIT_AUTHOR_EMAIL="fixture@example.invalid",
               GIT_COMMITTER_NAME="QA Fixture", GIT_COMMITTER_EMAIL="fixture@example.invalid",
               GIT_AUTHOR_DATE="2000-01-01T00:00:00Z", GIT_COMMITTER_DATE="2000-01-01T00:00:00Z",
               PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1", QA_FIXTURE_LEDGER=str(repo / "observations.jsonl"))
    for args in (["init", "-q", "--template=", "--object-format=sha1"], ["config", "core.autocrlf", "false"],
                 ["add", "--", "contracts"], ["commit", "-qm", message]):
        subprocess.run(["git", *args], cwd=repo, env=env, check=True)
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, env=env, text=True).strip()
    return sha, env
