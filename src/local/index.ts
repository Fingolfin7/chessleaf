/**
 * Chessleaf as an installed app: the library lives on this device and the
 * reader's /api requests are answered here, with no server.
 */
import { Engine } from "../engine/client";
import { LocalLibrary } from "./library";
import { createRouter, installFetch } from "./router";
import { passageRoutes } from "./passages";
import { OpfsStore, type Store } from "./store";
import { SyncService, tauriSyncPlatform } from "./syncService";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let library: LocalLibrary | null = null;
let store: Store | null = null;

export async function startLocalLibrary() {
  store = inTauri ? new (await import("./tauriStore")).TauriStore() : new OpfsStore();
  library = new LocalLibrary(store, new Engine());
  // In the app, AI requests go out through Tauri and credentials stay in protected storage.
  const [syncPlatform, ai] = inTauri
    ? await Promise.all([tauriSyncPlatform(), import("./tauriPlatform")])
    : [{ canHost: false }, null] as const;
  const sync = new SyncService(store, syncPlatform);
  const passages = passageRoutes(library, store, ai ? { httpFetch: ai.tauriHttpFetch, secrets: ai.tauriSecrets } : {});
  installFetch(createRouter(library, store, [...passages, ...sync.routes()]));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) library?.cancelReadAhead(false);
  });
  void sync.start();
}

/** An address for the printed page, drawn on this device if need be. */
export async function localPagePicture(bookId: string, index: number, signal?: AbortSignal): Promise<string> {
  if (!library || !store) throw new Error("The local library is not running.");
  const path = await library.pageImage(bookId, index, signal);
  return store.url(path);
}


/** Recognise one page in advance after the reader pauses on the current page. */
export function localReadAhead(bookId: string, index: number) {
  return library?.readAhead(bookId, index);
}
