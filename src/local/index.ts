/**
 * Chessleaf as an installed app: the library lives on this device and the
 * reader's /api requests are answered here, with no server.
 */
import { Engine } from "../engine/client";
import { LocalLibrary } from "./library";
import { createRouter, installFetch, type Route } from "./router";
import { OpfsStore, type Store } from "./store";

export { isLocalApp } from "./mode";
export { passageRoutes } from "./passages";
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let library: LocalLibrary | null = null;
let store: Store | null = null;

export async function startLocalLibrary(extraRoutes: (library: LocalLibrary, store: Store) => Route[] = () => []) {
  store = inTauri ? new (await import("./tauriStore")).TauriStore() : new OpfsStore();
  library = new LocalLibrary(store, new Engine());
  installFetch(createRouter(library, store, extraRoutes(library, store)));
  return library;
}

export function localLibrary(): LocalLibrary | null {
  return library;
}

/** An address for the printed page, drawn on this device if need be. */
export async function localPagePicture(bookId: string, index: number): Promise<string> {
  if (!library || !store) throw new Error("The local library is not running.");
  const path = await library.reading(() => library!.pageImage(bookId, index));
  return store.url(path);
}
