import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore, readJson, writeJson } from "../../src/local/store";
import type { Engine } from "../../src/engine/client";
import { LocalLibrary } from "../../src/local/library";
import { LocalSync, syncWith } from "../../src/local/sync";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

async function bookId(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 20);
}

async function library() {
  const store = new MemoryStore();
  return { store, sync: new LocalSync(store) };
}

async function addBook(store: MemoryStore, title = "Endgames") {
  const bytes = new TextEncoder().encode(`%PDF ${title}`);
  const id = await bookId(bytes);
  const dir = `books/${id}`;
  await store.write(`${dir}/source.pdf`, bytes);
  await writeJson(store, `${dir}/book.json`, { id, title, pageCount: 9, format: "PDF", initialPage: 0, source: `${dir}/source.pdf`, opened: 1000 });
  // Worked out on each device; never sent.
  await writeJson(store, `${dir}/page-1-v7.json`, { boards: [] });
  return { id, dir };
}

test("a library arrives whole on a new device", async () => {
  const a = await library();
  const b = await library();
  const { id, dir } = await addBook(a.store);
  await writeJson(a.store, `${dir}/progress.json`, { page: 4, updated: 1100 });
  await a.store.write(`${dir}/assets/p1-b0-cabc-background.png`, PNG);
  await a.store.write(`${dir}/assets/p1-b0-cabc-wK.png`, PNG);
  await writeJson(a.store, `${dir}/corrections.json`, {
    "p1-b0": { rows: ["8"], art: { backgroundUrl: "p1-b0-cabc-background.png", sprites: { wK: "p1-b0-cabc-wK.png" } }, updated: 1200 },
  });
  await writeJson(a.store, `${dir}/analysis.json`, { "p1-b0": { w: { rootFen: "x", nodes: [], updated: 1300 } } });
  await writeJson(a.store, `${dir}/lines.json`, [{ id: "L1", createdAt: 1400 }]);

  const report = await syncWith(b.sync, a.sync);
  assert.equal(report.received, 5);
  assert.equal(report.sent, 0);
  assert.equal(report.files, 3);
  assert.deepEqual(report.missing, []);
  for (const file of ["book.json", "progress.json", "corrections.json", "analysis.json", "lines.json", "source.pdf", "assets/p1-b0-cabc-wK.png"]) {
    assert.deepEqual(b.store.files.get(`${dir}/${file}`), a.store.files.get(`${dir}/${file}`), file);
  }
  assert.equal(b.store.files.has(`${dir}/page-1-v7.json`), false);
  assert.equal((await readJson<{ id: string }>(b.store, `${dir}/book.json`, { id: "" })).id, id);

  // Nothing left to do afterwards, in either direction.
  const again = await syncWith(a.sync, b.sync);
  assert.deepEqual([again.sent, again.received, again.files], [0, 0, 0]);
});

test("changes and deletions travel both ways, and the later change wins", async () => {
  const a = await library();
  const b = await library();
  const { dir } = await addBook(a.store);
  await writeJson(a.store, `${dir}/progress.json`, { page: 1, updated: 2000 });
  await writeJson(a.store, `${dir}/corrections.json`, { "p1-b0": { rows: ["8"], updated: 2000 }, "p2-b0": { turn: "b", updated: 2000 } });
  await syncWith(b.sync, a.sync);

  // The phone reads on and removes a correction; the computer reads on too, earlier.
  await writeJson(b.store, `${dir}/progress.json`, { page: 7, updated: 3000 });
  await writeJson(b.store, `${dir}/corrections.json`, { "p2-b0": { turn: "b", updated: 2000 } });
  await writeJson(a.store, `${dir}/progress.json`, { page: 5, updated: 2500 });
  await writeJson(a.store, `${dir}/analysis.json`, { "p2-b0": { b: { rootFen: "y", updated: 2600 } } });

  await syncWith(b.sync, a.sync);
  for (const store of [a.store, b.store]) {
    assert.equal((await readJson<{ page: number }>(store, `${dir}/progress.json`, { page: -1 })).page, 7);
    assert.deepEqual(Object.keys(await readJson(store, `${dir}/corrections.json`, {})), ["p2-b0"]);
    assert.deepEqual(Object.keys(await readJson(store, `${dir}/analysis.json`, {})), ["p2-b0"]);
  }
});

test("a book removed on one device stays on the other, whole, and comes back only when opened again", async () => {
  const a = await library();
  const b = await library();
  const { id, dir } = await addBook(a.store);
  const pdf = (await a.store.read(`${dir}/source.pdf`))!;
  await writeJson(a.store, `${dir}/progress.json`, { page: 4, updated: 1100 });
  await writeJson(a.store, `${dir}/analysis.json`, { "p1-b0": { w: { rootFen: "x", nodes: [], updated: 1300 } } });
  await syncWith(b.sync, a.sync);

  const engine = { call: async () => ({ pageCount: 9, title: "Endgames", format: "PDF" }) } as unknown as Engine;
  const computer = new LocalLibrary(a.store, engine);
  await computer.removeBook(id);
  // The other device reads on, and either may start the sync.
  await writeJson(b.store, `${dir}/progress.json`, { page: 6, updated: 9000 });
  for (const report of [await syncWith(b.sync, a.sync), await syncWith(a.sync, b.sync)]) {
    assert.deepEqual([report.sent, report.received, report.files], [0, 0, 0]);
  }
  assert.deepEqual(await a.store.list(dir), []);
  assert.ok(b.store.files.has(`${dir}/source.pdf`));
  assert.deepEqual(Object.keys(await readJson(b.store, `${dir}/analysis.json`, {})), ["p1-b0"]);

  await computer.importBook(pdf, "Endgames.pdf");
  await syncWith(b.sync, a.sync);
  assert.equal((await readJson<{ page: number }>(a.store, `${dir}/progress.json`, { page: -1 })).page, 6);
  assert.deepEqual(Object.keys(await readJson(a.store, `${dir}/analysis.json`, {})), ["p1-b0"]);
});

test("a damaged book is refused", async () => {
  const a = await library();
  const { dir } = await addBook(a.store);
  await assert.rejects(a.sync.writeFile(`${dir}/source.pdf`, new TextEncoder().encode("not this book")), /damaged/);
  await assert.rejects(a.sync.writeFile(`../private/key`, PNG), /Not a library file/);
  assert.equal(await a.sync.readFile("sync/state.json"), null);
});

test("a phone pairs with the computer and syncs over HTTP", async () => {
  const { SyncService } = await import("../../src/local/syncService");
  const { checkFile } = await import("../../src/local/sync");
  const computer = new MemoryStore();
  const phone = new MemoryStore();
  let hostCode = "";
  const host = new SyncService(computer, {
    canHost: true,
    startHost: async (code) => {
      hostCode = code;
      return { address: "10.0.0.2", port: 47813 };
    },
    stopHost: async () => undefined,
  });
  // What the computer's Rust endpoint does, over a pretend network.
  const network: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (new Headers(init?.headers).get("Authorization") !== `Bearer ${hostCode}`) return json({ detail: "This pairing code is not right." }, 401);
    if (url.pathname === "/sync/hello") return json({ app: "Chessleaf" });
    if (url.pathname === "/sync/file") {
      const path = url.searchParams.get("path")!;
      if (init?.method === "PUT") {
        const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
        await checkFile(path, bytes);
        await computer.write(path, bytes);
        return json({});
      }
      const bytes = await computer.read(path);
      return bytes ? new Response(bytes as BodyInit) : json({ detail: "missing" }, 404);
    }
    return json(await host.answer(url.pathname.replace("/sync/", ""), String(init?.body ?? "")));
  };
  const status = await host.setHosting(true);
  assert.equal(status.role, "computer");
  const { dir } = await addBook(computer, "Computer book");
  const { dir: phoneDir } = await addBook(phone, "Phone book");
  await writeJson(phone, `${phoneDir}/progress.json`, { page: 3, updated: 5000 });

  const handset = new SyncService(phone, { canHost: false, http: network });
  await assert.rejects(handset.pair("10.0.0.2", "WRON-GCOD-EXXX"), /pairing code is not right/);
  const paired = await handset.pair("10.0.0.2", (status as { code: string }).code.toLowerCase());
  assert.equal(paired.role, "phone");
  assert.equal((paired as { error: string | null }).error, null);
  assert.ok(phone.files.has(`${dir}/source.pdf`), "the computer's book reached the phone");
  assert.ok(computer.files.has(`${phoneDir}/source.pdf`), "the phone's book reached the computer");
  assert.equal((await readJson<{ page: number }>(computer, `${phoneDir}/progress.json`, { page: -1 })).page, 3);
  // Device settings and keys stay on their device.
  assert.deepEqual(Object.keys(await readJson(computer, "private/sync.json", {})), ["host"]);
  assert.deepEqual(Object.keys(await readJson(phone, "private/sync.json", {})), ["phone"]);
});
