/** Page-image pixel bounds: left, top, right, bottom. */
export type PixelBox = [number, number, number, number];
export type CropImages = (page: Uint8Array, width: number, height: number, boxes: PixelBox[]) => Promise<string[]>;

export const OCR_WARNINGS = [
  "Local text recognition is unavailable. Paste the moves into the editable text box.",
  "Chess figurines and old notation may be misread. Review and edit the recognized text before following the line.",
];
export const PAGE_IMAGE_ERROR = "The local page image could not be opened. Reload the page and select again.";
const DIMENSION_MISMATCH = "Page dimensions do not match the rendered image. Reload the page and select again.";

export function pixelRectangles(rects: number[][], width: number, height: number): PixelBox[] {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8 || width * height > 30_000_000) {
    throw new Error("Page dimensions must be positive integers within the image-size limit.");
  }
  if (!Array.isArray(rects) || !rects.length || rects.length > 8) throw new Error("Select between 1 and 8 regions.");
  let total = 0;
  return rects.map((rect) => {
    if (!Array.isArray(rect) || rect.length !== 4) throw new Error("Each selected region needs x, y, width, and height.");
    if (!rect.every(Number.isFinite)) throw new Error("Selected-region coordinates must be finite numbers.");
    const [x, y, w, h] = rect;
    if (x < 0 || y < 0 || w < 8 || h < 8 || x + w > width || y + h > height) {
      throw new Error("Selected regions must stay within the page and be at least 8 pixels wide and high.");
    }
    const box: PixelBox = [Math.floor(x), Math.floor(y), Math.ceil(x + w), Math.ceil(y + h)];
    const pixels = (box[2] - box[0]) * (box[3] - box[1]);
    if (pixels > 4_000_000) throw new Error("A selected region is too large. Select a shorter passage.");
    total += pixels;
    if (total > 8_000_000) throw new Error("The selected regions are too large together. Select fewer passages.");
    return box;
  });
}

async function pngUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return "data:image/png;base64," + btoa(binary);
}

export const canvasCrops: CropImages = async (page, width, height, boxes) => {
  // Check PNG dimensions before decoding to keep allocation within the selection limits.
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (page.length < 24 || !signature.every((byte, i) => page[i] === byte)) throw new Error(PAGE_IMAGE_ERROR);
  const header = new DataView(page.buffer, page.byteOffset, page.byteLength);
  if (header.getUint32(16) !== width || header.getUint32(20) !== height) throw new Error(DIMENSION_MISMATCH);
  const bitmap = await createImageBitmap(new Blob([page as BlobPart], { type: "image/png" })).catch(() => {
    throw new Error(PAGE_IMAGE_ERROR);
  });
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw new Error(DIMENSION_MISMATCH);
    const images: string[] = [];
    for (const [left, top, right, bottom] of boxes) {
      const w = right - left, h = bottom - top;
      const canvas = new OffscreenCanvas(w, h);
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error(PAGE_IMAGE_ERROR);
      context.drawImage(bitmap, left, top, w, h, 0, 0, w, h);
      images.push(await pngUrl(await canvas.convertToBlob({ type: "image/png" })));
    }
    return images;
  } finally {
    bitmap.close();
  }
};

export async function cropSelection(
  readPage: () => Promise<Uint8Array | null>,
  rects: number[][],
  width: number,
  height: number,
  ocr: boolean,
  crop: CropImages = canvasCrops,
) {
  const boxes = pixelRectangles(rects, width, height);
  const page = await readPage();
  if (!page) throw new Error(PAGE_IMAGE_ERROR);
  return {
    text: "",
    images: await crop(page, width, height, boxes),
    rects: boxes.map(([left, top, right, bottom]) => [left / width, top / height, (right - left) / width, (bottom - top) / height]),
    warnings: ocr ? [...OCR_WARNINGS] : [],
  };
}
