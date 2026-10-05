import {
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";

import { cells, fraction, mergeLayout, withRole } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { boundedText } from "./catalogue-phase2-shared.ts";
import { withResponsiveColumns } from "./responsive.ts";

/** Error correction levels from the QR Code Model 2 specification. */
export type QRCodeErrorCorrectionLevel = "L" | "M" | "Q" | "H";

/** Stable, renderer-neutral QR module matrix. `true` is a dark module. */
export interface QRCodeMatrix {
  readonly modules: readonly (readonly boolean[])[];
  readonly size: number;
  readonly version: number;
  readonly errorCorrectionLevel: QRCodeErrorCorrectionLevel;
}

export interface QRCodeProps extends UICommonProps {
  /** Text or URL to encode. */
  readonly content?: string;
  readonly errorCorrectionLevel?: QRCodeErrorCorrectionLevel;
  /** Standard QR quiet zone, measured in modules. */
  readonly quietZone?: number;
  /** Terminal cells per QR module. */
  readonly scale?: number;
  /** Terminal width used to select the narrow fallback. */
  readonly columns?: number;
  /** Text shown when the QR matrix cannot fit the available width. */
  readonly fallbackContent?: string;
  readonly label?: string;
}

export const DEFAULT_QR_CODE_ERROR_CORRECTION: QRCodeErrorCorrectionLevel = "M";
export const DEFAULT_QR_CODE_QUIET_ZONE = 4;
export const DEFAULT_QR_CODE_SCALE = 1;
export const MIN_QR_CODE_QUIET_ZONE = 4;
export const MAX_QR_CODE_QUIET_ZONE = 16;
export const MAX_QR_CODE_SCALE = 8;
export const MAX_QR_CODE_VERSION = 10;
export const MIN_QR_CODE_SIZE = 21;
export const MAX_QR_CODE_SIZE = MAX_QR_CODE_VERSION * 4 + 17;
export const DEFAULT_QR_CODE_FALLBACK = "Resize for QR code";

const ECC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28],
];
const ERROR_CORRECTION_BLOCKS: readonly (readonly number[])[] = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8],
];
const ERROR_CORRECTION_ORDINAL: Readonly<Record<QRCodeErrorCorrectionLevel, number>> = {
  L: 0,
  M: 1,
  Q: 2,
  H: 3,
};
const ERROR_CORRECTION_FORMAT_BITS: Readonly<Record<QRCodeErrorCorrectionLevel, number>> = {
  L: 1,
  M: 0,
  Q: 3,
  H: 2,
};
const ERROR_CORRECTION_LEVELS: readonly QRCodeErrorCorrectionLevel[] = ["L", "M", "Q", "H"];

/** Encode a bounded text payload as a deterministic Model 2 QR matrix. */
export function encodeQRCode(
  content: string,
  errorCorrectionLevel: QRCodeErrorCorrectionLevel = DEFAULT_QR_CODE_ERROR_CORRECTION,
): QRCodeMatrix {
  if (typeof content !== "string") throw new TypeError("QRCode content must be text");
  if (
    typeof errorCorrectionLevel !== "string" ||
    !Object.hasOwn(ERROR_CORRECTION_ORDINAL, errorCorrectionLevel)
  ) {
    throw new TypeError("QRCode errorCorrectionLevel must be L, M, Q, or H");
  }

  const ordinal = ERROR_CORRECTION_ORDINAL[errorCorrectionLevel];
  const maxDataBits = dataCodewords(MAX_QR_CODE_VERSION, ordinal) * 8;
  // Byte mode adds a 4-bit indicator and a version-dependent count field.
  const maxHeaderBits = 4 + (MAX_QR_CODE_VERSION < 10 ? 8 : 16);
  const maxContentBytes = Math.floor((maxDataBits - maxHeaderBits) / 8);
  if (content.length > maxContentBytes) {
    throw new RangeError("QRCode content exceeds the supported capacity");
  }

  const bytes = Array.from(new TextEncoder().encode(content));
  let version = 0;
  let dataCapacity = 0;
  for (let candidate = 1; candidate <= MAX_QR_CODE_VERSION; candidate += 1) {
    const capacity = dataCodewords(candidate, ordinal);
    const countBits = candidate < 10 ? 8 : 16;
    if (4 + countBits + bytes.length * 8 <= capacity * 8) {
      version = candidate;
      dataCapacity = capacity;
      break;
    }
  }
  if (version === 0) throw new RangeError("QRCode content exceeds the supported capacity");

  const bits: number[] = [];
  appendBits(0b0100, 4, bits);
  appendBits(bytes.length, version < 10 ? 8 : 16, bits);
  for (const byte of bytes) appendBits(byte, 8, bits);
  appendBits(0, Math.min(4, dataCapacity * 8 - bits.length), bits);
  appendBits(0, (8 - (bits.length % 8)) % 8, bits);
  for (let pad = 0xec; bits.length < dataCapacity * 8; pad ^= 0xec ^ 0x11) appendBits(pad, 8, bits);
  const data = Array.from({ length: dataCapacity }, (_, index) =>
    bits.slice(index * 8, index * 8 + 8).reduce((byte, nextBit) => (byte << 1) | nextBit, 0),
  );
  const matrix = makeMatrix(version, ordinal, data);
  return Object.freeze({
    errorCorrectionLevel,
    modules: Object.freeze(matrix.modules.map((row) => Object.freeze(row))),
    size: matrix.size,
    version,
  });
}

/** Render a matrix with a quiet zone using one-cell-safe half-block glyphs. */
export function renderQRCodeMatrix(
  matrix: QRCodeMatrix,
  quietZone = DEFAULT_QR_CODE_QUIET_ZONE,
  scale = DEFAULT_QR_CODE_SCALE,
): string {
  validateMatrix(matrix);
  const zone = validateQuietZone(quietZone);
  const safeScale = validateScale(scale);
  const moduleSize = matrix.size + zone * 2;
  const total = moduleSize * safeScale;
  const rows: string[] = [];
  for (let y = 0; y < total; y += 2) {
    let line = "";
    for (let x = 0; x < total; x += 1) {
      const top = moduleAt(
        matrix,
        Math.floor(x / safeScale) - zone,
        Math.floor(y / safeScale) - zone,
      );
      const bottom = moduleAt(
        matrix,
        Math.floor(x / safeScale) - zone,
        Math.floor((y + 1) / safeScale) - zone,
      );
      const glyph = top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
      line += glyph;
    }
    rows.push(line);
  }
  return rows.join("\n");
}

export const QRCode: CatalogueComponent<QRCodeProps> = (props: QRCodeProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => QRCode(resolvedProps));
  }
  const {
    children,
    content = "",
    errorCorrectionLevel = DEFAULT_QR_CODE_ERROR_CORRECTION,
    quietZone = DEFAULT_QR_CODE_QUIET_ZONE,
    scale = DEFAULT_QR_CODE_SCALE,
    columns,
    fallbackContent = DEFAULT_QR_CODE_FALLBACK,
    label = "QR code",
    ...rest
  } = props;
  const matrix = encodeQRCode(content, errorCorrectionLevel);
  const safeZone = validateQuietZone(quietZone);
  const safeScale = validateScale(scale);
  const safeColumns = boundedColumns(columns);
  const requiredColumns = (matrix.size + safeZone * 2) * safeScale;
  const fallback = requiredColumns > safeColumns;
  const text = fallback
    ? boundedText(fallbackContent, 4_096, DEFAULT_QR_CODE_FALLBACK)
    : renderQRCodeMatrix(matrix, safeZone, safeScale);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? NativeText({ text, selectable: false }) : children,
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        overflow: rest.style?.layout?.overflow ?? "clip",
        width: rest.style?.layout?.width ?? fraction(1),
        ...(fallback
          ? {}
          : { height: cells(Math.ceil(((matrix.size + safeZone * 2) * safeScale) / 2)) }),
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          value: rest.semantics?.value ?? (fallback ? text : content),
        },
        "region",
        rest.semantics?.name ?? boundedText(label, 4_096, "QR code"),
      ),
    }),
  );
};

function validateQuietZone(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < MIN_QR_CODE_QUIET_ZONE ||
    value > MAX_QR_CODE_QUIET_ZONE
  ) {
    throw new RangeError(
      `QRCode quietZone must be an integer between ${String(MIN_QR_CODE_QUIET_ZONE)} and ${String(MAX_QR_CODE_QUIET_ZONE)}`,
    );
  }
  return value;
}

function validateScale(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_QR_CODE_SCALE) {
    throw new RangeError(
      `QRCode scale must be an integer between 1 and ${String(MAX_QR_CODE_SCALE)}`,
    );
  }
  return value;
}

function validateMatrix(matrix: QRCodeMatrix): void {
  if (
    matrix === null ||
    typeof matrix !== "object" ||
    !Number.isSafeInteger(matrix.size) ||
    matrix.size < MIN_QR_CODE_SIZE ||
    matrix.size > MAX_QR_CODE_SIZE ||
    matrix.modules.length !== matrix.size
  ) {
    throw new RangeError("QRCode matrix size is outside the supported bounds");
  }
  for (const row of matrix.modules) {
    if (!Array.isArray(row) || row.length !== matrix.size) {
      throw new RangeError("QRCode matrix rows must match the matrix size");
    }
  }
}

function moduleAt(matrix: QRCodeMatrix, x: number, y: number): boolean {
  return (
    y >= 0 && y < matrix.size && x >= 0 && x < matrix.size && (matrix.modules[y]?.[x] ?? false)
  );
}

function appendBits(value: number, length: number, bits: number[]): void {
  for (let index = length - 1; index >= 0; index -= 1) bits.push((value >>> index) & 1);
}

function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const alignments = Math.floor(version / 7) + 2;
    result -= (25 * alignments - 10) * alignments - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function dataCodewords(version: number, ordinal: number): number {
  const ecc = at(at(ECC_CODEWORDS_PER_BLOCK, ordinal), version);
  const blocks = at(at(ERROR_CORRECTION_BLOCKS, ordinal), version);
  return Math.floor(rawDataModules(version) / 8) - ecc * blocks;
}

function makeMatrix(
  version: number,
  ordinal: number,
  data: readonly number[],
): { readonly modules: boolean[][]; readonly size: number } {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const functionModules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const setFunction = (x: number, y: number, dark: boolean): void => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      at(modules, y)[x] = dark;
      at(functionModules, y)[x] = true;
    }
  };
  for (let index = 0; index < size; index += 1) {
    setFunction(6, index, index % 2 === 0);
    setFunction(index, 6, index % 2 === 0);
  }
  for (const [x, y] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const)
    drawFinder(setFunction, x, y, size);
  const alignment = alignmentPositions(version, size);
  for (const x of alignment) {
    for (const y of alignment) {
      if (!((x === 6 && y === 6) || (x === size - 7 && y === 6) || (x === 6 && y === size - 7))) {
        drawAlignment(setFunction, x, y);
      }
    }
  }
  drawVersion(setFunction, version, size);
  const writeFormat = (mask: number): void => {
    const level = at(ERROR_CORRECTION_LEVELS, ordinal);
    const formatData = (ERROR_CORRECTION_FORMAT_BITS[level] << 3) | mask;
    let remainder = formatData;
    for (let index = 0; index < 10; index += 1)
      remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    const bits = ((formatData << 10) | remainder) ^ 0x5412;
    for (let index = 0; index <= 5; index += 1) setFunction(8, index, bit(bits, index));
    setFunction(8, 7, bit(bits, 6));
    setFunction(8, 8, bit(bits, 7));
    setFunction(7, 8, bit(bits, 8));
    for (let index = 9; index < 15; index += 1) setFunction(14 - index, 8, bit(bits, index));
    for (let index = 0; index < 8; index += 1) setFunction(size - 1 - index, 8, bit(bits, index));
    for (let index = 8; index < 15; index += 1) setFunction(8, size - 15 + index, bit(bits, index));
    setFunction(8, size - 8, true);
  };
  writeFormat(0);
  const codewords = addEccAndInterleave(version, ordinal, data);
  drawCodewords(modules, functionModules, codewords);
  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    applyMask(modules, functionModules, mask);
    writeFormat(mask);
    const score = penaltyScore(modules);
    applyMask(modules, functionModules, mask);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
    }
  }
  applyMask(modules, functionModules, bestMask);
  writeFormat(bestMask);
  return { modules, size };
}

function drawVersion(
  setFunction: (x: number, y: number, dark: boolean) => void,
  version: number,
  size: number,
): void {
  if (version < 7) return;
  let remainder = version;
  for (let index = 0; index < 12; index += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
  }
  const bits = (version << 12) | remainder;
  for (let index = 0; index < 18; index += 1) {
    const x = size - 11 + (index % 3);
    const y = Math.floor(index / 3);
    setFunction(x, y, bit(bits, index));
    setFunction(y, x, bit(bits, index));
  }
}

function drawFinder(
  setFunction: (x: number, y: number, dark: boolean) => void,
  x: number,
  y: number,
  size: number,
): void {
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const xx = x + dx;
      const yy = y + dy;
      if (xx >= 0 && xx < size && yy >= 0 && yy < size) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        setFunction(xx, yy, distance !== 2 && distance !== 4);
      }
    }
  }
}

function drawAlignment(
  setFunction: (x: number, y: number, dark: boolean) => void,
  x: number,
  y: number,
): void {
  for (let dy = -2; dy <= 2; dy += 1)
    for (let dx = -2; dx <= 2; dx += 1)
      setFunction(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
}

function alignmentPositions(version: number, size: number): readonly number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  const result = [6];
  for (let position = size - 7; result.length < count; position -= step)
    result.splice(1, 0, position);
  return result;
}

function addEccAndInterleave(version: number, ordinal: number, data: readonly number[]): number[] {
  const blocks = at(at(ERROR_CORRECTION_BLOCKS, ordinal), version);
  const eccLength = at(at(ECC_CODEWORDS_PER_BLOCK, ordinal), version);
  const rawLength = Math.floor(rawDataModules(version) / 8);
  const shortBlocks = blocks - (rawLength % blocks);
  const shortLength = Math.floor(rawLength / blocks);
  const divisor = reedSolomonDivisor(eccLength);
  const output: number[][] = [];
  let offset = 0;
  for (let index = 0; index < blocks; index += 1) {
    const length = shortLength - eccLength + (index < shortBlocks ? 0 : 1);
    const block = data.slice(offset, offset + length);
    offset += length;
    const ecc = reedSolomonRemainder(block, divisor);
    output.push(index < shortBlocks ? [...block, 0, ...ecc] : [...block, ...ecc]);
  }
  const result: number[] = [];
  for (let index = 0; index < at(output, 0).length; index += 1) {
    for (let block = 0; block < output.length; block += 1) {
      if (index !== shortLength - eccLength || block >= shortBlocks)
        result.push(at(at(output, block), index));
    }
  }
  return result;
}

function reedSolomonDivisor(degree: number): number[] {
  const result = Array<number>(degree - 1).fill(0);
  result.push(1);
  let root = 1;
  for (let index = 0; index < degree; index += 1) {
    for (let coefficient = 0; coefficient < result.length; coefficient += 1) {
      result[coefficient] = multiply(at(result, coefficient), root);
      if (coefficient + 1 < result.length) result[coefficient] ^= at(result, coefficient + 1);
    }
    root = multiply(root, 2);
  }
  return result;
}

function reedSolomonRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const result = Array<number>(divisor.length).fill(0);
  for (const value of data) {
    const shifted = result.shift();
    if (shifted === undefined) throw new Error("QRCode encoder invariant failed");
    const factor = value ^ shifted;
    result.push(0);
    divisor.forEach((coefficient, index) => (result[index] ^= multiply(coefficient, factor)));
  }
  return result;
}

function multiply(left: number, right: number): number {
  let result = 0;
  for (let index = 7; index >= 0; index -= 1) {
    result = (result << 1) ^ ((result >>> 7) * 0x11d);
    result ^= ((right >>> index) & 1) * left;
  }
  return result;
}

function drawCodewords(
  modules: boolean[][],
  functionModules: readonly (readonly boolean[])[],
  data: readonly number[],
): void {
  const size = modules.length;
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let offset = 0; offset < 2; offset += 1) {
        const x = right - offset;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vertical : vertical;
        if (!at(functionModules, y)[x] && bitIndex < data.length * 8) {
          at(modules, y)[x] = bit(at(data, bitIndex >>> 3), 7 - (bitIndex & 7));
          bitIndex += 1;
        }
      }
    }
  }
}

function applyMask(
  modules: boolean[][],
  functionModules: readonly (readonly boolean[])[],
  mask: number,
): void {
  for (let y = 0; y < modules.length; y += 1) {
    for (let x = 0; x < modules.length; x += 1) {
      if (at(functionModules, y)[x]) continue;
      const invert =
        mask === 0
          ? (x + y) % 2 === 0
          : mask === 1
            ? y % 2 === 0
            : mask === 2
              ? x % 3 === 0
              : mask === 3
                ? (x + y) % 3 === 0
                : mask === 4
                  ? (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
                  : mask === 5
                    ? ((x * y) % 2) + ((x * y) % 3) === 0
                    : mask === 6
                      ? (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
                      : (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
      if (invert) {
        const row = at(modules, y);
        row[x] = !row[x];
      }
    }
  }
}

function penaltyScore(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length;
  let score = 0;
  for (let y = 0; y < size; y += 1) score += linePenalty(at(modules, y));
  for (let x = 0; x < size; x += 1) score += linePenalty(modules.map((row) => at(row, x)));
  for (let y = 0; y < size - 1; y += 1)
    for (let x = 0; x < size - 1; x += 1)
      if (
        at(modules, y)[x] === at(modules, y)[x + 1] &&
        at(modules, y)[x] === at(modules, y + 1)[x] &&
        at(modules, y)[x] === at(modules, y + 1)[x + 1]
      )
        score += 3;
  const dark = modules.flat().filter(Boolean).length;
  const total = size * size;
  score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return score;
}

function bit(value: number, index: number): boolean {
  return ((value >>> index) & 1) !== 0;
}

function at<Value>(values: readonly Value[], index: number): Value {
  const value = values[index];
  if (value === undefined) throw new Error("QRCode encoder invariant failed");
  return value;
}

function linePenalty(line: readonly boolean[]): number {
  let score = 0;
  let run = 1;
  for (let index = 1; index < line.length; index += 1) {
    if (line[index] === line[index - 1]) run += 1;
    else {
      if (run >= 5) score += 3 + run - 5;
      run = 1;
    }
  }
  if (run >= 5) score += 3 + run - 5;
  const bits = line.map((value) => (value ? "1" : "0")).join("");
  score += (bits.match(/10111010000/gu)?.length ?? 0) * 40;
  score += (bits.match(/00001011101/gu)?.length ?? 0) * 40;
  return score;
}
