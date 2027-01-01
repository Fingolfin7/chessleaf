import { useEffect, useRef, useState } from "react";
import "./library.css";
import { Icon } from "./Icon";
import type { LibraryBook } from "./readerPage";

export type { LibraryBook } from "./readerPage";

type Props = {
  books: LibraryBook[];
  currentId?: string;
  onOpen: (book: LibraryBook) => void;
  onAdd: () => void;
  onClose: () => void;
  onRemoved: (book: LibraryBook) => void;
};

/** The file a book was opened from, and whether this device can delete it. */
type Original = { deletable: boolean; path: string | null; bin: string | null };

/** Asks what should go: the book in Chessleaf, or its file as well. */
function RemoveBook({
  book,
  onDone,
  onCancel,
  onBusy,
}: {
  book: LibraryBook;
  onDone: () => void;
  onCancel: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [original, setOriginal] = useState<Original | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
    let current = true;
    fetch(`/api/books/${book.id}/original`)
      .then((response) => response.json())
      .catch(() => ({ deletable: false, path: null, bin: null }))
      .then((value: Original) => current && setOriginal(value));
    return () => {
      current = false;
    };
  }, [book.id]);

  async function remove(withFile: boolean) {
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/books/${book.id}${withFile ? "?file=delete" : ""}`,
        { method: "DELETE" },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(result.detail ?? "The book could not be removed.");
      if (result.removed) onDone();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }

  return (
    <div className="remove-book">
      <h2 ref={heading} tabIndex={-1}>
        Remove “{book.title}”?
      </h2>
      <p>
        Your analysis, corrected positions and linked passages for this book are
        removed from this device too. A device you sync with keeps its own copy.
      </p>
      {original && (
        <p className="remove-book-file">
          {!original.deletable ? (
            "The file you opened it from stays where it is."
          ) : original.path ? (
            <>
              Book file: <code>{original.path}</code>
            </>
          ) : (
            `To delete the book file as well, you’ll be asked to point to it, because Chessleaf doesn’t know where it is.${original.bin ? "" : " It is deleted for good."}`
          )}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="remove-book-choices">
        <button
          type="button"
          className="primary"
          disabled={busy || !original}
          onClick={() => remove(false)}
        >
          Remove from Chessleaf only
        </button>
        {original?.deletable && (
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() => remove(true)}
          >
            {original.bin
              ? `Remove and move the file to the ${original.bin}`
              : "Remove and delete the file"}
          </button>
        )}
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Books opened before on this device; they reopen without uploading. */
export function Library({
  books,
  currentId,
  onOpen,
  onAdd,
  onClose,
  onRemoved,
}: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  const [removing, setRemoving] = useState<LibraryBook | null>(null);
  // A removal under way has to finish before the dialog goes.
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!removing) dialog.current?.focus();
  }, [removing]);
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <div className="library-backdrop" onClick={close}>
      <div
        className="library-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={removing ? "Remove a book" : "Your books"}
        tabIndex={-1}
        ref={dialog}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || busy) return;
          if (removing) setRemoving(null);
          else onClose();
        }}
      >
        {removing ? (
          <RemoveBook
            book={removing}
            onBusy={setBusy}
            onCancel={() => setRemoving(null)}
            onDone={() => {
              onRemoved(removing);
              setRemoving(null);
            }}
          />
        ) : (
          <>
            <header>
              <h2>Your books</h2>
              <button type="button" aria-label="Close" onClick={onClose}>
                ×
              </button>
            </header>
            {books.length ? (
              <ul>
                {books.map((book) => {
                  const saved = book.initialPage ?? 0;
                  return (
                    <li key={book.id}>
                      <button
                        type="button"
                        className="library-book"
                        aria-current={
                          book.id === currentId ? "true" : undefined
                        }
                        onClick={() => onOpen(book)}
                      >
                        <strong>{book.title}</strong>
                        <span>
                          {book.format ? `${book.format} · ` : ""}
                          {saved > 0
                            ? `page ${saved + 1} of ${book.pageCount}`
                            : `${book.pageCount} pages`}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Remove ${book.title}`}
                        title="Remove this book"
                        onClick={() => setRemoving(book)}
                      >
                        <Icon name="trash" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p>
                Books you open are kept here with their diagrams and your
                analysis.
              </p>
            )}
            <footer>
              <button type="button" className="primary" onClick={onAdd}>
                Add a book from this device
              </button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
