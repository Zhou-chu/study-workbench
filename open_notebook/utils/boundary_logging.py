"""Metadata-only logging for explicitly migrated shared error boundaries.

This is not a general exception sanitizer: exception messages, arguments,
causes, query inputs and model values must never be passed to the log sink.
"""

import re

from loguru import logger

_OPERATIONS = frozenset(
    {
        "llm_error_classification",
        "model_list",
        "source_get",
        "source_update",
        "source_view_stamp",
        "source_list",
        "podcast_job_status",
        "podcast_episode_list",
        "podcast_episode_get",
        "podcast_episode_audio",
        "podcast_generate",
        "podcast_notebook_context",
        "transformation_list",
        "transformation_create",
        "transformation_execute",
        "transformation_default_get",
        "transformation_default_update",
        "transformation_get",
        "transformation_update",
        "transformation_delete",
        "podcast_episode_retry",
        "podcast_episode_delete",
        "podcast_job_status_batch",
        "podcast_snapshot_models",
        "speaker_profiles_list",
        "speaker_profile_get",
        "speaker_profile_create",
        "speaker_profile_update",
        "speaker_profile_delete",
        "speaker_profile_duplicate",
        "source_preflight",
        "source_file_check",
        "source_file_download",
        "source_status",
        "source_status_read",
        "source_progress_read",
        "source_retry",
        "source_delete",
        "source_insights",
        "source_insight_submit",
        "insight_get",
        "insight_delete",
        "insight_save_as_note",
        "model_create",
        "model_delete",
        "model_test",
        "model_defaults_get",
        "model_defaults_update",
        "model_provider_availability",
        "model_discover",
        "model_sync",
        "model_sync_all",
        "model_count",
        "model_by_provider",
        "model_auto_assign",
        "search_query",
        "ask_request",
        "ask_stream",
        "embedding_queue",
        "embedding_submit",
        "settings_read",
        "settings_update",
        "source_chat_stream",
        "default_model_load",
        "discard_unanswered_message",
        "repo_query",
        "repo_create",
        "repo_delete",
        "repo_insert",
        "object_get",
        "object_get_all",
        "object_get_all_validation",
        "object_save",
        "object_save_validation",
        "object_delete",
        "object_relate",
        "note_list_read",
        "note_detail_read",
        "note_create_request",
        "note_update_request",
        "note_delete_request",
        "note_title_generate",
        "notebook_list_read",
        "notebook_detail_read",
        "notebook_recent_read",
        "source_create_status_read",
        "source_retry_status_read",
        "notebook_sources",
        "notebook_notes",
        "notebook_chat_sessions",
        "notebook_delete_preview",
        "notebook_insights",
        "notebook_source_insights",
        "notebook_status",
        "notebook_progress",
    }
)
_LEVELS = frozenset({"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"})
_TYPE_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,79}")


def log_boundary_failure(
    operation: str, exc: BaseException, *, level: str = "ERROR"
) -> None:
    """Emit a fixed event and bounded metadata, without rendering the exception."""
    safe_operation = (
        operation if type(operation) is str and operation in _OPERATIONS else "unknown"
    )
    safe_level = level if type(level) is str and level in _LEVELS else "ERROR"
    name = type(exc).__name__
    safe_type = name if _TYPE_NAME.fullmatch(name) else "UnknownError"
    logger.opt(exception=None).log(
        safe_level,
        "Boundary operation failed: operation={} exception_type={}",
        safe_operation,
        safe_type,
    )
