import { useEffect, useRef, useState, type ReactNode } from "react";
import { Board, type BoardHandle, type BoardStatus } from "./Board";
import { offlineLibrary } from "./hosting";
import {
  describeRange,
  downloadedRanges,
  readDownloadedPage,
  removeDownload,
  type DownloadedRange,
} from "./offlineBooks";
import { PageNavigation } from "./PageNavigation";
import type { ReaderPage } from "./readerPage";

function readingPlace(library: string, bookId: string) {
  return `chessleaf:offline-place:${library}:${bookId}`;
}

export function OfflineReader({
  fallback,
  checking,
  onReconnect,
}: {
  fallback: ReactNode;
  checking: boolean;
  onReconnect: () => void;
}) {
  const [library, setLibrary] = useState(offlineLibrary);
  const [ranges, setRanges] = useState<DownloadedRange[] | null>(null);
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    const check = () => setLibrary(offlineLibrary());
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  useEffect(() => {
    if (!library) return;
    let active = true;
    downloadedRanges(library)
      .then((items) => {
        if (active) setRanges(items);
      })
      .catch(() => {
        if (active) setRanges([]);
      });
    return () => {
      active = false;
    };
  }, [library]);

  if (!library || library !== offlineLibrary()) return fallback;
  if (!ranges)
    return (
      <main>
        <p role="status">Opening downloaded pages…</p>
      </main>
    );
  const matching = ranges.filter((range) => range.library === library);
  const range =
    matching.find((item) => item.book.id === selected) ?? matching[0];
  if (!range) return fallback;
  return (
    <div className="offline-reader">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Chessleaf home">
          <img src="/leaf.svg" alt="" />
          Chessleaf
        </a>
        <button type="button" disabled={checking} onClick={onReconnect}>
          {checking ? "Checking…" : "Reconnect"}
        </button>
      </header>
      <main>
        {matching.length > 1 && (
          <label className="offline-book-select">
            Downloaded book{" "}
            <select
              value={range.book.id}
              onChange={(event) => setSelected(event.target.value)}
            >
              {matching.map(({ book }) => (
                <option key={book.id} value={book.id}>
                  {book.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <p className="offline-error" role="alert">
            {error}
          </p>
        )}
        <DownloadedBook
          key={`${range.book.id}:${range.savedAt}`}
          range={range}
          onRemove={async () => {
            setError("");
            try {
              await removeDownload(library, range.book.id);
              setRanges(matching.filter((item) => item !== range));
            } catch {
              setError("Couldn't remove these pages. Try again.");
            }
          }}
        />
      </main>
    </div>
  );
}

function DownloadedBook({
  range,
  onRemove,
}: {
  range: DownloadedRange;
  onRemove: () => void;
}) {
  const { library, book, first, last } = range;
  const [index, setIndex] = useState(() => {
    try {
      const value = Number(
        localStorage.getItem(readingPlace(library, book.id)) ?? first,
      );
      if (Number.isInteger(value) && value >= first && value <= last)
        return value;
    } catch {
      /* The reader can still start at the first downloaded page. */
    }
    return first;
  });
  const [loaded, setLoaded] = useState<{
    index: number;
    page: ReaderPage | null;
  }>();
  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    readDownloadedPage(range, index)
      .then((download) => {
        if (disposed) {
          download?.release();
          return;
        }
        release = download?.release;
        setLoaded({ index, page: download?.page ?? null });
        if (download) {
          try {
            localStorage.setItem(readingPlace(library, book.id), String(index));
          } catch {
            /* Opening the page does not depend on saving the reading place. */
          }
        }
      })
      .catch(() => {
        if (!disposed) setLoaded({ index, page: null });
      });
    return () => {
      disposed = true;
      release?.();
    };
  }, [range, index, library, book.id]);
  return (
    <>
      <section className="reader-heading" aria-label="Book navigation">
        <div className="book-heading">
          <h1 title={book.title}>{book.title}</h1>
        </div>
        <PageNavigation
          bookId={book.id}
          index={index}
          first={first}
          last={last}
          pageCount={book.pageCount}
          onPage={setIndex}
        />
      </section>
      <div className="offline-tools" aria-label="Offline pages">
        <span>Offline · {describeRange(range)} saved</span>
        <button type="button" onClick={onRemove}>
          Remove download
        </button>
      </div>
      {loaded?.index !== index ? (
        <p role="status">Opening page {index + 1}…</p>
      ) : loaded.page ? (
        <OfflinePage
          key={index}
          page={loaded.page}
          title={`Page ${index + 1} of ${book.title}`}
        />
      ) : (
        <p role="alert">
          This page is no longer on this device. Reconnect to download it again.
        </p>
      )}
    </>
  );
}

function OfflinePage({ page, title }: { page: ReaderPage; title: string }) {
  const [expanded, setExpanded] = useState<string>();
  const [status, setStatus] = useState<BoardStatus>();
  const handles = useRef<Record<string, BoardHandle | null>>({});
  useEffect(() => {
    if (!expanded) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(undefined);
    };
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("keydown", escape);
      document.body.style.overflow = previous;
    };
  }, [expanded]);
  const playable = page.boards.filter((diagram) => !diagram.unread);
  return (
    <>
      <div className="page-desk">
        <div
          className="book-page"
          style={{ aspectRatio: `${page.width}/${page.height}` }}
        >
          <img
            className="page-image"
            src={page.imageUrl}
            alt={title}
            draggable={false}
          />
          {playable.map((diagram) => {
            const isExpanded = expanded === diagram.id;
            const [x, y, width, height] = diagram.rect;
            return (
              <div key={diagram.id}>
                {isExpanded && (
                  <div
                    className="board-backdrop"
                    onClick={() => setExpanded(undefined)}
                  />
                )}
                <section
                  aria-label={`Diagram ${page.boards.indexOf(diagram) + 1}`}
                  className={`diagram${isExpanded ? " is-expanded" : ""}`}
                  style={
                    isExpanded
                      ? undefined
                      : {
                          left: `${(x / page.width) * 100}%`,
                          top: `${(y / page.height) * 100}%`,
                          width: `${(width / page.width) * 100}%`,
                          height: `${(height / page.height) * 100}%`,
                        }
                  }
                >
                  <Board
                    ref={(handle) => {
                      handles.current[diagram.id] = handle;
                    }}
                    diagram={diagram}
                    expanded={isExpanded}
                    onStatus={isExpanded ? setStatus : undefined}
                  />
                  {isExpanded && (
                    <button
                      type="button"
                      className="close-expanded"
                      onClick={() => setExpanded(undefined)}
                    >
                      Return to page
                    </button>
                  )}
                </section>
              </div>
            );
          })}
        </div>
      </div>
      {playable.length > 0 && (
        <section
          className={`study-bar${expanded ? " over-modal" : ""}`}
          aria-label="Diagram controls"
        >
          <div className="study-summary">
            <span role="status">
              {expanded && status?.id === expanded
                ? status.message
                : "Moves are temporary while offline."}
            </span>
          </div>
          {expanded ? (
            <div className="study-actions">
              <button
                type="button"
                disabled={status?.id !== expanded || !status.canUndo}
                onClick={() => handles.current[expanded]?.undo()}
              >
                Undo
              </button>
              <button
                type="button"
                onClick={() => handles.current[expanded]?.reset()}
              >
                Reset
              </button>
            </div>
          ) : (
            <div className="diagram-choices">
              {playable.map((diagram) => (
                <button
                  type="button"
                  key={diagram.id}
                  onClick={() => setExpanded(diagram.id)}
                >
                  Explore diagram {page.boards.indexOf(diagram) + 1}
                </button>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}
