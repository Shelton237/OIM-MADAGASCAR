/**
 * Minimal QR Code encoder (ISO/IEC 18004): byte mode, error correction level M, versions 1 to 15 (up to 412 bytes),
 * automatic mask selection. Written for the otpauth:// URL of the second-factor enrolment (ADR-0028) so that no
 * dependency is added; the whole matrix is computed in the browser and rendered as an inline SVG (QrCode.tsx).
 *
 * Pure function: encodeQr(text) -> boolean[][] (true = dark module), without the quiet zone.
 */

const ECC_M = 0; // format bits of level M are 00

/** Per version (index 1..15), level M: error-correction codewords per block, then the data-codeword size of each block. */
const BLOCKS_M: ReadonlyArray<readonly [ecPerBlock: number, blocks: readonly number[]]> = [
  [0, []],
  [10, [16]],
  [16, [28]],
  [26, [44]],
  [18, [32, 32]],
  [24, [43, 43]],
  [16, [27, 27, 27, 27]],
  [18, [31, 31, 31, 31]],
  [22, [38, 38, 39, 39]],
  [22, [36, 36, 36, 37, 37]],
  [26, [43, 43, 43, 43, 44]],
  [30, [50, 51, 51, 51, 51]],
  [22, [36, 36, 36, 36, 36, 36, 37, 37]],
  [22, [37, 37, 37, 37, 37, 37, 37, 37, 38]],
  [24, [40, 40, 40, 40, 41, 41, 41, 41, 41]],
  [24, [41, 41, 41, 41, 41, 42, 42, 42, 42, 42]],
];

/** Centre coordinates of the alignment patterns per version. */
const ALIGNMENT: ReadonlyArray<readonly number[]> = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
];

export const QR_MAX_VERSION = 15;

function dataCapacityBytes(version: number): number {
  const [, blocks] = BLOCKS_M[version] as (typeof BLOCKS_M)[number];
  const total = blocks.reduce((a, b) => a + b, 0);
  // Mode indicator (4 bits) + character count (8 bits for v1-9, 16 for v10+).
  return total - (version < 10 ? 2 : 3);
}

// ---- Reed-Solomon over GF(256), primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 ---------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255] as number;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP[((LOG[a] as number) + (LOG[b] as number)) % 255] as number;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = Uint8Array.of(1);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = EXP[i] as number;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] as number) ^ (poly[j] as number);
      next[j + 1] = (next[j + 1] as number) ^ gfMul(poly[j] as number, root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, generator: Uint8Array): Uint8Array {
  const degree = generator.length - 1;
  const rem = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ (rem[0] as number);
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    for (let i = 0; i < degree; i++) rem[i] = (rem[i] as number) ^ gfMul(generator[i + 1] as number, factor);
  }
  return rem;
}

// ---- Bit stream ---------------------------------------------------------------------------------------------------

class BitBuffer {
  readonly bits: number[] = [];
  push(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }
}

function buildCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const [ecPerBlock, blocks] = BLOCKS_M[version] as (typeof BLOCKS_M)[number];
  const dataTotal = blocks.reduce((a, b) => a + b, 0);
  const bb = new BitBuffer();
  bb.push(0b0100, 4);
  bb.push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) bb.push(b, 8);
  // Terminator, byte alignment, then alternating pad bytes.
  bb.push(0, Math.min(4, dataTotal * 8 - bb.bits.length));
  while (bb.bits.length % 8 !== 0) bb.bits.push(0);
  for (let pad = 0xec; bb.bits.length < dataTotal * 8; pad ^= 0xec ^ 0x11) bb.push(pad, 8);
  const data = new Uint8Array(dataTotal);
  for (let i = 0; i < bb.bits.length; i++) data[i >>> 3] = (data[i >>> 3] as number) | ((bb.bits[i] as number) << (7 - (i & 7)));

  // Split into blocks, compute EC, interleave.
  const generator = rsGenerator(ecPerBlock);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const size of blocks) {
    const block = data.slice(offset, offset + size);
    offset += size;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, generator));
  }
  const out: number[] = [];
  const longest = Math.max(...blocks);
  for (let i = 0; i < longest; i++) for (const block of dataBlocks) if (i < block.length) out.push(block[i] as number);
  for (let i = 0; i < ecPerBlock; i++) for (const block of ecBlocks) out.push(block[i] as number);
  return Uint8Array.from(out);
}

// ---- Matrix -------------------------------------------------------------------------------------------------------

type Matrix = boolean[][];

function makeMatrix(size: number): { modules: Matrix; reserved: Matrix } {
  const modules: Matrix = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: Matrix = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  return { modules, reserved };
}

function set(m: { modules: Matrix; reserved: Matrix }, x: number, y: number, dark: boolean): void {
  (m.modules[y] as boolean[])[x] = dark;
  (m.reserved[y] as boolean[])[x] = true;
}

function drawFinder(m: { modules: Matrix; reserved: Matrix }, cx: number, cy: number, size: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      set(m, x, y, d !== 2 && d !== 4);
    }
  }
}

function drawAlignment(m: { modules: Matrix; reserved: Matrix }, cx: number, cy: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) set(m, cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
}

/** BCH(15,5) format information, masked with 0x5412. */
function formatBits(mask: number): number {
  const data = (ECC_M << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** BCH(18,6) version information, versions 7 and above. */
function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

function drawFormat(m: { modules: Matrix; reserved: Matrix }, mask: number, size: number): void {
  const bits = formatBits(mask);
  const bit = (i: number) => ((bits >>> i) & 1) === 1;
  // Around the top-left finder.
  for (let i = 0; i <= 5; i++) set(m, 8, i, bit(i));
  set(m, 8, 7, bit(6));
  set(m, 8, 8, bit(7));
  set(m, 7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(m, 14 - i, 8, bit(i));
  // Below the top-right finder and right of the bottom-left one.
  for (let i = 0; i < 8; i++) set(m, size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(m, 8, size - 15 + i, bit(i));
  set(m, 8, size - 8, true); // always dark
}

function drawFunctionPatterns(m: { modules: Matrix; reserved: Matrix }, version: number, size: number): void {
  // Timing patterns.
  for (let i = 0; i < size; i++) {
    set(m, 6, i, i % 2 === 0);
    set(m, i, 6, i % 2 === 0);
  }
  drawFinder(m, 3, 3, size);
  drawFinder(m, size - 4, 3, size);
  drawFinder(m, 3, size - 4, size);
  const centres = ALIGNMENT[version] as readonly number[];
  for (const cy of centres) {
    for (const cx of centres) {
      const nearFinder = (cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6);
      if (!nearFinder) drawAlignment(m, cx, cy);
    }
  }
  drawFormat(m, 0, size); // placeholder, redrawn with the chosen mask
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      set(m, a, b, dark);
      set(m, b, a, dark);
    }
  }
}

function placeData(m: { modules: Matrix; reserved: Matrix }, codewords: Uint8Array, size: number): void {
  let i = 0;
  const total = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if ((m.reserved[y] as boolean[])[x]) continue;
        const dark = i < total && (((codewords[i >>> 3] as number) >>> (7 - (i & 7))) & 1) === 1;
        (m.modules[y] as boolean[])[x] = dark;
        i++;
      }
    }
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function applyMask(m: { modules: Matrix; reserved: Matrix }, mask: number, size: number): void {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!(m.reserved[y] as boolean[])[x] && maskBit(mask, x, y)) (m.modules[y] as boolean[])[x] = !(m.modules[y] as boolean[])[x];
    }
  }
}

/** Penalty score of the standard (rules N1 to N4); the lowest wins. */
function penalty(modules: Matrix, size: number): number {
  let score = 0;
  const at = (x: number, y: number) => (modules[y] as boolean[])[x] as boolean;
  const runPenalty = (line: (i: number) => boolean) => {
    let run = 1;
    let history = [0, 0, 0, 0, 0, 0, 0];
    let prev = line(0);
    let sum = 0;
    const finderLike = () => {
      const n = history[1] as number;
      return n > 0 && history[2] === n && history[3] === 3 * n && history[4] === n && history[5] === n && ((history[0] as number) >= 4 * n || (history[6] as number) >= 4 * n);
    };
    for (let i = 1; i <= size; i++) {
      const cur = i < size ? line(i) : !prev;
      if (i < size && cur === prev) {
        run++;
        continue;
      }
      if (run >= 5) sum += 3 + (run - 5);
      history = [...history.slice(1), run];
      if (!prev && finderLike()) sum += 40;
      run = 1;
      prev = cur;
    }
    history = [...history.slice(1), 0];
    if (finderLike()) sum += 40;
    return sum;
  };
  for (let y = 0; y < size; y++) score += runPenalty((x) => at(x, y));
  for (let x = 0; x < size; x++) score += runPenalty((y) => at(x, y));
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = at(x, y);
      if (c === at(x + 1, y) && c === at(x, y + 1) && c === at(x + 1, y + 1)) score += 3;
    }
  }
  let dark = 0;
  for (const row of modules) for (const v of row) if (v) dark++;
  const totalCells = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - totalCells * 10) / totalCells) - 1;
  score += Math.max(0, k) * 10;
  return score;
}

export interface QrMatrix {
  size: number;
  version: number;
  mask: number;
  /** modules[y][x], true for a dark module. */
  modules: Matrix;
}

/** Encodes UTF-8 text at error-correction level M. Throws when the text does not fit in version 15 (412 bytes). */
export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= QR_MAX_VERSION && dataCapacityBytes(version) < bytes.length) version++;
  if (version > QR_MAX_VERSION) throw new Error("Text too long for a QR code of version 15");
  const size = version * 4 + 17;
  const codewords = buildCodewords(bytes, version);

  const base = makeMatrix(size);
  drawFunctionPatterns(base, version, size);
  placeData(base, codewords, size);

  let best: { mask: number; modules: Matrix; score: number } | null = null;
  for (let mask = 0; mask < 8; mask++) {
    const trial = { modules: base.modules.map((row) => [...row]), reserved: base.reserved };
    drawFormat(trial, mask, size);
    applyMask(trial, mask, size);
    const score = penalty(trial.modules, size);
    if (!best || score < best.score) best = { mask, modules: trial.modules, score };
  }
  const chosen = best as { mask: number; modules: Matrix; score: number };
  return { size, version, mask: chosen.mask, modules: chosen.modules };
}

/** SVG path of the dark modules, one `M x y h1v1h-1z` per module; `margin` is the quiet zone in modules. */
export function qrPath(qr: QrMatrix, margin = 4): { path: string; viewBox: string } {
  const parts: string[] = [];
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if ((qr.modules[y] as boolean[])[x]) parts.push(`M${x + margin} ${y + margin}h1v1h-1z`);
    }
  }
  const extent = qr.size + margin * 2;
  return { path: parts.join(""), viewBox: `0 0 ${extent} ${extent}` };
}
