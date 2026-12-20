import asyncio
import os
from pathlib import Path
from typing import Any, List, Optional

from content_core import check_file_support
from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
)
from fastapi.responses import FileResponse, Response
from loguru import logger
from pydantic import ValidationError
from surreal_commands import execute_command_sync

from api.command_service import CommandService
from api.credentials_service import validate_url
from api.models import (
    AssetModel,
    CreateSourceInsightRequest,
    InsightCreationResponse,
    SourceCreate,
    SourceInsightResponse,
    SourceListResponse,
    SourceResponse,
    SourceStatusResponse,
    SourceUpdate,
)
from commands.source_commands import SourceProcessingInput
from open_notebook.config import UPLOADS_FOLDER
from open_notebook.database import source_attempt_repository as source_attempts
from open_notebook.database.repository import ensure_record_id, repo_query, repo_update
from open_notebook.domain.notebook import Asset, Notebook, Source
from open_notebook.domain.transformation import Transformation
from open_notebook.exceptions import (
    CommandSubmissionUnknownError,
    InvalidInputError,
    NotFoundError,
    OpenNotebookError,
    UnsupportedTypeException,
)
from open_notebook.utils.boundary_logging import log_boundary_failure
from open_notebook.utils.command_submission import submit_command
from open_notebook.utils.source_execution import (
    source_execution_metadata,
    source_owner_progress,
    source_processing_status,
)

router = APIRouter()


async def _assert_file_supported(file_path: str) -> None:
    """Pre-flight check that content-core can actually extract this file.

    Rejects unsupported uploads at ingestion time (HTTP 415) instead of letting
    them enqueue a background job that fails and then burns the full retry
    budget before surfacing a generic error (#975). Uses content-core's
    header-only routing, which is the same logic real extraction uses, so the
    verdict can't disagree with what would happen downstream.

    Unexpected errors (e.g. the file no longer exists on a retry) are swallowed
    so this never turns a transient problem into a hard rejection — real
    extraction will surface those.
    """
    try:
        support = await check_file_support(file_path)
    except Exception as e:
        log_boundary_failure("source_preflight", e, level="DEBUG")
        return

    if not support.supported:
        detail = support.reason or "Unsupported file type"
        if support.identified_type:
            detail = f"{detail} (detected type: {support.identified_type})"
        raise UnsupportedTypeException(detail)


def _truncate_error(msg: Optional[str], limit: int = 200) -> Optional[str]:
    """Legacy length-only utility; never use this as a privacy boundary.

    Truncation can retain secrets. Public processing errors are projected by
    _public_processing_info instead. None passes through unchanged.
    """
    if not msg:
        return msg
    return msg if len(msg) <= limit else msg[:limit] + "…"


def _public_processing_info(info: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """Project untrusted worker error text without changing lifecycle metadata.

    Arbitrary exception prose is not a trustworthy error code: do not infer
    permissions, retryability or submission outcome from it. Those remain
    governed by typed errors and existing status/attempt fields.
    """
    if info is None:
        return None
    result = dict(info)
    if result.get("error"):
        result["error"] = (
            "Source processing failed. Review the source and processing settings."
        )
    return result


SOURCE_SORT_FIELDS = {
    "created": "created",
    "updated": "updated",
    # `title` carries a SEARCH (BM25) index; SurrealDB's planner tries to use
    # it for ORDER BY and fails ("No iterator has been found"), so we sort by
    # a computed alias instead — which also makes the sort case-insensitive.
    "title": "title_sort",
    "insights_count": "insights_count",
    "embedded": "embedded",
    "type": "type",
}

SOURCE_TYPE_EXPRESSION = (
    "IF asset.file_path != NONE THEN 'file' "
    "ELSE IF asset.url != NONE THEN 'link' ELSE 'text' END"
)


async def _read_source_processing(
    source: Source,
) -> tuple[Optional[str], Optional[dict[str, Any]], bool]:
    """Read the lifecycle before optional progress; distinguish a failed read."""
    try:
        status = await source.get_status()
    except Exception as exc:
        log_boundary_failure("source_status_read", exc, level="WARNING")
        return "unknown", None, True

    try:
        info = _public_processing_info(await source.get_processing_progress())
    except Exception as exc:
        log_boundary_failure("source_progress_read", exc, level="WARNING")
        info = None
    return status, info, False


def _source_attempt_matches_command(attempt: dict[str, Any], command: object) -> bool:
    bound = attempt.get("command")
    return bool(bound and command and str(bound) == str(command))


async def _reconcile_source_for_read(source: Source) -> tuple[Source, bool]:
    attempt = source.processing_attempt
    if not attempt:
        return source, False
    if attempt.get("command"):
        return source, not _source_attempt_matches_command(attempt, source.command)
    try:
        resolved = await source_attempts.reconcile(source)
    except CommandSubmissionUnknownError as exc:
        # This optional queue read must not hide saved source content or confirm a retry.
        log_boundary_failure("source_reconcile_read", exc, level="WARNING")
        return source, True
    return resolved, not _source_attempt_matches_command(
        resolved.processing_attempt or {}, resolved.command
    )


async def _stamp_source_view(source_id: str) -> None:
    # Best-effort write-on-read: recording the view timestamp must never turn a
    # successful read into a 500. Log and move on if the stamp update fails.
    try:
        await repo_query(
            "UPDATE $source_id SET last_viewed_at = time::now();",
            {"source_id": ensure_record_id(source_id)},
        )
    except Exception as e:
        log_boundary_failure("source_view_stamp", e, level="WARNING")


def generate_unique_filename(original_filename: str, upload_folder: str) -> str:
    """Generate unique filename like Streamlit app (append counter if file exists),
    atomically reserving it so two concurrent uploads that land on the same
    candidate name can't both pass the check and then clobber each other -
    the loser's claim attempt fails and moves on to the next candidate."""
    file_path = Path(upload_folder)
    file_path.mkdir(parents=True, exist_ok=True)

    # Strip directory components to prevent path traversal
    safe_filename = os.path.basename(original_filename)
    if not safe_filename:
        raise ValueError("Invalid filename")

    # Split filename and extension
    stem = Path(safe_filename).stem
    suffix = Path(safe_filename).suffix
    safe_root = file_path.resolve()

    # Find and atomically claim a unique name
    counter = 0
    while True:
        if counter == 0:
            new_filename = safe_filename
        else:
            new_filename = f"{stem} ({counter}){suffix}"

        full_path = file_path / new_filename
        # Verify resolved path stays within upload folder
        resolved = full_path.resolve()
        if not str(resolved).startswith(str(safe_root) + os.sep):
            raise ValueError("Invalid filename: path traversal detected")

        try:
            # O_EXCL via touch(exist_ok=False): atomically create-or-fail,
            # instead of exists() (check) followed by a separate write
            # (act) elsewhere with a race window in between.
            resolved.touch(exist_ok=False)
            return str(resolved)
        except FileExistsError:
            counter += 1


def _write_uploaded_file(filename: str, content: bytes) -> str:
    """Sync filesystem work for save_uploaded_file() - run via asyncio.to_thread
    so a large upload doesn't block the event loop for other requests."""
    file_path = generate_unique_filename(filename, UPLOADS_FOLDER)
    try:
        with open(file_path, "wb") as f:
            f.write(content)

        logger.info(f"Saved uploaded file to: {file_path}")
        return file_path
    except Exception as e:
        logger.error(f"Failed to save uploaded file: {e}")
        # Clean up partial file if it exists
        if os.path.exists(file_path):
            os.unlink(file_path)
        raise


async def save_uploaded_file(upload_file: UploadFile) -> str:
    """Save uploaded file to uploads folder and return file path."""
    if not upload_file.filename:
        raise ValueError("No filename provided")

    content = await upload_file.read()
    return await asyncio.to_thread(_write_uploaded_file, upload_file.filename, content)


def parse_source_form_data(
    type: str = Form(...),
    notebook_id: Optional[str] = Form(None),
    notebooks: Optional[str] = Form(None),  # JSON string of notebook IDs
    url: Optional[str] = Form(None),
    content: Optional[str] = Form(None),
    title: Optional[str] = Form(None),
    transformations: Optional[str] = Form(None),  # JSON string of transformation IDs
    embed: str = Form("false"),  # Accept as string, convert to bool
    delete_source: str = Form("false"),  # Accept as string, convert to bool
    async_processing: str = Form("false"),  # Accept as string, convert to bool
    file: Optional[UploadFile] = File(None),
) -> tuple[SourceCreate, Optional[UploadFile]]:
    """Parse form data into SourceCreate model and return upload file separately."""
    import json

    # Convert string booleans to actual booleans
    def str_to_bool(value: str) -> bool:
        return value.lower() in ("true", "1", "yes", "on")

    embed_bool = str_to_bool(embed)
    delete_source_bool = str_to_bool(delete_source)
    async_processing_bool = str_to_bool(async_processing)

    # Parse JSON strings
    notebooks_list = None
    if notebooks:
        try:
            notebooks_list = json.loads(notebooks)
        except json.JSONDecodeError:
            logger.warning("source_form_invalid_json field=notebooks")
            raise HTTPException(
                status_code=422, detail="Invalid JSON in notebooks field"
            )

    transformations_list = []
    if transformations:
        try:
            transformations_list = json.loads(transformations)
        except json.JSONDecodeError:
            logger.warning("source_form_invalid_json field=transformations")
            raise HTTPException(
                status_code=422, detail="Invalid JSON in transformations field"
            )

    # Create SourceCreate instance
    try:
        source_data = SourceCreate(
            type=type,
            notebook_id=notebook_id,
            notebooks=notebooks_list,
            url=url,
            content=content,
            title=title,
            file_path=None,  # Will be set later if file is uploaded
            transformations=transformations_list,
            embed=embed_bool,
            delete_source=delete_source_bool,
            async_processing=async_processing_bool,
        )
    except ValidationError as e:
        errors = "; ".join(err.get("msg", "invalid value") for err in e.errors())
        logger.warning("source_form_validation_rejected")
        raise HTTPException(status_code=422, detail=f"Invalid source data: {errors}")
    except Exception:
        logger.error("source_form_validation_failed")
        raise

    return source_data, file


@router.get("/sources", response_model=List[SourceListResponse])
async def get_sources(
    notebook_id: Optional[str] = Query(None, description="Filter by notebook ID"),
    limit: int = Query(
        50, ge=1, le=100, description="Number of sources to return (1-100)"
    ),
    offset: int = Query(0, ge=0, description="Number of sources to skip"),
    sort_by: str = Query(
        "updated",
        description="Field to sort by (type, title, created, updated, insights_count, or embedded)",
    ),
    sort_order: str = Query("desc", description="Sort order (asc or desc)"),
):
    """Get sources with pagination and sorting support."""
    try:
        # Validate sort parameters
        if sort_by not in SOURCE_SORT_FIELDS:
            raise HTTPException(
                status_code=400,
                detail=(
                    "sort_by must be one of: type, title, created, updated, "
                    "insights_count, embedded"
                ),
            )
        if sort_order.lower() not in ["asc", "desc"]:
            raise HTTPException(
                status_code=400, detail="sort_order must be 'asc' or 'desc'"
            )

        # Build ORDER BY clause
        order_clause = (
            f"ORDER BY {SOURCE_SORT_FIELDS[sort_by]} {sort_order.upper()}, id ASC"
        )

        # Build the query - same projection with or without the notebook
        # filter; only the FROM clause and bound params differ.
        params: dict[str, Any] = {"limit": limit, "offset": offset}
        if notebook_id:
            # Verify notebook exists first
            notebook = await Notebook.get(notebook_id)
            if not notebook:
                raise HTTPException(status_code=404, detail="Notebook not found")

            from_clause = "(select value in from reference where out=$notebook_id)"
            params["notebook_id"] = ensure_record_id(notebook_id)
        else:
            from_clause = "source"

        # Query sources - include command field with FETCH
        query = f"""
            SELECT id, asset, created, title, updated, topics, command, processing_attempt,
            string::lowercase(title OR '') AS title_sort,
            ({SOURCE_TYPE_EXPRESSION}) AS type,
            (SELECT VALUE count() FROM source_insight WHERE source = $parent.id GROUP ALL)[0].count OR 0 AS insights_count,
            (SELECT VALUE id FROM source_embedding WHERE source = $parent.id LIMIT 1) != [] AS embedded
            FROM {from_clause}
            {order_clause}
            LIMIT $limit START $offset
            FETCH command
        """
        result = await repo_query(query, params)

        # Convert result to response model
        # Command data is already fetched via FETCH command clause
        response_list = []
        for row in result:
            command = row.get("command")
            attempt = row.get("processing_attempt")
            reference = command.get("id") if isinstance(command, dict) else command
            raw_status = command.get("status") if isinstance(command, dict) else None
            command_id = None
            status = None
            processing_info: Optional[dict[str, Any]] = None

            unreadable = (attempt is not None and not isinstance(attempt, dict)) or (
                raw_status is not None and not isinstance(raw_status, str)
            )
            if unreadable:
                # A legacy row with unusable state must not break the entire list.
                command_id = str(reference) if reference else None
                status = "unknown"
                processing_info = {"status": status, "submission_unknown": True}
            elif attempt and not _source_attempt_matches_command(attempt, reference):
                status = "unknown"
                processing_info = {"submission_unknown": True}

            # Extract status from fetched command object (already resolved by FETCH)
            elif command and isinstance(command, dict):
                command_id = str(command.get("id")) if command.get("id") else None
                status = raw_status
                execution_metadata = source_execution_metadata(command.get("result"))
                processing_info = {
                    "started_at": execution_metadata.get("started_at"),
                    "completed_at": execution_metadata.get("completed_at"),
                    "error": command.get("error_message"),
                }
            elif command:
                # Command exists but FETCH failed to resolve it (broken reference)
                command_id = str(command)
                status = "unknown"

            if command_id is not None and not unreadable:
                projected = source_processing_status(
                    row.get("processing_attempt"), status
                )
                if projected != status:
                    processing_info = source_owner_progress(
                        row.get("processing_attempt"), projected
                    )
                status = projected

            response_list.append(
                SourceListResponse(
                    id=row["id"],
                    title=row.get("title"),
                    topics=row.get("topics") or [],
                    asset=AssetModel(
                        file_path=row["asset"].get("file_path")
                        if row.get("asset")
                        else None,
                        url=row["asset"].get("url") if row.get("asset") else None,
                    )
                    if row.get("asset")
                    else None,
                    embedded=row.get("embedded", False),
                    embedded_chunks=0,  # Not needed in list view
                    insights_count=row.get("insights_count", 0),
                    created=str(row["created"]),
                    updated=str(row["updated"]),
                    # Status fields from fetched command
                    command_id=command_id,
                    status=status,
                    processing_info=_public_processing_info(processing_info),
                )
            )

        return response_list
    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_list", e)
        raise HTTPException(status_code=500, detail="Error fetching sources")


def _source_to_response(
    source: Source, embedded_chunks: int = 0, **extras: Any
) -> SourceResponse:
    """Build a SourceResponse from a Source, deriving the shared fields.

    Endpoint-specific fields (command_id, status, processing_info, notebooks,
    file_available, ...) are passed as keyword arguments and override the
    derived values.
    """
    fields: dict[str, Any] = {
        "id": source.id or "",
        "title": source.title,
        "topics": source.topics or [],
        "asset": AssetModel(
            file_path=source.asset.file_path,
            url=source.asset.url,
        )
        if source.asset
        else None,
        "full_text": source.full_text,
        "embedded": embedded_chunks > 0,
        "embedded_chunks": embedded_chunks,
        "created": str(source.created),
        "updated": str(source.updated),
    }
    fields.update(extras)
    return SourceResponse(**fields)


def _cleanup_uploaded_file(
    file_path: Optional[str], upload_file: Optional[UploadFile]
) -> None:
    """Best-effort removal of a file this request uploaded, after a failure.

    Only removes files we created ourselves (an upload_file was provided) -
    never a caller-supplied file_path."""
    if file_path and upload_file:
        try:
            os.unlink(file_path)
        except Exception:
            pass


async def _build_content_state(
    source_data: SourceCreate, file_path: Optional[str]
) -> dict[str, Any]:
    """Validate the type-specific input and build the content_state passed to
    the processing command. The SSRF and LFI guards live here."""
    content_state: dict[str, Any] = {}

    if source_data.type == "link":
        if not source_data.url:
            raise HTTPException(status_code=400, detail="URL is required for link type")
        # Block SSRF to internal/metadata addresses before the server ever
        # fetches this URL (same guard used for provider-credential URLs).
        try:
            await validate_url(source_data.url, "source")
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        content_state["url"] = source_data.url
    elif source_data.type == "upload":
        # Use uploaded file path or provided file_path (backward compatibility)
        final_file_path = file_path or source_data.file_path
        if not final_file_path:
            raise HTTPException(
                status_code=400,
                detail="File upload or file_path is required for upload type",
            )
        # Validate file_path is within the uploads directory to prevent LFI
        uploads_resolved = Path(UPLOADS_FOLDER).resolve()
        file_resolved = Path(final_file_path).resolve()
        if not str(file_resolved).startswith(str(uploads_resolved) + os.sep):
            raise HTTPException(
                status_code=400,
                detail="Invalid file path: must be within the uploads directory",
            )
        # Reject unsupported files before enqueueing a doomed background job.
        await _assert_file_supported(final_file_path)
        content_state["file_path"] = final_file_path
        content_state["delete_source"] = source_data.delete_source
    elif source_data.type == "text":
        if not source_data.content:
            raise HTTPException(
                status_code=400, detail="Content is required for text type"
            )
        content_state["content"] = source_data.content
    else:
        raise HTTPException(
            status_code=400,
            detail="Invalid source type. Must be link, upload, or text",
        )

    return content_state


async def _read_bound_command_status(source: Source, boundary: str) -> Optional[str]:
    """A failed follow-up read cannot invalidate a confirmed command binding."""
    try:
        return await source.get_status()
    except Exception as exc:
        log_boundary_failure(boundary, exc, level="WARNING")
        return "unknown"


async def _create_source_async_path(
    source_data: SourceCreate,
    content_state: dict[str, Any],
    transformation_ids: List[str],
    file_path: Optional[str],
) -> SourceResponse:
    """ASYNC PATH: Create source record first, then queue command."""
    logger.info("Using async processing path")

    # Create source record with asset - let SurrealDB generate the ID
    # Persist asset before save so it's available for retry if processing fails
    if source_data.type == "link":
        source_asset = Asset(url=source_data.url)
    elif source_data.type == "upload":
        source_asset = Asset(file_path=file_path or source_data.file_path)
    else:
        source_asset = None

    attempt = source_attempts.new_attempt()
    source = Source(
        processing_attempt=attempt,
        full_text=source_data.content if source_data.type == "text" else None,
        title=source_data.title or "Processing...",
        topics=[],
        asset=source_asset,
    )
    command_id = None
    try:
        # The initial CREATE can commit before its acknowledgement is lost too.
        # Retain inputs even if no source identity made it back to this process.
        await source.save()
        if not isinstance(source.id, str) or not source.id.strip():
            raise CommandSubmissionUnknownError()

        # Once the durable intent exists, any association/submission failure
        # preserves it and the original input for read-only reconciliation.
        for notebook_id in source_data.notebooks or []:
            await source.add_to_notebook(notebook_id)

        # Import command modules to ensure they're registered
        import commands.source_commands  # noqa: F401

        # Submit command for background processing
        command_input = SourceProcessingInput(
            source_id=str(source.id),
            submission_token=attempt["token"],
            content_state=content_state,
            notebook_ids=source_data.notebooks,
            transformations=transformation_ids,
            embed=source_data.embed,
        )

        command_id = await CommandService.submit_command_job(
            "open_notebook",  # app name
            "process_source",  # command name
            command_input.model_dump(),
        )

        logger.info(f"Submitted async processing command: {command_id}")

        # Update source with command reference immediately
        # command_id already includes 'command:' prefix
        source = Source(
            **(
                await source_attempts.bind_command(
                    str(source.id), attempt["token"], command_id
                )
            )
        )

        # Return source with command info
        return _source_to_response(
            source,
            embedded_chunks=await source.get_embedded_chunks(),
            command_id=command_id,
            status=await _read_bound_command_status(
                source, "source_create_status_read"
            ),
            processing_info={"async": True, "queued": True},
        )

    except CommandSubmissionUnknownError as exc:
        exc.source_id = (
            source.id if isinstance(source.id, str) and source.id.strip() else None
        )
        exc.command_id = command_id or exc.command_id
        raise
    except Exception as exc:
        raise CommandSubmissionUnknownError(
            source_id=(
                source.id if isinstance(source.id, str) and source.id.strip() else None
            ),
            command_id=command_id,
        ) from exc


async def _create_source_sync_path(
    source_data: SourceCreate,
    content_state: dict[str, Any],
    transformation_ids: List[str],
) -> SourceResponse:
    """SYNC PATH: Execute synchronously using execute_command_sync."""
    logger.info("Using sync processing path")

    # Import/construct before the write boundary so definite validation errors
    # still reach create_source's request-owned upload cleanup.
    import commands.source_commands  # noqa: F401

    source = Source(
        title=source_data.title or "Processing...",
        topics=[],
    )
    try:
        # Initial CREATE and all later writes can outlive their acknowledgement.
        # From this boundary onward, preserve inputs and existing work on error.
        await source.save()
        if not isinstance(source.id, str) or not source.id.strip():
            raise CommandSubmissionUnknownError()

        # Add source to notebooks immediately so it appears in the UI
        # The source_graph will skip adding duplicates
        for notebook_id in source_data.notebooks or []:
            await source.add_to_notebook(notebook_id)

        # Execute command synchronously
        command_input = SourceProcessingInput(
            source_id=str(source.id),
            content_state=content_state,
            notebook_ids=source_data.notebooks,
            transformations=transformation_ids,
            embed=source_data.embed,
        )

        # Run in thread pool to avoid blocking the event loop
        # execute_command_sync uses asyncio.run() internally which can't
        # be called from an already-running event loop (FastAPI)
        result = await asyncio.to_thread(
            execute_command_sync,
            "open_notebook",  # app name
            "process_source",  # command name
            command_input.model_dump(),
            timeout=300,  # 5 minute timeout for sync processing
        )

        if not result.is_success():
            # Shared SDK failure/cancellation is not source-owner termination
            # evidence. Even a definite failure retains partial work for review.
            raise CommandSubmissionUnknownError(source_id=source.id)

        # Get the processed source
        if not source.id:
            raise HTTPException(status_code=500, detail="Source ID is missing")
        processed_source = await Source.get(source.id)
        if not processed_source:
            raise HTTPException(status_code=500, detail="Processed source not found")

        embedded_chunks = await processed_source.get_embedded_chunks()
        # No command_id or status for sync processing (legacy behavior)
        return _source_to_response(processed_source, embedded_chunks=embedded_chunks)

    except Exception as exc:
        # A failed request does not prove rollback or make replay/cleanup safe.
        # Cancellation (BaseException) still propagates and does not stop the
        # SDK thread or its queued worker. Never invent a command receipt.
        raise CommandSubmissionUnknownError(
            source_id=(
                source.id if isinstance(source.id, str) and source.id.strip() else None
            )
        ) from exc


@router.post("/sources", response_model=SourceResponse)
async def create_source(
    form_data: tuple[SourceCreate, Optional[UploadFile]] = Depends(
        parse_source_form_data
    ),
):
    """Create a new source with support for both JSON and multipart form data."""
    source_data, upload_file = form_data

    # Initialize file_path before try block so exception handlers can reference it
    file_path = None

    try:
        # Verify all specified notebooks exist (backward compatibility support)
        for notebook_id in source_data.notebooks or []:
            notebook = await Notebook.get(notebook_id)
            if not notebook:
                raise HTTPException(
                    status_code=404, detail=f"Notebook {notebook_id} not found"
                )

        # Handle file upload if provided
        if upload_file and source_data.type == "upload":
            try:
                file_path = await save_uploaded_file(upload_file)
            except Exception as e:
                logger.error(f"File upload failed: {e}")
                raise HTTPException(status_code=400, detail="File upload failed")

        # Prepare content_state for processing (type validation + SSRF/LFI guards)
        content_state = await _build_content_state(source_data, file_path)

        # Validate transformations exist
        transformation_ids = source_data.transformations or []
        for trans_id in transformation_ids:
            transformation = await Transformation.get(trans_id)
            if not transformation:
                raise HTTPException(
                    status_code=404, detail=f"Transformation {trans_id} not found"
                )

        # Branch based on processing mode
        if source_data.async_processing:
            return await _create_source_async_path(
                source_data, content_state, transformation_ids, file_path
            )
        return await _create_source_sync_path(
            source_data, content_state, transformation_ids
        )

    except CommandSubmissionUnknownError:
        # A source or worker may already own these inputs. Expose only a known
        # identity for inspection; never delete its upload on an uncertain ACK.
        raise
    except HTTPException:
        # Clean up uploaded file on HTTP exceptions if we created it
        _cleanup_uploaded_file(file_path, upload_file)
        raise
    except InvalidInputError as e:
        # Clean up uploaded file on validation errors if we created it
        _cleanup_uploaded_file(file_path, upload_file)
        raise HTTPException(status_code=400, detail=str(e))
    except OpenNotebookError:
        # Clean up uploaded file before the global handlers map the error
        _cleanup_uploaded_file(file_path, upload_file)
        raise
    except Exception as e:
        logger.error(f"Error creating source: {str(e)}")
        # Clean up uploaded file on unexpected errors if we created it
        _cleanup_uploaded_file(file_path, upload_file)
        raise HTTPException(status_code=500, detail="Error creating source")


@router.post("/sources/json", response_model=SourceResponse)
async def create_source_json(source_data: SourceCreate):
    """Create a new source using JSON payload (legacy endpoint for backward compatibility)."""
    # Convert to form data format and call main endpoint
    form_data = (source_data, None)
    return await create_source(form_data)


async def _resolve_source_file(source_id: str) -> tuple[str, str]:
    source = await Source.get(source_id)
    if not source:
        raise HTTPException(status_code=404, detail="Source not found")

    file_path = source.asset.file_path if source.asset else None
    if not file_path:
        raise HTTPException(status_code=404, detail="Source has no file to download")

    safe_root = os.path.realpath(UPLOADS_FOLDER)
    resolved_path = os.path.realpath(file_path)

    if resolved_path != safe_root and not resolved_path.startswith(safe_root + os.sep):
        logger.warning(
            f"Blocked download outside uploads directory for source {source_id}: {resolved_path}"
        )
        raise HTTPException(status_code=403, detail="Access to file denied")

    if not os.path.exists(resolved_path):
        raise HTTPException(status_code=404, detail="File not found on server")

    filename = os.path.basename(resolved_path)
    return resolved_path, filename


def _is_source_file_available(source: Source) -> Optional[bool]:
    if not source or not source.asset or not source.asset.file_path:
        return None

    file_path = source.asset.file_path
    safe_root = os.path.realpath(UPLOADS_FOLDER)
    resolved_path = os.path.realpath(file_path)

    if resolved_path != safe_root and not resolved_path.startswith(safe_root + os.sep):
        return False

    return os.path.exists(resolved_path)


@router.get("/sources/{source_id}", response_model=SourceResponse)
async def get_source(source_id: str):
    """Get a specific source by ID."""
    try:
        source = await Source.get(source_id)
        if not source:
            raise HTTPException(status_code=404, detail="Source not found")

        await _stamp_source_view(source.id or source_id)

        # Resolve the current attempt before consulting any command metadata.
        # A stale top-level command is not the owner of an unbound new attempt.
        status = None
        processing_info = None
        source, unresolved = await _reconcile_source_for_read(source)
        if unresolved:
            status = "unknown"
            processing_info = {"submission_unknown": True}
        elif source.command:
            status, processing_info, _ = await _read_source_processing(source)

        embedded_chunks = await source.get_embedded_chunks()

        # Get associated notebooks
        notebooks_query = await repo_query(
            "SELECT VALUE out FROM reference WHERE in = $source_id",
            {"source_id": ensure_record_id(source.id or source_id)},
        )
        notebook_ids = (
            [str(nb_id) for nb_id in notebooks_query] if notebooks_query else []
        )

        return _source_to_response(
            source,
            embedded_chunks=embedded_chunks,
            file_available=_is_source_file_available(source),
            # Status fields
            command_id=str(source.command)
            if source.command and not unresolved
            else None,
            status=status,
            processing_info=processing_info,
            # Notebook associations
            notebooks=notebook_ids,
        )
    except HTTPException:
        raise
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Source not found")
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_get", e)
        raise HTTPException(status_code=500, detail="Error fetching source")


@router.head("/sources/{source_id}/download")
async def check_source_file(source_id: str):
    """Check if a source has a downloadable file."""
    try:
        await _resolve_source_file(source_id)
        return Response(status_code=200)
    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_file_check", e)
        raise HTTPException(status_code=500, detail="Failed to verify file")


@router.get("/sources/{source_id}/download")
async def download_source_file(source_id: str):
    """Download the original file associated with an uploaded source."""
    try:
        resolved_path, filename = await _resolve_source_file(source_id)
        return FileResponse(
            path=resolved_path,
            filename=filename,
            media_type="application/octet-stream",
        )
    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_file_download", e)
        raise HTTPException(status_code=500, detail="Failed to download source file")


@router.get("/sources/{source_id}/status", response_model=SourceStatusResponse)
async def get_source_status(source_id: str):
    """Get processing status for a source."""
    try:
        # First, verify source exists
        source = await Source.get(source_id)
        if not source:
            raise HTTPException(status_code=404, detail="Source not found")

        source, unresolved = await _reconcile_source_for_read(source)
        if unresolved:
            return SourceStatusResponse(
                status="unknown",
                message="Submission unresolved; do not resubmit",
                processing_info={"submission_unknown": True},
                command_id=None,
            )

        # Check if this is a legacy source (no command)
        if not source.command:
            return SourceStatusResponse(
                status=None,
                message="Legacy source (completed before async processing)",
                processing_info=None,
                command_id=None,
            )

        command_id = str(source.command)
        status, processing_info, status_read_failed = await _read_source_processing(
            source
        )
        if status_read_failed:
            return SourceStatusResponse(
                status=status,
                message="Failed to retrieve processing status",
                processing_info=processing_info,
                command_id=command_id,
            )

        messages = {
            "completed": "Source processing completed successfully",
            "failed": "Source processing failed",
            "running": "Source processing in progress",
            "queued": "Source processing queued",
            "unknown": "Source processing status unknown",
        }
        return SourceStatusResponse(
            status=status,
            message=messages.get(status or "", f"Source processing status: {status}"),
            processing_info=processing_info,
            command_id=command_id,
        )

    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_status", e)
        raise HTTPException(status_code=500, detail="Error fetching source status")


@router.put("/sources/{source_id}", response_model=SourceResponse)
async def update_source(source_id: str, source_update: SourceUpdate):
    """Update a source."""
    try:
        source = await Source.get(source_id)
        if not source:
            raise HTTPException(status_code=404, detail="Source not found")

        # Never save this read snapshot: a worker may have published content or
        # changed processing ownership since the read. Null/omitted metadata
        # remains unchanged; an empty patch still refreshes updated as before.
        metadata = source_update.model_dump(exclude_none=True)
        rows = await repo_update("source", source_id, metadata)
        if not rows:
            raise HTTPException(status_code=404, detail="Source not found")
        source = Source.model_validate(rows[0])

        embedded_chunks = await source.get_embedded_chunks()
        return _source_to_response(source, embedded_chunks=embedded_chunks)
    except HTTPException:
        raise
    except InvalidInputError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_update", e)
        raise HTTPException(status_code=500, detail="Error updating source")


@router.post("/sources/{source_id}/retry", response_model=SourceResponse)
async def retry_source_processing(source_id: str):
    """Retry processing for a failed or stuck source."""
    try:
        # First, verify source exists
        source = await Source.get(source_id)
        if not source:
            raise HTTPException(status_code=404, detail="Source not found")

        if source.processing_attempt and not source.processing_attempt.get("command"):
            source = await source_attempts.reconcile(source)
            if not source.processing_attempt.get("command"):
                raise HTTPException(
                    status_code=409,
                    detail="Submission remains unresolved; retry refused.",
                )

        if source.command:
            try:
                status = await source.get_status()
            except Exception as exc:
                raise HTTPException(
                    status_code=409,
                    detail="Cannot verify prior command status; retry refused.",
                ) from exc
            if status not in {"failed", "canceled", "cancelled"}:
                raise HTTPException(
                    status_code=409,
                    detail="Prior processing is active, completed, or unknown; retry refused.",
                )

        # Get notebooks that this source belongs to. `reference` is a graph edge
        # (RELATE source->reference->notebook), so it only has `in`/`out` columns —
        # there is no `source`/`notebook` column. Mirror the working query at the
        # source-list path above. See issue #861.
        references = await repo_query(
            "SELECT VALUE out FROM reference WHERE in = $source_id",
            {"source_id": ensure_record_id(source.id or source_id)},
        )
        notebook_ids = [str(nb_id) for nb_id in references] if references else []

        if not notebook_ids:
            raise HTTPException(
                status_code=400, detail="Source is not associated with any notebooks"
            )

        # Prepare content_state based on source asset
        content_state = {}
        if source.asset:
            if source.asset.file_path:
                # Don't re-queue a retry for a file content-core can't extract.
                await _assert_file_supported(source.asset.file_path)
                content_state = {
                    "file_path": source.asset.file_path,
                    "delete_source": False,  # Don't delete on retry
                }
            elif source.asset.url:
                content_state = {"url": source.asset.url}
            else:
                raise HTTPException(
                    status_code=400, detail="Source asset has no file_path or url"
                )
        else:
            # Check if it's a text source by trying to get full_text
            if source.full_text:
                content_state = {"content": source.full_text}
            else:
                raise HTTPException(
                    status_code=400, detail="Cannot determine source content for retry"
                )

        try:
            attempt = await source_attempts.claim_retry(source)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        command_id = None
        try:
            # Import command modules to ensure they're registered
            import commands.source_commands  # noqa: F401

            # Submit new command for background processing
            command_input = SourceProcessingInput(
                source_id=str(source.id),
                submission_token=attempt["token"],
                content_state=content_state,
                notebook_ids=notebook_ids,
                transformations=[],  # Use default transformations on retry
                embed=True,  # Always embed on retry
            )

            command_id = await CommandService.submit_command_job(
                "open_notebook",  # app name
                "process_source",  # command name
                command_input.model_dump(),
            )

            logger.info(
                f"Submitted retry processing command: {command_id} for source {source_id}"
            )

            # Update source with new command ID
            # command_id already includes 'command:' prefix
            source = Source(
                **(
                    await source_attempts.bind_command(
                        str(source.id), attempt["token"], command_id
                    )
                )
            )

            # Get current embedded chunks count
            embedded_chunks = await source.get_embedded_chunks()

            status = await _read_bound_command_status(
                source, "source_retry_status_read"
            )
            return _source_to_response(
                source,
                embedded_chunks=embedded_chunks,
                command_id=command_id,
                status=status,
                processing_info={"retry": True, "queued": True},
            )

        except CommandSubmissionUnknownError as exc:
            exc.source_id = str(source.id)
            exc.command_id = command_id or exc.command_id
            raise
        except Exception as exc:
            raise CommandSubmissionUnknownError(
                source_id=str(source.id), command_id=command_id
            ) from exc

    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_retry", e)
        raise HTTPException(status_code=500, detail="Error retrying source processing")


@router.delete("/sources/{source_id}")
async def delete_source(source_id: str):
    """Delete a source."""
    try:
        source = await Source.get(source_id)
        if not source:
            raise HTTPException(status_code=404, detail="Source not found")

        await source.delete()

        return {"message": "Source deleted successfully"}
    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_delete", e)
        raise HTTPException(status_code=500, detail="Error deleting source")


@router.get("/sources/{source_id}/insights", response_model=List[SourceInsightResponse])
async def get_source_insights(source_id: str):
    """Get all insights for a specific source."""
    try:
        source = await Source.get(source_id)
        if not source:
            raise HTTPException(status_code=404, detail="Source not found")

        insights = await source.get_insights()
        return [
            SourceInsightResponse(
                id=insight.id or "",
                source_id=source_id,
                insight_type=insight.insight_type,
                content=insight.content,
                created=insight.created.isoformat() if insight.created else None,
                updated=insight.updated.isoformat() if insight.updated else None,
            )
            for insight in insights
        ]
    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("source_insights", e)
        raise HTTPException(status_code=500, detail="Error fetching insights")


@router.post(
    "/sources/{source_id}/insights",
    response_model=InsightCreationResponse,
    status_code=202,
)
async def create_source_insight(source_id: str, request: CreateSourceInsightRequest):
    """
    Start insight generation for a source by running a transformation.

    This endpoint returns immediately with a 202 Accepted status.
    The transformation runs asynchronously in the background via the job queue.
    Poll GET /sources/{source_id}/insights to see when the insight is ready.
    """
    try:
        # Validate source exists
        source = await Source.get(source_id)
        if not source:
            raise HTTPException(status_code=404, detail="Source not found")

        # Don't queue a transformation the model can only answer by inventing
        # content (e.g. a link that failed to fetch).
        if not source.full_text or not source.full_text.strip():
            raise InvalidInputError("Source has no text content")

        # Validate transformation exists
        transformation = await Transformation.get(request.transformation_id)
        if not transformation:
            raise HTTPException(status_code=404, detail="Transformation not found")

        # Submit transformation as background job (fire-and-forget)
        command_id = await submit_command(
            "open_notebook",
            "run_transformation",
            {
                "source_id": source_id,
                "transformation_id": request.transformation_id,
            },
        )
        logger.info(
            f"Submitted run_transformation command {command_id} for source {source_id}"
        )

        # Return immediately with command_id for status tracking
        return InsightCreationResponse(
            status="pending",
            message="Insight generation started",
            source_id=source_id,
            transformation_id=request.transformation_id,
            command_id=str(command_id),
        )

    except CommandSubmissionUnknownError as exc:
        exc.source_id = source_id
        raise
    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        logger.error(f"Error starting insight generation for source {source_id}: {e}")
        raise HTTPException(status_code=500, detail="Error starting insight generation")
