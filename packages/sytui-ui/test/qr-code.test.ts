import { describe, expect, it } from "vitest";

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

  it("shows useful text when the symbol cannot fit a narrow terminal", () => {
    const qr = QRCode({ content: "https://sytui.dev", columns: 20, fallbackContent: "Resize" });

    expect(childAt(qr, 0)).toMatchObject({ kind: "text", props: { text: "Resize" } });
    expect(qr.props.semantics).toMatchObject({ role: "region", name: "QR code", value: "Resize" });
  });
});
