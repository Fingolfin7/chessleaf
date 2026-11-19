import { useEffect, useRef, useState } from "react";
import { canDownloadForLibrary, offlineLibrary } from "./hosting";
import type { LibraryBook } from "./Library";
import {
  describeRange,
  downloadedRanges,
  downloadPages,
  DOWNLOAD_PAGES,
  removeDownload,
  type DownloadedRange,
} from "./offlineBooks";

export function OfflineDownload({
  book,
  index,
}: {
  book: LibraryBook;
  index: number;
}) {
  const library = canDownloadForLibrary() ? offlineLibrary() : undefined;
  const [ready, setReady] = useState(false);
  const [saved, setSaved] = useState<DownloadedRange>();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!library || !import.meta.env.PROD || !("serviceWorker" in navigator))
      return;
    let active = true;
    void navigator.serviceWorker.ready
      .then(async () => {
        try {
          const matches = await downloadedRanges(library);
          if (active)
            setSaved(matches.find((item) => item.book.id === book.id));
        } finally {
          if (active) setReady(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      controller.current?.abort();
    };
  }, [book.id, library]);
  if (!ready || !library) return null;

  const range = {
    first: index,
    last: Math.min(index + DOWNLOAD_PAGES - 1, book.pageCount - 1),
  };
  async function download() {
    if (!library || controller.current) return;
    const operation = new AbortController();
    controller.current = operation;
    const total = range.last - range.first + 1;
    setError("");
    setProgress(`Downloading 0 of ${total}…`);
    try {
      const next = await downloadPages(
        library,
        book,
        range,
        AbortSignal.any([operation.signal, AbortSignal.timeout(300_000)]),
        (count) => {
          setProgress(`Downloading ${count} of ${total}…`);
        },
      );
      setSaved(next);
    } catch (failure) {
      if (!operation.signal.aborted) {
        setError(
          failure instanceof Error && !(failure instanceof DOMException)
            ? failure.message
            : "Couldn't save these pages. Check your connection or available storage and try again.",
        );
        operation.abort();
      }
    } finally {
      controller.current = null;
      setProgress("");
    }
  }
  const same = saved?.first === range.first && saved.last === range.last;
  return (
    <div className="offline-tools" aria-label="Offline pages">
      <span role="status">
        {progress || (saved ? `Saved offline: ${describeRange(saved)}` : "")}
      </span>
      <div className="offline-actions">
        {progress ? (
          <button type="button" onClick={() => controller.current?.abort()}>
            Cancel download
          </button>
        ) : (
          <>
            <button type="button" onClick={() => void download()}>
              {same
                ? "Refresh offline pages"
                : `Download ${describeRange(range)}`}
            </button>
            {saved && (
              <button
                type="button"
                onClick={async () => {
                  setError("");
                  try {
                    await removeDownload(library, book.id);
                    setSaved(undefined);
                  } catch {
                    setError("Couldn't remove the download. Try again.");
                  }
                }}
              >
                Remove download
              </button>
            )}
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="offline-error">
          {error}
        </p>
      )}
    </div>
  );
}
