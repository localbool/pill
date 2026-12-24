// A QR Code encoder for pairing links: byte mode (UTF-8), the smallest
// version that fits, Reed-Solomon error correction, the mask with the lowest
// penalty, and an SVG of the result. No dependencies and no fetches.
//
// Ported from Project Nayuki's QR Code generator library (TypeScript),
// Copyright (c) Project Nayuki, MIT License.
// https://www.nayuki.io/page/qr-code-generator-library

export type Ecc = "L" | "M" | "Q" | "H";

/** Table row per ECC level, and the two bits the format info carries for it. */
const ECC_INDEX: Record<Ecc, number> = { L: 0, M: 1, Q: 2, H: 3 };
const ECC_FORMAT: Record<Ecc, number> = { L: 1, M: 0, Q: 3, H: 2 };

// Error correction codewords per block, then the number of blocks, by ECC
// level and version (index 0 is padding).
const ECC_CODEWORDS_PER_BLOCK: number[][] = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
];
const NUM_ERROR_CORRECTION_BLOCKS: number[][] = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
];

const at = (table: number[][], ecc: Ecc, ver: number): number => table[ECC_INDEX[ecc]]![ver]!;

/** Modules left for data and ECC codewords once the function patterns are drawn. */
function rawDataModules(ver: number): number {
  let n = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const align = Math.floor(ver / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (ver >= 7) n -= 36;
  }
  return n;
}

/** Data codewords (8 bits each) a version and ECC level hold. */
const dataCodewords = (ver: number, ecc: Ecc): number =>
  Math.floor(rawDataModules(ver) / 8) - at(ECC_CODEWORDS_PER_BLOCK, ecc, ver) * at(NUM_ERROR_CORRECTION_BLOCKS, ecc, ver);

// Reed-Solomon over GF(2^8/0x11D).

function rsMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsDivisor(degree: number): number[] {
  const result: number[] = new Array(degree - 1).fill(0);
  result.push(1);
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = rsMultiply(result[j]!, root);
      if (j + 1 < result.length) result[j] = result[j]! ^ result[j + 1]!;
    }
    root = rsMultiply(root, 0x02);
  }
  return result;
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const result = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    divisor.forEach((coef, i) => (result[i] = result[i]! ^ rsMultiply(coef, factor)));
  }
  return result;
}

/** Splits the data into blocks, adds each block's ECC, and interleaves them. */
function addEccAndInterleave(data: number[], ver: number, ecc: Ecc): number[] {
  const numBlocks = at(NUM_ERROR_CORRECTION_BLOCKS, ecc, ver);
  const blockEccLen = at(ECC_CODEWORDS_PER_BLOCK, ecc, ver);
  const rawCodewords = Math.floor(rawDataModules(ver) / 8);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);

  const blocks: number[][] = [];
  const divisor = rsDivisor(blockEccLen);
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = data.slice(k, k + shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1));
    k += dat.length;
    const ec = rsRemainder(dat, divisor);
    // Short blocks get a placeholder byte so every block lines up when read column-wise.
    if (i < numShortBlocks) dat.push(0);
    blocks.push(dat.concat(ec));
  }

  const result: number[] = [];
  for (let i = 0; i < blocks[0]!.length; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) result.push(block[i]!);
    });
  }
  return result;
}

/** Byte mode data codewords: mode, count, bytes, terminator, padding. */
function encodeData(bytes: Uint8Array, ver: number, ecc: Ecc): number[] {
  const bits: number[] = [];
  const put = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  put(0x4, 4);
  put(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) put(b, 8);

  const capacity = dataCodewords(ver, ecc) * 8;
  put(0, Math.min(4, capacity - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);

  const out: number[] = new Array(bits.length / 8).fill(0);
  bits.forEach((b, i) => (out[i >>> 3] = out[i >>> 3]! | (b << (7 - (i & 7)))));
  return out;
}

/** The smallest version whose byte mode capacity fits the data. */
function fitVersion(len: number, ecc: Ecc): number {
  for (let ver = 1; ver <= 40; ver++) {
    if (4 + (ver <= 9 ? 8 : 16) + len * 8 <= dataCodewords(ver, ecc) * 8) return ver;
  }
  throw new RangeError("Too long for a QR code");
}

/** One symbol under construction: its modules and which are function patterns. */
class Grid {
  readonly version: number;
  readonly ecc: Ecc;
  readonly size: number;
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];
  /** The format and version areas and the dark module: light while masks are scored. */
  reserved: boolean[][] = [];

  constructor(version: number, ecc: Ecc) {
    this.version = version;
    this.ecc = ecc;
    this.size = version * 4 + 17;
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.isFunction = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }

  private set(x: number, y: number, dark: boolean): void {
    this.modules[y]![x] = dark;
    this.isFunction[y]![x] = true;
  }

  drawFunctionPatterns(): void {
    for (let i = 0; i < this.size; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }
    this.drawFinder(3, 3);
    this.drawFinder(this.size - 4, 3);
    this.drawFinder(3, this.size - 4);

    const pos = this.alignmentPositions();
    const n = pos.length;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        // Skip the three corners the finders hold.
        if (!((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0))) this.drawAlignment(pos[i]!, pos[j]!);
      }
    }
    // Reserve the format areas with a dummy mask; drawFormat writes them for real.
    const before = this.isFunction.map((row) => row.slice());
    this.drawFormat(0);
    this.drawVersion();
    this.reserved = this.isFunction.map((row, y) => row.map((f, x) => f && !before[y]![x]));
  }

  /** The 15 format bits (ECC level and mask, BCH coded) in both copies, plus the dark module. */
  drawFormat(mask: number): void {
    const data = (ECC_FORMAT[this.ecc] << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) !== 0;

    for (let i = 0; i <= 5; i++) this.set(8, i, bit(i));
    this.set(8, 7, bit(6));
    this.set(8, 8, bit(7));
    this.set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.set(14 - i, 8, bit(i));

    for (let i = 0; i < 8; i++) this.set(this.size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.set(8, this.size - 15 + i, bit(i));
    this.set(8, this.size - 8, true);
  }

  /** The 18 version bits (Golay coded), from version 7 up. */
  private drawVersion(): void {
    if (this.version < 7) return;
    let rem = this.version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (this.version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.set(a, b, dark);
      this.set(b, a, dark);
    }
  }

  private drawFinder(x: number, y: number): void {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && xx < this.size && yy >= 0 && yy < this.size) this.set(xx, yy, dist !== 2 && dist !== 4);
      }
    }
  }

  private drawAlignment(x: number, y: number): void {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) this.set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }

  private alignmentPositions(): number[] {
    if (this.version === 1) return [];
    const num = Math.floor(this.version / 7) + 2;
    const step = Math.floor((this.version * 8 + num * 3 + 5) / (num * 4 - 4)) * 2;
    const result = [6];
    for (let pos = this.size - 7; result.length < num; pos -= step) result.splice(1, 0, pos);
    return result;
  }

  /** Lays the codewords out in the two-column zigzag, skipping function modules. */
  drawCodewords(data: number[]): void {
    let i = 0;
    for (let right = this.size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < this.size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? this.size - 1 - vert : vert;
          if (!this.isFunction[y]![x] && i < data.length * 8) {
            this.modules[y]![x] = ((data[i >>> 3]! >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
          // Remainder bits stay light, as initialised.
        }
      }
    }
  }

  /** XORs one of the 8 mask patterns over the data modules. Applying it twice undoes it. */
  applyMask(mask: number): void {
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        let invert: boolean;
        switch (mask) {
          case 0: invert = (x + y) % 2 === 0; break;
          case 1: invert = y % 2 === 0; break;
          case 2: invert = x % 3 === 0; break;
          case 3: invert = (x + y) % 3 === 0; break;
          case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
          case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
          case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
          default: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        }
        if (!this.isFunction[y]![x] && invert) this.modules[y]![x] = !this.modules[y]![x];
      }
    }
  }

  /**
   * The standard penalty (ISO/IEC 18004 7.8.3), scored as segno scores it so
   * the same mask is picked: before the format and version information is
   * written (those areas count as light), and each 1:1:3:1:1 pattern counted
   * once. Project Nayuki's library scores with the format bits drawn and so
   * can pick another, equally valid, mask.
   */
  penalty(): number {
    const size = this.size;
    const m = this.modules.map((row, y) => row.map((c, x) => c && !this.reserved[y]![x]));
    let score = 0;
    for (let a = 0; a < size; a++) {
      score += linePenalty(m[a]!);
      score += linePenalty(m.map((row) => row[a]!));
    }
    // N2: each 2x2 block of one colour.
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const c = m[y]![x];
        if (c === m[y]![x + 1] && c === m[y + 1]![x] && c === m[y + 1]![x + 1]) score += 3;
      }
    }
    // N4: 10 per full 5% the dark share is off 50%.
    let dark = 0;
    for (const row of m) for (const c of row) if (c) dark++;
    return score + 10 * Math.trunc(Math.abs((dark / (size * size)) * 100 - 50) / 5);
  }
}

const FINDER_LIKE = [true, false, true, true, true, false, true];

/** N1 and N3 for one row or column. */
function linePenalty(line: boolean[]): number {
  const n = line.length;
  let score = 0;
  // N1: a run of 5 + i modules of one colour scores 3 + i.
  let run = 1;
  for (let i = 1; i <= n; i++) {
    if (i < n && line[i] === line[i - 1]) run++;
    else {
      if (run >= 5) score += run - 2;
      run = 1;
    }
  }
  // N3: dark-light-dark-dark-dark-light-dark with 4 light modules (or the
  // edge) on either side. A counted pattern isn't counted again overlapping.
  const light = (from: number, to: number) => line.slice(Math.max(from, 0), Math.min(to, n)).every((c) => !c);
  for (let i = 0; i + 7 <= n; ) {
    if (FINDER_LIKE.every((c, k) => line[i + k] === c) && (light(i - 4, i) || light(i + 7, i + 11))) {
      score += 40;
      i += 7;
    } else i++;
  }
  return score;
}

/**
 * The module matrix (true = dark), rows top to bottom, for `text` as UTF-8
 * bytes. `force` pins the version or mask, for tests against a reference.
 */
export function qrMatrix(text: string, ecc: Ecc = "M", force: { version?: number; mask?: number } = {}): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = force.version ?? fitVersion(bytes.length, ecc);
  if (force.version !== undefined && fitVersion(bytes.length, ecc) > version) throw new RangeError("Too long for that version");

  const q = new Grid(version, ecc);
  q.drawFunctionPatterns();
  q.drawCodewords(addEccAndInterleave(encodeData(bytes, version, ecc), version, ecc));

  let mask = force.mask ?? -1;
  if (mask < 0) {
    let best = Infinity;
    for (let i = 0; i < 8; i++) {
      q.applyMask(i);
      q.drawFormat(i);
      const p = q.penalty();
      if (p < best) {
        best = p;
        mask = i;
      }
      q.applyMask(i);
    }
  }
  q.applyMask(mask);
  q.drawFormat(mask);
  return q.modules;
}

/**
 * The code as an SVG: a light background and one path of dark modules, in
 * module units. It stays dark on light in every theme so phones can scan it.
 */
export function qrSvg(text: string, opts: { ecc?: Ecc; quiet?: number; label?: string } = {}): string {
  const m = qrMatrix(text, opts.ecc ?? "M");
  const quiet = opts.quiet ?? 4;
  const full = m.length + quiet * 2;
  let d = "";
  m.forEach((row, y) => {
    // One rectangle per horizontal run of dark modules keeps the path short.
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let end = x;
      while (end + 1 < row.length && row[end + 1]) end++;
      d += `M${x + quiet} ${y + quiet}h${end - x + 1}v1h-${end - x + 1}z`;
      x = end;
    }
  });
  const label = (opts.label ?? "Pairing code").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="${label}">` +
    `<rect width="${full}" height="${full}" fill="#F4F4F1"/>` +
    `<path d="${d}" fill="#121311"/>` +
    `</svg>`
  );
}
