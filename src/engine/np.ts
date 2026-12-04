/**
 * Small numeric helpers that reproduce Python and NumPy behaviour exactly
 * where the recognition thresholds depend on it.
 */

/** Python's round(): halves go to the even neighbour (also NumPy's rint). */
export function pyRound(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

const f32 = Math.fround;

/**
 * NumPy's pairwise summation of a contiguous run (float64 or float32).
 * Below eight values it adds in order; up to 128 it keeps eight partial sums.
 */
export function pairwiseSum(
  values: ArrayLike<number>,
  start = 0,
  count = values.length - start,
  float32 = false,
): number {
  const add = float32 ? (a: number, b: number) => f32(a + b) : (a: number, b: number) => a + b;
  if (count < 8) {
    let result = float32 ? f32(-0) : -0;
    for (let i = 0; i < count; i++) result = add(result, values[start + i]);
    return result;
  }
  if (count <= 128) {
    const r = new Array<number>(8);
    for (let k = 0; k < 8; k++) r[k] = float32 ? f32(values[start + k]) : values[start + k];
    const whole = count - (count % 8);
    for (let i = 8; i < whole; i += 8) for (let k = 0; k < 8; k++) r[k] = add(r[k], values[start + i + k]);
    let result = add(add(add(r[0], r[1]), add(r[2], r[3])), add(add(r[4], r[5]), add(r[6], r[7])));
    for (let i = whole; i < count; i++) result = add(result, values[start + i]);
    return result;
  }
  let half = Math.floor(count / 2);
  half -= half % 8;
  return add(pairwiseSum(values, start, half, float32), pairwiseSum(values, start + half, count - half, float32));
}

/** ``array.mean()`` of a contiguous float64 (or integer) array. */
export function mean(values: ArrayLike<number>): number {
  return pairwiseSum(values) / values.length;
}

/** ``array.mean()`` of a contiguous float32 array, as NumPy returns it. */
export function mean32(values: ArrayLike<number>): number {
  return f32(pairwiseSum(values, 0, values.length, true) / values.length);
}

/** ``array.var()`` (population variance) of a contiguous float64 array. */
export function variance(values: ArrayLike<number>): number {
  const m = mean(values);
  const squares = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - m;
    squares[i] = d * d;
  }
  return pairwiseSum(squares) / values.length;
}

/** ``array.std()`` of a contiguous float64 array. */
export function std(values: ArrayLike<number>): number {
  return Math.sqrt(variance(values));
}

/** NumPy's linear interpolation between neighbouring order statistics. */
function lerp(a: number, b: number, t: number): number {
  const diff = b - a;
  return t >= 0.5 ? b - diff * (1 - t) : a + diff * t;
}

/** ``np.percentile(values, q)`` with the default linear method, for sorted input. */
export function percentileSorted(sorted: ArrayLike<number>, q: number): number {
  const virtual = (sorted.length - 1) * (q / 100);
  const previous = Math.floor(virtual);
  const next = Math.min(previous + 1, sorted.length - 1);
  const gamma = virtual - previous;
  return lerp(sorted[previous], sorted[next], gamma);
}

/** ``np.median`` of values (copied and sorted). */
export function median(values: ArrayLike<number>): number {
  const sorted = Float64Array.from(values).sort();
  const n = sorted.length;
  const middle = n >> 1;
  return n % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Index of the first largest value, as ``np.argmax``. */
export function argmax(values: ArrayLike<number>, start = 0, count = values.length - start): number {
  let best = 0;
  let value = values[start];
  for (let i = 1; i < count; i++) {
    if (values[start + i] > value) {
      value = values[start + i];
      best = i;
    }
  }
  return best;
}
