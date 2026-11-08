import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { NativeAnsiSpan } from "@sytui/host-node";
import type { CellFrame } from "@sytui/spec";

import {
  captureDiagnosticAnsi,
  captureDiagnosticPng,
  captureDiagnosticText,
  type DiagnosticNativeAnsiRange,
} from "../src/diagnostics-capture.ts";
import { createVisualInspector } from "../src/diagnostics-visual.ts";
import { redactText } from "../src/privacy.ts";
import { sensitiveCaptureRanges, sensitiveNodeIds } from "../src/diagnostics-sensitive.ts";

describe("native diagnostic capture", () => {
  it("returns native output without re-encoding it and redacts native byte spans", () => {
    const output = new TextEncoder().encode("\u001b[31msec\u001b[0m\u001b[32mret\u001b[0m");
    const firstStart = "\u001b[31m".length;
    const secondStart = "\u001b[31msec\u001b[0m\u001b[32m".length;

    expect(captureDiagnosticAnsi(output)).toBe("\u001b[31msec\u001b[0m\u001b[32mret\u001b[0m");
    expect(
      captureDiagnosticAnsi({
        output,
        redactedRanges: Object.freeze([
          { start: firstStart, end: firstStart + 3 },
          { start: secondStart, end: secondStart + 3 },
        ]),
      }),
    ).toBe("\u001b[31m<redacted>\u001b[0m\u001b[32m<redacted>\u001b[0m");
  });

  it("fails closed for malformed native redaction ranges", () => {
    const output = new TextEncoder().encode("\u001b[31msecret\u001b[0m");

    expect(captureDiagnosticAnsi({ output, redactedRanges: [{ start: 1, end: 99 }] })).toBe(
      "capture unavailable",
    );
    expect(
      captureDiagnosticAnsi({
        output,
        redactedRanges: [{ start: Number.NaN, end: 2 }],
      }),
    ).toBe("capture unavailable");
  });

  it("bounds redaction evidence without invoking an overridden iterator", () => {
    const output = new TextEncoder().encode("secret");
    const redactedRanges = [{ start: 0, end: output.byteLength }];
    let iteratorCalls = 0;
    Object.defineProperty(redactedRanges, Symbol.iterator, {
      configurable: true,
      value: function* (): Generator<{ start: number; end: number }> {
        iteratorCalls += 1;
        for (let index = 0; index <= 16_384; index += 1) {
          yield { start: 0, end: output.byteLength };
        }
      },
    });

    expect(captureDiagnosticAnsi({ output, redactedRanges })).toBe("<redacted>");
    expect(iteratorCalls).toBe(0);
  });

  it("fails closed for invalid UTF-8 and unbounded redaction evidence", () => {
    expect(captureDiagnosticAnsi(Uint8Array.from([0xff]))).toBe("capture unavailable");
    expect(
      captureDiagnosticAnsi({
        output: new Uint8Array(),
        redactedRanges: Array.from({ length: 16_385 }, () => ({ start: 0, end: 0 })),
      }),
    ).toBe("capture unavailable");
  });

  it("rejects a forged byte-length view before cloning native output", () => {
    const output = new Uint8Array([115, 97, 102, 101]);
    Object.defineProperty(output, "byteLength", { value: 0 });

    expect(captureDiagnosticAnsi(output)).toBe("capture unavailable");
  });

  it("reads redaction records once before sorting or cloning them", () => {
    const output = new TextEncoder().encode("secret");
    let outputReads = 0;
    let startReads = 0;
    let endReads = 0;
    const range: DiagnosticNativeAnsiRange = {
      get end() {
        endReads += 1;
        return output.byteLength;
      },
      get start() {
        startReads += 1;
        return 0;
      },
    };

    const evidence = {
      get output() {
        outputReads += 1;
        return output;
      },
      redactedRanges: [range],
    };

    expect(captureDiagnosticAnsi(evidence)).toBe("<redacted>");
    expect(outputReads).toBe(1);
    expect(startReads).toBe(1);
    expect(endReads).toBe(1);
  });

  it("produces the same redaction for overlapping ranges in any input order", () => {
    const output = new TextEncoder().encode("abcdefghij");
    const ranges = [
      { start: 4, end: 8 },
      { start: 2, end: 6 },
      { start: 0, end: 1 },
      { start: 8, end: 10 },
    ];

    expect(captureDiagnosticAnsi({ output, redactedRanges: ranges })).toBe(
      captureDiagnosticAnsi({ output, redactedRanges: ranges.toReversed() }),
    );
    expect(captureDiagnosticAnsi({ output, redactedRanges: ranges })).toBe("<redacted>b<redacted>");
  });
});

describe("bounded frame diagnostic capture", () => {
  it("emits standards-compliant PNG chunks for narrow and wide captures", () => {
    const cases = [
      { cellHeight: 1, cellWidth: 1, columns: 20, rows: 4, truncated: false },
      { cellHeight: 2, cellWidth: 4, columns: 96, rows: 24, truncated: false },
      { cellHeight: 32, cellWidth: 32, columns: 256, rows: 2, truncated: true },
    ] as const;

    for (const dimensions of cases) {
      const capture = requirePngCapture(
        captureDiagnosticPng(frameWithSpans([], dimensions.columns, dimensions.rows), {
          cellHeight: dimensions.cellHeight,
          cellWidth: dimensions.cellWidth,
        }),
      );
      const decoded = decodePngForTest(capture.base64);

      expect(decoded.chunks.map((chunk) => chunk.type)).toEqual(["IHDR", "IDAT", "IEND"]);
      expect(decoded.width).toBe(capture.width);
      expect(decoded.height).toBe(capture.height);
      expect(decoded.bitDepth).toBe(8);
      expect(decoded.colorType).toBe(6);
      expect(decoded.compressionMethod).toBe(0);
      expect(decoded.filterMethod).toBe(0);
      expect(decoded.interlaceMethod).toBe(0);
      expect(decoded.scanlines.byteLength).toBe(decoded.rowStride * decoded.height);
      expect(capture.width * capture.height).toBeLessThanOrEqual(1_000_000);
      expect(capture.truncated).toBe(dimensions.truncated);
      expect(capture.artifactHash).toBe(createHash("sha256").update(capture.base64).digest("hex"));
    }
  });

  it("rejects oversized span text before privacy scanning", () => {
    const frame = frameWithSpans([
      {
        id: "1",
        row: 0,
        startColumn: 0,
        width: 1,
        text: "password=hunter2".padEnd(1_000_001, "x"),
        styleId: "0",
        semanticOwner: "1",
        linkId: null,
        hitOwner: null,
        sourceStart: null,
        sourceEnd: null,
      },
    ]);

    expect(captureDiagnosticText(frame)).toBe("capture unavailable");
  });

  it("caps total rendered text instead of repeatedly growing one line", () => {
    const text = "x".repeat(256);
    const spans: CellFrame["spans"] = Array.from({ length: 4_096 }, (_, index) => ({
      id: String(index + 1),
      row: 0,
      startColumn: 0,
      width: 1,
      text,
      styleId: "0",
      semanticOwner: "1",
      linkId: null,
      hitOwner: null,
      sourceStart: null,
      sourceEnd: null,
    }));

    expect(captureDiagnosticText(frameWithSpans(spans))).toBe("capture unavailable");
  });

  it("fails closed before painting attacker-sized overlapping spans", () => {
    const spans: CellFrame["spans"] = Array.from({ length: 512 }, (_, index) => ({
      id: String(index + 1),
      row: 0,
      startColumn: 0,
      width: 512,
      text: "x",
      styleId: "0",
      semanticOwner: "1",
      linkId: null,
      hitOwner: null,
      sourceStart: null,
      sourceEnd: null,
    }));

    const result = captureDiagnosticPng({ ...frameWithSpans(spans), rows: 1 });
    expect(result.ok).toBe(false);
  });

  it("rejects malformed span arrays before walking attacker-sized lengths", () => {
    let lengthReads = 0;
    const target: CellFrame["spans"] = [];
    const spans = new Proxy(target, {
      get: () => {
        lengthReads += 1;
        return Number.MAX_SAFE_INTEGER + 1;
      },
    });
    const frame = frameWithSpans(spans);

    expect(captureDiagnosticText(frame)).toBe("capture unavailable");
    expect(lengthReads).toBe(1);
  });

  it("bounds long redaction strings before sanitizing their full contents", () => {
    const longText = "x".repeat(1_000_001);

    expect(redactText(longText, "full")).toBe("<text:length=1000001>");
    expect(redactText(`${longText} sk_secretvalue`, "full")).toBe("<redacted>");
  });

  it("indexes dense native spans instead of comparing every pair", () => {
    const count = 16_384;
    const frame = frameWithSpans(
      Array.from({ length: count }, (_, row) => ({
        id: String(row),
        row,
        startColumn: 0,
        width: 1,
        text: "x",
        styleId: "0",
        semanticOwner: "secret",
        linkId: null,
        hitOwner: null,
        sourceStart: null,
        sourceEnd: null,
      })),
      1,
      count,
    );
    const ansiSpans: NativeAnsiSpan[] = Array.from({ length: count }, (_, row) => ({
      row,
      column: 0,
      width: 1,
      start: row,
      end: row + 1,
    }));

    const ranges = sensitiveCaptureRanges(frame, ansiSpans, new Set(["secret"]), count);

    expect(ranges).toHaveLength(count);
    expect(ranges?.[0]).toEqual({ start: 0, end: 1 });
    expect(ranges?.at(-1)).toEqual({ start: count - 1, end: count });
  });

  it("redacts the complete native output when evidence exceeds the range budget", () => {
    const count = 16_385;
    const ansiSpans: NativeAnsiSpan[] = Array.from({ length: count }, (_, index) => ({
      row: 0,
      column: index,
      width: 1,
      start: index,
      end: index + 1,
    }));

    expect(
      sensitiveCaptureRanges(frameWithSpans([]), ansiSpans, new Set(["secret"]), count),
    ).toEqual([{ start: 0, end: count }]);
  });

  it("leaves native output unredacted when no sensitive owners exist", () => {
    expect(sensitiveCaptureRanges(frameWithSpans([]), [], new Set(), 5)).toBeUndefined();
  });

  it("redacts every owner when a sensitive node has no unique span owner", () => {
    const frame = frameWithSpans(
      [span("secret", 0, 0), span("alternate", 0, 0), span("secret", 1, 0)],
      4,
      2,
    );
    const output = sensitiveOutput(frame, { row: 0, column: 0, width: 1, height: 1 });

    expect(sensitiveNodeIds(output)).toEqual(new Set(["secret", "alternate"]));
  });

  it("fails closed for malformed dense sensitive preprocessing inputs", () => {
    const { elementReads, spans } = malformedOwnerSpans();
    const frame = frameWithSpans(spans, 4, 2);
    const output = sensitiveOutput(frame, { row: 0, column: 0, width: 1, height: 1 });

    expect(() => sensitiveNodeIds(output)).toThrow(
      "sensitive record list is outside its bounded range",
    );
    expect(elementReads()).toBe(0);
    const ansiSpans = malformedAnsiSpans();
    expect(sensitiveCaptureRanges(frame, ansiSpans, new Set(["secret"]), 4)).toEqual([
      { start: 0, end: 4 },
    ]);
  });

  it("rejects a coherent visual inspector when revisions select alternate snapshots", () => {
    const frame = { ...frameWithSpans([], 1, 1), sceneRevision: "2" };
    const semantic = { revision: "1", sessionGeneration: "1" };
    const accessibility = { revision: "1", sessionGeneration: "1" };
    const output = {
      accessibility,
      cellFrame: frame,
      frame,
      interaction: {
        focusOrder: [],
        focusScopes: [],
        hitRegions: [],
        parents: [],
        targets: [],
      },
      native: {
        applied: { columns: 1, rows: 1, sceneRevision: "1", sessionGeneration: "1" },
        output: new Uint8Array(),
      },
      rendered: {
        accessibility,
        frame,
        layout: { viewport: { columns: 1, rows: 1 } },
        styleEnvironment: { colorDepth: "ansi16", noColor: false },
        theme: {},
      },
      scene: { nodes: [], roots: [], sessionGeneration: "1", surfaces: [], revision: "1" },
      semantic,
      semanticSnapshot: semantic,
    };

    expect(createVisualInspector(output)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_DIAGNOSTIC_INVALID" },
    });
  });
});

function span(semanticOwner: string, row: number, startColumn: number) {
  return {
    id: `${semanticOwner}-${row}-${startColumn}`,
    row,
    startColumn,
    width: 1,
    text: "x",
    styleId: "0",
    semanticOwner,
    linkId: null,
    hitOwner: null,
    sourceStart: null,
    sourceEnd: null,
  } as const;
}

function sensitiveOutput(
  frame: CellFrame,
  bounds: Readonly<{
    readonly row: number;
    readonly column: number;
    readonly width: number;
    readonly height: number;
  }>,
) {
  return {
    scene: {
      nodes: [{ id: "secret", semantics: { sensitive: true } }],
    },
    accessibility: {
      nodes: [{ id: "secret", bounds: { ...bounds, coordinateSpace: "surface-cells" } }],
    },
    frame,
  };
}

function malformedOwnerSpans(): {
  readonly elementReads: () => number;
  readonly spans: CellFrame["spans"];
} {
  let reads = 0;
  const spans = new Proxy([] as CellFrame["spans"], {
    get(target, property, receiver) {
      if (property === "length") return Number.MAX_SAFE_INTEGER + 1;
      if (typeof property === "string" && /^[0-9]+$/u.test(property)) reads += 1;
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
  return { elementReads: () => reads, spans };
}

function malformedAnsiSpans(): readonly NativeAnsiSpan[] {
  return new Proxy([] as NativeAnsiSpan[], {
    get(target, property, receiver) {
      if (property === "length") return Number.MAX_SAFE_INTEGER + 1;
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

function frameWithSpans(spans: CellFrame["spans"], columns = 512, rows = 512): CellFrame {
  return {
    cells: [],
    columns,
    frameHash: "0".repeat(64),
    frameId: "0",
    links: [],
    rows,
    spans,
    styles: [],
    sceneRevision: "0",
    spec: { contractId: "CellFrame", revision: "0.4" },
    themeProfileHash: "0".repeat(64),
    unicodeProfileHash: "0".repeat(64),
    cursor: null,
  };
}

interface PngChunkForTest {
  readonly type: string;
  readonly data: Uint8Array;
}

interface DecodedPngForTest {
  readonly chunks: readonly PngChunkForTest[];
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly compressionMethod: number;
  readonly filterMethod: number;
  readonly interlaceMethod: number;
  readonly rowStride: number;
  readonly scanlines: Uint8Array;
}

function requirePngCapture(result: ReturnType<typeof captureDiagnosticPng>) {
  if (!result.ok) throw new Error(`unexpected PNG capture failure: ${result.error.code}`);
  return result.value;
}

function decodePngForTest(base64: string): DecodedPngForTest {
  const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (
    bytes.length < signature.length ||
    !signature.every((value, index) => bytes[index] === value)
  ) {
    throw new Error("PNG signature is invalid");
  }

  const chunks: PngChunkForTest[] = [];
  let offset = signature.length;
  while (offset < bytes.length) {
    const length = readUint32ForTest(bytes, offset);
    const typeStart = offset + 4;
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const crcEnd = dataEnd + 4;
    if (dataStart > bytes.length || dataEnd > bytes.length || crcEnd > bytes.length) {
      throw new Error("PNG chunk exceeds the input");
    }
    const typeBytes = bytes.slice(typeStart, dataStart);
    if (typeBytes.length !== 4) throw new Error("PNG chunk type is incomplete");
    const data = bytes.slice(dataStart, dataEnd);
    const crcInput = new Uint8Array(typeBytes.length + data.length);
    crcInput.set(typeBytes);
    crcInput.set(data, typeBytes.length);
    const expectedCrc = crc32(Buffer.from(crcInput));
    const actualCrc = readUint32ForTest(bytes, dataEnd);
    if (actualCrc !== expectedCrc) throw new Error("PNG chunk CRC is invalid");
    chunks.push({ data, type: String.fromCharCode(...typeBytes) });
    offset = crcEnd;
  }

  if (offset !== bytes.length || chunks.length !== 3)
    throw new Error("PNG chunk sequence is invalid");
  const ihdr = chunks[0];
  const idat = chunks[1];
  const iend = chunks[2];
  if (
    ihdr === undefined ||
    idat === undefined ||
    iend === undefined ||
    ihdr.type !== "IHDR" ||
    idat.type !== "IDAT" ||
    iend.type !== "IEND" ||
    ihdr.data.length !== 13 ||
    iend.data.length !== 0
  ) {
    throw new Error("PNG required chunks are invalid");
  }

  const width = readUint32ForTest(ihdr.data, 0);
  const height = readUint32ForTest(ihdr.data, 4);
  const bitDepth = ihdr.data[8] ?? -1;
  const colorType = ihdr.data[9] ?? -1;
  const compressionMethod = ihdr.data[10] ?? -1;
  const filterMethod = ihdr.data[11] ?? -1;
  const interlaceMethod = ihdr.data[12] ?? -1;
  if (width < 1 || height < 1 || width > 2_048 || height > 2_048) {
    throw new Error("PNG dimensions are invalid");
  }
  const rowStride = width * 4 + 1;
  const scanlines = Uint8Array.from(inflateSync(Buffer.from(idat.data)));
  if (scanlines.length !== rowStride * height) throw new Error("PNG scanline length is invalid");
  for (let row = 0; row < height; row += 1) {
    if (scanlines[row * rowStride] !== 0) throw new Error("PNG scanline filter is invalid");
  }
  return {
    bitDepth,
    chunks,
    colorType,
    compressionMethod,
    filterMethod,
    height,
    interlaceMethod,
    rowStride,
    scanlines,
    width,
  };
}

function readUint32ForTest(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) throw new Error("PNG uint32 is incomplete");
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset);
}
