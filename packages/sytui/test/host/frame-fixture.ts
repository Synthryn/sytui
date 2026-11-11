import type { CellFrame } from "../../src/spec/index.ts";

const HASH = "a".repeat(64);

export function frame(frameId = "1", text = "hi"): CellFrame {
  const spanId = "0";
  return {
    spec: { contractId: "CellFrame", revision: "0.6" },
    frameId,
    sceneRevision: frameId,
    columns: 4,
    rows: 1,
    unicodeProfileHash: HASH,
    themeProfileHash: HASH,
    cursor: null,
    styles: [{ id: "0", foreground: "default", background: "default", attributes: [] }],
    links: [],
    spans: [
      {
        id: spanId,
        row: 0,
        startColumn: 0,
        width: 4,
        text,
        styleId: "0",
        linkId: null,
        semanticOwner: "0",
        hitOwner: null,
        sourceStart: null,
        sourceEnd: null,
      },
    ],
    cells: [
      { kind: "head", spanId },
      { kind: "continuation", spanId, headOffset: 1 },
      { kind: "continuation", spanId, headOffset: 2 },
      { kind: "continuation", spanId, headOffset: 3 },
    ],
    frameHash: HASH,
  };
}
