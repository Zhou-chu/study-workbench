"""Bounded verification shared by NotebookLM workers and downloads."""

import hashlib
from pathlib import Path
from typing import BinaryIO


def matches_artifact_content(source: BinaryIO, byte_size: int, sha256: str) -> bool:
    if type(byte_size) is not int or byte_size < 0:
        return False
    digest = hashlib.sha256()
    remaining = byte_size
    while remaining:
        chunk = source.read(min(remaining, 1024 * 1024))
        if not chunk:
            return False
        remaining -= len(chunk)
        digest.update(chunk)
    return not source.read(1) and digest.hexdigest() == sha256


def matches_artifact_file(path: Path, byte_size: int, sha256: str) -> bool:
    if type(byte_size) is not int or byte_size < 0 or path.stat().st_size != byte_size:
        return False
    with path.open("rb") as source:
        return matches_artifact_content(source, byte_size, sha256)
