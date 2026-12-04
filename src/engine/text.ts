/**
 * The text a book already carries, positioned on the rendered page.
 * A port of server/textlayer.py.
 *
 * A born-digital book holds its real words, which read exactly and offline.
 * A scan may also hold text, but that text was produced by someone's OCR and
 * is no better than ours, so it is recognised as such and never trusted.
 */
import * as mupdf from "mupdf";

/** [x0, y0, x1, y1, text, block, line] in image pixels. */
export type Word = [number, number, number, number, string, number, number];
export type TextLayer = { kind: "book" | "ocr" | "none"; words: Word[] };

// ChessBase figurine fonts place the pieces at these private-use code points.
const FIGURINES: Record<string, string> = { "\uE024": "K", "\uE025": "Q", "\uE026": "R", "\uE027": "B", "\uE028": "N" };
const OCR_FIGURINES = /lt[:;]|l[:;]t|'i[if]'|'it>|'[iI][tf]>?|\.i\.|ttJ|[tl]Ll|c!Ll|ti[:;]J|\.l:/g;
const OCR_FONT = /^(Fd\d+|HiddenHorzOCR|GlyphLessFont)$/i;
const PRIVATE = /[\uE000-\uF8FF\uFFFD]/g;

const round1 = (value: number) => Math.round(value * 10) / 10;

/** Words of a page in image pixels, and whether they can be trusted. */
export function readLayer(page: mupdf.Page, scale: number): { text: string; layer: TextLayer } {
  const stext = page.toStructuredText("preserve-ligatures,preserve-whitespace");
  const text = stext.asText();
  const words: Word[] = [];
  let block = -1;
  let line = -1;
  let current: { x0: number; y0: number; x1: number; y1: number; text: string } | null = null;
  const finish = () => {
    if (current && current.text) {
      const shown = [...current.text].map((ch) => FIGURINES[ch] ?? ch).join("");
      words.push([round1(current.x0 * scale), round1(current.y0 * scale), round1(current.x1 * scale), round1(current.y1 * scale), shown, block, line]);
    }
    current = null;
  };
  stext.walk({
    beginTextBlock() {
      block++;
      line = -1;
    },
    beginLine() {
      line++;
    },
    onChar(c, _origin, _font, _size, quad) {
      if (/\s/.test(c)) {
        finish();
        return;
      }
      const xs = [quad[0], quad[2], quad[4], quad[6]];
      const ys = [quad[1], quad[3], quad[5], quad[7]];
      const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      if (!current) current = { ...box, text: c };
      else {
        current.x0 = Math.min(current.x0, box.x0);
        current.y0 = Math.min(current.y0, box.y0);
        current.x1 = Math.max(current.x1, box.x1);
        current.y1 = Math.max(current.y1, box.y1);
        current.text += c;
      }
    },
    endLine() {
      finish();
    },
  });
  finish();
  stext.destroy();
  if (!words.length) return { text, layer: { kind: "none", words: [] } };

  const joined = words.map((word) => word[4]).join(" ");
  let hidden = 0;
  let total = 0;
  let fromOcr = 0;
  let covered = 0;
  const bounds = page.getBounds();
  const area = (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]) || 1;
  try {
    const count = (textObject: mupdf.Text, invisible: boolean) => {
      textObject.walk({
        showGlyph(font: mupdf.Font) {
          total++;
          if (invisible) hidden++;
          if (OCR_FONT.test(font.getName())) fromOcr++;
        },
      } as never);
    };
    const device = new mupdf.Device({
      fillText: (t: mupdf.Text) => count(t, false),
      strokeText: (t: mupdf.Text) => count(t, false),
      clipText: (t: mupdf.Text) => count(t, false),
      clipStrokeText: (t: mupdf.Text) => count(t, false),
      ignoreText: (t: mupdf.Text) => count(t, true),
      fillImage: (_image: mupdf.Image, ctm: mupdf.Matrix) => {
        const box = mupdf.Rect.transform([0, 0, 1, 1], ctm);
        const w = Math.max(0, Math.min(box[2], bounds[2]) - Math.max(box[0], bounds[0]));
        const h = Math.max(0, Math.min(box[3], bounds[3]) - Math.max(box[1], bounds[1]));
        covered = Math.max(covered, (w * h) / area);
      },
    } as never);
    page.run(device, mupdf.Matrix.identity);
    device.close();
    device.destroy();
  } catch {
    total = 0;
  }
  const recognised =
    (total > 0 && (hidden > total * 0.5 || fromOcr > total * 0.5)) ||
    covered > 0.85 ||
    (joined.match(OCR_FIGURINES)?.length ?? 0) >= 2 ||
    (joined.match(PRIVATE)?.length ?? 0) >= 2;
  return { text, layer: { kind: recognised ? "ocr" : "book", words } };
}

/** Text inside each selected rectangle, in the reader's selection order. */
export function wordsIn(words: Word[], rects: number[][]): string {
  const passages: string[] = [];
  for (const [x, y, w, h] of rects) {
    const lines = new Map<string, { block: number; line: number; parts: [number, string][] }>();
    for (const [x0, y0, x1, y1, text, block, line] of words) {
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      if (x <= cx && cx <= x + w && y <= cy && cy <= y + h) {
        const key = `${block}:${line}`;
        if (!lines.has(key)) lines.set(key, { block, line, parts: [] });
        lines.get(key)!.parts.push([x0, text]);
      }
    }
    const ordered = [...lines.values()]
      .sort((a, b) => a.block - b.block || a.line - b.line)
      .map(({ parts }) => parts.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)).map(([, t]) => t).join(" "));
    if (ordered.length) passages.push(ordered.join("\n"));
  }
  return passages.join("\n\n");
}
