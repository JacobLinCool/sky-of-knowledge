/** Low-level decoding shared by the loader, the synthetic sky and the tests. See docs/data-format.md. */

const OCTAHEDRAL_MAX = 65535;

export function encodeOctahedral(x: number, y: number, z: number): [u: number, v: number] {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let px = x / sum;
  let py = y / sum;
  if (z < 0) {
    const foldedX = (1 - Math.abs(py)) * signOf(px);
    const foldedY = (1 - Math.abs(px)) * signOf(py);
    px = foldedX;
    py = foldedY;
  }
  return [quantise(px), quantise(py)];
}

/** Writes the unit vector for (u, v) to `out[offset..offset+2]`. */
export function decodeOctahedral(
  u: number,
  v: number,
  out: Float32Array | Float64Array,
  offset: number,
): void {
  let x = (u / OCTAHEDRAL_MAX) * 2 - 1;
  let y = (v / OCTAHEDRAL_MAX) * 2 - 1;
  const z = 1 - Math.abs(x) - Math.abs(y);
  const fold = Math.max(-z, 0);
  x -= signOf(x) * fold;
  y -= signOf(y) * fold;
  const length = Math.sqrt(x * x + y * y + z * z);
  out[offset] = x / length;
  out[offset + 1] = y / length;
  out[offset + 2] = z / length;
}

function signOf(value: number): number {
  return value < 0 ? -1 : 1;
}

function quantise(value: number): number {
  return Math.floor((value * 0.5 + 0.5) * OCTAHEDRAL_MAX + 0.5);
}

/** Undoes "low bytes, then high bytes" together with the running difference modulo 65536. */
export function decodeDeltaPlanes(low: Uint8Array, high: Uint8Array): Uint16Array {
  const values = new Uint16Array(low.length);
  let previous = 0;
  for (let i = 0; i < low.length; i++) {
    previous = (previous + low[i] + (high[i] << 8)) & 0xffff;
    values[i] = previous;
  }
  return values;
}

export function joinPlanes(low: Uint8Array, high: Uint8Array): Uint16Array {
  const values = new Uint16Array(low.length);
  for (let i = 0; i < low.length; i++) values[i] = low[i] | (high[i] << 8);
  return values;
}

/**
 * Expands the author stream. `paperStart[p]..paperStart[p + 1]` is the range of paper `p` in the
 * returned list, so `paperStart` must already hold the running sum of the author counts.
 */
export function decodeAuthors(stream: Uint8Array, paperStart: Uint32Array): Uint32Array {
  const paperCount = paperStart.length - 1;
  const authors = new Uint32Array(paperStart[paperCount]);
  let read = 0;
  let previousFirst = 0;

  const varint = (): number => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (read >= stream.length) throw new Error('events: the author stream ends too early');
      const byte = stream[read++];
      value |= (byte & 0x7f) << shift;
      if (byte < 0x80) return value >>> 0;
      shift += 7;
    }
  };

  for (let paper = 0; paper < paperCount; paper++) {
    const start = paperStart[paper];
    const end = paperStart[paper + 1];
    if (start === end) continue;
    const zigzag = varint();
    let star = previousFirst + ((zigzag >>> 1) ^ -(zigzag & 1));
    previousFirst = star;
    authors[start] = star;
    for (let i = start + 1; i < end; i++) {
      star += varint();
      authors[i] = star;
    }
  }
  if (read !== stream.length) throw new Error('events: bytes left over after the last paper');
  return authors;
}

/** 32-bit integer hash, scaled to [0, 1). */
export function unitHash(key: number): number {
  let k = key >>> 0;
  k = (k ^ 61 ^ (k >>> 16)) >>> 0;
  k = Math.imul(k, 9) >>> 0;
  k = (k ^ (k >>> 4)) >>> 0;
  k = Math.imul(k, 0x27d4eb2d) >>> 0;
  k = (k ^ (k >>> 15)) >>> 0;
  return k / 4294967296;
}

/** Papers flash from this long before their event until this long after it. */
export const SOFTENING_DAYS = 3;

/** When paper `index` flashes, in days since 1960-01-01, given the real days of its edition. */
export function momentOfPaper(index: number, startDay: number, endDay: number): number {
  const withinEvent = unitHash(3 * index) * (endDay - startDay + 1);
  const softening = SOFTENING_DAYS * (unitHash(3 * index + 1) + unitHash(3 * index + 2) - 1);
  return startDay + withinEvent + softening;
}
