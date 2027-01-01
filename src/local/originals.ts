/**
 * The file a book was opened from. Chessleaf reads its own copy, so the
 * original matters only when the reader takes a book out of the library and
 * wants the file gone too. Each device deletes it its own way.
 */
import { ApiError } from "./library";

export type PickedBook = { name: string; bytes: Uint8Array; path: string };
export type Originals = {
  /** Where deleted files go, when they can be brought back from there. */
  bin: string | null;
  /** Choose a book to open, remembering where it is. */
  pick?: () => Promise<PickedBook | null>;
  /**
   * Delete the file this book was opened from, asking the reader to point to
   * it when ``path`` is unknown or out of date. False when they back out.
   */
  discard: (bookId: string, path: string | null) => Promise<boolean>;
};

const FILTERS = [{ name: "Chess books", extensions: ["pdf", "epub", "mobi"] }];

async function windowsOriginals(): Promise<Originals> {
  const [{ invoke }, { open }, { readFile }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/plugin-fs"),
  ]);
  const recycle = async (bookId: string, path: string) => {
    try {
      return await invoke<boolean>("recycle_book_file", { bookId, path });
    } catch (error) {
      throw new ApiError(400, String(error));
    }
  };
  return {
    bin: "Recycle Bin",
    async pick() {
      const path = await open({ title: "Open a book", multiple: false, filters: FILTERS });
      return path ? { path, name: path.split(/[\\/]/).pop()!, bytes: await readFile(path) } : null;
    },
    async discard(bookId, path) {
      if (path && (await recycle(bookId, path))) return true;
      const chosen = await open({ title: "Choose the book file to delete", multiple: false, filters: FILTERS });
      return chosen ? recycle(bookId, chosen) : false;
    },
  };
}

type AndroidFiles = { deleteBookFile?(bookId: string): void; bookFileResult?(): string };

/** Android hands out a file only through its picker, so the reader always points to it. */
function androidOriginals(bridge: AndroidFiles): Originals {
  return {
    bin: null,
    async discard(bookId) {
      bridge.deleteBookFile!(bookId);
      let result = "asking";
      while (result === "asking") {
        await new Promise((resolve) => setTimeout(resolve, 250));
        result = bridge.bookFileResult!();
      }
      if (result === "deleted") return true;
      if (result === "cancelled") return false;
      throw new ApiError(400, result === "different" ? "That is a different file, so nothing was deleted." : "Android would not delete that file. Nothing was removed.");
    },
  };
}

/** Null where the device cannot delete the reader's files, such as a browser. */
export async function originalFiles(): Promise<Originals | null> {
  const bridge = (globalThis as { chessleafAndroid?: AndroidFiles }).chessleafAndroid;
  if (bridge?.deleteBookFile) return androidOriginals(bridge);
  return /Windows/.test(navigator.userAgent) ? windowsOriginals() : null;
}
