// `capture` and the pixel helper against the built native package, on the Kitty route.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { screenIsFinal } from "../src/settled.ts";
import {
  capture,
  diffPixels,
  pixelGolden,
  type CapturedScreen,
  type CaptureSession,
} from "../src/testing-pixels.ts";
import { waitFor } from "../src/testing-wait.ts";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const APP = new URL("./fixtures/capture-app.ts", import.meta.url);
const { nodePty } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const PTY = nodePty === null ? {} : { pty: nodePty };

const textOf = (screen: CapturedScreen): string =>
  screen.cells.map((line) => line.map((cell) => cell.text).join("")).join("\n");

describe.skipIf(nodePty === null || process.platform === "win32")("capture", () => {
  let directory: string;
  let session: CaptureSession;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "sytui-capture-test-"));
    session = await capture(APP, {
      columns: 30,
      rows: 6,
      cell: { width: 10, height: 20 },
      nodeArguments: ["--import", "tsx"],
      env: { SYTUI_TEST_SIGNAL_FILE: join(directory, "signal") },
      ...PTY,
    });
  });
  afterAll(async () => {
    await session?.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("shows the pictures and cells of the settled frame", () => {
    const screen = session.screen();
    expect([screen.columns, screen.rows, screen.cellWidth, screen.cellHeight]).toEqual([
      30, 6, 10, 20,
    ]);
    expect(screen.images.length).toBeGreaterThan(0);
    for (const image of screen.images) {
      expect(image.rgba).toHaveLength(image.sourceWidth * image.sourceHeight * 4);
    }
    expect(textOf(screen)).toContain("count 0");
    const svg = session.renderToSvg();
    expect(svg).toContain('width="300" height="120"');
    expect(svg).toContain('href="data:image/png;base64,');
    expect(svg).toContain(">c</text>");
  });

  it("writes the settled line to the descriptor the application was given", async () => {
    await waitFor(async () => {
      expect(await readFile(join(directory, "signal"), "utf8")).toBe("settled\n");
    });
  });

  it("reports exactly the cells a change touched", async () => {
    const before = pixelGolden(session.screen());
    await session.settled();
    expect(diffPixels(pixelGolden(session.screen()), before)).toEqual([]);

    await session.input("\r");
    expect(textOf(session.screen())).toContain("count 1");
    const changed = diffPixels(pixelGolden(session.screen()), before);
    const row = before.cells.findIndex((line) => line[0]?.startsWith("c|"));
    expect(changed).toEqual([expect.objectContaining({ column: 6, row, differs: "cell" })]);
  });

  it("follows a new terminal size", async () => {
    await session.resize(24, 5);
    const screen = session.screen();
    expect([screen.columns, screen.rows]).toEqual([24, 5]);
    expect(textOf(screen)).toContain("count");
  });
});

describe.skipIf(nodePty === null || process.platform === "win32")(
  "capture of a failing app",
  () => {
    it("rejects with why the application failed", async () => {
      await expect(
        capture(new URL("./fixtures/capture-failing-app.ts", import.meta.url), {
          nodeArguments: ["--import", "tsx"],
          ...PTY,
        }),
      ).rejects.toThrow(/invalid theme variable name: "primary"/u);
    });
  },
);

describe("diffPixels", () => {
  it("refuses screens of different sizes", () => {
    const golden = { columns: 1, rows: 1, cellWidth: 8, cellHeight: 16, cells: [], pixels: [] };
    expect(() => diffPixels(golden, { ...golden, columns: 2 })).toThrow(/columns is 1, not 2/u);
  });
});

describe("screenIsFinal", () => {
  const painted = {
    graphicsProof: "open",
    renderBackend: "kitty",
    paintedBackend: "kitty",
    graphicsReuploadGeneration: "0",
    paintedReuploadGeneration: "0",
    picturesPending: false,
  } as const;
  const observed = (
    change: Partial<Parameters<typeof screenIsFinal>[0]>,
  ): Parameters<typeof screenIsFinal>[0] => ({ ...painted, ...change });

  it("holds until the choice is made, the screen is painted and no upload is owed", () => {
    expect(screenIsFinal(observed({}))).toBe(true);
    expect(
      screenIsFinal(
        observed({ graphicsProof: "cells", renderBackend: "cell", paintedBackend: "cell" }),
      ),
    ).toBe(true);
    const unfinished: Parameters<typeof observed>[0][] = [
      { graphicsProof: "holding" },
      { graphicsProof: "pending", renderBackend: "cell", paintedBackend: "cell" },
      { paintedBackend: null },
      { graphicsReuploadGeneration: "1" },
      { picturesPending: true },
    ];
    for (const change of unfinished) {
      expect(screenIsFinal(observed(change)), JSON.stringify(change)).toBe(false);
    }
  });
});
