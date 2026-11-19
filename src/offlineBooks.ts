import type { LibraryBook } from "./Library";
import type { ReaderPage } from "./readerPage";
import { apiFetch, offlineLibrary } from "./hosting";

export const DOWNLOAD_PAGES = 10;
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const DATABASE = "chessleaf-offline-books";

export type PageRange = { first: number; last: number };
export type DownloadedRange = PageRange & {
  library: string;
  book: LibraryBook;
  savedAt: number;
};
type Package = { pages: ReaderPage[]; images: Map<string, Blob> };

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result
        .createObjectStore("ranges", { keyPath: ["library", "book.id"] })
        .createIndex("library", "library");
      request.result.createObjectStore("pages");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

export function describeRange({ first, last }: PageRange) {
  return first === last
    ? `page ${first + 1}`
    : `pages ${first + 1}–${last + 1}`;
}

export async function downloadedRanges(
  library: string,
): Promise<DownloadedRange[]> {
  const db = await openDatabase();
  try {
    const ranges = await result<DownloadedRange[]>(
      db
        .transaction("ranges")
        .objectStore("ranges")
        .index("library")
        .getAll(library),
    );
    return ranges.sort((a, b) => b.savedAt - a.savedAt);
  } finally {
    db.close();
  }
}

function imageUrls(page: ReaderPage) {
  return new Set([
    page.imageUrl,
    ...page.boards.flatMap((board) => [
      board.originalUrl,
      board.backgroundUrl,
      ...Object.values(board.sprites),
    ]),
  ]);
}

export async function downloadPages(
  library: string,
  book: LibraryBook,
  range: PageRange,
  signal: AbortSignal,
  onProgress: (count: number) => void,
): Promise<DownloadedRange> {
  const prefix = `/api/books/${encodeURIComponent(book.id)}`;
  const pages: ReaderPage[] = [];
  const images = new Map<string, Blob>();
  let bytes = 0;
  const options = { signal, cache: "no-store", redirect: "error" } as const;

  for (let index = range.first; index <= range.last; index++) {
    const response = await apiFetch(`${prefix}/pages/${index}`, options);
    if (!response.ok)
      throw new Error(`Couldn't read page ${index + 1} from the library.`);
    const { width, height, imageUrl, boards, warnings, glyphs } =
      (await response.json()) as ReaderPage;
    const page = { width, height, imageUrl, boards, warnings, glyphs };
    await Promise.all(
      [...imageUrls(page)]
        .filter((url) => !images.has(url))
        .map(async (url) => {
          const asset = new URL(url, location.origin);
          if (
            asset.origin !== location.origin ||
            (asset.pathname !== `${prefix}/pages/${index}/image` &&
              !asset.pathname.startsWith(`${prefix}/assets/`))
          )
            throw new Error(
              "The library returned an unexpected image address.",
            );
          const response = await apiFetch(asset, options);
          if (
            !response.ok ||
            !response.headers.get("Content-Type")?.startsWith("image/")
          ) {
            throw new Error(
              `Couldn't download the images for page ${index + 1}.`,
            );
          }
          const image = await response.blob();
          bytes += image.size;
          if (bytes > MAX_DOWNLOAD_BYTES)
            throw new Error("These pages are too large to download together.");
          images.set(url, image);
        }),
    );
    pages.push(page);
    onProgress(pages.length);
  }

  const db = await openDatabase();
  try {
    signal.throwIfAborted();
    if (offlineLibrary() !== library)
      throw new Error("Your library changed. Reopen the book and try again.");
    const download = {
      ...range,
      library,
      book: { id: book.id, title: book.title, pageCount: book.pageCount },
      savedAt: Date.now(),
    };
    const transaction = db.transaction(["ranges", "pages"], "readwrite");
    const cancel = () => transaction.abort();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      transaction.objectStore("ranges").put(download);
      transaction
        .objectStore("pages")
        .put({ pages, images }, [library, book.id]);
      await done(transaction);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    return download;
  } finally {
    db.close();
  }
}

export async function removeDownload(library: string, bookId: string) {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(["ranges", "pages"], "readwrite");
    transaction.objectStore("ranges").delete([library, bookId]);
    transaction.objectStore("pages").delete([library, bookId]);
    await done(transaction);
  } finally {
    db.close();
  }
}

export async function readDownloadedPage(
  range: DownloadedRange,
  index: number,
) {
  const { library, book } = range;
  const db = await openDatabase();
  let saved: Package | undefined;
  try {
    if (offlineLibrary() !== library) return null;
    const transaction = db.transaction(["ranges", "pages"]);
    const [current, data] = await Promise.all([
      result<DownloadedRange | undefined>(
        transaction.objectStore("ranges").get([library, book.id]),
      ),
      result<Package | undefined>(
        transaction.objectStore("pages").get([library, book.id]),
      ),
    ]);
    if (current?.savedAt === range.savedAt) saved = data;
  } finally {
    db.close();
  }
  const page = saved?.pages[index - range.first];
  if (!page || !saved || offlineLibrary() !== library) return null;
  const urls = new Map<string, string>();
  for (const url of imageUrls(page)) {
    const image = saved.images.get(url);
    if (!image) return null;
    urls.set(url, "");
  }
  for (const url of urls.keys())
    urls.set(url, URL.createObjectURL(saved.images.get(url)!));
  const local = (url: string) => urls.get(url)!;
  return {
    page: {
      ...page,
      imageUrl: local(page.imageUrl),
      boards: page.boards.map((board) => ({
        ...board,
        originalUrl: local(board.originalUrl),
        backgroundUrl: local(board.backgroundUrl),
        sprites: Object.fromEntries(
          Object.entries(board.sprites).map(([key, url]) => [key, local(url)]),
        ),
      })),
    },
    release: () => urls.forEach((url) => URL.revokeObjectURL(url)),
  };
}
