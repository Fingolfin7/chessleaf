"""Correct hand labels: python fixlabel.py BOOKPREFIX:ID:d1=Q,f1=B ...  ('1' for empty)"""
import json, os, sys
for spec in sys.argv[1:]:
    pre, bid, sets = spec.split(":")
    book = next(b[:-5] for b in sorted(os.listdir("tmp/piece-data/labels")) if b.startswith(pre))
    path = f"tmp/piece-data/labels/{book}.json"
    lab = json.load(open(path))
    s = list(lab[bid])
    for a in sets.split(","):
        sq, v = a.split("=")
        i = (8 - int(sq[1])) * 8 + "abcdefgh".index(sq[0])
        print(book[:30], bid, sq, s[i], "->", v)
        s[i] = v
    lab[bid] = "".join(s)
    json.dump(lab, open(path, "w"), indent=0)
