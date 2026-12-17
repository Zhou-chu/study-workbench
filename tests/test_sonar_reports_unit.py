from __future__ import annotations

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scripts.ci.sonar_reports import (
    PARTITION_ROOTS,
    ReportError,
    normalize_cobertura,
    normalize_lcov,
    prepare,
    tracked_files,
)

LCOV = b"TN:\nSF:src/index.ts\nFN:1,f\nFNDA:2,f\nDA:1,2\nBRDA:1,0,0,2\nLF:1\nLH:1\nend_of_record\n"
COBERTURA = b"""<coverage version="7.14.3" lines-valid="1" lines-covered="1"
 branches-valid="0" branches-covered="0"><sources><source>.</source></sources>
 <packages><package name="api"><classes><class name="test.py" filename="api/test.py">
 <lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>"""


class SonarReportsTests(unittest.TestCase):
    def test_workspace_and_root_relative_paths_preserve_all_counters(self) -> None:
        source = LCOV
        self.assertEqual(
            normalize_lcov("domain", source, {"packages/domain/src/index.ts"}),
            source.replace(b"SF:src/index.ts", b"SF:packages/domain/src/index.ts"),
        )
        root = source.replace(b"src/index.ts", b"scripts/x.mjs")
        self.assertEqual(normalize_lcov("node-tools", root, {"scripts/x.mjs"}), root)

    def test_domain_shared_runtime_path_keeps_all_coverage_counters(self) -> None:
        record = LCOV.replace(b"src/index.ts", b"../turn-core/src/index.mjs")
        canonical = "packages/turn-core/src/index.mjs"
        self.assertEqual(
            normalize_lcov("domain", record, {canonical}),
            record.replace(b"../turn-core/src/index.mjs", canonical.encode()),
        )
        for partition, tracked in (("domain", set()), ("web", {canonical})):
            with (
                self.subTest(partition=partition, tracked=tracked),
                self.assertRaises(ReportError),
            ):
                normalize_lcov(partition, record, tracked)

    def test_bff_shared_session_source_keeps_counters(self) -> None:
        alias = b"../../packages/session-core/src/index.ts"
        canonical = "packages/session-core/src/index.ts"
        record = LCOV.replace(b"src/index.ts", alias)
        self.assertEqual(
            normalize_lcov("bff", record, {canonical}),
            record.replace(alias, canonical.encode()),
        )

    def test_bff_shared_session_alias_requires_exact_path_and_owner(self) -> None:
        alias = b"../../packages/session-core/src/index.ts"
        canonical = "packages/session-core/src/index.ts"
        record = LCOV.replace(b"src/index.ts", alias)
        for partition, data, tracked in (
            ("bff", record, set()),
            ("web", record, {canonical}),
            ("bff", record + record, {canonical}),
            (
                "bff",
                record.replace(b"src/index.ts", b"src/../src/index.ts"),
                {canonical},
            ),
        ):
            with (
                self.subTest(partition=partition, data=data),
                self.assertRaises(ReportError),
            ):
                normalize_lcov(partition, data, tracked)

    def test_bff_shared_route_policy_is_counted_in_one_partition(self) -> None:
        alias = b"../../packages/session-core/src/proxy-route-policy.ts"
        name = "packages/session-core/src/proxy-route-policy.ts"
        lcov = LCOV.replace(b"src/index.ts", alias)
        self.assertEqual(
            normalize_lcov("bff", lcov, {name}), lcov.replace(alias, name.encode())
        )
        with self.assertRaises(ReportError):
            normalize_lcov("legacy-web", lcov, {name})

    def test_bad_lcov_is_rejected(self) -> None:
        for source in (
            b"",
            LCOV.replace(b"src/index.ts", b"../src/index.ts"),
            LCOV.replace(b"src/index.ts", b"/src/index.ts"),
            LCOV.replace(b"src/index.ts", b"src/unknown.ts"),
            LCOV + LCOV,
            LCOV.replace(b"DA:1,2", b"DA:bogus"),
            LCOV.removesuffix(b"end_of_record\n"),
        ):
            with self.subTest(source=source), self.assertRaises(ReportError):
                normalize_lcov("web", source, {"apps/web/src/index.ts"})

    def test_coverage_py_empty_and_dot_sources_are_one_root(self) -> None:
        source = COBERTURA.replace(
            b"<source>.</source>", b"<source/><source>.</source>"
        )
        normalized = normalize_cobertura(source, {"api/test.py"})
        self.assertEqual(normalized.count(b"<source>"), 1)
        self.assertIn(b"<source>.</source>", normalized)
        self.assertIn(b'<line number="1" hits="1"', normalized)

    def test_python_cobertura_is_not_junit(self) -> None:
        self.assertEqual(normalize_cobertura(COBERTURA, {"api/test.py"}), COBERTURA)
        for source in (
            b"<testsuites><testsuite name='pytest'/></testsuites>",
            COBERTURA.replace(b"api/test.py", b"unknown.py"),
            COBERTURA.replace(b"api/test.py", b"../api/test.py"),
            COBERTURA.replace(b"<source>.</source>", b"<source>/other</source>"),
            COBERTURA.replace(b'<line number="1" hits="1"/>', b""),
            COBERTURA.replace(b'lines-valid="1"', b'lines-valid="2"'),
            b"<!DOCTYPE coverage>" + COBERTURA,
        ):
            with self.subTest(source=source), self.assertRaises(ReportError):
                normalize_cobertura(source, {"api/test.py"})

    def test_tracked_inventory_uses_verified_git_identity_with_repository_as_cwd(
        self,
    ) -> None:
        repo = Path("/tmp/notebook checkout")
        revision = "a" * 40
        tree = b"100644 blob abc\tapi/test.py\x00120000 blob def\tapi/link.py\0"
        with patch(
            "scripts.ci.sonar_reports.subprocess.check_output",
            side_effect=[revision + "\n", tree],
        ) as git:
            self.assertEqual(tracked_files(repo, revision), {"api/test.py"})
        self.assertEqual(
            git.call_args_list[0].args, (["git", "rev-parse", "--verify", "HEAD"],)
        )
        self.assertEqual(
            git.call_args_list[1].args, (["git", "ls-tree", "-r", "-z", revision],)
        )
        for call in git.call_args_list:
            self.assertEqual(call.kwargs["cwd"], repo)

    def test_tracks_no_files_when_the_checkout_does_not_match(self) -> None:
        with patch(
            "scripts.ci.sonar_reports.subprocess.check_output", return_value="b" * 40
        ) as git:
            with self.assertRaisesRegex(ReportError, "Checkout revision"):
                tracked_files(Path("/tmp/notebook checkout"), "a" * 40)
        git.assert_called_once()

    def test_prepare_requires_unique_partition_ownership_before_writing(self) -> None:
        with TemporaryDirectory() as directory:
            root = Path(directory)
            bundle = root / "coverage"
            output = bundle / "notebook-sonar"
            tracked = {"api/test.py"}
            expected = {}
            for partition, source_root in PARTITION_ROOTS.items():
                relative = f"src/{partition}.ts"
                canonical = f"{source_root}/{relative}" if source_root else relative
                tracked.add(canonical)
                record = LCOV.replace(b"src/index.ts", relative.encode())
                partition_dir = bundle / partition
                partition_dir.mkdir(parents=True)
                (partition_dir / "lcov.info").write_bytes(record)
                expected[f"{partition}.lcov.info"] = LCOV.replace(
                    b"src/index.ts", canonical.encode()
                )
            (bundle / "python.xml").write_bytes(COBERTURA)
            expected["python.xml"] = COBERTURA

            duplicate = bundle / "quality-tooling" / "lcov.info"
            original = duplicate.read_bytes()
            duplicate.write_bytes((bundle / "node-tools" / "lcov.info").read_bytes())
            revision = "a" * 40
            with patch("scripts.ci.sonar_reports.tracked_files", return_value=tracked):
                with self.assertRaisesRegex(ReportError, "multiple partitions"):
                    prepare(root, revision)
                self.assertFalse(output.exists())
                duplicate.write_bytes(original)
                prepare(root, revision)
                with self.assertRaises(FileExistsError):
                    prepare(root, revision)
            self.assertEqual(
                {p.name: p.read_bytes() for p in output.iterdir()}, expected
            )
