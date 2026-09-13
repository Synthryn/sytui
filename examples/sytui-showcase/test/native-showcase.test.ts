import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SytuiInputStream, SytuiOutputStream, UIActionContext } from "sytui";
import {
  createShowcaseApp,
  SHOWCASE_LIGHT_THEME,
  SHOWCASE_NO_COLOR_THEME,
  SHOWCASE_THEME,
} from "../src/index.ts";

const NATIVE_START_GOLDEN_SHA256 =
  "97f25d6af4eeb4aee3f778cbffb85344fcb718f5f0aaeba0e50a679b91b56d14";
const NATIVE_ENVIRONMENT = Object.freeze({
  inputIsTTY: true,
  noColor: false,
  outputIsTTY: true,
  platform: "linux" as const,
  rawModeAvailable: true,
  term: "xterm-256color",
});

describe("SyTUI showcase native facade", () => {
  const ambientNoColor = process.env.NO_COLOR;
  const ambientColorTerm = process.env.COLORTERM;

  beforeAll(() => {
    delete process.env.NO_COLOR;
    delete process.env.COLORTERM;
  });

  afterAll(() => {
    if (ambientNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = ambientNoColor;
    if (ambientColorTerm === undefined) delete process.env.COLORTERM;
    else process.env.COLORTERM = ambientColorTerm;
  });

  it("runs the catalogue, Unicode editor, diagnostics, narrow route, and error preview natively", async () => {
    const output = new CaptureOutput();
    const showcase = createShowcaseApp({
      advanced: {
        environment: NATIVE_ENVIRONMENT,
        input: new NativeInput(),
        output,
      },
      theme: SHOWCASE_THEME,
    });
    try {
      await expect(showcase.app.start()).resolves.toMatchObject({ state: "active" });
      expect(showcase.app.snapshot).toMatchObject({
        frameId: "1",
        framesWritten: 1,
        state: "active",
      });
      const initialOutput = output.bytes;
      expect(initialOutput.byteLength).toBeGreaterThan(0);
      expect(sha256(initialOutput)).toBe(NATIVE_START_GOLDEN_SHA256);

      const accessibility = showcase.app.interaction.artifacts?.accessibility;
      expect(accessibility?.nodes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "theme modes", role: "region" }),
          expect.objectContaining({ name: "failure preview", role: "status" }),
        ]),
      );
      expect(showcase.app.interaction.artifacts?.hitRegions.length).toBeGreaterThan(0);

      await invokeAction(showcase, "showcase.editor.ime.start");
      await invokeAction(showcase, "showcase.editor.ime.update");
      await invokeAction(showcase, "showcase.editor.ime.end");
      await showcase.app.whenIdle();
      expect(showcase.model.controllers.editor.snapshot.value).toContain("かな文字");

      const resize = await showcase.app.interaction.dispatchAsync({
        columns: 20,
        rows: 16,
        routeGeneration: "1",
        type: "resize",
      });
      expect(resize).toMatchObject({ ok: true });
      await showcase.app.whenIdle();
      expect(showcase.app.snapshot.state).toBe("active");
      expect(showcase.app.snapshot.framesWritten).toBeGreaterThan(1);
      expect(showcase.app.lastError).toBeNull();
      expect(output.bytes.byteLength).toBeGreaterThan(initialOutput.byteLength);
    } finally {
      await showcase.close();
    }
  });

  it("writes only the corrected frame for one overlay transition", async () => {
    const output = new CaptureOutput();
    const showcase = createShowcaseApp({
      advanced: {
        environment: NATIVE_ENVIRONMENT,
        input: new NativeInput(),
        output,
      },
      theme: SHOWCASE_THEME,
    });
    try {
      await showcase.app.start();
      const writesBeforeTransition = output.writeCount;
      await invokeAction(showcase, "showcase.sample-dialog.open");
      await showcase.app.whenIdle();

      expect(output.writeCount - writesBeforeTransition).toBe(1);
    } finally {
      await showcase.close();
    }
  });

  it("closes on an alternate-layout Ctrl-C without invoking onKey", async () => {
    const input = new NativeInput();
    const output = new CaptureOutput();
    let keyCalls = 0;
    const showcase = createShowcaseApp({
      advanced: {
        environment: NATIVE_ENVIRONMENT,
        input,
        output,
      },
      interactionOptions: {
        onKey: () => {
          keyCalls += 1;
        },
      },
    });
    try {
      const running = showcase.app.run();
      await waitForDataListener(input);
      input.emit("data", Buffer.from("\u001b[1103::99;5u"));
      await expect(running).resolves.toMatchObject({ outcome: "closed" });
      expect(keyCalls).toBe(0);
    } finally {
      await showcase.close();
    }
  });

  it("keeps dark, light, and no-color themes on the same native lifecycle", async () => {
    const captures: string[] = [];
    const themes = [
      { theme: SHOWCASE_THEME, styleEnvironment: undefined },
      { theme: SHOWCASE_LIGHT_THEME, styleEnvironment: undefined },
      {
        theme: SHOWCASE_NO_COLOR_THEME,
        styleEnvironment: { ascii: true, colorDepth: "monochrome" as const, noColor: true },
      },
    ];
    for (const entry of themes) {
      const output = new CaptureOutput();
      const showcase = createShowcaseApp({
        advanced: {
          environment: NATIVE_ENVIRONMENT,
          input: new NativeInput(),
          output,
        },
        styleEnvironment: entry.styleEnvironment,
        theme: entry.theme,
      });
      try {
        await showcase.app.start();
        expect(showcase.app.snapshot.state).toBe("active");
        expect(showcase.app.snapshot.frameId).not.toBeNull();
        captures.push(sha256(output.bytes));
      } finally {
        await showcase.close();
      }
    }
    expect(new Set(captures).size).toBe(themes.length);
  });
});

async function invokeAction(
  showcase: ReturnType<typeof createShowcaseApp>,
  commandId: string,
): Promise<void> {
  const action = showcase.model.actions[commandId];
  if (action === undefined) throw new Error(`missing showcase action ${commandId}`);
  const context: UIActionContext = {
    actionId: commandId,
    commandId,
    inputRoute: "programmatic",
    nodeId: "native-showcase-test",
  };
  await action(context);
}

async function waitForDataListener(input: NativeInput): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (input.listenerCount("data") > 0) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("native showcase input listener was not attached");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

class NativeInput extends EventEmitter implements SytuiInputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 32;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

class CaptureOutput extends EventEmitter implements SytuiOutputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 32;
  #chunks: Uint8Array[] = [];

  get bytes(): Uint8Array {
    const length = this.#chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of this.#chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  get writeCount(): number {
    return this.#chunks.length;
  }

  write(bytes: Uint8Array): boolean {
    this.#chunks.push(new Uint8Array(bytes));
    return true;
  }
}
