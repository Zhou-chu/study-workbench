#!/usr/bin/env bash
# Install from the lock without implicit source builds. Isolate the two
# source-only packages from the runtime dependency installation.
set -euo pipefail
runtime="${1:-.venv}"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
mkdir "$work"/{source,wheels,home}
cat > "$work/build-requirements.txt" <<'REQUIREMENTS'
pip==26.3.1 --hash=sha256:5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb
setuptools==80.9.0 --hash=sha256:062d34222ad13e0cc312a4c02d73f059e86a4acbfbdea8f8f76b28c99f306922
wheel==0.45.1 --hash=sha256:708e7481cc80179af0e556bbf0cc00b8444c7321e2700b8d8580231d13017248
REQUIREMENTS

python3 -I - "$work/source" <<'PY'
import hashlib
import pathlib
import sys
import tomllib
import urllib.parse
import urllib.request

allowed = {
    "langdetect": ("1.0.9", "cbc1fef89f8d062739774bd51eda3da3274006b3661d199c2655f6b3f6d605a0"),
    "odfpy": ("1.4.1", "db766a6e59c5103212f3cc92ec8dd50a0f3a02790233ed0b52148b70d3c438ec"),
}
limit = 5_000_000
dest = pathlib.Path(sys.argv[1])
packages = tomllib.loads(pathlib.Path("uv.lock").read_text())["package"]

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        raise ValueError("Unexpected redirect fetching locked source package")

opener = urllib.request.build_opener(NoRedirect)
for name, (version, digest) in allowed.items():
    package, = [package for package in packages if package["name"] == name]
    source = package["sdist"]
    filename = f"{name}-{version}.tar.gz"
    url = urllib.parse.urlsplit(source["url"])
    if (package["version"] != version or source["hash"] != f"sha256:{digest}"
        or url.scheme != "https" or url.netloc != "files.pythonhosted.org"
        or url.query or url.fragment or pathlib.PurePosixPath(url.path).name != filename):
        raise ValueError(f"Source lock for {name} changed; review the allowlist")
    with opener.open(source["url"], timeout=30) as response:
        data = response.read(limit + 1)
    if len(data) > limit or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Invalid locked source artifact for {name}")
    (dest / filename).write_bytes(data)
PY

uv venv --python 3.12 "$work/build"
uv pip sync --python "$work/build/bin/python" --no-build --require-hashes "$work/build-requirements.txt"
env -i PATH="$PATH" HOME="$work/home" LANG=C.UTF-8 SOURCE_DATE_EPOCH=1700000000 \
    PYTHONHASHSEED=0 PIP_NO_INDEX=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    "$work/build/bin/python" -m pip wheel --no-deps --no-build-isolation \
    --wheel-dir "$work/wheels" "$work/source/"*.tar.gz

uv export --locked --dev --no-emit-project --no-emit-package langdetect \
    --no-emit-package odfpy --output-file "$work/runtime.txt" >/dev/null
uv venv --python 3.12 "$runtime"
uv pip sync --python "$runtime/bin/python" --no-build --require-hashes "$work/runtime.txt"
uv pip install --python "$runtime/bin/python" --no-build --no-deps --no-index "$work/wheels/"*.whl
uv pip check --python "$runtime/bin/python"
