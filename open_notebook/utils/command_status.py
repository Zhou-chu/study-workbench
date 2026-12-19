"""Project a background command status into the public job response."""

from typing import Any

from surreal_commands import CommandResult


def serialize_command_status(
    job_id: str, status: CommandResult | None
) -> dict[str, Any]:
    created = getattr(status, "created", None)
    updated = getattr(status, "updated", None)
    return {
        "job_id": job_id,
        "status": status.status if status else "unknown",
        "result": status.result if status else None,
        "error_message": getattr(status, "error_message", None) if status else None,
        "created": str(created) if status and created else None,
        "updated": str(updated) if status and updated else None,
        "progress": getattr(status, "progress", None) if status else None,
    }
