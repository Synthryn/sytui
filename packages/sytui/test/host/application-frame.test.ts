import { describe, expect, it } from "vitest";
import { applicationFrameRemedy } from "../../src/host/application-frame.ts";

/** An error whose stack is exactly the given message followed by the given frames. */
function failed(message: string, ...frames: string[]): Error {
  const error = new Error(message);
  error.stack = `Error: ${message}\n${frames.join("\n")}`;
  return error;
}

describe("application frame remedy", () => {
  it("does not take a file from the message", () => {
    const error = failed(
      "remote failed:\n    at x (/srv/other-tool.py:12:3)",
      "    at send (/app/chat.tsx:81:5)",
    );
    expect(applicationFrameRemedy(error)).toBe("see chat.tsx:81");
  });

  it("names a file URL as it is on disk, and keeps a malformed escape", () => {
    expect(applicationFrameRemedy(failed("x", "    at file:///a/my%20app.mjs:4:1"))).toBe(
      "see my app.mjs:4",
    );
    expect(applicationFrameRemedy(failed("x", "    at file:///a/100%.mjs:2:1"))).toBe(
      "see 100%.mjs:2",
    );
  });

  it("reads Windows frames, skipping dependencies spelled with backslashes", () => {
    const error = failed(
      "x",
      "    at dep (C:\\app\\node_modules\\dep\\index.js:1:1)",
      "    at send (C:\\app\\chat.tsx:81:5)",
    );
    expect(applicationFrameRemedy(error)).toBe("see chat.tsx:81");
  });
});
