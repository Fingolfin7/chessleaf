/**
 * Open and draw books with MuPDF compiled to WebAssembly: the same renderer,
 * at the same version, that the Python reader used through PyMuPDF. Reads
 * PDF, EPUB, and DRM-free MOBI.
 */
import * as mupdf from "mupdf";
import type { Image8 } from "./cv";
import type { Rect } from "./recognition";

/** Render at 144 dpi, but give small-format pages enough pixels to read. */
export function pageScale(width: number, height: number): number {
  const longest = Math.max(width, height, 1);
  return Math.min(2400 / longest, Math.max(2, 1200 / longest));
}

const f32 = Math.fround;
/**
 * Reflowable formats receive a stable page layout for anchored diagrams.
 * (mupdf.js's isReflowable() drops its answer, so the format decides: only
 * PDF has fixed pages among the formats Chessleaf opens.)
 */
const LAYOUT = { width: 672, height: 1032, em: 13 } as const;
const MAGIC: Record<string, string> = { pdf: "application/pdf", epub: "application/epub+zip", mobi: "application/x-mobipocket-ebook" };

export type OpenBook = {
  document: mupdf.Document;
  pageCount: number;
  title: string;
  format: string;
};

export class BookError extends Error {}

export function openBook(bytes: Uint8Array, fileName: string): OpenBook {
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "pdf";
  let document: mupdf.Document;
  try {
    document = mupdf.Document.openDocument(bytes, MAGIC[extension] ?? extension);
  } catch (error) {
    throw new BookError("Could not read this book. Choose a PDF, EPUB, or unprotected MOBI file.", { cause: error });
  }
  if (document.needsPassword()) {
    document.destroy();
    throw new BookError("This book is password protected. Open an unprotected copy.");
  }
  if (extension !== "pdf") document.layout(LAYOUT.width, LAYOUT.height, LAYOUT.em);
  const pageCount = document.countPages();
  if (!(pageCount > 0 && pageCount <= 10000)) {
    document.destroy();
    throw new BookError("This book has no readable pages or is too large.");
  }
  const stem = fileName.replace(/\.[^.]+$/, "").replace(/[_-]/g, " ");
  const title = (document.getMetaData("info:Title") ?? "").trim() || stem;
  return { document, pageCount, title, format: extension.toUpperCase() };
}

/** MuPDF's fz_round_rect: whole pixels covering a rect, allowing float error. */
export function roundRect([x0, y0, x1, y1]: number[]): Rect {
  const e = f32(0.001);
  return [Math.floor(f32(f32(x0) + e)), Math.floor(f32(f32(y0) + e)), Math.ceil(f32(f32(x1) - e)), Math.ceil(f32(f32(y1) - e))];
}

function scaleRect([x0, y0, x1, y1]: number[], s: number): number[] {
  const k = f32(s);
  return [f32(x0 * k), f32(y0 * k), f32(x1 * k), f32(y1 * k)];
}

function copyPixels(pixmap: mupdf.Pixmap): Image8 {
  const width = pixmap.getWidth();
  const height = pixmap.getHeight();
  const channels = pixmap.getNumberOfComponents() + pixmap.getAlpha();
  const stride = pixmap.getStride();
  const pixels = pixmap.getPixels();
  const data = new Uint8Array(width * height * channels);
  const row = width * channels;
  for (let y = 0; y < height; y++) data.set(pixels.subarray(y * stride, y * stride + row), y * row);
  return { width, height, channels, data };
}

export type RenderedPage = {
  index: number;
  rgb: Image8;
  picture: () => { width: number; height: number; image: Uint8Array };
  scale: number;
  /** The page's bounds in points. */
  bounds: Rect;
  /** The diagram alone, at up to four times the page render. */
  detail: (rect: Rect) => Image8 | null;
  /** Height scalings under which stretched diagram images become square. */
  stretches: number[];
  /**
   * Any rectangle of the page render (it may reach past the page) drawn
   * afresh in colour at side x side pixels, for the board model.
   */
  square: (rect: Rect, side: number) => Image8;
  page: mupdf.Page;
  close: () => void;
};

/** Draw a page as PyMuPDF's ``page.get_pixmap(matrix=Matrix(scale, scale))`` would. */
export function renderPage(book: OpenBook, index: number, tile = 64): RenderedPage {
  const page = book.document.loadPage(index);
  const bounds = page.getBounds() as Rect;
  const scale = pageScale(bounds[2] - bounds[0], bounds[3] - bounds[1]);
  const list = page.toDisplayList(true);
  // The render is kept as a MuPDF pixmap until recognition needs its pixels, then only as the copy.
  let rendered: mupdf.Pixmap | null = list.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
  let rgb: Image8 | undefined;
  let stretches: number[] | undefined;
  const listBounds = list.getBounds();
  const detail = (rect: Rect): Image8 | null => {
    const [x, y, w, h] = rect;
    const zoom = Math.min(4, (tile * 12) / Math.max(w, h));
    if (zoom <= 1.2) return null;
    const [left, top] = bounds;
    const clip = [left + x / scale, top + y / scale, left + (x + w) / scale, top + (y + h) / scale].map(f32);
    const area = [
      Math.max(listBounds[0], clip[0]),
      Math.max(listBounds[1], clip[1]),
      Math.min(listBounds[2], clip[2]),
      Math.min(listBounds[3], clip[3]),
    ];
    const box = roundRect(scaleRect(area, scale * zoom));
    if (box[2] <= box[0] || box[3] <= box[1]) return null;
    const sharp = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, box, false);
    sharp.clear(255);
    const device = new mupdf.DrawDevice(mupdf.Matrix.scale(scale * zoom, scale * zoom), sharp);
    list.run(device, mupdf.Matrix.identity);
    device.close();
    device.destroy();
    const result = copyPixels(sharp);
    sharp.destroy();
    return result;
  };
  const square = (rect: Rect, side: number): Image8 => {
    const [x, y, w, h] = rect;
    const [left, top] = bounds;
    // Page points to output pixels: the rectangle fills side x side exactly.
    const sx = side / (w / scale);
    const sy = side / (h / scale);
    const x0 = Math.round((left + x / scale) * sx);
    const y0 = Math.round((top + y / scale) * sy);
    const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [x0, y0, x0 + side, y0 + side], false);
    pixmap.clear(255);
    const device = new mupdf.DrawDevice(mupdf.Matrix.scale(sx, sy), pixmap);
    list.run(device, mupdf.Matrix.identity);
    device.close();
    device.destroy();
    const result = copyPixels(pixmap);
    pixmap.destroy();
    return result;
  };
  return {
    index,
    get rgb() {
      if (!rgb && rendered) {
        rgb = copyPixels(rendered);
        rendered.destroy();
        rendered = null;
      }
      if (!rgb) throw new Error("This page has been closed.");
      return rgb;
    },
    picture: () =>
      rendered
        ? { width: rendered.getWidth(), height: rendered.getHeight(), image: rendered.asPNG() }
        : { width: rgb!.width, height: rgb!.height, image: encodePng(rgb!) },
    scale,
    bounds,
    detail,
    square,
    get stretches() { return stretches ??= stretchesOf(page); },
    page,
    close: () => {
      rendered?.destroy();
      rendered = null;
      list.destroy();
      page.destroy();
    },
  };
}

/** A square picture placed in a box of another shape is a stretched diagram. */
function stretchesOf(page: mupdf.Page): number[] {
  const found = new Set<number>();
  const text = page.toStructuredText("preserve-images");
  text.walk({
    onImageBlock(bbox, _transform, image) {
      const [left, top, right, bottom] = bbox;
      const width = image.getWidth();
      const height = image.getHeight();
      if (Math.min(right - left, bottom - top) < 60 || !width || !height) return;
      const factor = (right - left) / (bottom - top) / (width / height);
      if (0.5 < factor && factor < 2 && Math.abs(factor - 1) > 0.06) found.add(Number(factor.toFixed(2)));
    },
  });
  text.destroy();
  return [...found].sort((a, b) => a - b).slice(0, 3);
}

/** Encode a page picture as PNG with MuPDF. */
export function encodePng(image: Image8): Uint8Array {
  const colorspace = image.channels >= 3 ? mupdf.ColorSpace.DeviceRGB : mupdf.ColorSpace.DeviceGray;
  const alpha = image.channels === 4 || image.channels === 2;
  const pixmap = new mupdf.Pixmap(colorspace, [0, 0, image.width, image.height], alpha);
  const pixels = pixmap.getPixels();
  const stride = pixmap.getStride();
  const row = image.width * image.channels;
  for (let y = 0; y < image.height; y++) {
    const line = image.data.subarray(y * row, (y + 1) * row);
    if (alpha) {
      // MuPDF keeps colour premultiplied by alpha.
      const out = new Uint8Array(row);
      for (let i = 0; i < row; i += image.channels) {
        const a = line[i + image.channels - 1];
        for (let k = 0; k < image.channels - 1; k++) out[i + k] = Math.round((line[i + k] * a) / 255);
        out[i + image.channels - 1] = a;
      }
      pixels.set(out, y * stride);
    } else pixels.set(line, y * stride);
  }
  const png = pixmap.asPNG();
  pixmap.destroy();
  return png;
}
