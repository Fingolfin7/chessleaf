"""Local-only association measurements. All book-derived output stays outside git.

Run with the project's Python, from the checkout root. Example::

    python tools/association_study.py survey --books D:/Books --output D:/scratch/study

No app, provider, credentials, or owner's application data are loaded.
"""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import os
import re
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pymupdf
from server.textlayer import read_layer


def external(path: str) -> Path:
    result = Path(path).resolve()
    if any((parent / ".git").exists() for parent in (result, *result.parents)):
        raise ValueError("Study output must be outside every git checkout.")
    return result


def write(path: Path, value):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def open_book(path):
    document = pymupdf.open(path)
    if document.is_reflowable:
        document.layout(width=672, height=1032, fontsize=13)
    return document


def font_words(page, scale, layer):
    spans = [span for block in page.get_text("dict")["blocks"] for line in block.get("lines",[]) for span in line["spans"]]
    for word in layer["words"]:
        cx,cy = (word[0]+word[2])/2/scale, (word[1]+word[3])/2/scale
        font = next((span["font"] for span in spans if span["bbox"][0] <= cx <= span["bbox"][2]
                     and span["bbox"][1] <= cy <= span["bbox"][3]), "")
        word[7:] = [font]


def survey(args):
    records = []
    for path in sorted(Path(args.books).rglob("*")):
        if path.suffix.lower() not in (".pdf", ".epub") or not path.is_file():
            continue
        record = {"path": str(path), "title": path.stem, "format": path.suffix[1:]}
        try:
            with open_book(path) as document:
                indexes = sorted({min(len(document)-1, int(len(document)*(.08 + .84*i/max(1,args.pages-1)))) for i in range(args.pages)})
                samples = [{"page": i, "kind": read_layer(document[i], 1)["kind"]} for i in indexes]
                counts = Counter(item["kind"] for item in samples)
                leaders = [kind for kind,count in counts.items() if count == max(counts.values())]
                record.update(pages=len(document), samples=samples, counts=dict(counts),
                              kind=leaders[0] if len(leaders)==1 else "mixed")
        except Exception as exc:
            record.update(kind="error", error=str(exc))
        records.append(record)
        print(record["kind"], path.name, flush=True)
        write(args.output / "survey.json", records)
    print(json.dumps(dict(Counter(record["kind"] for record in records))), flush=True)


def sample(args):
    import cv2
    import numpy as np
    from server.recognition import detect_boards, page_scale
    cv2.setNumThreads(1)
    selected = json.loads(Path(args.selection).read_text(encoding="utf-8-sig"))
    for name in selected:
        path = Path(name)
        key = hashlib.sha256(str(path).encode()).hexdigest()[:12]
        folder = args.output / key
        folder.mkdir(exist_ok=True)
        write(folder / "book.json", {"path": str(path), "title": path.stem})
        total = 0
        with open_book(path) as document:
            indexes = list(dict.fromkeys(min(len(document)-1, int(len(document)*(.12+.72*i/19))) for i in range(20)))
            indexes += [index for index in dict.fromkeys(min(len(document)-1, int(len(document)*(.10+.78*((i*.6180339887)%1)))) for i in range(1,61)) if index not in indexes]
            for index in indexes:
                cached = folder / f"page-{index}.json"
                if cached.exists():
                    record = json.loads(cached.read_text(encoding="utf-8"))
                else:
                    page = document[index]
                    scale = page_scale(page.rect.width, page.rect.height)
                    layer = read_layer(page, scale)
                    if layer["kind"] != "book":
                        write(cached, {"page": index, "kind": layer["kind"], "boards": []})
                        continue
                    started = time.monotonic()
                    pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), colorspace=pymupdf.csRGB, alpha=False)
                    rgb = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, 3)
                    diagnostics = {}
                    boards = detect_boards(rgb, diagnostics)
                    boards += diagnostics.get("unread", [])
                    for number, board in enumerate(boards):
                        board["id"] = f"{index}-{number}"
                        board["rows"] = ["".join(row) for row in board.pop("labels")]
                    neighbours = []
                    for nearby in (index-1, index+1):
                        if 0 <= nearby < len(document):
                            other = document[nearby]
                            neighbours.append({"page": nearby, "width": other.rect.width*scale,
                                               "height": other.rect.height*scale, **read_layer(other, scale)})
                    record = {"page": index, "width": pix.width, "height": pix.height,
                              **layer, "boards": boards, "neighbours": neighbours,
                              "recognitionSeconds": time.monotonic()-started}
                    pix.save(folder / f"page-{index}.png")
                    write(cached, record)
                total += len(record["boards"])
                print(path.stem[:40], index, len(record["boards"]), "total", total, flush=True)
                if total >= args.diagrams:
                    break


def evaluate(args):
    from server.association import propose_associations
    maps = json.loads(Path(args.font_maps).read_text(encoding="utf-8-sig")) if args.font_maps else None
    for book in sorted(args.output.glob("*/book.json")):
        folder = book.parent
        records = [json.loads(path.read_text(encoding="utf-8")) for path in folder.glob("page-*.json")]
        results = []
        for record in sorted(records, key=lambda record: record["page"]):
            if not record.get("boards"):
                continue
            result = propose_associations(record, record.get("neighbours", []), min_plies=1, font_maps=maps)
            for diagram, association in zip(record["boards"], result):
                results.append({"page": record["page"], "diagram": diagram, **association})
        write(folder / "results.json", results)
        print(json.loads(book.read_text(encoding="utf-8"))["title"][:45], "diagrams", len(results), "candidates",
              sum(bool(item["candidates"]) for item in results), "suggestions",
              sum(item["decision"] == "suggest" for item in results), flush=True)


def enrich(args):
    """Index solution references and supply adjacent/distant exact-text pages.

    Indexing is only text extraction, never recognition or a model request.
    Bare numbered prose headings cover common pocket puzzle conventions.
    Font labels are appended to words for optional per-font calibration.
    """
    from server.association import _reference
    from server.recognition import page_scale
    for book in sorted(args.output.glob("*/book.json")):
        record = json.loads(book.read_text(encoding="utf-8"))
        folder = book.parent
        with open_book(record["path"]) as document:
            reference_index = {}
            for index, page in enumerate(document):
                text = page.get_text()
                refs = re.findall(r"\b[Ss]olution\s+(\d+(?:[-.]\d+)?)\b",text)
                refs += re.findall(r"(?m)^\s*(\d{1,4})\.\s+[A-Z][a-z]{2,}",text)
                for ref in set(refs):
                    reference_index.setdefault(ref,[]).append(index)
            write(folder / "reference-index.json", reference_index)
            for path in folder.glob("page-*.json"):
                data = json.loads(path.read_text(encoding="utf-8"))
                if not data.get("boards"):
                    continue
                index = data["page"]
                original = document[index]
                font_words(original,page_scale(original.rect.width,original.rect.height),data)
                nearby = set(range(max(0,index-3),min(len(document),index+4)))-{index}
                refs = [_reference(diagram,data["words"]) for diagram in data["boards"]]
                for ref in refs:
                    nearby.update(sorted(reference_index.get(ref,[]),key=lambda other:abs(other-index))[:3])
                layers = []
                for other_index in sorted(nearby):
                    if other_index == index:
                        continue
                    page = document[other_index]
                    scale = page_scale(page.rect.width,page.rect.height)
                    layer = read_layer(page,scale)
                    if layer["kind"] != "book":
                        continue
                    font_words(page,scale,layer)
                    layers.append({"page":other_index,"width":page.rect.width*scale,"height":page.rect.height*scale,**layer})
                data["neighbours"] = layers
                write(path,data)
        print("Indexed", record["title"][:45],flush=True)


def controls(args):
    import chess
    from server.association import passage_tokens, replay_prefix
    thresholds = (1,2,4,6,8,10,12)
    summary = []
    labels = json.loads(Path(args.labels).read_text(encoding="utf-8-sig")) if args.labels else []
    grounded = {(item["book"],item["diagramId"]) for item in labels if item["label"] == "right" and item["recognitionCorrect"] is True}
    verified = {(item["book"],item["diagramId"]) for item in labels if item["recognitionCorrect"] is True and item["label"] is not None}
    suffix = "-verified" if args.verified_targets else "-grounded" if args.labels else ""
    for book in sorted(args.output.glob("*/book.json")):
        results = json.loads((book.parent / "results.json").read_text(encoding="utf-8"))
        counts = {str(k): {"pairs":0,"matches":0} for k in thresholds}
        controls = []
        # One top candidate per source diagram, not every overlapping suffix.
        for source in results:
            if args.labels and (book.parent.name,source["diagramId"]) not in grounded:
                continue
            if not source["candidates"]:
                continue
            candidate = source["candidates"][0]
            words = [[i*50,0,i*50+48,12,move["printed"],0,0] for i,move in enumerate(candidate["moves"])]
            tokens = passage_tokens(words,max(800,len(words)*50))
            for target in results:
                if args.verified_targets and (book.parent.name,target["diagramId"]) not in verified:
                    continue
                if target["diagramId"] == source["diagramId"]:
                    continue
                if source["diagram"]["fen"].split()[0] == target["diagram"]["fen"].split()[0]:
                    continue
                best = 0
                for turn in ("w","b"):
                    board = chess.Board(target["diagram"]["fen"])
                    board.turn = turn == "w"
                    if not board.is_valid():
                        continue
                    best = max(best, replay_prefix(tokens,0,board.fen())["plies"])
                for k in thresholds:
                    if candidate["plies"] >= k:
                        counts[str(k)]["pairs"] += 1
                        counts[str(k)]["matches"] += best >= k
                controls.append({"source": source["diagramId"], "target": target["diagramId"],
                                 "availablePlies": candidate["plies"], "replayedPlies":best})
        write(book.parent / f"controls{suffix}.json", controls)
        title = json.loads(book.read_text(encoding="utf-8"))["title"]
        search = {}
        for k in thresholds:
            eligible = {item["target"] for item in controls if item["availablePlies"]>=k}
            alerted = {item["target"] for item in controls if item["availablePlies"]>=k and item["replayedPlies"]>=k}
            search[str(k)] = {"targets":len(eligible),"withAnyFalseMatch":len(alerted)}
        summary.append({"title":title,"counts":counts,"search":search})
        print(title[:40], counts, flush=True)
    write(args.output / f"control-summary{suffix}.json", summary)


def summarize(args):
    labels = json.loads(Path(args.labels).read_text(encoding="utf-8-sig"))
    labelled = [item for item in labels if item["label"] is not None]
    rows = []
    for label in labelled:
        folder = args.output / label["book"]
        results = json.loads((folder / "results.json").read_text(encoding="utf-8"))
        item = next(item for item in results if item["diagramId"] == label["diagramId"])
        best = item["candidates"][0] if item["candidates"] else None
        rows.append({**label,"plies":best["plies"] if best else 0,"score":best["score"] if best else 0,
                     "decision":item["decision"],"cleanHit":label["label"]=="right" and label["recognitionCorrect"] is True})

    def stats(items):
        proposed = [item for item in items if item["plies"]]
        known = [item for item in proposed if item["label"] != "uncertain"]
        correct = sum(item["cleanHit"] for item in known)
        return {"audited":len(items),"proposed":len(proposed),"knownProposals":len(known),
                "correct":correct,"wrong":sum(item["label"]=="wrong" for item in known),
                "absent":sum(item["label"]=="absent" for item in items),
                "missed":sum(item["label"]=="missed" for item in items),
                "uncertain":sum(item["label"]=="uncertain" for item in items),
                "precision":correct/len(known) if known else None,
                "coverage":correct/len(items) if items else None}
    summary = {"overall":stats(rows),"books":[],"bins":{},"thresholds":{},"suggestions":stats([item for item in rows if item["decision"]=="suggest"])}
    for book in sorted({item["book"] for item in rows}):
        folder = args.output / book
        results = json.loads((folder / "results.json").read_text(encoding="utf-8"))
        summary["books"].append({"book":book,"title":json.loads((folder/"book.json").read_text(encoding="utf-8"))["title"],
                                 "detected":len(results),**stats([item for item in rows if item["book"]==book])})
    for low,high in ((0,0),(1,1),(2,3),(4,5),(6,7),(8,11),(12,24)):
        summary["bins"][f"{low}-{high}"] = stats([item for item in rows if low<=item["plies"]<=high])
    for k in (1,2,4,6,8,10,12):
        summary["thresholds"][str(k)] = stats([item for item in rows if item["plies"]>=k])
    write(args.output / "audit-summary.json",summary)
    print(json.dumps(summary,ensure_ascii=False,indent=2))


def glyphs(args):
    survey = json.loads((args.output / "survey.json").read_text(encoding="utf-8"))
    results = []
    for book in survey:
        if book["kind"] != "book":
            continue
        fonts = {}
        descriptive = 0
        with open_book(book["path"]) as document:
            for sample in book["samples"]:
                if sample["kind"] != "book":
                    continue
                page = document[sample["page"]]
                descriptive += len(re.findall(r"\b(?:P|Kt|N|B|R|Q|K)[-x](?:K|Q)[A-Z]?[1-8]",page.get_text()))
                for block in page.get_text("dict")["blocks"]:
                    for line in block.get("lines",[]):
                        for span in line["spans"]:
                            counts = fonts.setdefault(span["font"],Counter())
                            counts.update(f"U+{ord(char):04X}" for char in span["text"] if ord(char)>127)
        results.append({"title":book["title"],"descriptiveHits":descriptive,
                        "nonAsciiByFont":{font:dict(counts) for font,counts in fonts.items() if counts}})
    write(args.output / "glyph-survey.json",results)


def repairs(args):
    from server.association import passage_tokens, replay_prefix, single_square_repairs
    import chess
    records = []
    for book in sorted(args.output.glob("*/book.json")):
        folder = book.parent
        selected = json.loads((folder / "audit-selection.json").read_text(encoding="utf-8"))
        results = json.loads((folder / "results.json").read_text(encoding="utf-8"))
        for item in results:
            if item["diagramId"] not in selected:
                continue
            page = json.loads((folder / f"page-{item['page']}.json").read_text(encoding="utf-8"))
            tokens = passage_tokens(page["words"],page["width"],page["boards"])
            x,y,w,h = item["diagram"]["rect"]
            starts = [i for i,t in enumerate(tokens) if t["kind"] in ("number","move") and t["rect"][1]>=y+h-8 and x-w*.4<=(t["rect"][0]+t["rect"][2])/2<=x+w*1.4]
            # Test the first printed run, not whichever suffix a repair makes legal.
            if not starts:
                continue
            start = starts[0]
            for turn in ("w","b"):
                board = chess.Board(item["diagram"]["fen"])
                board.turn = turn == "w"
                baseline = replay_prefix(tokens,start,board.fen())
                if baseline["plies"] >= 6:
                    continue
                uncertain = item["diagram"].get("uncertain",[])[:8]
                if not uncertain:
                    continue
                found = single_square_repairs(tokens,start,board.fen(),squares=uncertain)
                records.append({"book":folder.name,"diagramId":item["diagramId"],"turn":turn,
                                "baselinePlies":baseline["plies"],"squares":uncertain,"repairs":found})
        print("Repairs checked",folder.name,flush=True)
    write(args.output / "repairs.json",records)


def audit(args):
    """Render a deterministic, outcome-stratified audit set; labels stay external.

    Two high-prefix, two medium-prefix, two short-prefix and two no-candidate
    diagrams per book where available. Fill missing bins by page order. This
    is an enriched feasibility sample, not a random estimate of all diagrams.
    """
    from PIL import Image, ImageDraw, ImageFont
    font_path = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "arial.ttf"
    font = ImageFont.truetype(str(font_path), 18)
    small = ImageFont.truetype(str(font_path), 14)
    manifest = []
    for book in sorted(args.output.glob("*/book.json")):
        folder = book.parent
        results = json.loads((folder / "results.json").read_text(encoding="utf-8"))
        groups = [[] for _ in range(4)]
        for item in results:
            best = item["candidates"][0] if item["candidates"] else None
            plies = best["plies"] if best else 0
            groups[0 if plies>=6 else 1 if plies>=3 else 2 if plies else 3].append(item)
        if args.fixed_selection and (folder / "audit-selection.json").exists():
            selected = json.loads((folder / "audit-selection.json").read_text(encoding="utf-8"))
            chosen = [next(item for item in results if item["diagramId"]==key) for key in selected]
        else:
            chosen = [item for group in groups for item in group[:2]]
            chosen += [item for item in results if item not in chosen][:max(0,8-len(chosen))]
        write(folder / "audit-selection.json", [item["diagramId"] for item in chosen])
        for number, item in enumerate(chosen):
            page = json.loads((folder / f"page-{item['page']}.json").read_text(encoding="utf-8"))
            candidate = item["candidates"][0] if item["candidates"] else None
            image = Image.open(folder / f"page-{item['page']}.png").convert("RGB")
            draw = ImageDraw.Draw(image)
            x,y,w,h = item["diagram"]["rect"]
            draw.rectangle((x,y,x+w,y+h), outline="red", width=4)
            if candidate and candidate["sourcePage"] == item["page"]:
                for index in candidate["wordIndices"]:
                    draw.rectangle(page["words"][index][:4],outline="blue",width=2)
            image.thumbnail((950,1250))
            canvas = Image.new("RGB",(1250,1430),"white")
            canvas.paste(image,(0,100))
            draw = ImageDraw.Draw(canvas)
            title = json.loads(book.read_text(encoding="utf-8"))["title"]
            draw.text((8,5), f"{folder.name} / {item['diagramId']} / {title[:68]}", fill="black",font=font)
            text = "ABSENT" if not candidate else f"{candidate['plies']} plies; score {candidate['score']}; margin {item['margin']}; page {candidate['sourcePage']}; {item['decision']}"
            draw.text((8,32),text,fill="black",font=font)
            if candidate:
                draw.text((8,60)," ".join(move["san"] for move in candidate["moves"])[:130],fill="blue",font=small)
            # A simple recognized placement beside the original artwork makes
            # recognition errors inspectable without an external chess renderer.
            import chess
            board = chess.Board(item["diagram"]["fen"])
            for rank in range(8):
                for file in range(8):
                    left,top = 965+file*34,100+rank*34
                    draw.rectangle((left,top,left+34,top+34),fill="#e8ddc5" if (rank+file)%2==0 else "#b8b9a2")
                    piece = board.piece_at(chess.square(file,7-rank))
                    if piece:
                        draw.text((left+9,top+6),piece.symbol(),fill="black",font=font)
            draw.text((965,385),"Recognised: UPPER=white",fill="black",font=small)
            if candidate and candidate["sourcePage"] != item["page"]:
                with open_book(json.loads(book.read_text(encoding="utf-8"))["path"]) as document:
                    other = document[candidate["sourcePage"]]
                    pix = other.get_pixmap(matrix=pymupdf.Matrix(1.3,1.3))
                    other_image = Image.frombytes("RGB",(pix.width,pix.height),pix.samples)
                    other_image.thumbnail((1250,1300))
                    other_image.save(folder / f"audit-{number}-source.png")
            target = folder / f"audit-{number}.png"
            canvas.save(target)
            manifest.append({"book":folder.name,"diagramId":item["diagramId"],"image":str(target),
                             "sourceImage":str(folder/f"audit-{number}-source.png") if candidate and candidate["sourcePage"]!=item["page"] else None,
                             "label":None,"recognitionCorrect":None,"notes":""})
    write(args.output / "audit-manifest.json",manifest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["survey", "sample", "enrich", "evaluate", "controls", "audit", "glyphs", "repairs", "summarize"])
    parser.add_argument("--books", default=os.environ.get("CHESSLEAF_STUDY_BOOKS"))
    parser.add_argument("--output", required=True, type=external)
    parser.add_argument("--pages", type=int, default=12)
    parser.add_argument("--selection", help="External JSON array of absolute local book paths")
    parser.add_argument("--diagrams", type=int, default=22)
    parser.add_argument("--font-maps", help="External JSON font-name to symbol/letter maps, calibrated on separate diagrams")
    parser.add_argument("--fixed-selection", action="store_true", help="Keep the earlier audit diagram IDs after prototype changes")
    parser.add_argument("--labels", help="External labelled audit manifest (required for summarize; filters control sources to clean correct links)")
    parser.add_argument("--verified-targets", action="store_true", help="Also restrict control targets to visually checked correct recognition")
    args = parser.parse_args()
    if (args.command == "survey" and not args.books) or not 1 <= args.pages <= 100:
        parser.error("Supply --books (or CHESSLEAF_STUDY_BOOKS), and 1..100 pages.")
    if (args.command == "summarize" or args.verified_targets) and not args.labels:
        parser.error("This operation requires --labels.")
    if args.command == "sample" and not args.selection:
        parser.error("Sampling requires --selection.")
    input_folders = [Path(args.books).resolve()] if args.books else []
    if args.selection:
        input_folders += [Path(path).resolve().parent for path in json.loads(Path(args.selection).read_text(encoding="utf-8-sig"))]
    if any(args.output.is_relative_to(folder) for folder in input_folders):
        parser.error("Output must be outside the private input library.")
    args.output.mkdir(parents=True,exist_ok=True)
    {"survey": survey, "sample": sample, "enrich": enrich, "evaluate": evaluate, "controls": controls,
     "audit":audit, "glyphs":glyphs, "repairs":repairs, "summarize":summarize}[args.command](args)


if __name__ == "__main__":
    main()
