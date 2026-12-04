import { Icon } from "./Icon";

/** "page" shows the whole page in the window; "width" fills the reading column. */
export type PageFit = "page" | "width";

export function PageNavigation({
  bookId,
  index,
  last,
  pageCount,
  onPage,
  fit,
  onFit,
}: {
  bookId: string;
  index: number;
  last: number;
  pageCount: number;
  onPage: (index: number) => void;
  fit: PageFit;
  onFit: (fit: PageFit) => void;
}) {
  const fitLabel =
    fit === "page"
      ? "Fit width: fill the column and scroll down the page"
      : "Whole page: fit the page in the window";
  return (
    <nav className="page-nav" aria-label="Pages">
      <button
        type="button"
        className="icon-button"
        aria-label="Previous page"
        title="Previous page (←)"
        disabled={index <= 0}
        onClick={() => onPage(index - 1)}
      >
        <Icon name="prev" size={20} />
      </button>
      <label>
        <span className="page-word">Page </span>
        <input
          aria-label="Page number"
          type="number"
          inputMode="numeric"
          min={1}
          max={last + 1}
          key={`${bookId}:${index}`}
          defaultValue={index + 1}
          onFocus={(event) => event.target.select()}
          onBlur={(event) => {
            const next = Number(event.target.value) - 1;
            if (Number.isInteger(next) && next >= 0 && next <= last)
              onPage(next);
            else event.target.value = String(index + 1);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <span className="page-count">of {pageCount}</span>
      </label>
      <button
        type="button"
        className="icon-button"
        aria-label="Next page"
        title="Next page (→)"
        disabled={index >= last}
        onClick={() => onPage(index + 1)}
      >
        <Icon name="next" size={20} />
      </button>
      <button
        type="button"
        className="icon-button page-fit"
        aria-label={fit === "page" ? "Fit width" : "Whole page"}
        title={fitLabel}
        onClick={() => onFit(fit === "page" ? "width" : "page")}
      >
        <Icon name={fit === "page" ? "fitWidth" : "fitPage"} />
      </button>
    </nav>
  );
}

/** Turning the page from the foot of the page, after reading down it. */
export function PageTurn({
  index,
  last,
  onPage,
}: {
  index: number;
  last: number;
  onPage: (index: number) => void;
}) {
  return (
    <nav className="page-turn" aria-label="Turn the page">
      <button
        type="button"
        disabled={index <= 0}
        onClick={() => onPage(index - 1)}
      >
        <Icon name="prev" size={16} /> Previous
      </button>
      <span>
        Page {index + 1} of {last + 1}
      </span>
      <button
        type="button"
        disabled={index >= last}
        onClick={() => onPage(index + 1)}
      >
        Next <Icon name="next" size={16} />
      </button>
    </nav>
  );
}
