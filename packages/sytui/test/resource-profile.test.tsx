import { describe, expect, it } from "vitest";
import { DEFAULT_RESOURCE_PROFILE } from "../src/index.ts";
import { createSourceApp } from "../src/host-app.ts";
import { TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { staticSource } from "./support/host-source.ts";

describe("sytui resource profile boundary", () => {
  it("starts with the default resource profile", async () => {
    const app = createSourceApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
        resourceProfile: DEFAULT_RESOURCE_PROFILE,
      },
      source: staticSource(<span>resource</span>),
    });

    await app.start();
    await app.close();

    expect(app.snapshot.framesWritten).toBe(1);
  });
});
