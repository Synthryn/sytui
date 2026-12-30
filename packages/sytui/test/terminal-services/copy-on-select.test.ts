import { describe, expect, it } from "vitest";
import { createCapabilityInspection, type DrawnRoute } from "../../src/capabilities.ts";
import { CapabilityLedger } from "../../src/host/capability.ts";
import { TextSelectionController } from "../../src/controllers/text-selection.ts";
import { copiesOnSelect, installCopyOnSelect } from "../../src/terminal-services/copy-on-select.ts";
import { UNAVAILABLE_CLIPBOARD } from "../../src/terminal-services/clipboard.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import { resolveConfig } from "../../src/config/resolve.ts";
import { validateConfig } from "../../src/config/validate.ts";

const detect = (environment: Record<string, string>) => detectEnvironment({ environment });

const REX = { REX_SESSION: "s", REX_PANE: "p" };

/** The environment of a running app whose terminal calls itself `version` and that draws on `drawn.route`. */
function running(version: string, drawn: { route: DrawnRoute }, environment = REX) {
  const ledger = new CapabilityLedger({ route: "direct", routeGeneration: "1", epoch: "1" });
  const replies = {
    version,
    keyboardProtocol: true,
    primaryAttributes: "62;22",
    secondaryAttributes: null,
    graphicsAttributes: null,
    colorScheme: null,
  };
  const capabilities = createCapabilityInspection(
    ledger,
    undefined,
    undefined,
    () => replies,
    () => drawn.route,
  );
  return () => detectEnvironment({ environment, capabilities });
}

describe("copyOnSelect policy", () => {
  it("defaults to auto with rex and herdr as the hosts that copy", () => {
    const config = resolveConfig({});
    expect(config.copyOnSelect).toBe("auto");
    expect(config.copyHosts).toEqual(["rex", "herdr"]);
  });

  it.each([
    [{}, true],
    [{ TERM_PROGRAM: "ghostty" }, true],
    [{ TMUX: "x" }, true],
    [{ REX_SESSION: "s" }, false],
    [{ HERDR_PANE_ID: "p" }, false],
    [{ ZELLIJ: "0" }, true],
    [{ STY: "1" }, true],
    [{ CMUX_SURFACE_ID: "s" }, true],
  ])("auto in %j copies: %s", (environment, copies) => {
    expect(copiesOnSelect(resolveConfig({}), detect(environment))).toBe(copies);
  });

  it("true and false decide outright, whatever the host", () => {
    expect(
      copiesOnSelect(
        resolveConfig({ argument: { copyOnSelect: true } }),
        detect({ REX_SESSION: "s" }),
      ),
    ).toBe(true);
    expect(copiesOnSelect(resolveConfig({ argument: { copyOnSelect: false } }), detect({}))).toBe(
      false,
    );
  });

  it("auto copies in a host that copies itself while text is drawn as pictures, and only then", () => {
    const drawn: { route: DrawnRoute } = { route: "cells" };
    const environment = running("rex 1.0.1", drawn);
    const config = resolveConfig({});
    expect(copiesOnSelect(config, environment())).toBe(false);
    drawn.route = "pixels";
    expect(copiesOnSelect(config, environment())).toBe(true);
    expect(copiesOnSelect({ ...config, text: "terminal" }, environment())).toBe(false);
    expect(copiesOnSelect({ ...config, copyOnSelect: false }, environment())).toBe(false);
    drawn.route = "cells";
    expect(copiesOnSelect(config, environment())).toBe(false);
  });

  it("auto copies in a terminal that only inherited the host's variables", () => {
    const environment = running("kitty(0.51.1)", { route: "cells" });
    expect(copiesOnSelect(resolveConfig({}), environment())).toBe(true);
  });

  it("copyHosts changes which hosts auto leaves alone", () => {
    const config = resolveConfig({ argument: { copyHosts: ["zellij"] } });
    expect(copiesOnSelect(config, detect({ ZELLIJ: "0" }))).toBe(false);
    expect(copiesOnSelect(config, detect({ TMUX: "x" }))).toBe(true);
    expect(copiesOnSelect({ ...config, copyHosts: [] }, detect({ TMUX: "x" }))).toBe(true);
  });

  it("rejects an unknown notifications route", () => {
    expect(validateConfig({ notifications: "osc9" })).toEqual({ notifications: "osc9" });
    expect(resolveConfig({ argument: { notifications: "off" } }).notifications).toBe("off");
    expect(() => validateConfig({ notifications: "osc1" })).toThrow(/notifications/u);
  });

  it("rejects unknown copyOnSelect values and copy hosts", () => {
    expect(validateConfig({ copyOnSelect: false, copyHosts: ["screen"] })).toEqual({
      copyOnSelect: false,
      copyHosts: ["screen"],
    });
    expect(() => validateConfig({ copyOnSelect: "maybe" })).toThrow(/copyOnSelect/u);
    expect(() => validateConfig({ copyHosts: ["vim"] })).toThrow(/copyHosts\[0\]/u);
    expect(() => validateConfig({ copyHosts: "tmux" })).toThrow(/copyHosts/u);
  });
});

function selectionFixture() {
  const selection = new TextSelectionController({
    frame: {
      unicodeProfile: "sytui-unicode-17-narrow-v1",
      columns: 5,
      rows: 1,
      spans: "hello".split("").map((text, column) => ({ row: 0, column, width: 1, text })),
    },
  });
  const writes: string[] = [];
  const clipboard = {
    ...UNAVAILABLE_CLIPBOARD,
    write: (text: string) => {
      writes.push(text);
      return Promise.resolve({
        ok: true as const,
        transport: "osc52" as const,
        acceptance: "unconfirmed" as const,
      });
    },
  };
  return { selection, writes, clipboard };
}

describe("installCopyOnSelect", () => {
  it("copies once when a drag ends on a selection, not while it drags", () => {
    const { selection, writes, clipboard } = selectionFixture();
    installCopyOnSelect(selection, clipboard, () => true);
    selection.pointer({ action: "press", button: "primary", column: 0, row: 0 });
    selection.pointer({ action: "move", button: "primary", column: 4, row: 0 });
    expect(writes).toEqual([]);
    selection.pointer({ action: "release", button: "primary", column: 4, row: 0 });
    expect(writes).toEqual(["hello"]);
  });

  it("copies nothing while the policy says a host does it", () => {
    const { selection, writes, clipboard } = selectionFixture();
    let enabled = false;
    installCopyOnSelect(selection, clipboard, () => enabled);
    selection.pointer({ action: "press", button: "primary", column: 0, row: 0 });
    selection.pointer({ action: "move", button: "primary", column: 4, row: 0 });
    selection.pointer({ action: "release", button: "primary", column: 4, row: 0 });
    expect(writes).toEqual([]);
    enabled = true;
    selection.pointer({ action: "press", button: "primary", column: 1, row: 0 });
    selection.pointer({ action: "move", button: "primary", column: 3, row: 0 });
    selection.pointer({ action: "release", button: "primary", column: 3, row: 0 });
    expect(writes).toEqual(["ell"]);
  });

  it("stops listening when the returned function runs", () => {
    const { selection, writes, clipboard } = selectionFixture();
    const stop = installCopyOnSelect(selection, clipboard, () => true);
    stop();
    selection.pointer({ action: "press", button: "primary", column: 0, row: 0 });
    selection.pointer({ action: "move", button: "primary", column: 4, row: 0 });
    selection.pointer({ action: "release", button: "primary", column: 4, row: 0 });
    expect(writes).toEqual([]);
  });
});
