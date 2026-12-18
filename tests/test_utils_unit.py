"""Pure text, injected-tokenizer fallback, and version preflight units."""

import pytest

from open_notebook.exceptions import IncompleteGenerationError
from open_notebook.utils import (
    clean_thinking_content,
    compare_versions,
    parse_thinking_content,
    remove_non_ascii,
    remove_non_printable,
    token_count,
)
from open_notebook.utils.text_utils import require_visible_chat_text


class TestTextUtilities:
    """Test suite for text utility functions."""

    def test_remove_non_ascii(self):
        """Test removal of non-ASCII characters."""
        # Text with various non-ASCII characters
        text_with_unicode = "Hello 世界 café naïve émoji 🎉"
        result = remove_non_ascii(text_with_unicode)

        # Should only contain ASCII characters
        assert result == "Hello  caf nave moji "
        # All characters should be in ASCII range
        assert all(ord(char) < 128 for char in result)

    def test_remove_non_ascii_pure_ascii(self):
        """Test that pure ASCII text is unchanged."""
        text = "Hello World 123 !@#"
        result = remove_non_ascii(text)
        assert result == text

    def test_remove_non_printable(self):
        """Test removal of non-printable characters."""
        # Text with various Unicode whitespace and control chars
        text = "Hello\u2000World\u200b\u202fTest"
        result = remove_non_printable(text)

        # Should have regular spaces and printable chars only
        assert "Hello" in result
        assert "World" in result
        assert "Test" in result

    def test_remove_non_printable_preserves_newlines(self):
        """Test that newlines and tabs are preserved."""
        text = "Line1\nLine2\tTabbed"
        result = remove_non_printable(text)
        assert "\n" in result
        assert "\t" in result

    def test_parse_thinking_content_basic(self):
        """Test parsing single thinking block."""
        content = "<think>This is my thinking</think>Here is my answer"
        thinking, cleaned = parse_thinking_content(content)

        assert thinking == "This is my thinking"
        assert cleaned == "Here is my answer"

    def test_parse_thinking_content_multiple_tags(self):
        """Test parsing multiple thinking blocks."""
        content = "<think>First thought</think>Answer<think>Second thought</think>More"
        thinking, cleaned = parse_thinking_content(content)

        assert "First thought" in thinking
        assert "Second thought" in thinking
        assert "<think>" not in cleaned
        assert "Answer" in cleaned
        assert "More" in cleaned

    def test_parse_thinking_content_no_tags(self):
        """Test parsing content without thinking tags."""
        content = "Just regular content"
        thinking, cleaned = parse_thinking_content(content)

        assert thinking == ""
        assert cleaned == "Just regular content"

    def test_parse_thinking_content_malformed_no_open_tag(self):
        """Test parsing malformed output where opening <think> tag is missing."""
        content = "Some thinking content</think>Here is my answer"
        thinking, cleaned = parse_thinking_content(content)

        assert thinking == "Some thinking content"
        assert cleaned == "Here is my answer"

    def test_parse_thinking_content_truncated_no_close_tag(self):
        """Output cut off inside <think> is all reasoning, never an answer."""
        content = "<think>Let me reason about this at length and then"
        thinking, cleaned = parse_thinking_content(content)
        assert thinking == "Let me reason about this at length and then"
        assert cleaned == ""
        assert clean_thinking_content("  <think>partial") == ""

    def test_parse_thinking_content_invalid_input(self):
        """Test parsing with invalid input types."""
        # Non-string input (intentionally violates the signature to test the
        # runtime guard)
        thinking, cleaned = parse_thinking_content(None)  # type: ignore[arg-type]
        assert thinking == ""
        assert cleaned == ""

        # Integer input (same intentional violation)
        thinking, cleaned = parse_thinking_content(123)  # type: ignore[arg-type]
        assert thinking == ""
        assert cleaned == "123"

    def test_parse_thinking_content_large_plain_content(self):
        """Large plain answers remain unchanged."""
        large_content = "x" * 200000  # > 100KB limit
        thinking, cleaned = parse_thinking_content(large_content)

        # Plain answers are not truncated
        assert thinking == ""
        assert cleaned == large_content

    def test_clean_thinking_content(self):
        """Test convenience function for cleaning thinking content."""
        content = "<think>Internal thoughts</think>Public response"
        result = clean_thinking_content(content)

        assert "<think>" not in result
        assert "Public response" in result
        assert "Internal thoughts" not in result


class TestTokenUtilities:
    """Test suite for token counting fallback behavior."""

    def test_token_count_fallback(self):
        """Test fallback when tiktoken raises an error."""
        from unittest.mock import patch

        # Make tiktoken raise an ImportError to trigger fallback
        with patch(
            "tiktoken.get_encoding", side_effect=ImportError("tiktoken not available")
        ):
            text = "one two three four five"
            count = token_count(text)

            assert count == len(text.encode("utf-8"))

    def test_token_count_network_error_fallback(self):
        """Test fallback when tiktoken raises a network error (issue #264).

        In offline environments tiktoken.get_encoding() tries to download the
        encoding file and raises a URLError/OSError, not an ImportError.
        The except clause must catch Exception (not only ImportError) so that
        these network failures also fall through to the conservative byte count.
        """
        import urllib.error
        from unittest.mock import patch

        with patch(
            "tiktoken.get_encoding",
            side_effect=urllib.error.URLError("No network (simulated offline)"),
        ):
            text = "one two three four five"
            count = token_count(text)

            # Must not raise; must return a positive int via the fallback
            assert isinstance(count, int)
            assert count > 0


class TestVersionUtilities:
    """Pure comparison and URL-rejection branches; installed metadata stays mixed."""

    def test_compare_versions_equal(self):
        """Test comparing equal versions."""
        result = compare_versions("1.0.0", "1.0.0")
        assert result == 0

    def test_compare_versions_less_than(self):
        """Test comparing when first version is less."""
        result = compare_versions("1.0.0", "2.0.0")
        assert result == -1

        result = compare_versions("1.0.0", "1.1.0")
        assert result == -1

        result = compare_versions("1.0.0", "1.0.1")
        assert result == -1

    def test_compare_versions_greater_than(self):
        """Test comparing when first version is greater."""
        result = compare_versions("2.0.0", "1.0.0")
        assert result == 1

        result = compare_versions("1.1.0", "1.0.0")
        assert result == 1

        result = compare_versions("1.0.1", "1.0.0")
        assert result == 1

    def test_compare_versions_prerelease(self):
        """Test comparing versions with pre-release tags."""
        result = compare_versions("1.0.0", "1.0.0-alpha")
        assert result == 1  # Release > pre-release

        result = compare_versions("1.0.0-beta", "1.0.0-alpha")
        assert result == 1  # beta > alpha

    def test_get_version_from_github_invalid_url(self):
        """Test GitHub version fetch with invalid URL."""
        from open_notebook.utils.version_utils import get_version_from_github

        with pytest.raises(ValueError, match="Not a GitHub URL"):
            get_version_from_github("https://example.com/repo")

        with pytest.raises(ValueError, match="Invalid GitHub repository URL"):
            get_version_from_github("https://github.com/")


class TestStructuredAnswerText:
    @pytest.mark.parametrize(
        "non_text", [None, 12, {"label": "metadata"}, ["metadata"]]
    )
    def test_keeps_answer_when_provider_returns_a_non_string_text_part(self, non_text):
        from open_notebook.utils.text_utils import extract_text_content

        assert (
            extract_text_content(
                [
                    {"type": "text", "text": "可用"},
                    {"type": "annotation", "text": non_text},
                    {"type": "tool_use", "name": "ignored"},
                    "正文",
                    {"type": "text", "text": "。"},
                ]
            )
            == "可用正文。"
        )


def test_chat_reply_reads_provider_text_parts_in_order():
    assert (
        require_visible_chat_text(
            [
                {"type": "text", "text": "<think>hidden</think>答案"},
                {"text": "在这里。"},
            ]
        )
        == "答案在这里。"
    )


@pytest.mark.parametrize("content", [None, "   ", [{"text": "<think>draft</think>"}]])
def test_empty_chat_reply_never_becomes_a_completed_answer(content):
    with pytest.raises(IncompleteGenerationError, match="empty response"):
        require_visible_chat_text(content)


@pytest.mark.parametrize(
    "content",
    [
        {},
        {"type": "tool_use", "name": "lookup"},
        {"type": "reasoning", "text": "draft"},
        0,
    ],
    ids=["empty-object", "tool-metadata", "reasoning-object", "number"],
)
def test_malformed_top_level_reply_is_not_saved_as_visible_text(content: object):
    with pytest.raises(IncompleteGenerationError, match="empty response"):
        require_visible_chat_text(content)


def test_structured_chat_only_uses_visible_text_parts():
    assert (
        require_visible_chat_text(
            [
                {"type": "reasoning", "text": "synthetic non-answer"},
                {"type": "thinking", "text": "synthetic draft"},
                {"type": "text", "text": "这是"},
                {"type": "tool_use", "text": "synthetic metadata"},
                {"type": "output_text", "text": "正文"},
                {"text": "。"},
            ]
        )
        == "这是正文。"
    )


def test_structured_metadata_alone_is_not_a_completed_answer():
    with pytest.raises(IncompleteGenerationError, match="empty response"):
        require_visible_chat_text([{"type": "reasoning", "text": "synthetic draft"}])


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("<think>first</think>公开答案<think>unfinished", "公开答案"),
        ("公开答案<think>unfinished", "公开答案"),
        ("old draft</think>公开答案<think>second</think>。", "公开答案。"),
        ("<think>" + "x" * 100_001 + "</think>公开答案", "公开答案"),
    ],
)
def test_visible_reply_filters_unfinished_or_large_thinking_blocks(raw, expected):
    assert require_visible_chat_text(raw) == expected


def test_large_incomplete_thinking_block_is_not_a_reply():
    with pytest.raises(IncompleteGenerationError, match="empty response"):
        require_visible_chat_text("<think>" + "x" * 100_001)


@pytest.mark.parametrize(
    "text",
    ["电网调度约束" * 40, "a" * 400, "🚀" * 40],
    ids=["chinese", "ascii", "emoji"],
)
def test_tokenizer_fallback_bounds_dense_text(text):
    with pytest.MonkeyPatch.context() as monkeypatch:

        def offline(_name):
            raise OSError("offline")

        monkeypatch.setattr("tiktoken.get_encoding", offline)
        assert token_count(text) == len(text.encode("utf-8"))


@pytest.mark.parametrize(
    ("spacer", "expected"),
    [
        ("\n  \n", "\n  \n"),
        (" \n\t\n\u2003\n  ", " \n\n  "),
        ("\n\n\n\n", "\n\n"),
        ("\r\n\r\n\r\n", "\r\n\n"),
    ],
)
def test_compacts_only_runs_with_three_newlines_after_removing_thought(
    spacer, expected
):
    assert clean_thinking_content(f"First<think>metadata</think>{spacer}Second") == (
        f"First{expected}Second"
    )


def test_count_uses_encoded_length_for_pasted_notes(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock

    text = "课堂笔记里的标记 <|endoftext|> 只是正文。"
    encode = Mock(return_value=[1, 2, 3])
    get_encoding = Mock(return_value=SimpleNamespace(encode=encode))
    monkeypatch.setattr("tiktoken.get_encoding", get_encoding)

    assert token_count(text) == 3
    get_encoding.assert_called_once_with("o200k_base")
    encode.assert_called_once_with(text, disallowed_special=())


@pytest.mark.parametrize(
    ("tokens", "rate", "expected"),
    [(0, 2.5, 0.0), (250_000, 2.5, 0.625), (1_000_000, 0.15, 0.15)],
)
def test_token_cost_scales_by_the_selected_per_million_rate(tokens, rate, expected):
    from open_notebook.utils.token_utils import token_cost

    assert token_cost(tokens, rate) == pytest.approx(expected)
