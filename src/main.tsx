import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Board,
  type Diagram,
  type BoardHandle,
  type BoardStatus,
} from "./Board";
import "./style.css";
import { Settings } from "./Settings";
import {
  capturePairingFragment,
  localSettings,
  sessionRequest,
  isLocalDesktop,
  storedSession,
  type AISettings,
} from "./ai";
import {
  SourceSelection,
  type SourceRect,
  type SourceLink,
  type InterpretedLine,
  type LineMove,
} from "./SourceSelection";
import { PassagePanel } from "./PassagePanel";

capturePairingFragment();

type Book = {
  id: string;
  title: string;
  pageCount: number;
  initialPage?: number;
};
type Page = {
  width: number;
  height: number;
  imageUrl: string;
  boards: (Diagram & {
    needsReview?: boolean;
    turnSource?: string;
    warnings?: string[];
  })[];
  warnings?: string[];
};
type Move = LineMove;
type ParsedLine = InterpretedLine & {
  diagramId: string;
  context: string;
};
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.json()).detail;
    } catch {}
    throw new Error(detail || `Could not open this page (${res.status}).`);
  }
  return res.json();
}
function App() {
  const [book, setBook] = useState<Book | null>(null),
    [page, setPage] = useState<Page | null>(null),
    [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [active, setActive] = useState<string | null>(null),
    [expanded, setExpanded] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, BoardStatus>>({}),
    [lineOpen, setLineOpen] = useState(false),
    [line, setLine] = useState(""),
    [parsed, setParsed] = useState<ParsedLine | null>(null),
    [lineError, setLineError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false),
    [settings, setSettings] = useState<AISettings>(localSettings);
  const [sourceOpen, setSourceOpen] = useState(false),
    [selecting, setSelecting] = useState(false),
    [rects, setRects] = useState<SourceRect[]>([]);
  const [sourceLinks, setSourceLinks] = useState<SourceLink[]>([]),
    [selectedLink, setSelectedLink] = useState<SourceLink | null>(null);
  const [sourceStartFen, setSourceStartFen] = useState(""),
    [extractRequest, setExtractRequest] = useState(0),
    [passageVersion, setPassageVersion] = useState(0);
  const handles = useRef<Record<string, BoardHandle | null>>({}),
    upload = useRef<HTMLInputElement>(null),
    fileSeq = useRef(0),
    parseSeq = useRef(0),
    contextRef = useRef("");
  contextRef.current = `${book?.id}:${index}:${active}`;
  const current = active ? statuses[active] : null;
  const activeDiagram = page?.boards.find((d) => d.id === active);
  const recognitionNotes = [
    ...(page?.warnings ?? []),
    ...new Set(page?.boards.flatMap((d) => d.warnings ?? []) ?? []),
  ];
  function openBook(next: Book) {
    localStorage.setItem("chessleaf:lastBook", next.id);
    setBook(next);
    let saved = Number(localStorage.getItem(`chessleaf:${next.id}`));
    setIndex(
      localStorage.getItem(`chessleaf:${next.id}`) !== null &&
        saved >= 0 &&
        saved < next.pageCount
        ? saved
        : (next.initialPage ?? 0),
    );
    setError("");
  }
  function activate(id: string) {
    if (active !== id) {
      setParsed(null);
      setLineError("");
      setLine("");
      setSourceOpen(false);
      setSelecting(false);
      setRects([]);
      setSelectedLink(null);
    }
    setActive(id);
  }
  useEffect(() => {
    const last = localStorage.getItem("chessleaf:lastBook");
    (last
      ? request<Book | null>(`/api/books/${last}`).catch(() =>
          request<Book | null>("/api/book"),
        )
      : request<Book | null>("/api/book")
    )
      .then((b) => {
        if (b && fileSeq.current === 0) openBook(b);
      })
      .catch((e) => setError(e.message))
      .finally(() => setBusy(false));
  }, []);
  useEffect(() => {
    if (!book) return;
    const controller = new AbortController();
    setBusy(true);
    setError("");
    setPage(null);
    setActive(null);
    setExpanded(false);
    setStatuses({});
    setParsed(null);
    setLineOpen(false);
    setSourceOpen(false);
    setSelecting(false);
    setRects([]);
    setSourceLinks([]);
    setSelectedLink(null);
    handles.current = {};
    request<Page>(`/api/books/${book.id}/pages/${index}`, {
      signal: controller.signal,
    })
      .then((p) => {
        setPage(p);
        localStorage.setItem(`chessleaf:${book.id}`, String(index));
      })
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [book, index]);
  useEffect(() => {
    if (!book) return;
    const controller = new AbortController();
    request<{ links: SourceLink[] }>(
      `/api/books/${book.id}/lines?sourcePage=${index}`,
      { signal: controller.signal },
    )
      .then((result) =>
        setSourceLinks(
          result.links.filter((link) => link.sourcePage === index),
        ),
      )
      .catch(() => {
        /* The reader also works with books that have no saved passages. */
      });
    return () => controller.abort();
  }, [book, index]);
  useEffect(() => {
    if (!expanded) return;
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function esc(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setExpanded(false);
      }
    }
    window.addEventListener("keydown", esc);
    return () => {
      document.body.style.overflow = old;
      window.removeEventListener("keydown", esc);
    };
  }, [expanded]);
  useEffect(() => {
    if (lineOpen && !expanded)
      document
        .querySelector(".notation-panel")
        ?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [lineOpen, expanded]);
  useEffect(() => {
    if (!book || !page) return;
    const controller = new AbortController();
    const next = index + 1;
    if (next < book.pageCount)
      fetch(`/api/books/${book.id}/pages/${next}`, {
        signal: controller.signal,
      }).catch(() => {});
    return () => controller.abort();
  }, [book, page, index]);
  async function importBook(file?: File) {
    if (!file) return;
    const seq = ++fileSeq.current;
    setBusy(true);
    setError("");
    const body = new FormData();
    body.append("file", file);
    try {
      const next = await request<Book>("/api/books", { method: "POST", body });
      if (seq === fileSeq.current) openBook(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (seq === fileSeq.current) setBusy(false);
      if (upload.current) upload.current.value = "";
    }
  }
  async function parseLine(e: React.FormEvent) {
    e.preventDefault();
    if (!active) return;
    setLineError("");
    setParsed(null);
    const startFen = handles.current[active]?.getFen() ?? "",
      diagramId = active,
      context = contextRef.current,
      seq = ++parseSeq.current;
    try {
      const result = await request<{ moves: Move[]; errors: unknown[] }>(
        "/api/notation",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: line, fen: startFen }),
        },
      );
      if (seq !== parseSeq.current || context !== contextRef.current) return;
      setParsed({ ...result, startFen, diagramId, context });
      if (result.errors.length)
        setLineError(
          "Some notation could not be resolved. Only the verified moves are shown.",
        );
    } catch (e) {
      if (seq === parseSeq.current && context === contextRef.current)
        setLineError((e as Error).message);
    }
  }
  function newPassage() {
    if (!active) return;
    if (isLocalDesktop() || storedSession())
      sessionRequest<AISettings>("/api/ai/settings")
        .then(setSettings)
        .catch(() => {});
    const fields = (activeDiagram?.fen ?? "").split(" ");
    if (fields.length >= 4) {
      fields[1] = current?.turn ?? fields[1];
      fields[3] = "-";
    }
    setSourceStartFen(fields.join(" "));
    setSelectedLink(null);
    setRects([]);
    setExtractRequest(0);
    setPassageVersion((n) => n + 1);
    setSourceOpen(true);
    setSelecting(true);
    setLineOpen(false);
    setExpanded(false);
    setParsed(null);
    setLineError("");
    requestAnimationFrame(() =>
      document
        .querySelector(".book-page")
        ?.scrollIntoView({ block: "start", behavior: "instant" }),
    );
  }
  function openSource(link: SourceLink) {
    if (!book || !page?.boards.some((diagram) => diagram.id === link.diagramId))
      return;
    if (isLocalDesktop() || storedSession())
      sessionRequest<AISettings>("/api/ai/settings")
        .then(setSettings)
        .catch(() => {});
    setActive(link.diagramId);
    setSelectedLink(link);
    setRects(link.rects);
    setSourceStartFen(link.tree.startFen);
    setSourceOpen(true);
    setSelecting(false);
    setLineOpen(false);
    setExpanded(false);
    setExtractRequest(0);
    setLineError("");
    setParsed({
      ...link.tree,
      diagramId: link.diagramId,
      context: `${book.id}:${index}:${link.diagramId}`,
    });
    requestAnimationFrame(() =>
      document
        .querySelector(".passage-panel")
        ?.scrollIntoView({ block: "center", behavior: "instant" }),
    );
  }
  function playSequence(sequence: Move[]) {
    if (
      !active ||
      !parsed ||
      parsed.diagramId !== active ||
      parsed.context !== contextRef.current
    )
      return;
    const h = handles.current[active];
    if (!h) return;
    if (!h.loadFen(parsed.startFen)) {
      setLineError(
        "The starting position could not be restored. Check the diagram and try again.",
      );
      return;
    }
    for (const m of sequence)
      if (!h.playUci(m.uci)) {
        setLineError(
          "This move could not be played. Check the position and available book artwork.",
        );
        break;
      }
  }
  function moveButtons(
    moves: Move[],
    prefix: Move[] = [],
    depth = 0,
  ): React.ReactNode {
    return moves.map((m, i) => (
      <React.Fragment key={`${depth}:${i}`}>
        <button
          type="button"
          onClick={() => playSequence([...prefix, ...moves.slice(0, i + 1)])}
          title={m.token}
          className={
            current?.fen === m.fen ? "passage-move-current" : undefined
          }
          aria-current={current?.fen === m.fen ? "step" : undefined}
        >
          {m.san}
        </button>
        {m.variations?.map((v, j) => (
          <span className="variation" key={j}>
            (
            {moveButtons(v.moves, [...prefix, ...moves.slice(0, i)], depth + 1)}
            )
          </span>
        ))}
      </React.Fragment>
    ));
  }
  return (
    <div className="reader-app">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Chessleaf home">
          <img src="/leaf.svg" alt="" />
          Chessleaf<span className="prototype">First edition</span>
        </a>
        <div className="topbar-actions">
          <button type="button" onClick={() => setSettingsOpen(true)}>
            Settings
          </button>
          <button className="open-book" onClick={() => upload.current?.click()}>
            Open a book <span aria-hidden="true">↗</span>
          </button>
        </div>
        <input
          ref={upload}
          type="file"
          accept=".pdf,.epub,.mobi"
          hidden
          onChange={(e) => importBook(e.target.files?.[0])}
        />
      </header>
      <main
        className={`${active ? "has-active-diagram" : ""} ${sourceOpen && parsed ? "has-source-line" : ""}`}
      >
        {book && (
          <section className="reader-heading" aria-label="Book navigation">
            <div className="book-heading">
              <span className="book-label">On your reading desk</span>
              <h1 title={book.title}>{book.title}</h1>
            </div>
            <nav className="page-nav" aria-label="Pages">
              <button
                aria-label="Previous page"
                disabled={index === 0 || busy}
                onClick={() => setIndex((x) => x - 1)}
              >
                ‹
              </button>
              <label>
                Page{" "}
                <input
                  aria-label="Page number"
                  type="number"
                  min={1}
                  max={book.pageCount}
                  key={`${book.id}:${index}`}
                  defaultValue={index + 1}
                  onBlur={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isInteger(n) && n >= 1 && n <= book.pageCount)
                      setIndex(n - 1);
                    else e.target.value = String(index + 1);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                />{" "}
                <span>of {book.pageCount}</span>
              </label>
              <button
                aria-label="Next page"
                disabled={index >= book.pageCount - 1 || busy}
                onClick={() => setIndex((x) => x + 1)}
              >
                ›
              </button>
            </nav>
          </section>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
            <button onClick={() => location.reload()}>Try again</button>
          </div>
        )}
        {busy && (
          <div className="loading" role="status">
            <span className="loading-leaf">♧</span>
            {book
              ? "Preparing the page and its diagrams…"
              : "Opening your reading desk…"}
          </div>
        )}
        {!book && !busy && (
          <section className="empty">
            <img src="/leaf.svg" alt="" />
            <h1>Let the page make a move.</h1>
            <p>
              Open a chess book. Explore its diagrams with the pieces and
              printing you know.
            </p>
            <button className="primary" onClick={() => upload.current?.click()}>
              Choose a book
            </button>
            <p className="small">
              PDF, EPUB or MOBI · Books stay on this computer.
            </p>
          </section>
        )}
        {page && !busy && (
          <>
            <div className="page-hint">
              <span className="live-dot" />
              {page.boards.length
                ? `${page.boards.length} living diagram${page.boards.length === 1 ? "" : "s"} on this page`
                : "Reading page"}
              <span className="hint-detail">
                {page.boards.length
                  ? "Drag a piece, or tap a piece and its destination."
                  : "Use the arrows to keep reading."}
              </span>
            </div>
            {selecting && (
              <div
                className="selection-toolbar"
                role="region"
                aria-label="Passage selection controls"
              >
                <div>
                  <strong>Drag around the passage</strong>
                  <p>
                    {rects.length} area{rects.length === 1 ? "" : "s"} selected.
                    {rects.length >= 8
                      ? " Up to 8 areas can be linked at once."
                      : " Select columns separately, in reading order."}
                  </p>
                </div>
                <div>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      setSelecting(false);
                      if (rects.length) setExtractRequest((n) => n + 1);
                      requestAnimationFrame(() =>
                        document
                          .querySelector(".passage-panel")
                          ?.scrollIntoView({
                            block: "center",
                            behavior: "instant",
                          }),
                      );
                    }}
                  >
                    Review passage
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelecting(false);
                      setSourceOpen(false);
                      setRects([]);
                    }}
                  >
                    Cancel selection
                  </button>
                </div>
              </div>
            )}
            <div className="page-desk">
              <div
                className="book-page"
                style={{ aspectRatio: `${page.width}/${page.height}` }}
              >
                <img
                  className="page-image"
                  src={page.imageUrl}
                  alt={`Page ${index + 1} of ${book?.title}`}
                  draggable={false}
                />
                {page.boards.map((d, i) => (
                  <React.Fragment key={d.id}>
                    {expanded && active === d.id && (
                      <div
                        className="board-backdrop"
                        onClick={() => setExpanded(false)}
                      />
                    )}
                    <section
                      className={`diagram ${active === d.id ? "is-active" : ""} ${expanded && active === d.id ? "is-expanded" : ""}`}
                      aria-label={`Diagram ${i + 1}`}
                      style={
                        expanded && active === d.id
                          ? undefined
                          : {
                              left: `${(d.rect[0] / page.width) * 100}%`,
                              top: `${(d.rect[1] / page.height) * 100}%`,
                              width: `${(d.rect[2] / page.width) * 100}%`,
                              height: `${(d.rect[3] / page.height) * 100}%`,
                            }
                      }
                      onPointerDownCapture={() => activate(d.id)}
                    >
                      <Board
                        ref={(h) => {
                          handles.current[d.id] = h;
                        }}
                        diagram={d}
                        expanded={expanded && active === d.id}
                        onActive={() => activate(d.id)}
                        onStatus={(s) =>
                          setStatuses((prev) => ({ ...prev, [d.id]: s }))
                        }
                      />
                      {expanded && active === d.id && (
                        <button
                          className="close-expanded"
                          aria-label="Return to page"
                          onClick={() => setExpanded(false)}
                        >
                          Return to page ×
                        </button>
                      )}
                    </section>
                  </React.Fragment>
                ))}
                <SourceSelection
                  width={page.width}
                  height={page.height}
                  selecting={selecting}
                  rects={sourceOpen ? rects : []}
                  onAdd={(rect) =>
                    setRects((previous) =>
                      previous.length < 8 ? [...previous, rect] : previous,
                    )
                  }
                  links={sourceLinks}
                  onOpen={openSource}
                  selectedLink={selectedLink?.id}
                />
              </div>
            </div>
            <section
              className={`study-bar ${active ? "is-docked" : ""} ${expanded ? "over-modal" : ""} ${sourceOpen && parsed ? "has-line" : ""}`}
              aria-label="Diagram controls"
            >
              {active ? (
                <>
                  <div className="study-summary">
                    <strong>
                      Diagram{" "}
                      {page.boards.findIndex((d) => d.id === active) + 1}
                      {activeDiagram?.needsReview ? " · Check the reading" : ""}
                    </strong>
                    <span role="status">
                      {current?.message ||
                        (activeDiagram?.turnSource === "unknown"
                          ? "Check whose turn it is in the book."
                          : "Explore the position")}
                    </span>
                  </div>
                  <div className="study-actions">
                    <label className="turn-select">
                      <span>To move</span>
                      <select
                        aria-label="Side to move"
                        value={current?.turn ?? "w"}
                        onChange={(e) => {
                          if (active)
                            handles.current[active]?.setTurn(
                              e.target.value as "w" | "b",
                            );
                          if (active && sourceOpen)
                            setSourceStartFen((previous) => {
                              const fields = previous.split(" ");
                              fields[1] = e.target.value;
                              fields[3] = "-";
                              return fields.join(" ");
                            });
                          setParsed(null);
                        }}
                      >
                        <option value="w">White</option>
                        <option value="b">Black</option>
                      </select>
                    </label>
                    <button
                      disabled={!current?.canUndo}
                      onClick={() => active && handles.current[active]?.undo()}
                    >
                      Undo
                    </button>
                    <button
                      onClick={() => {
                        if (active) handles.current[active]?.reset();
                        if (!sourceOpen) setParsed(null);
                      }}
                    >
                      Reset
                    </button>
                    <button onClick={() => setExpanded((x) => !x)}>
                      {expanded ? "Shrink" : "Enlarge"}
                    </button>
                    <button
                      className={lineOpen ? "selected" : ""}
                      onClick={() => {
                        setLineOpen((x) => !x);
                        setSourceOpen(false);
                        setSelecting(false);
                        setRects([]);
                        setSelectedLink(null);
                        if (expanded) setExpanded(false);
                      }}
                    >
                      Follow a line
                    </button>
                    <button
                      type="button"
                      className={sourceOpen ? "selected" : ""}
                      onClick={newPassage}
                    >
                      Link passage
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="study-summary">
                    <strong>Stay in the book.</strong>
                    <span>Your printed diagrams are ready to play.</span>
                  </div>
                  <div className="diagram-choices">
                    {page.boards.map((d, i) => (
                      <button
                        key={d.id}
                        onClick={() => {
                          setActive(d.id);
                          setExpanded(true);
                        }}
                      >
                        Explore diagram {i + 1}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {sourceOpen && parsed && !!parsed.moves.length && (
                <div
                  className="study-line-navigation"
                  role="group"
                  aria-label="Linked move navigation"
                >
                  <button type="button" onClick={() => playSequence([])}>
                    Start
                  </button>
                  {moveButtons(parsed.moves)}
                </div>
              )}
            </section>
            {active && lineOpen && !expanded && (
              <form className="notation-panel" onSubmit={parseLine}>
                <label htmlFor="notation">Follow the book’s moves</label>
                <p>
                  Choose whose turn it is, then paste a line in algebraic,
                  figurine or English descriptive notation. Moves start from the
                  current position.
                </p>
                <div className="notation-input">
                  <textarea
                    id="notation"
                    rows={2}
                    value={line}
                    onChange={(e) => setLine(e.target.value)}
                    placeholder="1. Kf2!  … or … 1. P-K4 P-K4 2. N-KB3"
                    required
                  />
                  <button className="primary" type="submit">
                    Read moves
                  </button>
                </div>
                {lineError && <p role="alert">{lineError}</p>}
                {parsed && (
                  <div className="move-list">
                    {moveButtons(parsed.moves)}
                    {!parsed.moves.length && (
                      <p>
                        No verified moves found. Check the notation and starting
                        position.
                      </p>
                    )}
                  </div>
                )}
              </form>
            )}
            {active && sourceOpen && book && (
              <PassagePanel
                key={`${book.id}:${index}:${active}:${selectedLink?.id ?? passageVersion}`}
                bookId={book.id}
                boardPage={index}
                sourcePage={index}
                diagramId={active}
                startFen={sourceStartFen}
                rects={rects}
                onRectsChange={setRects}
                selecting={selecting}
                onSelect={() => {
                  setSelecting(true);
                  requestAnimationFrame(() =>
                    document
                      .querySelector(".book-page")
                      ?.scrollIntoView({ block: "start", behavior: "instant" }),
                  );
                }}
                extractRequest={extractRequest}
                settings={settings}
                onSettings={() => setSettingsOpen(true)}
                initialLink={selectedLink}
                pageImageUrl={page.imageUrl}
                pageWidth={page.width}
                pageHeight={page.height}
                onResult={(value) => {
                  setParsed({
                    ...value,
                    diagramId: active,
                    context: contextRef.current,
                  });
                  setLineError("");
                }}
                onInvalidate={() => setParsed(null)}
                onSaved={(link) => {
                  setSourceLinks((previous) => [
                    ...previous.filter((item) => item.id !== link.id),
                    link,
                  ]);
                }}
                onClose={() => {
                  setSourceOpen(false);
                  setSelecting(false);
                  setRects([]);
                  setSelectedLink(null);
                }}
              >
                {parsed && (
                  <div className="move-list">{moveButtons(parsed.moves)}</div>
                )}
              </PassagePanel>
            )}
            {!!sourceLinks.length && (
              <section className="saved-passages" aria-label="Saved passages">
                <span>Linked passages on this page</span>
                <div>
                  {sourceLinks.map((link, i) => (
                    <button
                      type="button"
                      key={link.id}
                      onClick={() => openSource(link)}
                    >
                      Passage {i + 1}
                    </button>
                  ))}
                </div>
              </section>
            )}
            {!!recognitionNotes.length && (
              <details className="recognition-notes">
                <summary>About this page’s recognition</summary>
                {recognitionNotes.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </details>
            )}
            <p className="reader-footnote">
              Try your own variations. Reset always brings back the printed
              diagram.
            </p>
          </>
        )}
      </main>
      <footer className="app-footer">
        <span>Chess books, brought to life.</span>
        <span>Chessleaf 0.1</span>
      </footer>
      {settingsOpen && (
        <Settings
          onClose={() => setSettingsOpen(false)}
          onChange={setSettings}
        />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
