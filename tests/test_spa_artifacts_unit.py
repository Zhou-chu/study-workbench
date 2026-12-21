"""Artifact integrity decisions with file and Git I/O isolated."""

import hashlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest
from spa_artifact_check_support import checker


def test_canonical_and_safe_paths():
    check = checker()
    assert check.digest({"a": 1, "b": 2}) == check.digest({"b": 2, "a": 1})
    for path in (
        "../private",
        "/abs",
        "a//b",
        "a/./b",
        "a\\b",
        ".env",
        "secrets/token",
        "node_modules/x",
        "x.pem",
    ):
        try:
            check.safe_path(path)
        except ValueError:
            pass
        else:
            raise AssertionError("Unsafe path accepted")


@pytest.fixture
def artifact_boundary(monkeypatch, request):
    check = checker()
    root = Path("assembled")
    contract = Path("workspace-contract.json")
    slot = "release-notebook-1234"
    commit = "1" * 40
    kind = getattr(request, "param", "web")
    contract_bytes = b'{"contract":"workspace-view-v1"}\n'
    authored = [
        {
            "path": "apps/web/src/main.ts",
            "size": 21,
            "mode": "0644",
            "sha256": hashlib.sha256(b"authored web entry").hexdigest(),
        }
    ]
    identity = {
        "source_commit": commit,
        "authored_digest": check.digest(authored),
        "contract_digest": hashlib.sha256(contract_bytes).hexdigest(),
        "ui_transport_protocol": 1,
        "supported_contracts": ["workspace-view-v1"],
        "release_slot": slot,
    }

    def json_bytes(value):
        return (check.canonical(value) + "\n").encode()

    contents = {
        contract: contract_bytes,
        root / "artifact-identity.json": json_bytes(identity),
    }
    if kind == "bff":
        contents.update(
            {
                root / "cli.js": b"import './server.js';",
                root / "package.json": json_bytes({"type": "module", "private": True}),
                root
                / "server.js": b"import * as http from 'node:http'; export const server = http.createServer();",
            }
        )
    else:
        contents.update(
            {
                root / "assets/app.js": (
                    "export const releaseIdentity = " + check.canonical(identity)
                ).encode(),
                root
                / "index.html": f'<script type="module" src="/_spa/releases/{slot}/assets/app.js"></script>'.encode(),
            }
        )
    assets: list[dict[str, object]] = [
        {
            "path": p.relative_to(root).as_posix(),
            "size": len(data),
            "mode": "0644",
            "sha256": hashlib.sha256(data).hexdigest(),
        }
        for p, data in sorted(contents.items())
        if p.is_relative_to(root)
    ]
    association = {
        "schema_version": "spa-inventory-v1",
        "kind": kind,
        "release_slot": slot,
        "authored": authored,
        "assets": assets,
    }
    manifest = {
        **{key: value for key, value in identity.items() if key != "release_slot"},
        "schema_version": "spa-artifact-v1",
        "asset_digest": check.digest(association["assets"]),
    }
    files = {
        root / "artifact-identity.json": identity.copy(),
        root / "artifact-inventory.json": association,
        root / "spa-artifact-manifest.json": manifest,
    }
    rows = [row.copy() for row in assets]
    git = Mock(side_effect=lambda *args: "" if args[0] == "status" else commit)
    source_inventory = Mock(return_value=[row.copy() for row in authored])
    if kind == "bff":
        files[root / "package.json"] = {"type": "module", "private": True}
    parser = Mock(
        side_effect=lambda *_args, **options: SimpleNamespace(
            stdout='["./server.js"]'
            if "server.js" in options["input"]
            else '["node:http"]'
        )
    )
    monkeypatch.setattr(check.subprocess, "run", parser)
    monkeypatch.setattr(check, "load_json", lambda path: files[path])
    monkeypatch.setattr(check, "read_file", lambda path: (contents[path], "0644"))
    monkeypatch.setattr(check, "inventory", lambda path: rows)
    monkeypatch.setattr(check, "git", git)
    monkeypatch.setattr(check, "source_inventory", source_inventory)
    return SimpleNamespace(
        check=check,
        root=root,
        kind=kind,
        contract=contract,
        commit=commit,
        manifest=manifest,
        association=association,
        identity=files[root / "artifact-identity.json"],
        contents=contents,
        files=files,
        parser=parser,
        rows=rows,
        git=git,
        source_inventory=source_inventory,
        verify=lambda **kwargs: check.verify(root, kind, contract, **kwargs),
    )


def replace_artifact_payload(a, relative, value):
    """Model an internally hashed bundle from the wrong release."""
    a.contents[a.root / relative] = value
    for item in (*a.rows, *a.association["assets"]):
        if item["path"] == relative:
            item.update(size=len(value), sha256=hashlib.sha256(value).hexdigest())
    a.manifest["asset_digest"] = a.check.digest(a.association["assets"])


def test_verified_web_release_pins_source_contract_and_bundle_identity(
    artifact_boundary,
):
    a = artifact_boundary
    assert a.verify() == a.manifest
    assert a.git.call_args_list == [
        call("status", "--porcelain", "--untracked-files=all"),
        call("rev-parse", "HEAD"),
    ]
    a.source_inventory.assert_called_once_with("web")


def test_relocated_web_release_without_source_does_not_query_git(artifact_boundary):
    a = artifact_boundary
    assert a.verify(source=False) == a.manifest
    a.git.assert_not_called()
    a.source_inventory.assert_not_called()


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ("transport", "Malformed manifest"),
        ("kind", "Malformed association"),
        ("payload", "Missing, extra or changed payload bytes"),
        ("identity", "Immutable association mismatch"),
        ("contract", "Wrong contract"),
        ("source-revision", "Wrong or dirty source"),
        ("source-dirty", "Wrong or dirty source"),
        ("source-inventory", "Wrong or dirty source"),
        ("index-reference", "Index association mismatch"),
        ("bundle-identity", "Executable association missing"),
    ],
)
def test_web_release_rejects_stale_build_outputs_and_contracts(
    artifact_boundary, change, reason
):
    a = artifact_boundary
    if change == "transport":
        a.manifest["ui_transport_protocol"] = 2
    elif change == "kind":
        a.association["kind"] = "bff"
    elif change == "payload":
        a.rows[1]["size"] += 1
    elif change == "identity":
        a.identity["source_commit"] = "2" * 40
    elif change == "contract":
        a.contents[a.contract] = b'{"contract":"workspace-view-v2"}\n'
    elif change == "source-revision":
        a.git.side_effect = ["", "2" * 40]
    elif change == "source-dirty":
        a.git.side_effect = [" M apps/web/src/main.ts"]
    elif change == "source-inventory":
        a.source_inventory.return_value = []
    elif change == "index-reference":
        replace_artifact_payload(
            a,
            "index.html",
            b'<script type="module" src="/_spa/releases/previous-release/assets/app.js"></script>',
        )
    elif change == "bundle-identity":
        replace_artifact_payload(
            a, "assets/app.js", b"export const releaseIdentity = 'previous-release';"
        )
    with pytest.raises(ValueError, match=reason):
        a.verify()


@pytest.mark.parametrize("artifact_boundary", ["bff"], indirect=True)
def test_verified_bff_checks_only_its_packaged_module_closure(artifact_boundary):
    a = artifact_boundary
    assert a.verify() == a.manifest
    a.source_inventory.assert_called_once_with("bff")
    assert {request.kwargs["input"] for request in a.parser.call_args_list} == {
        a.contents[a.root / "cli.js"].decode(),
        a.contents[a.root / "server.js"].decode(),
    }


@pytest.mark.parametrize("artifact_boundary", ["bff"], indirect=True)
def test_bff_wrong_module_metadata_stops_before_parsing(artifact_boundary):
    a = artifact_boundary
    a.files[a.root / "package.json"]["type"] = "commonjs"
    with pytest.raises(ValueError, match="BFF runtime metadata missing"):
        a.verify()
    a.parser.assert_not_called()


@pytest.mark.parametrize("artifact_boundary", ["bff"], indirect=True)
def test_bff_reports_a_missing_bundled_module(artifact_boundary):
    a = artifact_boundary
    a.parser.side_effect = None
    a.parser.return_value = SimpleNamespace(stdout='["./worker.js"]')
    with pytest.raises(ValueError, match="External/missing BFF dependency"):
        a.verify()


@pytest.mark.parametrize("kind", ["web", "bff"])
def test_source_inventory_hashes_only_checked_in_inputs_for_the_selected_runtime(
    monkeypatch, kind
):
    check = checker()
    app = "apps/" + kind
    authored = f"{app}/src/main.ts"
    contents = {
        ".dockerignore": (b"node_modules\n", "0644"),
        authored: (b"export const build = 'notebook';\n", "0755"),
    }
    git = Mock(return_value=f"{authored}\0{app}/dist/ignored.js\0.dockerignore\0")
    read = Mock(side_effect=lambda path, **_: contents[path.as_posix()])
    monkeypatch.setattr(check, "git", git)
    monkeypatch.setattr(check, "read_file", read)
    monkeypatch.setattr(check, "ROOT", Path("."))
    rows = check.source_inventory(kind)

    assert rows == [
        {
            "path": path,
            "size": len(data),
            "mode": mode,
            "sha256": hashlib.sha256(data).hexdigest(),
        }
        for path, (data, mode) in sorted(contents.items())
    ]
    assert read.call_args_list == [
        call(Path(".dockerignore"), scan=False),
        call(Path(authored), scan=False),
    ]
    paths = git.call_args.args
    assert paths[:3] == ("ls-files", "-z", "--")
    assert "contracts/v1/openapi.json" in paths and app in paths
    assert "scripts/coverage-trusted-git.mjs" in paths
    assert "scripts/coverage-git-provision.mjs" in paths
    assert ("packages/session-core/src/index.ts" in paths) is (kind == "bff")
    assert ("packages/session-core/src/proxy-route-policy.ts" in paths) is (
        kind == "bff"
    )
    for dependency in (
        "packages/domain",
        "packages/turn-core",
        "packages/web-transport",
        "frontend/src/lib/locales",
    ):
        assert (dependency in paths) is (kind == "web")


@pytest.mark.parametrize("result", ["match", "different", "unavailable"])
def test_cli_distinguishes_verified_build_bytes_from_runtime_acceptance(
    monkeypatch, capsys, result
):
    check = checker()

    def verify(path, kind, contract):
        if result == "unavailable" and kind == "bff":
            raise FileNotFoundError("internal build path must not escape")
        return {"source_commit": "1" * 40 if result == "match" else kind}

    verifier = Mock(side_effect=verify)
    monkeypatch.setattr(check, "verify", verifier)
    code = check.main(
        ["--web", "web-output", "--bff", "bff-output", "--contract", "contract.json"]
    )
    assert verifier.call_args_list == [
        call("web-output", "web", "contract.json"),
        call("bff-output", "bff", "contract.json"),
    ]
    output = capsys.readouterr().out
    if result == "match":
        assert code == 0
        assert output.startswith("PASS:")
        assert "Runtime/served bytes NOT_RUN." in output
    else:
        assert code == 1
        assert output == "FAIL: artifact/source/contract validation rejected\n"
