import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Board,
  type Diagram,
  type BoardHandle,
  type BoardStatus,
  type PathMove,
} from "./Board";
import {
  addPath,
  asLine,
  nodeAtPath,
  removeBranch,
  samePosition,
  type AnalysisTree,
  type SavedAnalysis,
} from "./analysis";
import { useAnalysisSaves } from "./analysisSaves";
import "./style.css";
import { Settings } from "./Settings";
import { localSettings, readJSON, type AISettings } from "./ai";
import {
  SourceSelection,
  type SourceRect,
  type SourceLink,
  type InterpretedLine,
  type LineMove,
} from "./SourceSelection";
import { PassagePanel } from "./PassagePanel";
import { PositionEditor } from "./PositionEditor";
import { Library, type LibraryBook } from "./Library";
import { useEngine } from "./useEngine";
import { EnginePanel, EvaluationBar } from "./EnginePanel";
import { PageNavigation, PageTurn, type PageFit } from "./PageNavigation";
import { Icon, type IconName } from "./Icon";
import {
  DockChoice,
  StudyPanel,
  pinnedStyle,
  useDock,
  usePinnedRect,
} from "./StudyPanel";
import type { ReaderPage as Page } from "./readerPage";
import { localPagePicture, startLocalLibrary } from "./local";
import { LIBRARY_CHANGED } from "./LibrarySync";
import { applyTheme } from "./theme";

applyTheme();

type Book = LibraryBook;
type Move = LineMove;
type ParsedLine = InterpretedLine & {
  diagramId: string;
  context: string;
  /** Moves already on the board when a pasted line was read. */
  lead?: { rootFen: string; moves: PathMove[] };
};
/** The page picture's address once it is known. */
function usePagePicture(bookId: string | undefined, index: number) {
  const [url, setUrl] = useState<string | undefined>();
  useEffect(() => {
    setUrl(undefined);
    if (!bookId) return;
    let current = true;
    localPagePicture(bookId, index)
      .then((value) => current && setUrl(value))
      .catch(() => {
        /* The page record reports a page that cannot be drawn. */
      });
    return () => {
      current = false;
    };
  }, [bookId, index]);
  return url;
}
/** Neighbouring pages fetched ahead, kept briefly so a turn shows at once. */
const PREFETCH_LIFETIME = 60_000;
type Prefetched = { at: number; page: Promise<Page> };
function preloadImage(url: string | Promise<string>) {
  void Promise.resolve(url)
    .then((src) => {
      const image = new Image();
      image.decoding = "async";
      image.src = src;
    })
    .catch(() => {
      /* Only a head start; the page itself reports problems. */
    });
}
/** A page's shape ("width/height"), for the stylesheet to fit it to the window. */
function pageSize(shape: string) {
  return {
    aspectRatio: shape,
    "--page-aspect": shape.replace("/", " / "),
  } as React.CSSProperties;
}
/** A study-panel control: an icon above (or beside) its name. */
function Action({
  icon,
  label,
  className = "",
  ...rest
}: {
  icon: IconName;
  label: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`action ${className}`} {...rest}>
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  );
}
/** Typing somewhere, or on a board that uses the arrow keys itself. */
function keysInUse(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return (
    !!element?.closest?.(
      "input, textarea, select, [contenteditable], .chessleaf-board, [role=dialog], [role=separator]",
    ) || !!document.querySelector("[aria-modal=true]")
  );
}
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
  const picture = usePagePicture(book?.id, index);
  const dock = useDock(),
    [slot, setSlot] = useState<HTMLElement | null>(null),
    pinnedRect = usePinnedRect(expanded ? slot : null);
  const [analysis, setAnalysis] = useState<SavedAnalysis>({}),
    [notice, setNotice] = useState(""),
    [editing, setEditing] = useState<string | null>(null),
    [library, setLibrary] = useState<LibraryBook[]>([]),
    [libraryOpen, setLibraryOpen] = useState(false);
  function refreshLibrary() {
    request<{ books: LibraryBook[] }>("/api/books")
      .then((result) => setLibrary(result.books ?? []))
      .catch(() => {
        /* The reader works without a list of earlier books. */
      });
  }
  useEffect(refreshLibrary, [book?.id]);
  useEffect(() => {
    // Another device's books may arrive while reading.
    window.addEventListener(LIBRARY_CHANGED, refreshLibrary);
    return () => window.removeEventListener(LIBRARY_CHANGED, refreshLibrary);
  }, []);
  async function reopen(choice: LibraryBook) {
    setLibraryOpen(false);
    try {
      openBook(await request<Book>(`/api/books/${choice.id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const analysisRef = useRef<SavedAnalysis>({});
  const analysisSaves = useAnalysisSaves();
  analysisRef.current = analysis;
  const handles = useRef<Record<string, BoardHandle | null>>({}),
    upload = useRef<HTMLInputElement>(null),
    fileSeq = useRef(0),
    parseSeq = useRef(0),
    contextRef = useRef(""),
    prefetched = useRef(new Map<string, Prefetched>()),
    pageAspect = useRef("");
  const [fit, setFit] = useState<PageFit>(() => {
    try {
      return localStorage.getItem("chessleaf:pageFit") === "width"
        ? "width"
        : "page";
    } catch {
      return "page";
    }
  });
  const chooseFit = (next: PageFit) => {
    setFit(next);
    try {
      localStorage.setItem("chessleaf:pageFit", next);
    } catch {}
  };
  contextRef.current = `${book?.id}:${index}:${active}`;
  const current = active ? statuses[active] : null;
  const activeDiagram = page?.boards.find((d) => d.id === active);
  const engine = useEngine(
    activeDiagram
      ? activeDiagram.unread
        ? ""
        : (current?.fen ?? activeDiagram.fen)
      : null,
    activeDiagram?.id ?? null,
  );
  const rootTurn = (activeDiagram?.fen.split(" ")[1] ?? "w") as "w" | "b";
  const ownTree =
    active && activeDiagram ? analysis[active]?.[rootTurn] : undefined;
  const ownLine =
    ownTree && samePosition(ownTree.rootFen, activeDiagram!.fen)
      ? asLine(ownTree)
      : [];
  const ownCurrent =
    ownTree && current && ownLine.length
      ? nodeAtPath(ownTree, current.startFen, current.path)
      : undefined;
  function passageReview(link: SourceLink) {
    const diagram = page?.boards.find((item) => item.id === link.diagramId);
    if (
      !diagram ||
      link.boardPage !== index ||
      link.reviewReason === "unmatched"
    )
      return "unmatched";
    if (diagram.unread || !samePosition(diagram.fen, link.tree.startFen))
      return "position_changed";
    return null;
  }
  const saveNotice = analysisSaves.pending.length > 0 && (
    <div className="analysis-save-notice" role="status">
      <span>
        {analysisSaves.pending.some((item) => !item.local)
          ? "Analysis couldn’t be backed up on this device. Keep this tab open until it saves."
          : analysisSaves.pending.some((item) => item.phase === "failed")
            ? "Analysis is backed up on this device. Saving to the library failed."
            : "Saving analysis…"}
      </span>
      {analysisSaves.pending.some((item) => item.phase === "failed") && (
        <button type="button" onClick={analysisSaves.retry}>
          Retry analysis save
        </button>
      )}
    </div>
  );
  const recognitionNotes = [
    ...(page?.warnings ?? []),
    ...new Set(page?.boards.flatMap((d) => d.warnings ?? []) ?? []),
  ];
  function openBook(next: Book) {
    localStorage.setItem("chessleaf:lastBook", next.id);
    setBook(next);
    setIndex(next.initialPage ?? 0);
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
      setNotice("");
    }
    setActive(id);
  }
  function storeAnalysis(diagramId: string, tree: AnalysisTree) {
    if (!book) return;
    const turn = tree.rootFen.split(" ")[1] as "w" | "b";
    const previous = analysisRef.current;
    const next = {
      ...previous,
      [diagramId]: { ...previous[diagramId], [turn]: tree },
    };
    analysisRef.current = next;
    setAnalysis(next);
    analysisSaves.save({ bookId: book.id, page: index, diagramId, tree });
  }
  function recordMove(diagram: Diagram, path: PathMove[], startFen: string) {
    // Only lines that begin at the printed diagram belong to its analysis.
    if (!samePosition(startFen, diagram.fen)) return;
    const turn = diagram.fen.split(" ")[1] as "w" | "b";
    const saved = analysisRef.current[diagram.id]?.[turn];
    const base =
      saved && samePosition(saved.rootFen, diagram.fen)
        ? saved
        : { rootFen: diagram.fen, nodes: [], current: null };
    storeAnalysis(diagram.id, addPath(base, path));
  }
  function playOwn(sequence: Move[]) {
    const h = active ? handles.current[active] : null;
    if (!h || !ownTree) return;
    if (!h.loadFen(ownTree.rootFen)) return;
    for (const m of sequence) if (!h.playUci(m.uci)) break;
  }
  async function changeTurn(turn: "w" | "b") {
    if (!book || !page || !activeDiagram) return;
    const id = activeDiagram.id;
    let next: Page["boards"][number] | null = null;
    setNotice("");
    try {
      const response = await fetch(`/api/books/${book.id}/diagrams/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turn }),
      });
      if (response.ok) next = await response.json();
      else if (response.status === 400) {
        setNotice((await response.json()).detail);
        return;
      }
    } catch {
      /* Offline: the choice still applies until the page is reloaded. */
    }
    if (!next) {
      const fields = activeDiagram.fen.split(" ");
      fields[1] = turn;
      fields[3] = "-";
      next = { ...activeDiagram, fen: fields.join(" ") };
    }
    const updated = next;
    setPage((previous) =>
      previous
        ? {
            ...previous,
            boards: previous.boards.map((d) => (d.id === id ? updated : d)),
          }
        : previous,
    );
    if (sourceOpen) setSourceStartFen(updated.fen);
    setParsed(null);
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
    setAnalysis({});
    setNotice("");
    setEditing(null);
    handles.current = {};
    const queued = analysisSaves.merge(book.id, index, {});
    const key = `${book.id}:${index}`,
      ahead = prefetched.current.get(key);
    prefetched.current.delete(key);
    Promise.all([
      ahead && Date.now() - ahead.at < PREFETCH_LIFETIME
        ? ahead.page
        : request<Page>(`/api/books/${book.id}/pages/${index}`, {
            signal: controller.signal,
          }),
      request<{ analysis: SavedAnalysis }>(
        `/api/books/${book.id}/analysis?page=${index}`,
        { signal: controller.signal },
      )
        .then((result) => result.analysis ?? {})
        .catch((): SavedAnalysis => ({})),
    ])
      .then(([p, stored]) => {
        if (controller.signal.aborted) return;
        const initial = { ...stored };
        for (const [id, trees] of Object.entries(queued))
          initial[id] = { ...initial[id], ...trees };
        setAnalysis(analysisSaves.merge(book.id, index, initial));
        pageAspect.current = `${p.width}/${p.height}`;
        setPage(p);
        void request(`/api/books/${book.id}/progress`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ page: index }),
        }).catch(() => {
          if (!controller.signal.aborted)
            setNotice(
              "Could not save your reading place. Reopen this page to try again.",
            );
        });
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
    if (!book || !page || !page.boards.length) return;
    let stopped = false;
    // A book opened for the first time is sampled in the background: for its
    // piece artwork, and to learn which of its piece shapes are White's.
    const timer = setInterval(async () => {
      try {
        const status = await request<{
          missing: string[];
          scanning: boolean;
          glyphs: number;
        }>(`/api/books/${book.id}/artwork`);
        if (stopped || status.scanning) return;
        clearInterval(timer);
        const pieces = Math.min(
          12,
          ...page.boards.map((d) => Object.keys(d.sprites).length),
        );
        const reread = status.glyphs !== (page.glyphs ?? 0);
        if (pieces >= 12 && !reread) return;
        const fresh = await request<Page>(
          `/api/books/${book.id}/pages/${index}`,
        );
        if (stopped) return;
        let corrected = 0;
        setPage((previous) =>
          previous
            ? {
                ...previous,
                glyphs: fresh.glyphs,
                boards: previous.boards.map((d) => {
                  const other = fresh.boards.find((item) => item.id === d.id);
                  if (!other) return d;
                  // A diagram whose pieces were read differently starts over;
                  // otherwise only artwork changes and exploring continues.
                  if (reread && other.fen !== d.fen) {
                    corrected++;
                    return other;
                  }
                  return { ...d, sprites: other.sprites };
                }),
              }
            : previous,
        );
        if (corrected)
          setNotice(
            corrected === 1
              ? "A diagram on this page was read again from this book’s own piece shapes."
              : `${corrected} diagrams on this page were read again from this book’s own piece shapes.`,
          );
      } catch {
        clearInterval(timer);
      }
    }, 3000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [book?.id, index, !!page]);
  useEffect(() => {
    // The page stays readable beside a pinned board; Escape puts it back.
    if (!expanded) return;
    function esc(e: KeyboardEvent) {
      if (e.key === "Escape" && !document.querySelector("[aria-modal=true]"))
        setExpanded(false);
    }
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [expanded]);
  useEffect(() => {
    if (!book) return;
    // Arrow keys turn pages unless something else is using them.
    function turn(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey || keysInUse(e.target)) return;
      if (e.key === "ArrowRight" && index < book!.pageCount - 1)
        setIndex(index + 1);
      else if (e.key === "ArrowLeft" && index > 0) setIndex(index - 1);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", turn);
    return () => window.removeEventListener("keydown", turn);
  }, [book, index]);
  useEffect(() => {
    if (lineOpen)
      document
        .querySelector(".notation-panel")
        ?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [lineOpen]);
  useEffect(() => {
    if (!book) return;
    // The printed page is drawn quickly; show it while its diagrams are read.
    preloadImage(localPagePicture(book.id, index));
  }, [book, index]);
  useEffect(() => {
    if (!book || !page) return;
    // Read the neighbouring pages once the reader pauses on this one, so
    // turning forward or back shows the page and its diagrams at once.
    const timer = setTimeout(() => {
      const now = Date.now();
      for (const [key, entry] of prefetched.current)
        if (now - entry.at >= PREFETCH_LIFETIME) prefetched.current.delete(key);
      for (const neighbour of [index + 1, index - 1]) {
        if (neighbour < 0 || neighbour >= book.pageCount) continue;
        const key = `${book.id}:${neighbour}`;
        if (prefetched.current.has(key)) continue;
        preloadImage(localPagePicture(book.id, neighbour));
        const ahead = request<Page>(`/api/books/${book.id}/pages/${neighbour}`);
        ahead
          .then((p) => {
            for (const d of p.boards) {
              preloadImage(d.originalUrl);
              if (d.backgroundUrl !== d.originalUrl)
                preloadImage(d.backgroundUrl);
            }
          })
          .catch(() => prefetched.current.delete(key));
        prefetched.current.set(key, { at: now, page: ahead });
      }
    }, 250);
    return () => clearTimeout(timer);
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
    const board = handles.current[active],
      startFen = board?.getFen() ?? "",
      lead = board
        ? { rootFen: board.getStartFen(), moves: board.getPath() }
        : undefined,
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
      setParsed({ ...result, startFen, diagramId, context, lead });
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
    readJSON<AISettings>("/api/ai/settings")
      .then(setSettings)
      .catch(() => {});
    const fields = (activeDiagram?.fen ?? "").split(" ");
    if (fields.length >= 4) fields[3] = "-";
    setSourceStartFen(fields.join(" "));
    setSelectedLink(null);
    setRects([]);
    setExtractRequest(0);
    setPassageVersion((n) => n + 1);
    setSourceOpen(true);
    setSelecting(true);
    setLineOpen(false);
    // A phone needs the room to mark the passage; a wide window keeps the board.
    if (!dock.wide) setExpanded(false);
    setParsed(null);
    setLineError("");
    requestAnimationFrame(() =>
      document
        .querySelector(".book-page")
        ?.scrollIntoView({ block: "start", behavior: "instant" }),
    );
  }
  function openSource(link: SourceLink) {
    if (!book || passageReview(link) === "unmatched") return;
    const diagram = page!.boards.find((item) => item.id === link.diagramId)!;
    const needsReview = passageReview(link) === "position_changed";
    readJSON<AISettings>("/api/ai/settings")
      .then(setSettings)
      .catch(() => {});
    setActive(link.diagramId);
    setSelectedLink(link);
    setRects(link.rects);
    setSourceStartFen(needsReview ? diagram.fen : link.tree.startFen);
    setSourceOpen(true);
    setSelecting(false);
    setLineOpen(false);
    if (!dock.wide) setExpanded(false);
    setExtractRequest(0);
    setLineError("");
    setParsed(
      needsReview
        ? null
        : {
            ...link.tree,
            diagramId: link.diagramId,
            context: `${book.id}:${index}:${link.diagramId}`,
          },
    );
    requestAnimationFrame(() =>
      document
        .querySelector(".passage-panel")
        ?.scrollIntoView({ block: "nearest", behavior: "instant" }),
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
    if (
      sourceOpen &&
      (!activeDiagram || !samePosition(parsed.startFen, activeDiagram.fen))
    ) {
      setLineError(
        "The diagram’s starting position changed. Read this passage again before replaying it.",
      );
      return;
    }
    const h = handles.current[active];
    if (!h) return;
    // Replaying from the diagram keeps later moves part of one analysis.
    if (!h.loadFen(parsed.lead?.rootFen ?? parsed.startFen)) {
      setLineError(
        "The starting position could not be restored. Check the diagram and try again.",
      );
      return;
    }
    for (const m of [...(parsed.lead?.moves ?? []), ...sequence])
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
    play: (sequence: Move[]) => void = playSequence,
  ): React.ReactNode {
    return moves.map((m, i) => (
      <React.Fragment key={`${depth}:${i}`}>
        <button
          type="button"
          onClick={() => play([...prefix, ...moves.slice(0, i + 1)])}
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
            {moveButtons(
              v.moves,
              [...prefix, ...moves.slice(0, i)],
              depth + 1,
              play,
            )}
            )
          </span>
        ))}
      </React.Fragment>
    ));
  }
  const diagramNumber = active
    ? (page?.boards.findIndex((d) => d.id === active) ?? -1) + 1
    : 0;
  const side = dock.layout === "left" || dock.layout === "right";
  const panelFloating = side ? !!book : !!(active && page);

  const pinned = expanded && !!activeDiagram;
  const unreadCount = page?.boards.filter((d) => d.unread).length ?? 0;
  const savedPassages = !!sourceLinks.length && (
    <section
      className="panel-section saved-passages"
      aria-label="Saved passages"
    >
      <h3>Linked passages on this page</h3>
      {sourceLinks.some((link) => passageReview(link) === "unmatched") && (
        <p>
          To recover an unmatched passage, select its diagram and link the
          highlighted text again.
        </p>
      )}
      <div className="chip-row">
        {sourceLinks.map((link, i) => (
          <button
            type="button"
            key={link.id}
            disabled={passageReview(link) === "unmatched"}
            onClick={() => openSource(link)}
          >
            Passage {i + 1}
            {passageReview(link) === "unmatched"
              ? " · Diagram unavailable"
              : passageReview(link) === "position_changed"
                ? " · Review needed"
                : ""}
          </button>
        ))}
      </div>
    </section>
  );
  const notes = !!recognitionNotes.length && (
    <details className="panel-section recognition-notes">
      <summary>About this page’s recognition</summary>
      {recognitionNotes.map((w, i) => (
        <p key={i}>{w}</p>
      ))}
    </details>
  );
  const dockChoice = dock.wide && (
    <DockChoice dock={dock.dock} onDock={dock.setDock} />
  );
  const activeHead = active && activeDiagram && (
    <>
      <div className="panel-title">
        <h2>Diagram {diagramNumber}</h2>
        {(activeDiagram.unread || activeDiagram.needsReview) && (
          <span className="badge">
            {activeDiagram.unread ? "Set the pieces" : "Check the reading"}
          </span>
        )}
        <span className="panel-title-tools">
          {dockChoice}
          <button
            type="button"
            className="icon-button"
            aria-label="Close diagram"
            title="Close diagram"
            onClick={() => {
              setExpanded(false);
              setActive(null);
            }}
          >
            <Icon name="close" />
          </button>
        </span>
      </div>
      <div className="panel-subtitle">
        <label className="turn-select">
          <select
            aria-label="Side to move in the diagram"
            value={rootTurn}
            onChange={(e) => changeTurn(e.target.value as "w" | "b")}
          >
            <option value="w">White to move first</option>
            <option value="b">Black to move first</option>
          </select>
        </label>
        <span className="panel-status" role="status">
          {notice ||
            current?.message ||
            (activeDiagram.turnSource === "unknown"
              ? "Check whose turn it is in the book."
              : "Explore the position")}
        </span>
      </div>
    </>
  );
  const idleHead = (
    <>
      <div className="panel-title">
        <h2>
          {page
            ? page.boards.length
              ? `${page.boards.length} playable diagram${page.boards.length === 1 ? "" : "s"}`
              : "No diagrams on this page"
            : "Reading this page…"}
        </h2>
        {unreadCount > 0 && (
          <span className="badge">{unreadCount} to set by hand</span>
        )}
        <span className="panel-title-tools">
          {(side || !active) && dockChoice}
        </span>
      </div>
      <p className="panel-status">
        {page?.boards.length
          ? "Drag a piece on the page, or tap a piece and then its square."
          : page
            ? "Use the arrows to keep reading."
            : "The diagrams become playable once they are read."}
      </p>
    </>
  );
  // Along the bottom, the page overview stays in the page's flow below it and
  // the diagram's controls float; moving one into the other would shift the
  // page under the reader's finger.
  const overviewInFlow = !side;
  const panelActions = active && activeDiagram && (
    <>
      <Action
        icon="undo"
        label="Undo"
        disabled={!current?.canUndo}
        onClick={() => active && handles.current[active]?.undo()}
      />
      <Action
        icon="reset"
        label="Reset"
        title="Back to the printed position"
        onClick={() => {
          if (active) handles.current[active]?.reset();
          if (!sourceOpen) setParsed(null);
        }}
      />
      <Action
        icon={expanded ? "unpin" : "pin"}
        label={expanded ? "Return to page" : "Enlarge"}
        aria-pressed={expanded}
        title={
          expanded
            ? "Put the board back on the page (Esc)"
            : "Play on a large board here, beside the page"
        }
        onClick={() => setExpanded((x) => !x)}
      />
      <Action
        icon="edit"
        label="Correct position"
        className={
          activeDiagram.unread || activeDiagram.needsReview
            ? "needs-attention"
            : ""
        }
        onClick={() => {
          setEditing(active);
          setExpanded(false);
        }}
      />
      <Action
        icon="line"
        label="Follow a line"
        aria-pressed={lineOpen}
        onClick={() => {
          setLineOpen((x) => !x);
          setSourceOpen(false);
          setSelecting(false);
          setRects([]);
          setSelectedLink(null);
        }}
      />
      <Action
        icon="link"
        label="Link passage"
        aria-pressed={sourceOpen}
        onClick={newPassage}
      />
    </>
  );
  const activeBody = active && activeDiagram && book && page && (
    <>
      {saveNotice}
      {!!ownLine.length && (
        <section
          className="panel-section study-line-navigation own-analysis"
          role="group"
          aria-label="Your analysis"
        >
          <h3 className="analysis-label">Your analysis</h3>
          <div className="move-flow">
            <button type="button" onClick={() => playOwn([])}>
              Start
            </button>
            {moveButtons(ownLine, [], 0, playOwn)}
          </div>
          {ownCurrent && (
            <button
              type="button"
              className="analysis-remove"
              title="Remove this move and everything after it"
              onClick={() => {
                const tree = removeBranch(ownTree!, ownCurrent.id);
                storeAnalysis(active, tree);
                handles.current[active]?.undo();
              }}
            >
              Remove {ownCurrent.san}
            </button>
          )}
        </section>
      )}
      {sourceOpen && parsed && !!parsed.moves.length && (
        <section
          className="panel-section study-line-navigation"
          role="group"
          aria-label="Linked move navigation"
        >
          <h3>From the book</h3>
          <div className="move-flow">
            <button type="button" onClick={() => playSequence([])}>
              Start
            </button>
            {moveButtons(parsed.moves)}
          </div>
        </section>
      )}
      <EnginePanel
        engine={engine}
        onPlay={(uci, fen) => {
          const board = handles.current[active];
          if (board?.getFen() === fen) board.playUci(uci, true);
        }}
      />
      {lineOpen && (
        <form className="panel-section notation-panel" onSubmit={parseLine}>
          <label htmlFor="notation">Follow the book’s moves</label>
          <p>
            Paste a line in algebraic, figurine or English descriptive notation.
            Moves start from the current position.
          </p>
          <div className="notation-input">
            <textarea
              id="notation"
              rows={3}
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
      {sourceOpen && (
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
          needsReview={
            !!selectedLink && passageReview(selectedLink) === "position_changed"
          }
          pageImageUrl={page.imageUrl}
          pageWidth={page.width}
          pageHeight={page.height}
          onPlay={playSequence}
          boardPath={current?.path}
          diagram={activeDiagram}
          diagramNumber={diagramNumber}
          onDiagramChange={(updated) => {
            // The panel stays open and checks its reading again.
            setPage(
              (previous) =>
                previous && {
                  ...previous,
                  boards: previous.boards.map((d) =>
                    d.id === updated.id ? { ...d, ...updated } : d,
                  ),
                },
            );
            const fields = updated.fen.split(" ");
            if (fields.length >= 4) fields[3] = "-";
            setSourceStartFen(fields.join(" "));
            setNotice("Position saved. It will be used from now on.");
          }}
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
            setSelectedLink((previous) =>
              previous?.id === link.id ? link : previous,
            );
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
      {!overviewInFlow && savedPassages}
      {!overviewInFlow && notes}
    </>
  );
  const idleBody = page && (
    <>
      {!(overviewInFlow && active) && saveNotice}
      {!!page.boards.length && (
        <section className="panel-section" aria-label="Diagrams on this page">
          <div className="diagram-choices">
            {page.boards.map((d, i) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  activate(d.id);
                  setExpanded(true);
                }}
              >
                <span className="diagram-choice-number">{i + 1}</span>
                <span>
                  Explore diagram {i + 1}
                  {d.unread
                    ? " · set by hand"
                    : d.needsReview
                      ? " · check the reading"
                      : ""}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {savedPassages}
      {notes}
      {!!page.boards.length && (
        <p className="panel-footnote">
          Try your own variations. Reset always brings back the printed diagram.
        </p>
      )}
    </>
  );
  return (
    <div
      className={`reader-app ${dock.wide ? "is-wide" : "is-narrow"} layout-${dock.layout} ${book ? "has-book" : ""} ${panelFloating ? "has-floating-panel" : ""}`}
    >
      <header className="topbar">
        <a className="brand" href="/" aria-label="Chessleaf home">
          <img src="/leaf.svg" alt="" />
          <span className="wordmark">Chessleaf</span>
        </a>
        {book && (
          <h1 className="book-title" title={book.title}>
            {book.title}
          </h1>
        )}
        {book && (
          <PageNavigation
            bookId={book.id}
            index={index}
            last={book.pageCount - 1}
            pageCount={book.pageCount}
            onPage={setIndex}
            fit={fit}
            onFit={chooseFit}
          />
        )}
        <div className="topbar-actions">
          {library.length > 0 && (
            <button
              type="button"
              className="icon-button labelled"
              aria-label="Your books"
              title="Your books"
              onClick={() => {
                refreshLibrary();
                setLibraryOpen(true);
              }}
            >
              <Icon name="books" />
              <span>Your books</span>
            </button>
          )}
          <button
            type="button"
            className="icon-button labelled open-book"
            aria-label="Open a book"
            title="Open a book"
            onClick={() => upload.current?.click()}
          >
            <Icon name="open" />
            <span>Open a book</span>
          </button>
          <button
            type="button"
            className="icon-button labelled"
            aria-label="Settings"
            title="Settings"
            onClick={() => setSettingsOpen(true)}
          >
            <Icon name="gear" />
            <span>Settings</span>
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
      <main className={`fit-${fit}`}>
        {!book && saveNotice}
        {error && (
          <div className="error" role="alert">
            {error}
            <button onClick={() => location.reload()}>Try again</button>
          </div>
        )}
        {busy && (!book || page) && (
          <div className="loading" role="status">
            <span className="loading-leaf">♧</span>
            {book ? "Opening the book…" : "Opening your reading desk…"}
          </div>
        )}
        {book && !page && busy && (
          <div className="page-desk">
            <div
              className="book-page is-loading"
              style={
                pageAspect.current ? pageSize(pageAspect.current) : undefined
              }
            >
              <img
                className="page-image"
                src={picture}
                alt={`Page ${index + 1} of ${book.title}`}
                draggable={false}
              />
              <div className="page-hint" role="status">
                <span className="live-dot" />
                Reading the diagrams on this page…
              </div>
            </div>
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
              PDF, EPUB or MOBI · Books stay on this device.
            </p>
            {library.length > 0 && (
              <div className="recent-books">
                <span>Or continue with</span>
                {library.slice(0, 5).map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => reopen(item)}
                  >
                    {item.title}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
        {page && !busy && (
          <>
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
                            block: "nearest",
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
                style={pageSize(`${page.width}/${page.height}`)}
              >
                <img
                  className="page-image"
                  src={page.imageUrl}
                  alt={`Page ${index + 1} of ${book?.title}`}
                  draggable={false}
                />
                {page.boards.map((d, i) => {
                  const place = {
                    left: `${(d.rect[0] / page.width) * 100}%`,
                    top: `${(d.rect[1] / page.height) * 100}%`,
                    width: `${(d.rect[2] / page.width) * 100}%`,
                    height: `${(d.rect[3] / page.height) * 100}%`,
                  };
                  const isPinned = pinned && active === d.id;
                  return (
                    <React.Fragment key={d.id}>
                      {isPinned && (
                        <button
                          type="button"
                          className="diagram-placeholder"
                          style={place}
                          title="Put the board back on the page"
                          onClick={() => setExpanded(false)}
                        >
                          <span>Playing in the panel</span>
                        </button>
                      )}
                      <section
                        className={`diagram ${active === d.id ? "is-active" : ""} ${isPinned ? "is-expanded" : ""}`}
                        aria-label={`Diagram ${i + 1}`}
                        style={isPinned ? pinnedStyle(pinnedRect) : place}
                        onPointerDownCapture={() => activate(d.id)}
                      >
                        <Board
                          ref={(h) => {
                            handles.current[d.id] = h;
                          }}
                          diagram={d}
                          expanded={isPinned}
                          onActive={() => activate(d.id)}
                          onStatus={(s) =>
                            setStatuses((prev) => ({ ...prev, [d.id]: s }))
                          }
                          onUserMove={(path, startFen) =>
                            recordMove(d, path, startFen)
                          }
                        />
                        {isPinned && (
                          <EvaluationBar
                            engine={engine}
                            orientation={d.orientation}
                          />
                        )}
                      </section>
                    </React.Fragment>
                  );
                })}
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
          </>
        )}
        {book && page && !busy && (
          <PageTurn index={index} last={book.pageCount - 1} onPage={setIndex} />
        )}
        {book && page && !busy && overviewInFlow && (
          <StudyPanel
            layout={dock.layout}
            floating={false}
            pinned={false}
            width={dock.width}
            onWidth={dock.setWidth}
            onSlot={() => {}}
            label="This page"
            head={idleHead}
          >
            {idleBody}
          </StudyPanel>
        )}
      </main>
      {book && (side || (active && page)) && (
        <StudyPanel
          key={side ? "side" : "floating"}
          layout={dock.layout}
          floating
          pinned={pinned}
          width={dock.width}
          onWidth={dock.setWidth}
          onSlot={setSlot}
          label={active ? "Diagram controls" : "This page"}
          onDismiss={() => {
            setExpanded(false);
            setActive(null);
          }}
          head={activeHead || idleHead}
          actions={panelActions}
        >
          {activeBody || idleBody}
        </StudyPanel>
      )}
      {!book && (
        <footer className="app-footer">
          <span>Chess books, brought to life.</span>
          <span>Chessleaf 0.1</span>
        </footer>
      )}
      {editing && book && page?.boards.some((d) => d.id === editing) && (
        <PositionEditor
          bookId={book.id}
          diagram={page.boards.find((d) => d.id === editing)!}
          number={page.boards.findIndex((d) => d.id === editing) + 1}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            setPage((previous) =>
              previous
                ? {
                    ...previous,
                    boards: previous.boards.map((d) =>
                      d.id === updated.id ? { ...d, ...updated } : d,
                    ),
                  }
                : previous,
            );
            setEditing(null);
            setParsed(null);
            setSourceOpen(false);
            setSelecting(false);
            setRects([]);
            setNotice(
              updated.corrected
                ? "Position saved. It will be used from now on."
                : "The original reading is back.",
            );
          }}
        />
      )}
      {libraryOpen && (
        <Library
          books={library}
          currentId={book?.id}
          onOpen={reopen}
          onClose={() => setLibraryOpen(false)}
          onAdd={() => {
            setLibraryOpen(false);
            upload.current?.click();
          }}
        />
      )}
      {settingsOpen && (
        <Settings
          onClose={() => setSettingsOpen(false)}
          onChange={setSettings}
        />
      )}
    </div>
  );
}
void startLocalLibrary().then(() => {
  createRoot(document.getElementById("root")!).render(<App />);
});
