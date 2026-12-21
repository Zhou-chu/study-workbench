import asyncio
from typing import List, Literal, Optional

from fastapi import APIRouter, HTTPException, Query

from api.models import NoteCreate, NoteResponse, NoteUpdate
from api.personal_contracts import NoteConflictResponse, NoteRequiredResponse
from open_notebook.domain.notebook import Note
from open_notebook.exceptions import (
    InvalidInputError,
    NotFoundError,
    OpenNotebookError,
)
from open_notebook.utils.boundary_logging import log_boundary_failure

router = APIRouter()
_NOTE_TITLE_TIMEOUT_SECONDS = 15
_DEFAULT_NOTE_TITLE = "Untitled Note"


def _note_response(note: Note) -> NoteResponse:
    return NoteResponse(
        id=note.id or "",
        revision=note.revision,
        title=note.title,
        content=note.content,
        note_type=note.note_type,
        created=str(note.created),
        updated=str(note.updated),
    )


@router.get("/notes", response_model=List[NoteResponse])
async def get_notes(
    notebook_id: Optional[str] = Query(None, description="Filter by notebook ID"),
):
    """Get all notes with optional notebook filtering."""
    try:
        if notebook_id:
            # Get notes for a specific notebook
            from open_notebook.domain.notebook import Notebook

            notebook = await Notebook.get(notebook_id)
            notes = await notebook.get_notes()
        else:
            # Get all notes
            notes = await Note.get_all(order_by="updated desc")

        return [_note_response(note) for note in notes]
    except HTTPException:
        raise
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Notebook not found")
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("note_list_read", e)
        raise HTTPException(status_code=500, detail="Error fetching notes") from None


@router.post("/notes", response_model=NoteResponse)
async def create_note(note_data: NoteCreate):
    """Create a new note."""
    try:
        # Validate before invoking a model, so rejected drafts cost no inference.
        note_type: Optional[Literal["human", "ai"]] = None
        if note_data.note_type in ("human", "ai"):
            note_type = note_data.note_type  # type: ignore[assignment]
        elif note_data.note_type is not None:
            raise HTTPException(
                status_code=400, detail="note_type must be 'human' or 'ai'"
            )

        new_note = Note(
            title=note_data.title,
            content=note_data.content,
            note_type=note_type,
        )
        if not new_note.title and new_note.note_type == "ai" and new_note.content:
            from open_notebook.graphs.prompt import graph as prompt_graph

            prompt = "Based on the Note below, please provide a Title for this content, with max 15 words"
            new_note.title = _DEFAULT_NOTE_TITLE
            try:
                async with asyncio.timeout(_NOTE_TITLE_TIMEOUT_SECONDS):
                    # LangGraph accepts partial graph state at runtime.
                    result = await prompt_graph.ainvoke(  # type: ignore[call-overload]
                        {"input_text": new_note.content, "prompt": prompt}
                    )
            except Exception as error:
                # Titles are optional. Neither provider failure nor a provider
                # timeout should block saving the user's validated note.
                log_boundary_failure("note_title_generate", error, level="WARNING")
            else:
                title = result.get("output")
                if isinstance(title, str) and title.strip():
                    new_note.title = title.strip()

        command_id = await new_note.save(notebook_id=note_data.notebook_id)

        return _note_response(new_note).model_copy(
            update={"command_id": str(command_id) if command_id else None}
        )
    except HTTPException:
        raise
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Notebook not found")
    except InvalidInputError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("note_create_request", e)
        raise HTTPException(status_code=500, detail="Error creating note") from None


@router.get("/notes/{note_id}", response_model=NoteResponse)
async def get_note(note_id: str):
    """Get a specific note by ID."""
    try:
        note = await Note.get(note_id)

        return _note_response(note)
    except HTTPException:
        raise
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Note not found")
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("note_detail_read", e)
        raise HTTPException(status_code=500, detail="Error fetching note") from None


@router.put(
    "/notes/{note_id}",
    response_model=NoteResponse,
    responses={
        409: {"model": NoteConflictResponse},
        428: {"model": NoteRequiredResponse},
    },
)
async def update_note(note_id: str, note_update: NoteUpdate):
    """Update a note."""
    try:
        note = await Note.get(note_id)

        # Update only provided fields
        if note_update.title is not None:
            note.title = note_update.title
        if note_update.content is not None:
            note.content = note_update.content
        if note_update.note_type is not None:
            if note_update.note_type in ("human", "ai"):
                note.note_type = note_update.note_type  # type: ignore[assignment]
            else:
                raise HTTPException(
                    status_code=400, detail="note_type must be 'human' or 'ai'"
                )

        from open_notebook.config import get_note_write_mode
        from open_notebook.exceptions import NoteRevisionRequired

        if (
            note_update.expected_revision is None
            and get_note_write_mode() == "multiclient"
        ):
            raise NoteRevisionRequired()
        fields = note_update.model_dump(
            exclude_none=True, exclude={"expected_revision"}
        )
        # Apply only supplied fields against the transaction row. Legacy omission
        # remains unconditional; domain saves otherwise use their loaded base.
        from open_notebook.database.note_repository import update_note as commit_note

        result = await commit_note(
            note_id=note_id,
            fields=fields,
            expected_revision=note_update.expected_revision,
            mode=get_note_write_mode(),
        )
        note = Note(**result.native)
        command_id = await note.submit_embedding()

        return _note_response(note).model_copy(
            update={"command_id": str(command_id) if command_id else None}
        )
    except HTTPException:
        raise
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Note not found")
    except InvalidInputError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("note_update_request", e)
        raise HTTPException(status_code=500, detail="Error updating note") from None


@router.delete("/notes/{note_id}")
async def delete_note(note_id: str):
    """Delete a note."""
    try:
        note = await Note.get(note_id)

        await note.delete()

        return {"message": "Note deleted successfully"}
    except HTTPException:
        raise
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Note not found")
    except OpenNotebookError:
        raise
    except Exception as e:
        log_boundary_failure("note_delete_request", e)
        raise HTTPException(status_code=500, detail="Error deleting note") from None
