import { describe, expect, it } from "vitest";
import { compileKeymap, formatCanonicalKeySequence } from "../../src/keymap.ts";
import { run } from "../../src/react-app.ts";

const command = (id: string, keys: string | string[]) =>
  ({ id, title: id, source: "application", keys }) as const;

describe("keymap errors", () => {
  it("refuses unknown key names and dash or caret spellings, naming command and key", () => {
    for (const keys of ["ctrl+nosuchkey", "ctrl-k", "C-k", "^k"]) {
      const compiled = compileKeymap([command("app.save", keys)]);
      expect(compiled).toMatchObject({ ok: false, error: { code: "interaction-command-invalid" } });
      expect(compiled).toHaveProperty("error.received.0", "app.save");
      expect(compiled).toHaveProperty("error.received.1", keys);
    }
  });

  it("names both commands that claim one key", () => {
    const compiled = compileKeymap([command("app.save", "ctrl+s"), command("app.sync", "ctrl+s")]);
    expect(compiled).toHaveProperty("error.received", ["app.save", "app.sync", "control+s"]);
  });

  it("allows plus, unbinding and ctrl in object form", () => {
    const compiled = compileKeymap([command("zoom.in", "ctrl+plus"), command("app.quit", [])]);
    expect(compiled).toMatchObject({ ok: true });
    expect(formatCanonicalKeySequence([{ key: "k", modifiers: ["ctrl"] }])).toMatchObject({
      value: { display: "Ctrl+K" },
    });
  });

  it("refuses an option run() does not have", () => {
    const options = { keyMap: [] };
    expect(() => run(null, options as never)).toThrow("run options.keyMap: no such option");
  });
});
