import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { QRCode, encodeQRCode, renderQRCodeMatrix } from "../src/qr-code.ts";
import { childAt } from "./helpers.ts";

describe("QRCode", () => {
  it("encodes known content into a stable Model 2 matrix", () => {
    const first = encodeQRCode("HELLO WORLD", "M");
    const second = encodeQRCode("HELLO WORLD", "M");

    expect(first).toEqual(second);
    expect(first.version).toBe(1);
    expect(first.size).toBe(21);
    expect(first.modules[0]?.slice(0, 7)).toEqual([true, true, true, true, true, true, true]);
    expect(first.modules).toHaveLength(first.size);
  });

  it("keeps quiet zones and scale bounded", () => {
    const matrix = encodeQRCode("sytui");
    expect(renderQRCodeMatrix(matrix, 4, 2).split("\n")[0]).toHaveLength(58);
    expect(() => renderQRCodeMatrix(matrix, 3)).toThrow(/quietZone/iu);
    expect(() => QRCode({ content: "sytui", quietZone: 17, columns: 80 })).toThrow(/quietZone/iu);
    expect(() => QRCode({ content: "sytui", scale: 0, columns: 80 })).toThrow(/scale/iu);
    expect(() =>
      renderQRCodeMatrix({ modules: [], size: 1, version: 1, errorCorrectionLevel: "M" }),
    ).toThrow(/matrix size/iu);
  });

  it("matches the independent version-seven QR vector", () => {
    const matrix = encodeQRCode("A".repeat(80), "Q");

    expect(matrix.version).toBe(7);
    expect(versionInformation(matrix, "top-right")).toBe("001010010011111000");
    expect(versionInformation(matrix, "bottom-left")).toBe("001010010011111000");
    expect(matrixDigest(matrix)).toBe(
      "2a4d259311af0385983c36e8bf4b825e39f0cff4dca6b22827ca74e64033b836",
    );
  });

  it("rejects obviously oversized payloads before UTF-8 encoding", () => {
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      expect(() => encodeQRCode("x".repeat(8_192))).toThrow(
        new RangeError("QRCode content exceeds the supported capacity"),
      );
      expect(encode).not.toHaveBeenCalled();
    } finally {
      encode.mockRestore();
    }
  });

  it("rejects inherited error correction keys before UTF-8 encoding", () => {
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      for (const level of ["toString", "constructor", "__proto__"]) {
        let error: unknown;
        try {
          Reflect.apply(encodeQRCode, undefined, ["sytui", level]);
        } catch (caught) {
          error = caught;
        }
        expect(encode).not.toHaveBeenCalled();
        expect(error).toEqual(new TypeError("QRCode errorCorrectionLevel must be L, M, Q, or H"));
      }
    } finally {
      encode.mockRestore();
    }
  });

  it.each([
    ["L", 271],
    ["M", 213],
    ["Q", 151],
    ["H", 119],
  ] as const)("preserves the version-10 UTF-8 capacity boundary for %s", (level, maxBytes) => {
    const content = "é".repeat((maxBytes - 1) / 2) + "x";
    const matrix = encodeQRCode(content, level);

    expect(matrix.version).toBe(10);
    expect(matrix.errorCorrectionLevel).toBe(level);
    expect(() => encodeQRCode(`${content}x`, level)).toThrow(
      new RangeError("QRCode content exceeds the supported capacity"),
    );
  });

  it("preserves empty, Unicode, and unpaired-surrogate encoding", () => {
    expect(encodeQRCode("").version).toBe(1);
    expect(encodeQRCode("é🙂").version).toBe(1);
    expect(encodeQRCode("é🙂\uD800").modules).toEqual(encodeQRCode("é🙂\uFFFD").modules);
  });

  it("round-trips a scaled symbol through half-block cells", () => {
    const matrix = encodeQRCode("https://sytui.dev/pair", "M");
    const rendered = renderQRCodeMatrix(matrix, 4, 2);
    const lines = rendered.split("\n");

    expect(lines).toHaveLength(Math.ceil(((matrix.size + 8) * 2) / 2));
    expect(lines.every((line) => line.length === (matrix.size + 8) * 2)).toBe(true);
    expect(unpackScaledMatrix(lines, matrix.size, 4, 2)).toEqual(matrix.modules);
  });

  it("scales an isolated module before half-block packing", () => {
    const matrix = {
      modules: isolatedModules(),
      size: 21,
      version: 1,
      errorCorrectionLevel: "M" as const,
    };
    const lines = renderQRCodeMatrix(matrix, 4, 2).split("\n");

    expect(lines[14]?.slice(26, 32)).toBe("  ██  ");
    expect(lines[13]?.slice(26, 32)).toBe("      ");
  });

  it("shows useful text when the symbol cannot fit a narrow terminal", () => {
    const qr = QRCode({ content: "https://sytui.dev", columns: 20, fallbackContent: "Resize" });

    expect(childAt(qr, 0)).toMatchObject({ kind: "text", props: { text: "Resize" } });
    expect(qr.props.semantics).toMatchObject({ role: "region", name: "QR code", value: "Resize" });
  });
});

function isolatedModules(): boolean[][] {
  const modules = Array.from({ length: 21 }, () => Array<boolean>(21).fill(false));
  const row = modules[10];
  if (row === undefined) throw new Error("missing isolated module row");
  row[10] = true;
  return modules;
}

function versionInformation(
  matrix: ReturnType<typeof encodeQRCode>,
  copy: "top-right" | "bottom-left",
): string {
  return Array.from({ length: 18 }, (_, index) => {
    const x = copy === "top-right" ? matrix.size - 11 + (index % 3) : Math.floor(index / 3);
    const y = copy === "top-right" ? Math.floor(index / 3) : matrix.size - 11 + (index % 3);
    return matrix.modules[y]?.[x] ? "1" : "0";
  }).join("");
}

function matrixDigest(matrix: ReturnType<typeof encodeQRCode>): string {
  return createHash("sha256")
    .update(matrix.modules.map((row) => row.map((cell) => (cell ? "1" : "0")).join("")).join("\n"))
    .digest("hex");
}

function unpackScaledMatrix(
  lines: readonly string[],
  size: number,
  quietZone: number,
  scale: number,
): readonly (readonly boolean[])[] {
  return Array.from({ length: size }, (outerIndex, moduleY) =>
    Array.from({ length: size }, (innerIndex, moduleX) => {
      const rasterY = (moduleY + quietZone) * scale;
      const rasterX = (moduleX + quietZone) * scale;
      const glyph = lines[Math.floor(rasterY / 2)]?.[rasterX] ?? " ";
      return rasterY % 2 === 0 ? glyph === "▀" || glyph === "█" : glyph === "▄" || glyph === "█";
    }),
  );
}
