import { describe, expect, it } from "vitest";

import type { NativeTerminalObservation } from "../src/host/index.ts";
import { colorProofHolds, dropColorProof, recordColorProof } from "../src/native-color-proof.ts";

const observation: NativeTerminalObservation = Object.freeze({
  route: "posix",
  columns: 120,
  rows: 40,
  colorDepth: "truecolor",
  inputIsTerminal: true,
  outputIsTerminal: true,
  headless: false,
  hostRoute: "ssh",
  hostRouteGeneration: "3",
  hostRouteEpoch: "7",
  nativeSessionGeneration: "1",
  nativeRouteGeneration: "route-1",
  resizeGeneration: "0",
  graphicsReuploadGeneration: "0",
  renderBackend: "kitty",
  graphicsLossReason: null,
  graphicsProof: "open",
});

describe("remote color proof", () => {
  it("keeps the proven depth while only the probe epoch moves", () => {
    const owner = {};
    recordColorProof(owner, observation);

    expect(colorProofHolds(owner, { ...observation, hostRouteEpoch: "8" })).toBe(true);
    expect(colorProofHolds(owner, { ...observation, graphicsReuploadGeneration: "4" })).toBe(true);
  });

  it("proves again after a resize, a terminal change or a dropped proof", () => {
    const owner = {};
    recordColorProof(owner, observation);

    expect(colorProofHolds(owner, { ...observation, resizeGeneration: "1" })).toBe(false);
    expect(colorProofHolds(owner, { ...observation, columns: 100 })).toBe(false);
    expect(colorProofHolds(owner, { ...observation, hostRouteGeneration: "4" })).toBe(false);
    expect(colorProofHolds(owner, { ...observation, colorDepth: "ansi256" })).toBe(false);
    dropColorProof(owner);
    expect(colorProofHolds(owner, observation)).toBe(false);
  });

  it("holds no proof for an owner that never proved one", () => {
    expect(colorProofHolds({}, observation)).toBe(false);
  });
});
