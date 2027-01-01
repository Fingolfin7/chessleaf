/**
 * Where a local library keeps its files: the app's own data folder in the
 * installed app, the browser's private file system elsewhere, or memory in
 * tests. Paths are relative and use "/".
 */

export interface Store {
  read(path: string): Promise<Uint8Array | null>;
  /** Replace a file in one step. */
  write(path: string, data: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  /** Names of the files and folders in a folder (empty when it does not exist). */
  list(folder: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  /** An address an <img> can show the file from. */
  url(path: string, type?: string): Promise<string>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Read-modify-write steps on one file never interleave. */
const queues = new Map<string, Promise<unknown>>();
function serially<T>(path: string, step: () => Promise<T>): Promise<T> {
  const previous = queues.get(path) ?? Promise.resolve();
  const next = previous.then(step, step);
  queues.set(path, next);
  const cleanup = () => {
    if (queues.get(path) === next) queues.delete(path);
  };
  void next.then(cleanup, cleanup);
  return next;
}

export async function readJson<T>(store: Store, path: string, fallback: T): Promise<T> {
  const bytes = await store.read(path);
  if (!bytes) return fallback;
  try {
    return JSON.parse(decoder.decode(bytes)) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(store: Store, path: string, data: unknown): Promise<void> {
  return serially(path, () => store.write(path, encoder.encode(JSON.stringify(data))));
}

export function updateJson<T>(store: Store, path: string, fallback: T, change: (data: T) => T): Promise<T> {
  return serially(path, async () => {
    const data = change(await readJson(store, path, fallback));
    await store.write(path, encoder.encode(JSON.stringify(data)));
    return data;
  });
}

/** Files kept in memory, for tests. */
export class MemoryStore implements Store {
  files = new Map<string, Uint8Array>();
  async read(path: string) {
    return this.files.get(path) ?? null;
  }
  async write(path: string, data: Uint8Array) {
    this.files.set(path, new Uint8Array(data));
  }
  async remove(path: string) {
    for (const key of [...this.files.keys()]) if (key === path || key.startsWith(path + "/")) this.files.delete(key);
  }
  async list(folder: string) {
    const prefix = folder ? folder + "/" : "";
    const names = new Set<string>();
    for (const key of this.files.keys()) if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split("/")[0]);
    return [...names];
  }
  async exists(path: string) {
    return this.files.has(path) || (await this.list(path)).length > 0;
  }
  async url(path: string, type = "image/png") {
    const bytes = this.files.get(path);
    if (!bytes) throw new Error(`No file ${path}`);
    if (typeof URL.createObjectURL === "function") return URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
    return `data:${type};base64,${btoa(String.fromCharCode(...bytes))}`;
  }
}

/** The browser's origin-private file system. */
export class OpfsStore implements Store {
  private urls = new Map<string, string>();

  private async folder(parts: string[], create: boolean): Promise<FileSystemDirectoryHandle | null> {
    let handle = await navigator.storage.getDirectory();
    for (const part of parts) {
      try {
        handle = await handle.getDirectoryHandle(part, { create });
      } catch {
        return null;
      }
    }
    return handle;
  }

  private split(path: string): [string[], string] {
    const parts = path.split("/").filter(Boolean);
    return [parts.slice(0, -1), parts[parts.length - 1]];
  }

  async read(path: string) {
    const [parents, name] = this.split(path);
    const folder = await this.folder(parents, false);
    if (!folder) return null;
    try {
      const file = await (await folder.getFileHandle(name)).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }

  async write(path: string, data: Uint8Array) {
    const [parents, name] = this.split(path);
    const folder = (await this.folder(parents, true))!;
    const handle = await folder.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(data as BlobPart);
    await writable.close();
    const old = this.urls.get(path);
    if (old) {
      URL.revokeObjectURL(old);
      this.urls.delete(path);
    }
  }

  async remove(path: string) {
    const [parents, name] = this.split(path);
    const folder = await this.folder(parents, false);
    for (const [held, url] of this.urls) {
      if (held !== path && !held.startsWith(`${path}/`)) continue;
      URL.revokeObjectURL(url);
      this.urls.delete(held);
    }
    await folder?.removeEntry(name, { recursive: true }).catch(() => undefined);
  }

  async list(path: string) {
    const folder = await this.folder(path.split("/").filter(Boolean), false);
    if (!folder) return [];
    const names: string[] = [];
    for await (const key of (folder as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(key);
    return names;
  }

  async exists(path: string) {
    const [parents, name] = this.split(path);
    const folder = await this.folder(parents, false);
    if (!folder) return false;
    for (const kind of ["file", "directory"] as const) {
      try {
        if (kind === "file") await folder.getFileHandle(name);
        else await folder.getDirectoryHandle(name);
        return true;
      } catch {
        /* try the other kind */
      }
    }
    return false;
  }

  async url(path: string, type = "image/png") {
    const held = this.urls.get(path);
    if (held) return held;
    const bytes = await this.read(path);
    if (!bytes) throw new Error(`No file ${path}`);
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
    this.urls.set(path, url);
    return url;
  }
}
