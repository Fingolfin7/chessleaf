import { useEffect, useRef, useState } from "react";
import { type AISettings, readJSON } from "./ai";
import type { Diagram } from "./Board";
import { BranchReview } from "./BranchReview";
import { Icon } from "./Icon";
import { PositionEditor } from "./PositionEditor";
import { RepairSuggestion } from "./RepairSuggestion";
import type {
  InterpretedLine,
  LineMove,
  RepairOption,
  SourceLink,
  SourceRect,
} from "./SourceSelection";
import { TranscriptReview } from "./TranscriptReview";
import "./passages.css";

type Props = {
  bookId: string;
  boardPage: number;
  sourcePage: number;
  diagramId: string;
  startFen: string;
  rects: SourceRect[];
  onRectsChange: (rects: SourceRect[]) => void;
  selecting: boolean;
  onSelect: () => void;
  extractRequest: number;
  settings: AISettings;
  onSettings: () => void;
  initialLink?: SourceLink | null;
  needsReview?: boolean;
  onResult: (line: InterpretedLine) => void;
  onInvalidate: () => void;
  onSaved: (link: SourceLink) => void;
  onClose: () => void;
  children?: React.ReactNode;
  pageImageUrl?: string;
  pageWidth?: number;
  pageHeight?: number;
  /** Play a line from the diagram on the board. */
  onPlay?: (moves: LineMove[]) => void;
  /** The moves on the board from the diagram, as UCI. */
  boardPath?: string[];
  diagram?: Diagram;
  diagramNumber?: number;
  /** The diagram's position was corrected from this panel. */
  onDiagramChange?: (diagram: Diagram) => void;
};
export function PassagePanel(props: Props) {
  const {
    bookId,
    boardPage,
    sourcePage,
    diagramId,
    startFen,
    rects,
    settings,
    initialLink,
  } = props;
  const ready =
    settings.provider === "api"
      ? settings.hasApiKey
      : settings.provider === "codex"
        ? settings.hasCodexLogin
        : false;
  const [text, setText] = useState(initialLink?.text ?? ""),
    [result, setResult] = useState<InterpretedLine | null>(
      props.needsReview ? null : (initialLink?.tree ?? null),
    );
  const [useModel, setUseModel] = useState(ready),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(!!initialLink && !props.needsReview);
  const request = useRef<AbortController | null>(null),
    panel = useRef<HTMLElement>(null),
    sequence = useRef(0),
    manualText = useRef(""),
    recheck = useRef<string | null>(null);
  const [editing, setEditing] = useState<RepairOption | null>(null);
  const rectSignature = useRef(JSON.stringify(rects)),
    previousFen = useRef(startFen);
  useEffect(
    () => () => {
      request.current?.abort();
      sequence.current++;
    },
    [],
  );
  useEffect(() => setUseModel(ready), [settings.provider, ready]);
  useEffect(() => {
    const signature = JSON.stringify(rects);
    if (
      signature !== rectSignature.current ||
      startFen !== previousFen.current
    ) {
      rectSignature.current = signature;
      previousFen.current = startFen;
      request.current?.abort();
      sequence.current++;
      setResult(null);
      props.onInvalidate();
      setSaved(false);
      setBusy("");
      // A correction made from this panel: check the same reading again.
      if (recheck.current) {
        const draft = recheck.current;
        recheck.current = null;
        revise(draft);
      }
    }
  }, [rects, startFen]);
  useEffect(() => {
    if (props.extractRequest) interpret();
  }, [props.extractRequest]);

  async function interpret(forceLocal = false) {
    const seq = ++sequence.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setResult(null);
    props.onInvalidate();
    const mode = !forceLocal && useModel && ready ? "model" : "local";
    setBusy(
      mode === "model"
        ? `Reading with ${settings.model}…`
        : "Reading with the local backup…",
    );
    setSaved(false);
    try {
      const requestText =
        rects.length && (mode === "model" || forceLocal)
          ? manualText.current
          : text;
      const init = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          diagramId,
          boardPage,
          sourcePage,
          rects,
          ...(requestText.trim() ? { text: requestText } : {}),
          fen: startFen,
          mode,
        }),
      };
      const value = await readJSON<InterpretedLine>(
        `/api/books/${bookId}/lines/interpret`,
        init,
      );
      if (seq !== sequence.current) return;
      setResult(value);
      if (value.transcript !== undefined) setText(value.transcript);
      props.onResult(value);
      panel.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    } catch (e) {
      if (seq === sequence.current && (e as Error).name !== "AbortError")
        setError((e as Error).message);
    } finally {
      if (seq === sequence.current) setBusy("");
    }
  }
  async function save() {
    if (!result) return;
    const seq = ++sequence.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy("Saving the passage link…");
    setError("");
    try {
      const draftId =
        result.draftId ?? result.linkDraft?.draftId ?? result.linkDraft?.id;
      if (!draftId)
        throw new Error(
          "Read the passage again before saving its verified moves.",
        );
      const value = await readJSON<SourceLink>(`/api/books/${bookId}/lines`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          draftId,
          ...(initialLink ? { replaceId: initialLink.id } : {}),
        }),
      });
      if (seq === sequence.current) {
        setSaved(true);
        props.onSaved(value);
      }
    } catch (e) {
      if (seq === sequence.current && (e as Error).name !== "AbortError")
        setError((e as Error).message);
    } finally {
      if (seq === sequence.current) setBusy("");
    }
  }
  const draftId =
    result?.draftId ??
    result?.linkDraft?.draftId ??
    result?.linkDraft?.id ??
    initialLink?.id;
  /** Re-derive the reading for a variation start or a new position. */
  async function revise(draft: string, branch?: string, start?: string) {
    const seq = ++sequence.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(branch ? "Moving the variation…" : "Checking the passage again…");
    setError("");
    try {
      const value = await readJSON<InterpretedLine>(
        `/api/books/${bookId}/lines/revise`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            draftId: draft,
            ...(branch ? { branch, start } : {}),
          }),
        },
      );
      if (seq !== sequence.current) return;
      setResult(value);
      setSaved(false);
      props.onResult(value);
    } catch (e) {
      if (seq === sequence.current && (e as Error).name !== "AbortError")
        setError((e as Error).message);
    } finally {
      if (seq === sequence.current) setBusy("");
    }
  }
  function diagramChanged(updated: Diagram) {
    setEditing(null);
    const fields = updated.fen.split(" ");
    if (fields.length >= 4) fields[3] = "-";
    if (draftId) {
      if (fields.join(" ") === startFen) revise(draftId);
      else recheck.current = draftId;
    }
    props.onDiagramChange?.(updated);
  }
  async function correctDiagram(option: RepairOption) {
    setBusy("Saving the corrected position…");
    setError("");
    try {
      const response = await fetch(
        `/api/books/${bookId}/diagrams/${diagramId}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rows: option.rows,
            orientation: option.orientation,
            turn: option.turn,
          }),
        },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          typeof body.detail === "string"
            ? body.detail
            : "The position could not be saved. Try again.",
        );
      setBusy("");
      diagramChanged(body);
    } catch (e) {
      setBusy("");
      setError((e as Error).message);
    }
  }
  const unconfirmed = !!result?.branches?.some(
    (branch) => branch.status === "suggested",
  );
  const reading = !!result?.transcript?.trim();
  function editText(next: string) {
    manualText.current = next;
    setText(next);
    setResult(null);
    props.onInvalidate();
    setSaved(false);
  }
  const notes = [
    ...(unconfirmed
      ? ["Confirm or change the suggested variation start before saving."]
      : []),
    ...(result?.warnings ?? []),
    ...(result?.errors.length
      ? [
          "Some notation could not be resolved. Only verified moves are shown; review the text before saving.",
        ]
      : []),
  ];
  const canSave = !!result?.moves.length && !saved && !unconfirmed;
  return (
    <section className="passage-panel" aria-label="Link a passage" ref={panel}>
      <header>
        <h2>{initialLink ? "Linked passage" : "Link a passage"}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close passage"
          title="Close passage"
          onClick={props.onClose}
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      {props.needsReview && !result && (
        <div className="passage-warning" role="status">
          <p>
            The diagram’s starting position changed. Read this passage again
            before replaying it.
          </p>
          {initialLink && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => revise(initialLink.id)}
            >
              Check the saved reading again
            </button>
          )}
        </div>
      )}
      {!rects.length &&
        !text.trim() &&
        (props.selecting ? (
          <p className="passage-selecting" role="status">
            Drag around the passage on the page, one column at a time in
            reading order, then choose <strong>Review passage</strong>.
          </p>
        ) : (
          <div className="passage-start">
            <button
              type="button"
              className="primary"
              onClick={props.onSelect}
              disabled={!!busy}
            >
              Select the passage on the page
            </button>
            <p>
              Drag around each column in reading order, or paste the text
              below.
            </p>
          </div>
        ))}
      <div className={reading && rects.length ? "passage-compare" : undefined}>
        {!!rects.length && (
          <ol className="crop-list">
            {rects.map((rect, i) => (
              <li key={i}>
                <div>
                  <span>Area {i + 1}</span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove area ${i + 1}`}
                    title={`Remove area ${i + 1}`}
                    disabled={!!busy}
                    onClick={() => {
                      props.onRectsChange(rects.filter((__, j) => i !== j));
                      setResult(null);
                      setSaved(false);
                    }}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
                {props.pageImageUrl && (
                  <svg
                    viewBox={rect.join(" ")}
                    role="img"
                    aria-label={`Selected area ${i + 1}`}
                  >
                    <image
                      href={props.pageImageUrl}
                      width={props.pageWidth}
                      height={props.pageHeight}
                    />
                  </svg>
                )}
              </li>
            ))}
            {rects.length < 8 && (
              <li className="crop-add">
                <button
                  type="button"
                  onClick={props.onSelect}
                  disabled={!!busy}
                >
                  + Add another area
                </button>
              </li>
            )}
          </ol>
        )}
        {reading && result && (
          <TranscriptReview
            line={result}
            boardPath={props.boardPath}
            onPlay={props.onPlay}
          />
        )}
      </div>
      <label className="passage-text-label" htmlFor="passage-text">
        Passage text
      </label>
      <textarea
        id="passage-text"
        aria-label="Passage text"
        rows={3}
        value={text}
        onChange={(e) => editText(e.target.value)}
        placeholder={
          rects.length
            ? "The text read from the selection appears here, to check and edit."
            : "Or paste the book’s analysis here."
        }
        disabled={!!busy}
      />
      <div className="passage-provider">
        {ready ? (
          <label
            title={`The selected areas and text are sent through ${
              settings.provider === "codex"
                ? "your ChatGPT sign-in"
                : "your OpenAI API key"
            }.`}
          >
            <input
              type="checkbox"
              checked={useModel}
              disabled={!!busy}
              onChange={(e) => {
                setUseModel(e.target.checked);
                setResult(null);
                props.onInvalidate();
                setSaved(false);
              }}
            />
            Read with {settings.model}
          </label>
        ) : (
          <span>No AI model connected: local reading only.</span>
        )}
        <button type="button" className="link-button" onClick={props.onSettings}>
          AI settings
        </button>
      </div>
      {(busy || error || !!notes.length) && (
        <div className="passage-messages">
          {busy && (
            <p className="passage-busy" role="status">
              {busy}
            </p>
          )}
          {error && (
            <p className="passage-error" role="alert">
              {error}
            </p>
          )}
          {!!notes.length && (
            <ul className="passage-notes" role="status">
              {notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {result?.repair && (
        <RepairSuggestion
          repair={result.repair}
          diagramNumber={props.diagramNumber}
          busy={!!busy}
          onApply={correctDiagram}
          onEdit={setEditing}
        />
      )}
      {result && (
        <div className="passage-result">
          <div className="passage-result-heading">
            <strong>Verified moves</strong>
            <span>
              {result.source === "api"
                ? "OpenAI API"
                : result.source === "codex"
                  ? "Codex"
                  : result.textSource === "book"
                    ? "Book text, read exactly"
                    : "Local recognition"}
            </span>
          </div>
          {props.children}
          {draftId && result.branches && (
            <BranchReview
              branches={result.branches}
              busy={!!busy}
              onChoose={(branch, start) => revise(draftId, branch, start)}
            />
          )}
          {!result.moves.length && (
            <p>
              No verified moves found. Check the text and starting position.
            </p>
          )}
        </div>
      )}
      <div className="passage-actions">
        <button
          type="button"
          className={canSave ? undefined : "primary"}
          disabled={!!busy || (!text.trim() && !rects.length)}
          onClick={() => interpret(false)}
        >
          {result ? "Read again" : "Read passage"}
        </button>
        {useModel && ready && (!!rects.length || !!text.trim()) && (
          <button
            type="button"
            disabled={!!busy}
            title="Read the text box with Chessleaf’s own notation reader, without a model"
            onClick={() => interpret(true)}
          >
            Read locally
          </button>
        )}
        {(canSave || saved) && (
          <button
            type="button"
            className="primary"
            disabled={!!busy || !canSave}
            onClick={save}
          >
            {saved ? "Passage link saved" : "Save passage link"}
          </button>
        )}
      </div>
      {editing && props.diagram && (
        <PositionEditor
          bookId={bookId}
          diagram={props.diagram}
          number={props.diagramNumber ?? 1}
          suggestion={editing}
          onClose={() => setEditing(null)}
          onSaved={diagramChanged}
        />
      )}
    </section>
  );
}
