This is an offline feasibility harness, not an application integration. Use the
project Python from the checkout root. No provider or `server.app` is imported.
The tile recognizer uses the locally installed fenshot ONNX weights (`npm ci`).
Do not install packages in another checkout's shared Python environment.

Set `CHESSLEAF_STUDY_BOOKS` or pass `--books`. Every command requires `--output`
pointing to a disposable directory outside **all** git checkouts. The input
library is read only. Extracted words, FENs, pages, labels and measurements are
private output; do not stage or upload them.

Run these commands in order, replacing the paths:

```powershell
python tools/association_study.py survey --books D:/private-books --output D:/scratch/association
# Create an external selection.json: an array of absolute PDF/EPUB file paths.
python tools/association_study.py sample --selection D:/scratch/selection.json --output D:/scratch/association
python tools/association_study.py enrich --output D:/scratch/association
python tools/association_study.py evaluate --output D:/scratch/association
python tools/association_study.py audit --output D:/scratch/association
python tools/association_study.py controls --output D:/scratch/association
# Fill eye-labels.json from the panels (keep it separate from the generated manifest).
python tools/association_study.py summarize --labels D:/scratch/association/eye-labels.json --output D:/scratch/association
python tools/association_study.py controls --labels D:/scratch/association/eye-labels.json --output D:/scratch/association
python tools/association_study.py controls --labels D:/scratch/association/eye-labels.json --verified-targets --output D:/scratch/association
python tools/association_study.py repairs --output D:/scratch/association
python tools/association_study.py glyphs --output D:/scratch/association
```

`survey` classifies up to twelve evenly spaced interior pages per file with
the existing `read_layer`. Report the full counts, not just the plurality book
label. Ties are `mixed`. Short documents may have fewer distinct sample pages.
The survey does not establish that notation glyphs are intact.

`sample` recognizes pages sequentially with two ONNX threads and one OpenCV
thread. It stops at 22 detected/readable-or-unread diagrams, or after its fixed
page schedule is exhausted. It caches outside the checkout and resumes existing
pages. These are detected diagrams, not independently counted printed diagrams;
missed diagrams need a separate detection-recall study. Delete the *external*
cache before comparing a changed recognizer, and record its git revision.

`enrich` supplies three pages on either side and up to three matching solution
reference pages per diagram. It appends font labels to words and indexes explicit
solution labels and bare numbered prose headings. This is convention matching,
not semantic document understanding. `evaluate --font-maps path.json` accepts
external font-to-symbol mappings; calibrate on separate known diagrams and keep
all tied maps withheld. Unicode replacement characters cannot be decoded with
a character substitution. The inference helper is in `server/association.py`.

`audit` makes eight page-and-recognition panels per book where available: up to
two each with long (6+), medium (3–5), short (1–2) and absent top candidates,
then fills from page order. This is deliberately outcome enriched, not random.
Inspect the panel and any `sourceImage`, then fill the external manifest with
`right`, `wrong`, `missed`, `absent`, or `uncertain`, a recognition correctness
flag and notes. `right` requires the selected prefix to actually start from the
printed diagram, not merely appear somewhere in its game's analysis. A missing
candidate with an available solution is `missed`, not `absent`. A legal prefix
does not establish the rest of a passage or its branch relationships. After
changing the prototype, use `audit --fixed-selection` and inspect candidates
again; this holds diagram IDs fixed but does not make the sample held out.

`controls` uses one top prefix per source diagram against every different
recognized diagram from the same book. Identical placements are excluded.
Either valid turn is tried and the pair counts once. Each threshold has its own
denominator: only source prefixes long enough to test it. Related positions and
repeated opening structures remain in the control. They measure practical
confusion, not independent random-chess probability. The default source pool
is unverified; restrict it to visually accepted sources for the grounded result.
Use `--labels` for that restriction, and `--verified-targets` to restrict target
positions too. The three control output filenames are distinct. Per-target
search counts report the multiple-comparison effect as well as per-pair rates.

`repairs` tries the first on-page run on audited diagrams with fewer than six
clean plies, replacing/removing one of at most eight uncertain squares. It does
not search every square or every distant solution. Repairs are diagnostics,
never clean hits. A long repaired replay must still be checked against the
picture: many altered positions can leave the printed moves legal.

Always report denominators, half-move counts, audit selection, abstentions,
incorrect links, undetected diagrams, calibration changes and unverified cases.
Scores are heuristics, not calibrated probabilities. No silent auto-linking is
implemented; the prototype's conservative `suggest` flag is experimental.
