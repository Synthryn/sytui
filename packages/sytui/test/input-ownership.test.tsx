import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type StdioInputOwnership,
  type SytuiInputStream,
  type SytuiOutputStream,
} from "../src/index.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource } from "./support/frame-producer.ts";

class BorrowedInput extends EventEmitter implements SytuiInputStream {
  readonly columns = 80;
  readonly isTTY = true;
  isRaw = false;
  paused = false;
  pauseCalls = 0;
  resumeCalls = 0;
  readonly rows = 24;
  readonly rawCalls: boolean[] = [];

  isPaused(): boolean {
    return this.paused;
  }

  pause(): this {
    this.pauseCalls += 1;
    this.paused = true;
    return this;
  }

  resume(): this {
    this.resumeCalls += 1;
    this.paused = false;
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 24;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

describe("public stdin ownership", () => {
  beforeEach(() => {
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("TERM", "xterm-256color");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("preserves caller-owned flow through createSourceApp", async () => {
    const input = new BorrowedInput();
    const output = new TestOutput();
    const inputOwnership: StdioInputOwnership = "borrowed";
    const app = createSourceApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        inputOwnership,
        output,
      },
      source: createTestFrameSource({
        initialState: null,
        render: () => <text text="borrowed" />,
      }),
    });

    await app.start();
    await app.close();

    expect(input.resumeCalls).toBe(0);
    expect(input.pauseCalls).toBe(0);
    expect(input.paused).toBe(false);
    expect(input.rawCalls).toEqual([true, false]);
  });
});
