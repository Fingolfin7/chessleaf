"""Reader source anchors and server-validated, reviewable passage drafts."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import secrets
import threading
import time
from typing import Callable, Literal

import chess
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from .ai_provider import AIProviderError, get_settings, interpret_selection, require_ai_session
from .notation import parse_line
from .passage_review import ChoiceError, cross_check, review_local, review_model
from .position_repair import local_passage, model_passage, suggest_repairs
from .selection import crop_selection
from .textlayer import words_in

_LOCK = threading.RLock()


class InterpretRequest(BaseModel):
    diagramId: str = Field(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    boardPage: int = Field(ge=0, le=10000)
    sourcePage: int = Field(ge=0, le=10000)
    rects: list[list[float]] = Field(default_factory=list, max_length=8)
    text: str | None = Field(default=None, max_length=20000)
    fen: str = Field(max_length=200)
    mode: Literal["auto", "local", "model"] = "local"


class SaveRequest(BaseModel):
    draftId: str = Field(min_length=20, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    replaceId: str | None = Field(default=None, min_length=20, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")


class ReviseRequest(BaseModel):
    draftId: str = Field(min_length=20, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    # A variation, and the start the reader picked from those the review offered.
    branch: str | None = Field(default=None, max_length=90)
    start: str | None = Field(default=None, max_length=90)


def review_passage(kind: str, material, fen: str, choices: dict, diagram: dict, reference: str = "") -> dict:
    """Build the reviewable tree from a draft's stored source, never from client data."""
    tree = review_model(material, fen, choices) if kind == "model" else review_local(material, fen, choices)
    if kind == "model" and reference.strip():
        cross_check(tree, reference)
    repair = suggest_repairs(fen, diagram, model_passage(material) if kind == "model" else local_passage(material))
    if repair:
        tree["repair"] = repair
    return tree


def public(link: dict) -> dict:
    """A stored passage without the source material kept for checking it again."""
    return {key: value for key, value in link.items() if key not in ("proposal", "reference", "choices")}


def _write_json(path: Path, data):
    temporary = path.with_name(path.name + "." + secrets.token_hex(8) + ".tmp")
    try:
        with temporary.open("w", encoding="utf-8") as stream:
            json.dump(data, stream, ensure_ascii=False)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def create_passage_router(data_dir: Path, book_directory: Callable, process_page: Callable,
                          page_text: Callable | None = None) -> APIRouter:
    router = APIRouter(prefix="/api/books/{book_id}/lines", tags=["Linked passages"])

    def link_status(link: dict, boards: dict) -> str | None:
        diagram = boards.get(link["diagramId"])
        if not diagram or (diagram.get("legacyIdConflict") and not link.get("diagramRect")):
            return "unmatched"
        if diagram.get("unread") or diagram["fen"].split()[:4] != link["tree"]["startFen"].split()[:4]:
            return "position_changed"
        return None

    @router.post("/interpret")
    def read_passage(book_id: str, body: InterpretRequest, request: Request):
        directory = book_directory(book_id)
        board_page = process_page(book_id, body.boardPage)
        diagram = next((d for d in board_page["boards"] if d["id"] == body.diagramId), None)
        if diagram is None:
            raise HTTPException(404, "The selected diagram is not on that page. Select it again.")
        try:
            board = chess.Board(body.fen)
            printed = chess.Board(diagram["fen"])
            if not board.is_valid() or board.board_fen() != printed.board_fen():
                raise ValueError("Starting position mismatch")
            # The user may choose whose turn it is, but unseen move-history
            # rights cannot be smuggled into the source-linked starting state.
            if board.castling_rights or board.ep_square is not None:
                raise ValueError("Unverified history")
        except ValueError:
            raise HTTPException(400, "Use the printed diagram and check whose turn it is before linking a passage.") from None
        source_page = process_page(book_id, body.sourcePage)
        warnings = []
        text = body.text
        images = []
        rects = []
        want_model = body.mode in ("model", "auto")
        settings = None
        if want_model:
            require_ai_session(request, data_dir)
            settings = get_settings(data_dir)
        model_ready = bool(want_model and settings and settings["provider"] != "local")
        typed = text or ""
        printed = ""
        if body.rects and text is None and page_text is not None:
            # A born-digital page already holds its exact words; nothing has to
            # be recognised from the picture.
            layer = page_text(book_id, body.sourcePage)
            if layer.get("kind") == "book":
                printed = words_in(layer["words"], body.rects)
        if body.rects:
            try:
                crop = crop_selection(directory / "assets" / f"page-{body.sourcePage}.png",
                    body.rects, source_page["width"], source_page["height"],
                    ocr=text is None and not model_ready and not printed.strip())
            except ValueError as exc:
                raise HTTPException(400, str(exc)) from None
            images = crop["images"]
            rects = [[round(r[0] * source_page["width"]), round(r[1] * source_page["height"]),
                      round(r[2] * source_page["width"]), round(r[3] * source_page["height"])] for r in crop["rects"]]
            warnings.extend(crop["warnings"])
            if text is None:
                text = printed if printed.strip() else crop["text"]
                if printed.strip():
                    warnings.append("Read from the book's own text, so no recognition was needed.")
        text = text or ""
        text_source = "typed" if typed.strip() else "book" if printed.strip() else "recognised"
        if not body.rects and not text.strip():
            raise HTTPException(400, "Highlight a passage or paste the book's moves first.")
        if len(text) > 20000:
            raise HTTPException(400, "Select a shorter passage.")
        source = "local"
        tree = None
        kind, material, reference = "local", text, ""
        if want_model and text_source == "book":
            # Exact text that is plain notation needs neither a model nor its cost.
            # Prose is left to the model; the strict reader must accept every token.
            exact = parse_line(text, board.fen())
            if exact["moves"] and not exact["errors"]:
                tree = review_passage("local", text, board.fen(), {}, diagram)
                want_model = False
        if want_model:
            # Do not let an unpaired LAN visitor spend a stored account's quota.
            if settings["provider"] != "local":
                try:
                    # Only words the reader typed accompany the images.
                    raw = interpret_selection(data_dir, board.fen(), typed, images)
                    # The book's own words, when it has them, independently check
                    # the model's reading; they are never sent to the model.
                    reference = printed if text_source == "book" else ""
                    tree = review_passage("model", raw, board.fen(), {}, diagram, reference)
                    kind, material = "model", raw
                    source = settings["provider"]
                    text_source = "image"
                    warnings.append("Moves were checked for legality. Review the transcription and branch points against the highlighted passage before saving.")
                except (AIProviderError, ValueError) as exc:
                    explanation = exc.message if isinstance(exc, AIProviderError) else str(exc)
                    warnings.append(f"AI reading was unavailable or could not be validated. Using local reading. {explanation}")
            else:
                warnings.append("No AI connection is selected. Using local reading.")
        if tree is None:
            if model_ready and not text.strip() and body.rects:
                # Vision is primary. Only invoke local OCR after a failed model
                # request, never as an intermediary to the model's reading.
                fallback = crop_selection(directory / "assets" / f"page-{body.sourcePage}.png",
                    body.rects, source_page["width"], source_page["height"], ocr=True)
                text = fallback["text"]
                warnings.extend(fallback["warnings"])
            tree = review_passage("local", text, board.fen(), {}, diagram)
            kind, material = "local", text
            warnings.append("Local reading follows the notation's printed order. Check prose and where each variation starts; edit the text if needed."
                            if text_source == "book" else
                            "Local reading follows the notation's printed order. Check OCR, prose, and where each variation starts; edit the text if needed.")
            if not text.strip():
                warnings.append("No text could be read locally. Paste the passage, or connect an image-capable model in Settings.")
        # All positional state in this tree is computed locally. A client saves
        # only this opaque draft id, never a replacement FEN or fabricated tree.
        draft_id = secrets.token_urlsafe(24)
        draft = {"id": draft_id, "diagramId": body.diagramId, "boardPage": body.boardPage,
                 "diagramRect": diagram.get("rect"),
                 "sourcePage": body.sourcePage, "rects": rects,
                 "text": tree["transcript"], "tree": tree, "source": source,
                 "warnings": warnings, "createdAt": time.time(), "textSource": text_source,
                 "kind": kind, "choices": {},
                 **({"proposal": material, "reference": reference} if kind == "model" else {})}
        store_draft(directory, draft)
        return response(draft)

    def store_draft(directory: Path, draft: dict):
        drafts = directory / "drafts"
        with _LOCK:
            drafts.mkdir(exist_ok=True)
            # Keep previews bounded; completed source links live separately.
            existing = sorted(drafts.glob("*.json"), key=lambda p:p.stat().st_mtime)
            for old in existing[:-39]:
                old.unlink(missing_ok=True)
            _write_json(drafts / f"{draft['id']}.json", draft)

    def response(draft: dict) -> dict:
        return {**draft["tree"], "source": draft["source"], "warnings": draft["warnings"], "draftId": draft["id"],
                "linkDraft": {"id": draft["id"]}, "textSource": draft.get("textSource", "recognised")}

    @router.post("/revise")
    def revise_passage(book_id: str, body: ReviseRequest):
        """Re-derive a reading from its stored source: a new variation start, or a corrected diagram.

        No model is asked again. The client names a draft (or a saved passage)
        and, optionally, one of the variation starts the review offered.
        """
        directory = book_directory(book_id)
        with _LOCK:
            path = directory / "drafts" / f"{body.draftId}.json"
            store = directory / "lines.json"
            if path.is_file():
                draft = json.loads(path.read_text(encoding="utf-8"))
                if time.time() - draft["createdAt"] > 24 * 3600:
                    raise HTTPException(410, "This passage preview expired. Read it again.")
            else:
                links = json.loads(store.read_text(encoding="utf-8")) if store.exists() else []
                draft = next((link for link in links if link["id"] == body.draftId), None)
        if draft is None or "kind" not in draft:
            raise HTTPException(404, "Read this passage again before changing it.")
        diagram = next((d for d in process_page(book_id, draft["boardPage"])["boards"] if d["id"] == draft["diagramId"]), None)
        if diagram is None or diagram.get("unread"):
            raise HTTPException(409, "The diagram is no longer available. Select it and read the passage again.")
        fields = diagram["fen"].split()
        fen = " ".join([*fields[:2], "-", "-", *fields[4:]])
        if not chess.Board(fen).is_valid():
            raise HTTPException(400, "Check the printed position and whose turn it is before reading the passage.")
        moved = fen.split()[:2] != draft["tree"]["startFen"].split()[:2]
        choices = {} if moved else dict(draft.get("choices") or {})
        if body.branch:
            if moved:
                raise HTTPException(409, "The diagram has changed. Check the passage again before moving a variation.")
            entry = next((item for item in draft["tree"].get("branches", []) if item["id"] == body.branch), None)
            if entry is None:
                raise HTTPException(400, "That variation is not part of this reading.")
            if body.start in (None, "auto"):
                choices.pop(body.branch, None)
            elif body.start == "none" or any(option["key"] == body.start for option in entry["starts"]):
                choices[body.branch] = body.start
            else:
                raise HTTPException(400, "That start is not one where this variation plays.")
        material = draft.get("proposal") if draft["kind"] == "model" else draft["text"]
        try:
            tree = review_passage(draft["kind"], material, fen, choices, diagram, draft.get("reference", ""))
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        warnings = [w for w in draft["warnings"] if not w.startswith("Checked again from the corrected position")]
        if moved:
            warnings.append("Checked again from the corrected position. The stored reading was used; no model was asked.")
        revised = {**draft, "id": secrets.token_urlsafe(24), "tree": tree, "text": tree["transcript"],
                   "choices": choices, "warnings": warnings, "createdAt": time.time()}
        store_draft(directory, revised)
        return response(revised)

    @router.get("")
    def list_links(book_id: str, sourcePage: int | None = None):
        directory = book_directory(book_id)
        with _LOCK:
            links = json.loads((directory / "lines.json").read_text(encoding="utf-8")) if (directory / "lines.json").exists() else []
        pages = {}
        result = []
        for link in links:
            if sourcePage is not None and link["sourcePage"] != sourcePage:
                continue
            index = link["boardPage"]
            if index not in pages:
                try:
                    pages[index] = {board["id"]: board for board in process_page(book_id, index)["boards"]}
                except HTTPException:
                    pages[index] = {}
            reason = link_status(link, pages[index])
            link = public(link)
            result.append({**link, "reviewReason": reason} if reason else link)
        return {"links": result}

    @router.post("")
    def save_link(book_id: str, body: SaveRequest):
        directory = book_directory(book_id)
        path = directory / "drafts" / f"{body.draftId}.json"
        with _LOCK:
            if not path.is_file():
                raise HTTPException(404, "This passage preview expired. Read it again before saving.")
            draft = json.loads(path.read_text(encoding="utf-8"))
            if time.time() - draft["createdAt"] > 24 * 3600:
                raise HTTPException(410, "This passage preview expired. Read it again before saving.")
            if not draft["tree"]["moves"]:
                raise HTTPException(400, "No verified moves are available to save. Edit the passage and read it again.")
            if any(item["status"] == "suggested" for item in draft["tree"].get("branches", [])):
                raise HTTPException(409, "Confirm where the suggested variation starts, or leave it out, before saving.")
            boards = {board["id"]: board for board in process_page(book_id, draft["boardPage"])["boards"]}
            if link_status(draft, boards):
                raise HTTPException(409, "The diagram has changed. Read the passage from its current starting position before saving.")
            store = directory / "lines.json"
            links = json.loads(store.read_text(encoding="utf-8")) if store.exists() else []
            if body.replaceId:
                existing = next((link for link in links if link["id"] == body.replaceId), None)
                if existing is None or any(existing[key] != draft[key] for key in ("diagramId", "boardPage", "sourcePage")):
                    raise HTTPException(409, "The saved passage no longer matches this diagram.")
                updated = {**draft, "id": existing["id"]}
                _write_json(store, [updated if link["id"] == existing["id"] else link for link in links])
                return public(updated)
            if any(link["id"] == draft["id"] for link in links):
                return public(next(link for link in links if link["id"] == draft["id"]))
            links.append(draft)
            _write_json(store, links)
            return public(draft)
    return router
