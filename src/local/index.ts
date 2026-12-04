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
  const sync = new SyncService(store, inTauri ? await tauriSyncPlatform() : { canHost: false });
  // In the app, AI requests go out through Tauri and credentials stay in protected storage.
  const ai = inTauri ? await import("./tauriPlatform") : null;
  const passages = passageRoutes(library, store, ai ? { httpFetch: ai.tauriHttpFetch, secrets: ai.tauriSecrets } : {});
  installFetch(createRouter(library, store, [...passages, ...sync.routes()]));
  void sync.start();
}

/** An address for the printed page, drawn on this device if need be. */
export async function localPagePicture(bookId: string, index: number): Promise<string> {
  if (!library || !store) throw new Error("The local library is not running.");
  const path = await library.reading(() => library!.pageImage(bookId, index));
  return store.url(path);
}
