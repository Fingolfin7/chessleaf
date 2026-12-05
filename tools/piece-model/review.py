"""Hand-labelling workflow.

  sheets:  python review.py sheets NAME SELECTION.jsonl
           SELECTION lines: {book, id, labels (proposal), other? (second opinion)}
           writes tmp/piece-data/review/NAME/NNN.png, two boards per picture,
           and NAME/manifest.jsonl.
  apply:   python review.py apply NAME
           reads tmp/piece-data/review/NAME/corrections.txt, lines
               <sheet number>.<0|1> ok
               <sheet number>.<0|1> e4=. c2=R a1=k      (squares as printed on the sheet)
               <sheet number>.<0|1> skip                 (not a readable diagram)
           and merges the result into tmp/piece-data/labels/<book>.json.
Square names on the sheets follow the picture (a..h left to right, 8 at the
top), whichever way the diagram is printed.
"""
import json
import os
import sys

import cv2

sys.path.insert(0, os.path.dirname(__file__))
import sheet

ROOT = "tmp/piece-data"


def square_index(name):
    f = "abcdefgh".index(name[0])
    r = 8 - int(name[1])
    return r * 8 + f


def sheets(name, selection):
    out = f"{ROOT}/review/{name}"
    os.makedirs(out, exist_ok=True)
    items = [json.loads(l) for l in open(selection) if l.strip()]
    with open(f"{out}/manifest.jsonl", "w") as man:
        for n in range(0, len(items), 2):
            pics = []
            for k, it in enumerate(items[n:n + 2]):
                rec = next(json.loads(l) for l in open(f"{ROOT}/real/{it['book']}/boards.jsonl") if l.strip() and json.loads(l)["id"] == it["id"])
                pics.append(sheet.board_sheet(f"{ROOT}/real/{it['book']}/{it['id']}.png", rec["inner"], it["labels"], it.get("other"),
                                              title=f"#{n // 2}.{k}  {it['book'][:40]} {it['id']}"))
                man.write(json.dumps({"sheet": f"{n // 2}.{k}", **it}) + "\n")
            img = pics[0] if len(pics) == 1 else sheet.pair(*pics)
            cv2.imwrite(f"{out}/{n // 2:03d}.png", cv2.cvtColor(img, cv2.COLOR_RGB2BGR))
    print(len(items), "boards on", (len(items) + 1) // 2, "sheets")


def apply(name):
    out = f"{ROOT}/review/{name}"
    man = {m["sheet"]: m for m in (json.loads(l) for l in open(f"{out}/manifest.jsonl") if l.strip())}
    done = {}
    for line in open(f"{out}/corrections.txt"):
        line = line.split("#")[0].strip()
        if not line:
            continue
        key, *rest = line.split()
        m = man[key]
        if rest == ["skip"]:
            labels = "skip"
        else:
            labels = list(m["labels"])
            for fix in rest:
                if fix == "ok":
                    continue
                sq, lab = fix.split("=")
                assert lab in "1.KQRBNPkqrbnp" and len(lab) == 1, fix
                labels[square_index(sq)] = "1" if lab == "." else lab
            labels = "".join(labels)
        done.setdefault(m["book"], {})[m["id"]] = labels
    os.makedirs(f"{ROOT}/labels", exist_ok=True)
    total = 0
    for book, new in done.items():
        path = f"{ROOT}/labels/{book}.json"
        cur = json.load(open(path)) if os.path.exists(path) else {}
        cur.update(new)
        json.dump(cur, open(path, "w"), indent=0)
        total += len(new)
    print("labelled", total, "boards in", len(done), "books;", len(man) - total, "on sheets not yet reviewed")


if __name__ == "__main__":
    if sys.argv[1] == "sheets":
        sheets(sys.argv[2], sys.argv[3])
    else:
        apply(sys.argv[2])
