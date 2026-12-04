export function PageNavigation({
  bookId,
  index,
  last,
  pageCount,
  onPage,
}: {
  bookId: string;
  index: number;
  last: number;
  pageCount: number;
  onPage: (index: number) => void;
}) {
  return (
    <nav className="page-nav" aria-label="Pages">
      <button
        type="button"
        aria-label="Previous page"
        disabled={index <= 0}
        onClick={() => onPage(index - 1)}
      >
        ‹
      </button>
      <label>
        Page{" "}
        <input
          aria-label="Page number"
          type="number"
          min={1}
          max={last + 1}
          key={`${bookId}:${index}`}
          defaultValue={index + 1}
          onBlur={(event) => {
            const next = Number(event.target.value) - 1;
            if (Number.isInteger(next) && next >= 0 && next <= last)
              onPage(next);
            else event.target.value = String(index + 1);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />{" "}
        <span>of {pageCount}</span>
      </label>
      <button
        type="button"
        aria-label="Next page"
        disabled={index >= last}
        onClick={() => onPage(index + 1)}
      >
        ›
      </button>
    </nav>
  );
}
