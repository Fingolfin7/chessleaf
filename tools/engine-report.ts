/**
 * Compare the Python reference readings with the TypeScript port's.
 *
 *   npx tsx tools/engine-report.ts tmp/engine-compare/python tmp/engine-compare/ts [--json report.json]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Summary = { rect: number[]; rows: string; fen: string; needsReview: boolean; unread: boolean; orientation: string; turnSource: string; uncertain: string[] };
type Raw = { rect: number[]; read: string; confidences: number[]; tiles: string; correlation: number };
type Art = { original: string; background: string; sprites: Record<string, string> };
type Page = {
  index: number;
  render: string;
  width: number;
  height: number;
  candidates: number;
  raw: Raw[];
  details: ([number, number, string] | null)[];
  pass1: Summary[];
  pass2: Summary[];
  art: Art[];
  seconds: number;
};
type Book = { book: string; pages?: Page[]; glyphs?: Record<string, { changed: number }>; samples?: number; error?: string; skipped?: string };

const [pythonDir, tsDir, ...rest] = process.argv.slice(2);
const jsonOut = rest.includes("--json") ? rest[rest.indexOf("--json") + 1] : null;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const squaresApart = (a: string, b: string) => [...a].filter((ch, i) => ch !== b[i]).length;

const totals = {
  books: 0,
  pages: 0,
  renderSame: 0,
  detailCrops: 0,
  detailSame: 0,
  candidatesSame: 0,
  rawBoards: 0,
  rawRectSame: 0,
  rawReadSame: 0,
  tilesSame: 0,
  maxConfidenceGap: 0,
  boards1: 0,
  boards1Same: 0,
  boards2: 0,
  boards2Same: 0,
  boards2FenSame: 0,
  squaresDiffering: 0,
  glyphBooks: 0,
  glyphSame: 0,
  artBoards: 0,
  artSame: 0,
  pythonSeconds: 0,
  tsSeconds: 0,
};
const problems: string[] = [];
const perBook: Record<string, unknown>[] = [];

function compareBoards(label: string, book: string, page: number, a: Summary[], b: Summary[], key: "boards1" | "boards2") {
  const sameKey = key === "boards1" ? "boards1Same" : "boards2Same";
  totals[key] += Math.max(a.length, b.length);
  if (a.length !== b.length) problems.push(`${book} p${page} ${label}: ${a.length} boards in Python, ${b.length} in TS`);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const [x, y] = [a[i], b[i]];
    if (same(x, y)) totals[sameKey]++;
    else {
      const fields = Object.keys(x).filter((k) => !["confidence", "meanConfidence"].includes(k) && !same(x[k as keyof Summary], y[k as keyof Summary]));
      if (!fields.length) totals[sameKey]++;
      else problems.push(`${book} p${page} ${label} board ${i}: differs in ${fields.join(", ")}${fields.includes("rows") ? ` (${squaresApart(x.rows, y.rows)} squares: ${x.rows} vs ${y.rows})` : ""}`);
    }
    if (key === "boards2") {
      if (x.fen === y.fen) totals.boards2FenSame++;
      totals.squaresDiffering += squaresApart(x.rows, y.rows);
    }
  }
}

for (const name of readdirSync(pythonDir).filter((n) => n.endsWith(".json")).sort()) {
  if (!existsSync(join(tsDir, name))) continue;
  const py: Book = JSON.parse(readFileSync(join(pythonDir, name), "utf8"));
  const ts: Book = JSON.parse(readFileSync(join(tsDir, name), "utf8"));
  if (py.error || ts.error || ts.skipped) {
    problems.push(`${py.book}: ${py.error ? "Python error " + py.error : ""} ${ts.error ? "TS error " + ts.error.split("\n")[0] : ""}`);
    continue;
  }
  totals.books++;
  const before = { ...totals };
  const pages = py.pages!;
  pages.forEach((p, i) => {
    const t = ts.pages![i];
    totals.pages++;
    totals.pythonSeconds += p.seconds;
    totals.tsSeconds += t.seconds;
    if (p.render === t.render) totals.renderSame++;
    else problems.push(`${py.book} p${p.index}: render differs (${p.width}x${p.height} vs ${t.width}x${t.height})`);
    p.details.forEach((d, k) => {
      if (!d) return;
      totals.detailCrops++;
      if (same(d, t.details[k])) totals.detailSame++;
      else if (!same(d.slice(0, 2), t.details[k]?.slice(0, 2))) problems.push(`${py.book} p${p.index}: detail crop ${d.slice(0, 2)} vs ${t.details[k]?.slice(0, 2)}`);
    });
    if (p.candidates === t.candidates) totals.candidatesSame++;
    else problems.push(`${py.book} p${p.index}: ${p.candidates} candidates in Python, ${t.candidates} in TS`);
    totals.rawBoards += Math.max(p.raw.length, t.raw.length);
    for (let k = 0; k < Math.min(p.raw.length, t.raw.length); k++) {
      const [x, y] = [p.raw[k], t.raw[k]];
      if (same(x.rect, y.rect)) totals.rawRectSame++;
      else problems.push(`${py.book} p${p.index} raw ${k}: rect ${x.rect} vs ${y.rect}`);
      if (x.read === y.read) totals.rawReadSame++;
      if (x.tiles === y.tiles) totals.tilesSame++;
      if (same(x.rect, y.rect)) {
        for (let s = 0; s < 64; s++) totals.maxConfidenceGap = Math.max(totals.maxConfidenceGap, Math.abs(x.confidences[s] - y.confidences[s]));
      }
    }
    compareBoards("before glyphs", py.book, p.index, p.pass1, t.pass1, "boards1");
    compareBoards("final", py.book, p.index, p.pass2, t.pass2, "boards2");
    totals.artBoards += p.art.length;
    p.art.forEach((a, k) => {
      if (same(a.original, t.art[k]?.original) && same(a.background, t.art[k]?.background) && same(a.sprites, t.art[k]?.sprites)) totals.artSame++;
    });
  });
  if (Object.keys(py.glyphs ?? {}).length || Object.keys(ts.glyphs ?? {}).length) {
    totals.glyphBooks++;
    const shape = (g: Book["glyphs"]) => Object.fromEntries(Object.entries(g ?? {}).map(([k, v]) => [k, v.changed]));
    if (same(shape(py.glyphs), shape(ts.glyphs))) totals.glyphSame++;
    else problems.push(`${py.book}: glyphs learned ${JSON.stringify(shape(py.glyphs))} vs ${JSON.stringify(shape(ts.glyphs))}`);
  }
  perBook.push({
    book: py.book,
    pages: totals.pages - before.pages,
    finalBoards: totals.boards2 - before.boards2,
    finalSame: totals.boards2Same - before.boards2Same,
    pythonSeconds: Number((totals.pythonSeconds - before.pythonSeconds).toFixed(1)),
    tsSeconds: Number((totals.tsSeconds - before.tsSeconds).toFixed(1)),
  });
}

// Artwork kept as raw pixels for the first pages of each book.
const art = { files: 0, identical: 0, missing: 0, pixels: 0, differing: 0, largest: 0 };
const pythonArt = join(pythonDir, "art");
if (existsSync(pythonArt)) {
  for (const book of readdirSync(pythonArt)) {
    const theirs = join(tsDir, "art", book);
    if (!existsSync(theirs)) continue;
    for (const file of readdirSync(join(pythonArt, book))) {
      art.files++;
      if (!existsSync(join(theirs, file))) {
        art.missing++;
        problems.push(`artwork ${book}/${file} missing in TS`);
        continue;
      }
      const a = readFileSync(join(pythonArt, book, file));
      const b = readFileSync(join(theirs, file));
      if (a.length !== b.length) {
        problems.push(`artwork ${book}/${file}: size ${a.length} vs ${b.length}`);
        continue;
      }
      let differing = 0;
      for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i]);
        if (d) {
          differing++;
          art.largest = Math.max(art.largest, d);
        }
      }
      art.pixels += a.length;
      art.differing += differing;
      if (!differing) art.identical++;
    }
  }
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(2)}%` : "-");
console.log(`Books ${totals.books}, pages ${totals.pages}`);
console.log(`Page renders identical      ${totals.renderSame}/${totals.pages} (${pct(totals.renderSame, totals.pages)})`);
console.log(`Sharper diagram crops same  ${totals.detailSame}/${totals.detailCrops} (${pct(totals.detailSame, totals.detailCrops)})`);
console.log(`Candidate counts same       ${totals.candidatesSame}/${totals.pages}`);
console.log(`Boards read: rect same      ${totals.rawRectSame}/${totals.rawBoards}, tile-model reading same ${totals.rawReadSame}, squares identical ${totals.tilesSame}`);
console.log(`Largest confidence gap      ${totals.maxConfidenceGap.toFixed(5)}`);
console.log(`Boards before glyphs same   ${totals.boards1Same}/${totals.boards1} (${pct(totals.boards1Same, totals.boards1)})`);
console.log(`Final boards same           ${totals.boards2Same}/${totals.boards2} (${pct(totals.boards2Same, totals.boards2)}), FEN same ${totals.boards2FenSame}, squares differing ${totals.squaresDiffering}`);
console.log(`Glyph models same           ${totals.glyphSame}/${totals.glyphBooks}`);
console.log(`Artwork hashes identical    ${totals.artSame}/${totals.artBoards}`);
console.log(
  `Artwork pixels (sampled)    ${art.files} images, ${art.identical} identical, ${pct(art.differing, art.pixels)} of values differ, largest difference ${art.largest}`,
);
console.log(`Time per page               Python ${(totals.pythonSeconds / totals.pages).toFixed(2)}s, TS ${(totals.tsSeconds / totals.pages).toFixed(2)}s`);
console.log(`\n${problems.length} differences${problems.length ? ":" : ""}`);
for (const line of problems.slice(0, 60)) console.log("  " + line);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ totals, perBook, problems }, null, 1));
