"""Keep diagram IDs attached to locations when recognition is refreshed."""
from pathlib import Path

from .store import read_json, write_json


def _normal_rect(rect, width, height):
    x, y, w, h = rect
    return [x / width, y / height, w / width, h / height]


def _overlap(left, right):
    x, y, w, h = left
    a, b, c, d = right
    intersection = max(0, min(x + w, a + c) - max(x, a)) * max(0, min(y + h, b + d) - max(y, b))
    return intersection / (w * h + c * d - intersection)


def _legacy_locations(directory, index, version):
    page = read_json(directory / f"page-{index}-{version}.json", {})
    return {
        board["id"]: _normal_rect(board["rect"], page["width"], page["height"])
        for board in page.get("boards", [])
    }


def identify_diagrams(directory: Path, index: int, boards: list[dict], width: int, height: int):
    """Match both readable and unread diagrams to unique overlapping locations.

    Keep retired IDs reserved so a disappeared or ambiguous board cannot have
    its corrections applied to a different board. Seed from the cache used by
    the previous reader so existing corrections and links retain their IDs.
    """
    path = directory / f"page-{index}-diagram-ids.json"
    registry = read_json(path, None)
    if registry is None:
        newer = _legacy_locations(directory, index, "v3")
        older = _legacy_locations(directory, index, "v2")
        locations = dict(newer or older)
        reserved = set(newer) | set(older)
        conflicts = [key for key in newer.keys() & older.keys()
                     if _overlap(newer[key], older[key]) < .6]
        registry = {"locations": locations, "reserved": sorted(reserved), "legacyConflicts": conflicts}
    locations = registry["locations"]
    reserved = set(registry["reserved"])
    rects = [_normal_rect(board["rect"], width, height) for board in boards]
    matches = [[key for key, old in locations.items() if _overlap(rect, old) >= .6] for rect in rects]
    counts = {key: sum(key in options for options in matches) for key in locations}
    ambiguous = {key for options in matches for key in options
                 if len(options) != 1 or counts[key] != 1}
    for key in ambiguous:
        del locations[key]
    next_id = max((int(key.rsplit("-b", 1)[1]) for key in reserved), default=-1) + 1
    for board, rect, options in zip(boards, rects, matches):
        if len(options) == 1 and options[0] not in ambiguous:
            key = options[0]
        else:
            key = f"p{index}-b{next_id}"
            next_id += 1
        reserved.add(key)
        locations[key] = rect
        board["id"] = key
        if key in registry["legacyConflicts"]:
            board["legacyIdConflict"] = True
    registry["reserved"] = sorted(reserved)
    write_json(path, registry)
