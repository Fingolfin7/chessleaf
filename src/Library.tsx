import { useEffect, useRef } from "react";
import "./library.css";
import { InstallChessleaf } from "./PwaControls";
import { isLocalApp } from "./local/mode";
import { isHostedLibrary, storageKey } from "./hosting";
import type { LibraryBook } from "./readerPage";

export type { LibraryBook } from "./readerPage";

type Props = {
  books: LibraryBook[];
  currentId?: string;
  onOpen: (book: LibraryBook) => void;
  onAdd: () => void;
  onClose: () => void;
};

/** Books opened before on this computer; they reopen without uploading. */
export function Library({ books, currentId, onOpen, onAdd, onClose }: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);
  return (
    <div className="library-backdrop" onClick={onClose}>
      <div
        className="library-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Your books"
        tabIndex={-1}
        ref={dialog}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        <header>
          <h2>Your books</h2>
          <button type="button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </header>
        {books.length ? (
          <ul>
            {books.map((book) => {
              const saved = Number(
                isHostedLibrary()
                  ? (book.initialPage ?? 0)
                  : localStorage.getItem(storageKey(`chessleaf:${book.id}`)),
              );
              return (
                <li key={book.id}>
                  <button
                    type="button"
                    aria-current={book.id === currentId ? "true" : undefined}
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
                </li>
              );
            })}
          </ul>
        ) : (
          <p>
            Books you open are kept here with their diagrams and your analysis.
          </p>
        )}
        <footer>
          <button type="button" className="primary" onClick={onAdd}>
            Add a book from this device
          </button>
        </footer>
        {!isLocalApp && <InstallChessleaf />}
      </div>
    </div>
  );
}
