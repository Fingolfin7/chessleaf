import { DEFAULT_POSITION } from "chess.js";
import { isValid } from "../../engine/chessRules";
import { wordsIn } from "../../engine/text";
import { ApiError, type LocalLibrary, type PageBoard } from "../library";
import type { Route } from "../router";
import { readJson, updateJson, writeJson, type Store } from "../store";
import { AIConnection, AIProviderError, type AIOptions } from "./aiProvider";
import { boardFromFen, parseLine } from "./notation";
import { crossCheck, reviewLocal, reviewModel, type Choices, type ReviewedTree } from "./passageReview";
import { localPassage, modelPassage, suggestRepairs, type Repair } from "./positionRepair";
import { queryInteger, randomToken, readBody, validatedRoutes } from "./requests";
import { cropSelection, OCR_WARNINGS, type CropImages } from "./selection";

export type PassageOptions = AIOptions & { cropImages?: CropImages };

type PassageTree = ReviewedTree & { repair?: Repair };
type Draft = {
  id: string;
  diagramId: string;
  boardPage: number;
  diagramRect: PageBoard["rect"] | null;
  sourcePage: number;
  rects: number[][];
  text: string;
  tree: PassageTree;
  source: "local" | "api" | "codex";
  warnings: string[];
  createdAt: number;
  textSource: "typed" | "recognised" | "book" | "image";
  kind: "local" | "model";
  choices: Choices;
  proposal?: unknown;
  reference?: string;
};

const DAY = 24 * 3600;
const now = () => Date.now() / 1000;
const BOOK_LINES = "^/api/books/([^/]+)/lines";
const DRAFT_ID = { min: 20, max: 100, pattern: /^[a-zA-Z0-9_-]+$/ };
const pathOf = (book: string, file: string) => "books/" + book + "/" + file;
const draftFile = (book: string, draft: string) => pathOf(book, "drafts/" + draft + ".json");

function reviewed(kind: Draft["kind"], material: unknown, fen: string, choices: Choices, diagram: PageBoard, reference = ""): PassageTree {
  const tree = kind === "model" ? reviewModel(material, fen, choices) : reviewLocal(material as string, fen, choices);
  if (kind === "model" && reference.trim()) crossCheck(tree, reference);
  const passage = kind === "model" ? modelPassage(material) : localPassage(material as string);
  const repair = suggestRepairs(fen, diagram, passage);
  return repair ? { ...tree, repair } : tree;
}

function publicLink({ proposal: _proposal, reference: _reference, choices: _choices, ...draft }: Draft) {
  return draft;
}

function preview(draft: Draft) {
  return { ...draft.tree, source: draft.source, warnings: draft.warnings, draftId: draft.id,
    linkDraft: { id: draft.id }, textSource: draft.textSource ?? "recognised" };
}

function position(fen: string, length: number) {
  return fen.trim().split(/\s+/).slice(0, length).join(" ");
}

function linkStatus(link: Draft, diagram: PageBoard | undefined) {
  if (!diagram || (diagram.legacyIdConflict && !link.diagramRect)) return "unmatched";
  if (diagram.unread || position(diagram.fen, 4) !== position(link.tree.startFen, 4)) return "position_changed";
  return null;
}

function bindPosition(fen: string, diagram: PageBoard): string {
  try {
    const parsed = boardFromFen(fen).fen();
    const [, , rights = "-", ep = "-"] = fen.trim().split(/\s+/);
    const printed = boardFromFen(diagram.fen).fen();
    if (!isValid(parsed) || rights !== "-" || ep !== "-" || position(parsed, 1) !== position(printed, 1)) throw new Error();
    return parsed;
  } catch {
    throw new ApiError(400, "Use the printed diagram and check whose turn it is before linking a passage.");
  }
}

export function passageRoutes(library: LocalLibrary, store: Store, options: PassageOptions = {}): Route[] {
  const ai = new AIConnection(store, options);
  const pageView = (book: string, page: number) => library.reading(() => library.pageView(book, page));
  const linksFile = (book: string) => pathOf(book, "lines.json");
  let draftWrites: Promise<unknown> = Promise.resolve();

  function storeDraft(book: string, draft: Draft) {
    const write = async () => {
      const dir = pathOf(book, "drafts");
      const existing = (await store.list(dir)).filter((name) => /^[a-zA-Z0-9_-]{20,100}\.json$/.test(name));
      if (existing.length >= 40) {
        const dates = await Promise.all(existing.map(async (name) =>
          [name, (await readJson<Draft | null>(store, dir + "/" + name, null))?.createdAt ?? 0] as const));
        dates.sort((a, b) => a[1] - b[1]);
        for (const [name] of dates.slice(0, existing.length - 39)) await store.remove(dir + "/" + name);
      }
      await writeJson(store, draftFile(book, draft.id), draft);
    };
    const next = draftWrites.then(write, write);
    draftWrites = next.catch(() => undefined);
    return next;
  }

  const lines = validatedRoutes([
    ["POST", /^\/api\/notation$/, async ({ request }) => {
      const body = await readBody(request);
      const text = body.string("text", { max: 20000 });
      const fen = body.string("fen", { max: 200, fallback: DEFAULT_POSITION });
      body.check();
      return parseLine(text, fen);
    }],
    ["POST", new RegExp(BOOK_LINES + "/interpret$"), async ({ params: [book], request }) => {
      const body = await readBody(request);
      const diagramId = body.string("diagramId", { min: 1, max: 100, pattern: /^[a-zA-Z0-9_-]+$/ });
      const boardPage = body.page("boardPage");
      const sourcePage = body.page("sourcePage");
      const rects = body.rects();
      let text = body.optionalString("text", { max: 20000 });
      const requestedFen = body.string("fen", { max: 200 });
      const mode = body.choice("mode", ["auto", "local", "model"], "local");
      body.check();

      const diagram = (await pageView(book, boardPage)).boards.find((item) => item.id === diagramId);
      if (!diagram) throw new ApiError(404, "The selected diagram is not on that page. Select it again.");
      const fen = bindPosition(requestedFen, diagram);
      const sourcePageView = await pageView(book, sourcePage);
      const { width, height } = sourcePageView;
      let wantModel = mode !== "local";
      const provider = wantModel ? (await ai.getSettings().catch((error: unknown) => {
        if (error instanceof AIProviderError) throw new ApiError(error.status, error.message);
        throw error;
      })).provider : "local";
      const modelReady = wantModel && provider !== "local";
      const warnings: string[] = [];
      const typed = text ?? "";
      let printed = "";
      let images: string[] = [];
      let selected: number[][] = [];
      if (rects.length && text === null) {
        const layer = await library.reading(() => library.pageText(book, sourcePage));
        if (layer.kind === "book") printed = wordsIn(layer.words, rects);
      }
      if (rects.length) {
        try {
          const crop = await cropSelection(async () => store.read(await library.reading(() => library.pageImage(book, sourcePage))),
            rects, width, height, text === null && !modelReady && !printed.trim(), options.cropImages);
          images = crop.images;
          selected = crop.rects.map(([x, y, w, h]) => [Math.round(x * width), Math.round(y * height), Math.round(w * width), Math.round(h * height)]);
          warnings.push(...crop.warnings);
          if (text === null) {
            text = printed.trim() ? printed : crop.text;
            if (printed.trim()) warnings.push("Read from the book's own text, so no recognition was needed.");
          }
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw new ApiError(400, error instanceof Error ? error.message : "The selected regions could not be read.");
        }
      }
      text ??= "";
      let textSource: Draft["textSource"] = typed.trim() ? "typed" : printed.trim() ? "book" : "recognised";
      if (!rects.length && !text.trim()) throw new ApiError(400, "Highlight a passage or paste the book's moves first.");
      if ([...text].length > 20000) throw new ApiError(400, "Select a shorter passage.");

      let source: Draft["source"] = "local";
      let reading: PassageTree | undefined;
      let kind: Draft["kind"] = "local";
      let proposal: unknown;
      let reference = "";
      if (wantModel && textSource === "book") {
        const exact = parseLine(text, fen);
        if (exact.moves.length && !exact.errors.length) {
          reading = reviewed("local", text, fen, {}, diagram);
          wantModel = false;
        }
      }
      if (wantModel && provider === "local") warnings.push("No AI connection is selected. Using local reading.");
      else if (wantModel) {
        try {
          const raw = await ai.interpretSelection(fen, typed, images);
          reference = textSource === "book" ? printed : "";
          reading = reviewed("model", raw, fen, {}, diagram, reference);
          proposal = raw;
          kind = "model";
          source = provider;
          textSource = "image";
          warnings.push("Moves were checked for legality. Review the transcription and branch points against the highlighted passage before saving.");
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          warnings.push("AI reading was unavailable or could not be validated. Using local reading. " + error.message);
        }
      }
      if (!reading) {
        if (modelReady && !text.trim() && rects.length) warnings.push(...OCR_WARNINGS);
        reading = reviewed("local", text, fen, {}, diagram);
        warnings.push(textSource === "book"
          ? "Local reading follows the notation's printed order. Check prose and where each variation starts; edit the text if needed."
          : "Local reading follows the notation's printed order. Check OCR, prose, and where each variation starts; edit the text if needed.");
        if (!text.trim()) warnings.push("No text could be read locally. Paste the passage, or connect an image-capable model in Settings.");
      }
      const draft: Draft = { id: randomToken(), diagramId, boardPage, diagramRect: diagram.rect ?? null,
        sourcePage, rects: selected, text: reading.transcript, tree: reading, source, warnings, createdAt: now(),
        textSource, kind, choices: {}, ...(kind === "model" ? { proposal, reference } : {}) };
      await storeDraft(book, draft);
      return preview(draft);
    }],
    ["POST", new RegExp(BOOK_LINES + "/revise$"), async ({ params: [book], request }) => {
      const body = await readBody(request);
      const draftId = body.string("draftId", DRAFT_ID);
      const branch = body.optionalString("branch", { max: 90 });
      const start = body.optionalString("start", { max: 90 });
      body.check();
      await library.record(book);
      let draft = await readJson<Draft | null>(store, draftFile(book, draftId), null);
      if (draft && now() - draft.createdAt > DAY) throw new ApiError(410, "This passage preview expired. Read it again.");
      if (!draft) draft = (await readJson<Draft[]>(store, linksFile(book), [])).find((link) => link.id === draftId) ?? null;
      if (!draft?.kind) throw new ApiError(404, "Read this passage again before changing it.");
      const diagram = (await pageView(book, draft.boardPage)).boards.find((item) => item.id === draft!.diagramId);
      if (!diagram || diagram.unread) throw new ApiError(409, "The diagram is no longer available. Select it and read the passage again.");
      const fields = diagram.fen.trim().split(/\s+/);
      const fen = [...fields.slice(0, 2), "-", "-", ...fields.slice(4)].join(" ");
      if (!isValid(fen)) throw new ApiError(400, "Check the printed position and whose turn it is before reading the passage.");
      const moved = position(fen, 2) !== position(draft.tree.startFen, 2);
      const choices: Choices = moved ? {} : { ...draft.choices };
      if (branch) {
        if (moved) throw new ApiError(409, "The diagram has changed. Check the passage again before moving a variation.");
        const entry = draft.tree.branches?.find((item) => item.id === branch);
        if (!entry) throw new ApiError(400, "That variation is not part of this reading.");
        if (start === null || start === "auto") delete choices[branch];
        else if (start === "none" || entry.starts.some((option) => option.key === start)) choices[branch] = start;
        else throw new ApiError(400, "That start is not one where this variation plays.");
      }
      let tree;
      try {
        tree = reviewed(draft.kind, draft.kind === "model" ? draft.proposal : draft.text, fen, choices, diagram, draft.reference);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        throw new ApiError(400, error.message);
      }
      const warnings = draft.warnings.filter((warning) => !warning.startsWith("Checked again from the corrected position"));
      if (moved) warnings.push("Checked again from the corrected position. The stored reading was used; no model was asked.");
      const revised = { ...draft, id: randomToken(), tree, text: tree.transcript, choices, warnings, createdAt: now() };
      await storeDraft(book, revised);
      return preview(revised);
    }],
    ["GET", new RegExp(BOOK_LINES + "$"), async ({ params: [book], url }) => {
      const rawPage = url.searchParams.get("sourcePage");
      const sourcePage = rawPage === null ? null : queryInteger("sourcePage", rawPage);
      await library.record(book);
      const links = await readJson<Draft[]>(store, linksFile(book), []);
      const pages = new Map<number, Map<string, PageBoard>>();
      const result = [];
      for (const link of links) {
        if (sourcePage !== null && link.sourcePage !== sourcePage) continue;
        let boards = pages.get(link.boardPage);
        if (!boards) {
          boards = new Map();
          try {
            for (const board of (await pageView(book, link.boardPage)).boards) boards.set(board.id, board);
          } catch (error) {
            if (!(error instanceof ApiError)) throw error;
          }
          pages.set(link.boardPage, boards);
        }
        const reason = linkStatus(link, boards.get(link.diagramId));
        result.push({ ...publicLink(link), ...(reason ? { reviewReason: reason } : {}) });
      }
      return { links: result };
    }],
    ["POST", new RegExp(BOOK_LINES + "$"), async ({ params: [book], request }) => {
      const body = await readBody(request);
      const draftId = body.string("draftId", DRAFT_ID);
      const replaceId = body.optionalString("replaceId", DRAFT_ID);
      body.check();
      await library.record(book);
      const draft = await readJson<Draft | null>(store, draftFile(book, draftId), null);
      if (!draft) throw new ApiError(404, "This passage preview expired. Read it again before saving.");
      if (now() - draft.createdAt > DAY) throw new ApiError(410, "This passage preview expired. Read it again before saving.");
      if (!draft.tree.moves.length) throw new ApiError(400, "No verified moves are available to save. Edit the passage and read it again.");
      if (draft.tree.branches?.some(({ status }) => status === "suggested")) {
        throw new ApiError(409, "Confirm where the suggested variation starts, or leave it out, before saving.");
      }
      const diagram = (await pageView(book, draft.boardPage)).boards.find((item) => item.id === draft.diagramId);
      if (linkStatus(draft, diagram)) {
        throw new ApiError(409, "The diagram has changed. Read the passage from its current starting position before saving.");
      }
      const savedId = replaceId ?? draft.id;
      const links = await updateJson<Draft[]>(store, linksFile(book), [], (current) => {
        const existing = current.find((link) => link.id === savedId);
        if (replaceId) {
          if (!existing || existing.diagramId !== draft.diagramId || existing.boardPage !== draft.boardPage || existing.sourcePage !== draft.sourcePage) {
            throw new ApiError(409, "The saved passage no longer matches this diagram.");
          }
          return current.map((link) => link.id === savedId ? { ...draft, id: savedId } : link);
        }
        return existing ? current : [...current, draft];
      });
      return publicLink(links.find((link) => link.id === savedId)!);
    }],
  ]);
  return [...ai.routes(), ...lines];
}
