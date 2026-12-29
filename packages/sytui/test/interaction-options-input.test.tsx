import { createElement as h } from "react";
import { describe, expect, it, vi } from "vitest";
import { run } from "../src/index.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";

describe("run() interactionOptions", () => {
  it("calls the plain onPaste of interactionOptions given to run()", async () => {
    const pasted: string[] = [];
    const input = new TestInputStream(40, 10);
    const listening = Promise.withResolvers<void>();
    vi.spyOn(input, "resume").mockImplementation(() => {
      listening.resolve();
      return input;
    });
    const handle = run(h("div", null, "x"), {
      advanced: { input, output: new TestOutputStream(40, 10) },
      interactionOptions: { onPaste: (event) => void pasted.push(event.text) },
    });
    await listening.promise;
    input.feed("\x1b[200~clip\x1b[201~");
    await vi.waitFor(() => expect(pasted).toEqual(["clip"]));
    handle.exit();
    await handle.waitUntilExit();
  });
});
