/**
 * End to end on the hand-labelled boards: render each page as the app does,
 * find the boards, and read them with the board model (frame correction
 * included), then compare with the hand labels.
 *
 *   npx tsx tools/piece-model/e2e.ts BOOKS_DIR MODEL.onnx OUT.jsonl [--all]
 * Held-out books only unless --all. Each line: {book, id, found, unread, kingless,
 * labels, rect, ms}. A labelled board counts as found when a board read on
 * its page overlaps its frame.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openBook, renderPage } from "../../src/engine/book";
import { loadBoardModel } from "../../src/engine/boardModel";
import { initCV } from "../../src/engine/cv";
import { finishBoards, overlap, readPage, type Rect } from "../../src/engine/recognition";

const [booksDir, modelPath, outPath, ...rest] = process.argv.slice(2);
const all = rest.includes("--all");
const ROOT = "tmp/piece-data";
const slug = (name: string) =>
  name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const held = readFileSync("tools/piece-model/data.py", "utf8").match(/HOLDOUT = \[([^\]]*)\]/)![1].match(/"([^"]+)"/g)!.map((s) => s.slice(1, -1));
const isHeld = (id: string) => held.some((h) => id.slice(0, 40).startsWith(h.slice(0, 40)) || h.startsWith(id.slice(0, 40)));

await initCV();
const boardModel = await loadBoardModel(new Uint8Array(readFileSync(modelPath)));
const files = new Map(readdirSync(booksDir).filter((n) => /\.(pdf|epub|mobi)$/i.test(n)).map((n) => [slug(n), n]));
const lines: string[] = [];
let looks = 0;
const started = performance.now();
for (const f of readdirSync(`${ROOT}/labels`).sort()) {
  const book = f.slice(0, -5);
  if (!all && !isHeld(book)) continue;
  const name = files.get(book);
  if (!name) continue;
  const labels = JSON.parse(readFileSync(`${ROOT}/labels/${f}`, "utf8")) as Record<string, string>;
  const recs = new Map(
    readFileSync(`${ROOT}/real/${book}/boards.jsonl`, "utf8").split("\n").filter((l) => l.trim()).map((l) => {
      const r = JSON.parse(l);
      return [r.id as string, r as { page: number; rect: Rect }] as const;
    }),
  );
  const byPage = new Map<number, string[]>();
  for (const id of Object.keys(labels)) {
    const r = recs.get(id);
    if (!r || labels[id] === "skip") continue;
    byPage.set(r.page, [...(byPage.get(r.page) ?? []), id]);
  }
  const opened = openBook(new Uint8Array(readFileSync(join(booksDir, name))), name);
  for (const [index, ids] of byPage) {
    const page = renderPage(opened, index);
    const t0 = performance.now();
    const counted = async (rgb: Parameters<typeof boardModel>[0]) => {
      looks++;
      return boardModel(rgb);
    };
    const reading = await readPage(page.rgb, { model: counted, draw: page.square, stretches: page.stretches });
    const ms = Math.round(performance.now() - t0);
    const { boards, unread } = finishBoards(reading, null);
    for (const id of ids) {
      const truthRect = recs.get(id)!.rect;
      const hit = [...boards, ...unread].sort((a, b) => overlap(b.rect, truthRect) - overlap(a.rect, truthRect))[0];
      const found = !!hit && overlap(hit.rect, truthRect) > 0.3;
      lines.push(
        JSON.stringify({ book, id, found, unread: found ? !!hit.unread : null, kingless: found ? !!hit.kingless : null, labels: found ? hit.labels.join("") : null, rect: found ? hit.rect : null, ms }),
      );
    }
    page.close();
  }
  console.log(book, `${((performance.now() - started) / 1000).toFixed(0)}s, ${looks} model looks`);
}
writeFileSync(outPath, lines.join("\n") + "\n");
