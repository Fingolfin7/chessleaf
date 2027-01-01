/**
 * Keeping two devices' libraries in step over the local network.
 *
 * What the reader made (books' records, reading progress, corrected
 * diagrams, analysis and linked passages) is split into small records. Each
 * device stamps a record when it sees it change; when two devices meet, the
 * later stamp wins and deletions travel as tombstones. Everything else in a
 * book's folder (page readings, learned glyphs, artwork) is worked out again
 * on the device that needs it.
 *
 * Book files and correction artwork travel as files, checked on arrival.
 */
import { readJson, updateJson, writeJson, type Store } from "./store";

/** When a device saw a record change: milliseconds, a tie-breaking counter, and the device. */
export type Stamp = { t: number; c: number; d: string };
export type Entry = { stamp: Stamp; hash: string; deleted?: boolean };
export type Manifest = {
  device: string;
  entries: Record<string, Entry>;
  /** Books the reader took off this device; another device keeps its own copy. */
  removed?: string[];
};
export type SyncRecord = { key: string; entry: Entry; value?: unknown };

/** One side of a sync: this device, or another reached over the network. */
export interface SyncPeer {
  manifest(): Promise<Manifest>;
  records(keys: string[]): Promise<SyncRecord[]>;
  /** Take these records; returns the files the device now lacks. */
  apply(records: SyncRecord[]): Promise<string[]>;
  readFile(path: string): Promise<Uint8Array | null>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
}

/** Books taken off this device, by id, with when. */
export type Removed = Record<string, number>;
export const REMOVED = "sync/removed.json";

type State = { device: string; entries: Record<string, Entry> };

const BOOK = /^[a-f0-9]{20}$/;
const FILE = /^books\/([a-f0-9]{20})\/(source\.(pdf|epub|mobi)|assets\/[A-Za-z0-9_-]+\.png)$/;
const encoder = new TextEncoder();

export function newer(a: Stamp, b: Stamp) {
  return a.t !== b.t ? a.t > b.t : a.c !== b.c ? a.c > b.c : a.d > b.d;
}

/** JSON with sorted keys, so equal values hash equally on every device. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((key) => (value as Record<string, unknown>)[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** When the reader made this value, if it says. */
function madeAt(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const field of ["updated", "opened", "createdAt"]) {
    if (typeof record[field] === "number" && Number.isFinite(record[field])) return Math.round((record[field] as number) * 1000);
  }
  return null;
}

/** A book file is the one its id names: the first 20 hex digits of its SHA-256. */
export async function checkFile(path: string, bytes: Uint8Array) {
  const match = FILE.exec(path);
  if (!match) throw new Error(`Not a library file: ${path}`);
  if (match[2].startsWith("source.") && (await digest(bytes)).slice(0, 20) !== match[1]) throw new Error("The book arrived damaged. Sync again.");
  if (match[2].endsWith(".png") && !(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) throw new Error("A picture arrived damaged. Sync again.");
}

type Kinds = Record<string, unknown>;

/** The reader's own records in one book folder, by sync key. */
async function bookRecords(store: Store, id: string): Promise<Kinds> {
  const dir = `books/${id}`;
  const records: Kinds = {};
  const book = await readJson<Record<string, unknown> | null>(store, `${dir}/book.json`, null);
  if (!book) return records;
  records[`book/${id}`] = book;
  const progress = await readJson<unknown>(store, `${dir}/progress.json`, null);
  if (progress) records[`progress/${id}`] = progress;
  for (const [file, kind] of [
    ["corrections.json", "correction"],
    ["analysis.json", "analysis"],
  ]) {
    const map = await readJson<Record<string, unknown>>(store, `${dir}/${file}`, {});
    for (const [key, value] of Object.entries(map)) records[`${kind}/${id}/${key}`] = value;
  }
  const lines = await readJson<{ id: string }[]>(store, `${dir}/lines.json`, []);
  if (Array.isArray(lines)) for (const link of lines) if (link && typeof link.id === "string") records[`line/${id}/${link.id}`] = link;
  return records;
}

/** Files a record needs on the device that keeps it. */
function filesOf(key: string, value: unknown): string[] {
  const [kind, id] = key.split("/");
  if (!value || typeof value !== "object") return [];
  if (kind === "book") {
    const source = (value as { source?: unknown }).source;
    return typeof source === "string" && FILE.test(source) ? [source] : [];
  }
  if (kind === "correction") {
    const art = (value as { art?: { backgroundUrl?: string; sprites?: Record<string, string> } }).art;
    if (!art) return [];
    return [art.backgroundUrl, ...Object.values(art.sprites ?? {})]
      .filter((name): name is string => typeof name === "string")
      .map((name) => `books/${id}/assets/${name}`)
      .filter((path) => FILE.test(path));
  }
  return [];
}

/** This device's side of a sync. */
export class LocalSync implements SyncPeer {
  private busy: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly afterApply: (books: string[]) => void = () => undefined,
  ) {}

  private serially<T>(step: () => Promise<T>): Promise<T> {
    const next = this.busy.then(step, step);
    this.busy = next.catch(() => undefined);
    return next;
  }

  private async state(): Promise<State> {
    const state = await readJson<State | null>(this.store, "sync/state.json", null);
    if (state?.device) return state;
    const device = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const fresh = { device, entries: {} };
    await writeJson(this.store, "sync/state.json", fresh);
    return fresh;
  }

  async deviceId() {
    return (await this.state()).device;
  }

  /** A stamp later than this record's last one, at the time the reader made the change. */
  private stamp(state: State, at: number, previous?: Stamp): Stamp {
    const t = Math.max(at, previous ? previous.t : 0);
    const c = previous && t === previous.t ? previous.c + 1 : 0;
    return { t, c, d: state.device };
  }

  private removed() {
    return readJson<Removed>(this.store, REMOVED, {});
  }

  private async current(removed: Removed): Promise<Kinds> {
    const records: Kinds = {};
    for (const id of await this.store.list("books")) if (BOOK.test(id) && !(id in removed)) Object.assign(records, await bookRecords(this.store, id));
    return records;
  }

  /** Stamp what changed since the last look. */
  private async scan(): Promise<{ state: State; records: Kinds; removed: Removed }> {
    const state = await this.state();
    const removed = await this.removed();
    const records = await this.current(removed);
    let changed = false;
    // A removed book is forgotten, not marked deleted: deletions would reach the other device's copy.
    for (const key of Object.keys(state.entries)) {
      if (!(key.split("/")[1] in removed)) continue;
      delete state.entries[key];
      changed = true;
    }
    for (const [key, value] of Object.entries(records)) {
      const hash = await digest(encoder.encode(canonical(value)));
      const entry = state.entries[key];
      if (entry && !entry.deleted && entry.hash === hash) continue;
      state.entries[key] = { stamp: this.stamp(state, madeAt(value) ?? Date.now(), entry?.stamp), hash };
      changed = true;
    }
    for (const [key, entry] of Object.entries(state.entries)) {
      if (entry.deleted || key in records) continue;
      state.entries[key] = { stamp: this.stamp(state, Date.now(), entry.stamp), hash: "", deleted: true };
      changed = true;
    }
    if (changed) await writeJson(this.store, "sync/state.json", state);
    return { state, records, removed };
  }

  manifest(): Promise<Manifest> {
    return this.serially(async () => {
      const { state, removed } = await this.scan();
      return { device: state.device, entries: state.entries, removed: Object.keys(removed) };
    });
  }

  records(keys: string[]): Promise<SyncRecord[]> {
    return this.serially(async () => {
      const { state, records } = await this.scan();
      return keys.filter((key) => state.entries[key]).map((key) => ({ key, entry: state.entries[key], value: state.entries[key].deleted ? undefined : records[key] }));
    });
  }

  apply(incoming: SyncRecord[]): Promise<string[]> {
    return this.serially(async () => {
      const { state, removed } = await this.scan();
      const books = new Set<string>();
      const wanted = new Set<string>();
      for (const record of incoming) {
        const [kind, id, item] = record.key.split("/");
        if (!BOOK.test(id ?? "") || id in removed) continue;
        const mine = state.entries[record.key];
        if (mine && !newer(record.entry.stamp, mine.stamp)) continue;
        const value = record.entry.deleted ? undefined : record.value;
        const dir = `books/${id}`;
        if (kind === "book") {
          if (value === undefined) continue; // Books are never removed by another device.
          const book = value as { source?: string };
          if (typeof book.source !== "string" || !FILE.test(book.source) || !book.source.startsWith(`${dir}/`)) continue;
          await writeJson(this.store, `${dir}/book.json`, value);
        } else if (kind === "progress") {
          if (value === undefined) await this.store.remove(`${dir}/progress.json`);
          else await writeJson(this.store, `${dir}/progress.json`, value);
        } else if ((kind === "correction" || kind === "analysis") && item) {
          await updateJson<Record<string, unknown>>(this.store, `${dir}/${kind === "correction" ? "corrections" : "analysis"}.json`, {}, (map) => {
            const { [item]: _, ...rest } = map;
            return value === undefined ? rest : { ...rest, [item]: value };
          });
        } else if (kind === "line" && item) {
          await updateJson<{ id: string }[]>(this.store, `${dir}/lines.json`, [], (links) => {
            const list = Array.isArray(links) ? links : [];
            const at = list.findIndex((link) => link.id === item);
            if (value === undefined) return list.filter((link) => link.id !== item);
            if (at >= 0) return list.map((link, index) => (index === at ? (value as { id: string }) : link));
            return [...list, value as { id: string }];
          });
        } else continue;
        state.entries[record.key] = record.entry;
        books.add(id);
      }
      await writeJson(this.store, "sync/state.json", state);
      // Files any kept record needs that are not here yet.
      const records = await this.current(removed);
      for (const [key, value] of Object.entries(records)) {
        for (const path of filesOf(key, value)) if (!(await this.store.exists(path))) wanted.add(path);
      }
      if (books.size) this.afterApply([...books]);
      return [...wanted];
    });
  }

  async readFile(path: string) {
    if (!FILE.test(path)) return null;
    return this.store.read(path);
  }

  async writeFile(path: string, bytes: Uint8Array) {
    await checkFile(path, bytes);
    await this.store.write(path, bytes);
  }
}

export type SyncReport = { sent: number; received: number; files: number; missing: string[] };

/** Bring two devices' libraries in step. */
export async function syncWith(local: SyncPeer, remote: SyncPeer, progress: (message: string) => void = () => undefined): Promise<SyncReport> {
  progress("Comparing libraries…");
  const [mine, theirs] = await Promise.all([local.manifest(), remote.manifest()]);
  const ahead = (entry: Entry, other?: Entry) =>
    !other || ((other.hash !== entry.hash || !!other.deleted !== !!entry.deleted) && newer(entry.stamp, other.stamp));
  const wants = ({ removed = [] }: Manifest, key: string) => !removed.includes(key.split("/")[1]);
  const pull = Object.keys(theirs.entries).filter((key) => wants(mine, key) && ahead(theirs.entries[key], mine.entries[key]));
  const push = Object.keys(mine.entries).filter((key) => wants(theirs, key) && ahead(mine.entries[key], theirs.entries[key]));
  const received = pull.length ? await remote.records(pull) : [];
  const localNeeds = await local.apply(received);
  const sent = push.length ? await local.records(push) : [];
  const remoteNeeds = await remote.apply(sent);
  let files = 0;
  const missing: string[] = [];
  for (const path of localNeeds) {
    progress(path.includes("/source.") ? "Copying a book…" : "Copying diagram pictures…");
    const bytes = await remote.readFile(path);
    if (!bytes) {
      missing.push(path);
      continue;
    }
    await local.writeFile(path, bytes);
    files++;
  }
  for (const path of remoteNeeds) {
    progress(path.includes("/source.") ? "Sending a book…" : "Sending diagram pictures…");
    const bytes = await local.readFile(path);
    if (!bytes) {
      missing.push(path);
      continue;
    }
    await remote.writeFile(path, bytes);
    files++;
  }
  return { sent: sent.length, received: received.length, files, missing };
}
