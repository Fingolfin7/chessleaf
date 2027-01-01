/**
 * Chessleaf as an installed app: the library lives on this device and the
 * reader's /api requests are answered here, with no server.
 */
import { Engine } from "../engine/client";
import { LocalLibrary, type PieceProgress } from "./library";
import { originalFiles, type Originals } from "./originals";
import { createRouter, installFetch } from "./router";
import { passageRoutes } from "./passages";
import { OpfsStore, type Store } from "./store";
import { SyncService, tauriSyncPlatform } from "./syncService";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let library: LocalLibrary | null = null;
let store: Store | null = null;
let originals: Originals | null = null;

export async function startLocalLibrary() {
  store = inTauri ? new (await import("./tauriStore")).TauriStore() : new OpfsStore();
  library = new LocalLibrary(store, new Engine());
  // In the app, AI requests go out through Tauri and credentials stay in protected storage.
  const [syncPlatform, ai] = inTauri
    ? await Promise.all([tauriSyncPlatform(), import("./tauriPlatform")])
    : [{ canHost: false }, null] as const;
  const sync = new SyncService(store, syncPlatform);
  const passages = passageRoutes(library, store, ai ? { httpFetch: ai.tauriHttpFetch, secrets: ai.tauriSecrets } : {});
  if (inTauri) originals = await originalFiles();
  installFetch(createRouter(library, store, [...passages, ...sync.routes()], originals));
  library.setHidden(document.hidden);
  document.addEventListener("visibilitychange", () => library?.setHidden(document.hidden));
  void library.finishRemovals();
  void sync.start();
}

/** An address for the printed page, drawn on this device if need be. */
export async function localPagePicture(bookId: string, index: number, signal?: AbortSignal): Promise<string> {
  if (!library || !store) throw new Error("The local library is not running.");
  const path = await library.pageImage(bookId, index, signal);
  return store.url(path);
}

/** The app's own file picker, which remembers where a book is; undefined where only the browser's is offered. */
export const pickOriginal = () => originals?.pick;

/** Read through a book until every piece has been cut from it once; quiet when there is nothing left to do. */
export async function localPieceSearch(bookId: string, start: number, onProgress: (progress: PieceProgress) => void, signal: AbortSignal) {
  if (!library || !store) return;
  const files = store;
  const prefix = library.assetPrefix(bookId);
  await library
    .findPieces(
      bookId,
      start,
      async (progress) => {
        const sprites = await Promise.all(
          Object.entries(progress.sprites).map(async ([key, path]) => [key, await files.url(`books/${bookId}/assets/${path.slice(prefix.length)}`).catch(() => "")]),
        );
        if (!signal.aborted) onProgress({ ...progress, sprites: Object.fromEntries(sprites.filter(([, url]) => url)) });
      },
      signal,
    )
    .catch((error) => console.debug("The search for this book's pieces stopped.", error));
}

/** Recognise one page in advance after the reader pauses on the current page. */
export function localReadAhead(bookId: string, index: number) {
  return library?.readAhead(bookId, index);
}
