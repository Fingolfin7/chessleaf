import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, type LocalLibrary, type PageBoard } from "../../src/local/library";
import { passageRoutes, type PassageOptions } from "../../src/local/passages";
import { rowsOf } from "../../src/local/passages/positionRepair";
import { createRouter } from "../../src/local/router";
import { MemoryStore, readJson, writeJson } from "../../src/local/store";
import type { TextLayer } from "../../src/engine/text";
import { CHECKS, CORRECTED, fakeModelOutput, fakeSecrets, IMAGE, KP, MISREAD, node, proposal, sideline, START } from "./passageFixtures";

const BOOK = "0123456789abcdef0123";
const LINES = "/api/books/" + BOOK + "/lines";
const DRAFTS = "books/" + BOOK + "/drafts";
const BASIC = "1. e4 e5 2. Nf3 (2. Bc4 Nf6) Nc6";
const imagePath = "books/" + BOOK + "/assets/page-0.png";

async function reader(fen = START, httpFetch?: PassageOptions["httpFetch"]) {
  const store = new MemoryStore();
  await store.write(imagePath, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  const diagram: PageBoard = {
    id: "p0-b0", fen, rect: [10, 10, 80, 80], orientation: "white", rows: rowsOf(fen, "white"), uncertain: [],
    confidence: 1, meanConfidence: 1, turnSource: "unknown", needsReview: false,
    originalUrl: "", backgroundUrl: "", sprites: {}, warnings: [],
  };
  let layer: TextLayer = { kind: "none", words: [] };
  let providerCalls = 0;
  let crops = 0;
  const record = async (id: string) => {
    if (id !== BOOK) throw new ApiError(404, "Book not found");
  };
  const pageView = async (id: string, page: number) => {
    await record(id);
    if (page !== 0) throw new ApiError(404, "Page not found");
    return { width: 400, height: 400, boards: [diagram] };
  };
  const library = { record, pageView, reading: (work: () => Promise<unknown>) => work(),
    pageText: async () => layer, pageImage: async () => imagePath } as unknown as LocalLibrary;
  const makeRouter = () => createRouter(library, store, passageRoutes(library, store, {
    secrets: fakeSecrets(),
    httpFetch: async (url, init) => {
      providerCalls++;
      if (!httpFetch) throw new Error("Unexpected request");
      return httpFetch(url, init);
    },
    cropImages: async (png, width, height, boxes) => {
      assert.deepEqual([...png], [0x89, 0x50, 0x4e, 0x47]);
      assert.deepEqual([width, height], [400, 400]);
      assert.ok(boxes.length);
      crops++;
      return boxes.map(() => IMAGE);
    },
  }));
  let router = makeRouter();
  async function send(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
    const response = await router(new Request("http://tauri.localhost" + path, { method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) }));
    return { status: response.status, json: await response.json() };
  }
  return {
    store, send, diagram,
    restart: () => { router = makeRouter(); },
    setBookText(text: string) {
      layer = { kind: "book", words: text.split(" ").map((word, i) => [20 + i, 20, 24 + i, 30, word, 0, 0]) };
    },
    get providerCalls() { return providerCalls; },
    get crops() { return crops; },
    read: (changes: Record<string, unknown> = {}) => send(LINES + "/interpret", {
      diagramId: diagram.id, boardPage: 0, sourcePage: 0, fen, rects: [[10, 10, 200, 80]],
      text: BASIC, mode: "local", ...changes,
    }),
    enableApi: () => send("/api/ai/settings", { provider: "api", apiKey: "fixture-api-key" }, "PUT"),
  };
}

test("notation and linked passage routes save verified moves and reload persisted links", async () => {
  const r = await reader();
  const notation = await r.send("/api/notation", { text: "1. e4 e5" });
  assert.equal(notation.status, 200);
  assert.deepEqual(notation.json.moves.map((move: { san: string }) => move.san), ["e4", "e5"]);
  const { status, json } = await r.read();
  assert.equal(status, 200);
  assert.equal(json.source, "local");
  assert.equal(json.startFen, START);
  assert.equal(json.moves.length, 4);
  assert.deepEqual(json.errors, []);
  const [first, retry] = await Promise.all([
    r.send(LINES, { draftId: json.draftId, tree: { moves: [{ uci: "a1a8" }] } }),
    r.send(LINES, { draftId: json.draftId }),
  ]);
  assert.equal(first.status, 200);
  assert.deepEqual(retry, first);
  assert.equal(first.json.tree.moves[0].uci, "e2e4");
  assert.deepEqual(first.json.rects, [[10, 10, 200, 80]]);
  assert.equal(first.json.choices, undefined);
  r.restart();
  assert.deepEqual((await r.send(LINES + "?sourcePage=0")).json.links, [first.json]);
  assert.deepEqual((await r.send(LINES + "?sourcePage=1")).json.links, []);
  assert.equal((await readJson<unknown[]>(r.store, "books/" + BOOK + "/lines.json", [])).length, 1);
  assert.equal(r.providerCalls, 0);
});

test("passage routes reject invalid source, expired previews and changed diagrams", async () => {
  const r = await reader();
  const invalid = await r.send(LINES + "/interpret", { sourcePage: -1 });
  assert.equal(invalid.status, 422);
  assert.deepEqual(invalid.json.detail.map(({ type, loc }: { type: string; loc: string[] }) => [type, loc]), [
    ["missing", ["body", "diagramId"]],
    ["missing", ["body", "boardPage"]],
    ["greater_than_equal", ["body", "sourcePage"]],
    ["missing", ["body", "fen"]],
  ]);
  for (const [changes, status] of [
    [{ fen: START.replace(" - - ", " KQkq - ") }, 400],
    [{ fen: KP }, 400],
    [{ diagramId: "other" }, 404],
    [{ rects: [[-1, 0, 10, 10]] }, 400],
    [{ rects: [], text: "" }, 400],
    [{ boardPage: -1 }, 422],
  ] as const) {
    assert.equal((await r.read(changes)).status, status);
  }
  const empty = await r.read({ text: "Unreadable commentary" });
  assert.equal((await r.send(LINES, { draftId: empty.json.draftId })).json.detail,
    "No verified moves are available to save. Edit the passage and read it again.");
  const draft = (await r.read()).json;
  assert.equal((await r.send(LINES, { draftId: draft.draftId })).status, 200);
  r.diagram.fen = KP;
  assert.equal((await r.send(LINES)).json.links[0].reviewReason, "position_changed");
  assert.equal((await r.send(LINES, { draftId: draft.draftId })).status, 409);
  const path = DRAFTS + "/" + draft.draftId + ".json";
  const stored = await readJson<Record<string, unknown>>(r.store, path, {});
  await writeJson(r.store, path, { ...stored, createdAt: 0 });
  assert.equal((await r.send(LINES, { draftId: draft.draftId })).status, 410);
  assert.equal((await r.send(LINES + "/revise", { draftId: draft.draftId })).status, 410);
  assert.equal((await r.send(LINES + "/revise", { draftId: "f".repeat(28) })).status, 404);
});

test("selected images reach the model directly, and exact book notation stays local", async () => {
  const inputs: unknown[] = [];
  const r = await reader(START, async (_, init) => {
    inputs.push(JSON.parse(String(init?.body)).input);
    return fakeModelOutput(proposal([node("a", null, "e4"), node("b", "a", "e5")]));
  });
  assert.equal((await r.enableApi()).status, 200);
  const scanned = (await r.read({ text: undefined, mode: "model" })).json;
  assert.equal(scanned.source, "api");
  assert.equal(scanned.textSource, "image");
  assert.equal(scanned.moves[0].uci, "e2e4");
  assert.equal(scanned.warnings.some((warning: string) => warning.includes("Local text recognition")), false);
  assert.deepEqual(inputs, [[{ role: "user", content: [
    { type: "input_text", text: JSON.stringify({ startingFen: START, selectedBookText: "" }) },
    { type: "input_image", image_url: IMAGE, detail: "high" },
  ] }]]);
  r.setBookText("1. e4 e5");
  const bornDigital = (await r.read({ text: undefined, mode: "auto" })).json;
  assert.equal(bornDigital.source, "local");
  assert.equal(bornDigital.textSource, "book");
  assert.equal(bornDigital.transcript, "1. e4 e5");
  assert.equal(r.providerCalls, 1);
});

test("provider failure keeps typed moves playable and reports unavailable OCR on scanned pages", async () => {
  const r = await reader(START, async () => { throw new Error("private provider details"); });
  await r.enableApi();
  const typed = (await r.read({ mode: "model" })).json;
  assert.equal(typed.source, "local");
  assert.equal(typed.moves[0].san, "e4");
  assert.match(typed.warnings.join(" "), /Using local reading/);
  assert.doesNotMatch(typed.warnings.join(" "), /private provider details/);
  const blank = (await r.read({ text: undefined, mode: "model" })).json;
  assert.equal(blank.source, "local");
  assert.deepEqual(blank.moves, []);
  assert.match(blank.warnings.join(" "), /Local text recognition is unavailable/);
  assert.equal(r.crops, 2);
  assert.equal(r.providerCalls, 2);
});

test("model draft cross-check, branch confirmation and replacement all use stored source", async () => {
  const r = await reader(KP, async () => fakeModelOutput(sideline()));
  await r.enableApi();
  r.setBookText("After 1 e4 Kd7 2 Kd2 Ke6 (but 1...Ke7 2 Ke2 holds) 3 Kd3");
  const { json: draft } = await r.read({ text: undefined, mode: "model" });
  assert.equal(draft.crossCheck.source, "book");
  assert.equal(draft.moves[3].printCheck, "check");
  const [branch] = draft.branches;
  assert.equal(branch.status, "suggested");
  assert.equal((await r.send(LINES, { draftId: draft.draftId })).status, 409);
  for (const change of [{ branch: "m:invented", start: "root" }, { branch: branch.id, start: "m:e" }, { branch: branch.id, start: "e2e4" }]) {
    assert.equal((await r.send(LINES + "/revise", { draftId: draft.draftId, ...change })).status, 400);
  }
  const confirmed = await r.send(LINES + "/revise", {
    draftId: draft.draftId, branch: branch.id, start: "m:a", fen: MISREAD, proposal: { nodes: [] },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.json.startFen, KP);
  assert.equal(confirmed.json.branches[0].status, "chosen");
  assert.notEqual(confirmed.json.draftId, draft.draftId);
  const saved = (await r.send(LINES, { draftId: confirmed.json.draftId })).json;
  assert.equal(saved.proposal, undefined);
  assert.equal(saved.reference, undefined);
  const moved = (await r.send(LINES + "/revise", { draftId: saved.id, branch: branch.id, start: "m:c" })).json;
  assert.equal(moved.moves[3].variations[0].moves[0].san, "Ke7");
  assert.equal((await r.send(LINES, { draftId: moved.draftId, replaceId: saved.id })).json.id, saved.id);
  assert.equal((await r.send(LINES)).json.links.length, 1);
  assert.equal(r.providerCalls, 1);
});

test("a repaired diagram replays the previous reading without calling AI", async () => {
  const r = await reader(MISREAD);
  const draft = (await r.read({ text: CHECKS })).json;
  assert.equal(draft.repair.options[0].square, "d1");
  r.diagram.fen = CORRECTED;
  const revised = (await r.send(LINES + "/revise", { draftId: draft.draftId })).json;
  assert.deepEqual(revised.moves.map((move: { san: string }) => move.san), ["Qh5+", "Kd8", "Qh8+", "Kc7"]);
  assert.equal(revised.repair, undefined);
  assert.match(revised.warnings.join(" "), /no model was asked/);
  assert.equal((await r.send(LINES + "/revise", { draftId: draft.draftId, branch: "v1", start: "o1" })).status, 409);
  assert.equal(r.providerCalls, 0);
});
