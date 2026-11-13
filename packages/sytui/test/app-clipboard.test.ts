import { describe, expect, it } from "vitest";
import { nativeClipboard } from "../src/app-clipboard.ts";

const STALE = "SYTUI_NAPI_STALE_GENERATION: native terminal control generation is stale";

function clipboardFailing(failures: readonly string[]): {
  readonly write: (text: string) => ReturnType<ReturnType<typeof nativeClipboard>["write"]>;
  readonly calls: () => number;
} {
  let calls = 0;
  const clipboard = nativeClipboard({
    session: {
      writeClipboardText: (): Promise<void> => {
        const failure = failures[calls];
        calls += 1;
        return failure === undefined ? Promise.resolve() : Promise.reject(new Error(failure));
      },
    },
  });
  return { write: (text) => clipboard.write(text), calls: () => calls };
}

describe("nativeClipboard", () => {
  it("writes again when a resize made the first write stale", async () => {
    const clipboard = clipboardFailing([STALE]);
    const receipt = await clipboard.write("copied");
    expect(receipt.ok).toBe(true);
    expect(clipboard.calls()).toBe(2);
  });

  it("gives up with a failure receipt when every attempt is stale", async () => {
    const clipboard = clipboardFailing([STALE, STALE, STALE, STALE]);
    const receipt = await clipboard.write("copied");
    expect(receipt).toMatchObject({ ok: false, code: "SYTUI_CLIPBOARD_WRITE_FAILED" });
    expect(clipboard.calls()).toBe(3);
  });

  it("does not repeat a write refused for another reason", async () => {
    const clipboard = clipboardFailing([
      "SYTUI_NAPI_INVALID_STATE: native session is already disposed",
    ]);
    const receipt = await clipboard.write("copied");
    expect(receipt).toMatchObject({ ok: false, code: "SYTUI_CLIPBOARD_WRITE_FAILED" });
    expect(clipboard.calls()).toBe(1);
  });
});
