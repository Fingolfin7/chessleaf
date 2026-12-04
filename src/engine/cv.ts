/**
 * OpenCV compiled to WebAssembly: the same image algorithms the Python
 * reader used, in Node, a desktop WebView, or an Android WebView.
 */
import cvModule from "@techstark/opencv-js";

// opencv.js has no useful types; keep the surface we use loosely typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CV = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Mat = any;

let ready: Promise<{ cv: CV }> | null = null;
let loaded: CV | null = null;

/** The loaded module; call ``initCV`` once before any recognition. */
export function cv(): CV {
  if (!loaded) throw new Error("OpenCV is not loaded yet.");
  return loaded;
}

/**
 * Wait for OpenCV. The Emscripten module is itself a "thenable", so it is
 * never placed directly in a promise, which would then never settle.
 */
export async function initCV(): Promise<void> {
  if (!ready) {
    ready = new Promise((resolve) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const module = cvModule as any;
      if (module.Mat) resolve({ cv: module });
      else if (typeof module.then === "function") module.then((m: CV) => resolve({ cv: m }));
      else module.onRuntimeInitialized = () => resolve({ cv: module });
    });
  }
  loaded = (await ready).cv;
}

/** An 8-bit image in row-major order with one or more channels. */
export type Image8 = { width: number; height: number; channels: number; data: Uint8Array };

export function gray(width: number, height: number, data?: Uint8Array): Image8 {
  return { width, height, channels: 1, data: data ?? new Uint8Array(width * height) };
}

/** Copy an image into a new Mat; the caller deletes it. */
export function toMat(image: Image8): Mat {
  const c = cv();
  const type = image.channels === 1 ? c.CV_8UC1 : image.channels === 3 ? c.CV_8UC3 : c.CV_8UC4;
  const mat = new c.Mat(image.height, image.width, type);
  mat.data.set(image.data.subarray(0, image.width * image.height * image.channels));
  return mat;
}

/** Copy an 8-bit Mat out of WASM memory and delete it. */
export function fromMat(mat: Mat, keep = false): Image8 {
  const channels = mat.channels();
  const width = mat.cols;
  const height = mat.rows;
  let data: Uint8Array;
  if (mat.isContinuous()) data = new Uint8Array(mat.data.subarray(0, width * height * channels));
  else {
    data = new Uint8Array(width * height * channels);
    const row = width * channels;
    for (let y = 0; y < height; y++) data.set(mat.data.subarray(y * mat.step[0], y * mat.step[0] + row), y * row);
  }
  if (!keep) mat.delete();
  return { width, height, channels, data };
}

/** A rectangular region copied out of an image (``image[y:y+h, x:x+w]``). */
export function crop(image: Image8, x: number, y: number, w: number, h: number): Image8 {
  const x0 = Math.max(0, Math.min(image.width, x));
  const y0 = Math.max(0, Math.min(image.height, y));
  const x1 = Math.max(x0, Math.min(image.width, x + w));
  const y1 = Math.max(y0, Math.min(image.height, y + h));
  const width = x1 - x0;
  const height = y1 - y0;
  const c = image.channels;
  const data = new Uint8Array(width * height * c);
  for (let row = 0; row < height; row++) {
    const from = ((y0 + row) * image.width + x0) * c;
    data.set(image.data.subarray(from, from + width * c), row * width * c);
  }
  return { width, height, channels: c, data };
}

export const INTER = { LINEAR: 1, CUBIC: 2, AREA: 3 } as const;

/** ``cv2.resize(image, (width, height), interpolation)``. */
export function resize(image: Image8, width: number, height: number, interpolation: number): Image8 {
  const c = cv();
  const src = toMat(image);
  const dst = new c.Mat();
  c.resize(src, dst, new c.Size(width, height), 0, 0, interpolation);
  src.delete();
  return fromMat(dst);
}

/** ``cv2.resize(image, None, fx=f, fy=f, interpolation)``. */
export function scaleBy(image: Image8, factor: number, interpolation: number): Image8 {
  const c = cv();
  const src = toMat(image);
  const dst = new c.Mat();
  c.resize(src, dst, new c.Size(0, 0), factor, factor, interpolation);
  src.delete();
  return fromMat(dst);
}

/** RGB to grayscale with OpenCV's weights and rounding. */
export function toGray(image: Image8): Image8 {
  if (image.channels === 1) return image;
  const c = cv();
  const src = toMat(image);
  const dst = new c.Mat();
  c.cvtColor(src, dst, image.channels === 3 ? c.COLOR_RGB2GRAY : c.COLOR_RGBA2GRAY);
  src.delete();
  return fromMat(dst);
}

/** Summed-area table, (h+1)x(w+1) doubles, as ``cv2.integral(gray, sdepth=CV_64F)``. */
export type Integral = { rows: number; cols: number; data: Float64Array };

export function integral(image: Image8): Integral {
  const rows = image.height + 1;
  const cols = image.width + 1;
  const data = new Float64Array(rows * cols);
  for (let y = 0; y < image.height; y++) {
    let line = 0;
    const source = y * image.width;
    const above = y * cols;
    const here = (y + 1) * cols;
    for (let x = 0; x < image.width; x++) {
      line += image.data[source + x];
      data[here + x + 1] = data[above + x + 1] + line;
    }
  }
  return { rows, cols, data };
}

/** ``cv2.matchTemplate`` returning the float32 response and its size. */
export function matchTemplate(
  image: Image8,
  template: Image8,
  method: number,
  mask?: Image8,
): { width: number; height: number; data: Float32Array } {
  const c = cv();
  const src = toMat(image);
  const templ = toMat(template);
  const result = new c.Mat();
  if (mask) {
    const m = toMat(mask);
    c.matchTemplate(src, templ, result, method, m);
    m.delete();
  } else c.matchTemplate(src, templ, result, method);
  const out = { width: result.cols, height: result.rows, data: new Float32Array(result.data32F) };
  src.delete();
  templ.delete();
  result.delete();
  return out;
}

export const TM = { SQDIFF: 0, CCOEFF_NORMED: 5 } as const;
