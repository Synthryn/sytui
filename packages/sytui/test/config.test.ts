import { mkdirSync, readFileSync, realpathSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineConfig, run, type SytuiConfig } from "../src/index.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { discoverConfigFile, findProjectRoot, loadConfigFile } from "../src/config/load.ts";
import { configFromEnvironment, localeFromSystem, resolveConfig } from "../src/config/resolve.ts";
import { validateConfig, validateConfigArgument } from "../src/config/validate.ts";
import { logSetting } from "../src/env/env.ts";

const directories: string[] = [];
function project(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "sytui-config-"));
  directories.push(root);
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), contents);
  }
  return root;
}
function cleanup(): void {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
}

function runProject(files: Record<string, string>, options: object = {}) {
  const root = project({ "package.json": "{}", "main.js": "", ...files });
  vi.spyOn(process, "argv", "get").mockReturnValue(["node", join(root, "main.js")]);
  const input = new TestInput();
  const output = new TestOutput();
  const committed = Promise.withResolvers<void>();
  const handle = run(createElement("text", null, "hi"), {
    advanced: appOptions(input, output).advanced ?? {},
    onCommitted: () => committed.resolve(),
    ...options,
  });
  return { root, handle, committed: committed.promise };
}

const printed = (output: TestOutput) => Buffer.from(output.bytes).toString("utf8");

function startObserved(output: TestOutput, onCommitted: () => void) {
  return run(createElement("text", null, "painted"), {
    id: "when-idle",
    advanced: appOptions(new TestInput(), output).advanced ?? {},
    onCommitted,
  });
}

function startApp(root: string, id: string, text: string, frameBudgetMs: number) {
  const output = new TestOutput();
  const committed = Promise.withResolvers<void>();
  const handle = run(createElement("text", null, text), {
    id,
    onCommitted: () => committed.resolve(),
    advanced: appOptions(new TestInput(), output).advanced ?? {},
    frameBudgetMs,
    logging: { level: "trace", file: join(root, `${text}.jsonl`) },
  });
  // The commit is reported before its frame is written; `whenIdle` covers the write.
  return { handle, output, painted: committed.promise.then(() => handle.whenIdle()) };
}

describe("config", () => {
  afterEach(cleanup);

  describe("precedence", () => {
    const argument: SytuiConfig = {
      frameBudgetMs: 1,
      logging: { level: "error" },
      renderer: "cell",
    };
    const env = configFromEnvironment({
      SYTUI_LOG: "warn",
      SYTUI_RENDERER: "kitty",
    });
    const file: SytuiConfig = {
      frameBudgetMs: 3,
      logging: { level: "info", file: "/tmp/file.log" },
      renderer: "auto",
    };

    it("argument beats env, file and defaults", () => {
      const resolved = resolveConfig({ argument, env, file });
      expect(resolved.logging.level).toBe("error");
      expect(resolved.renderer).toBe("cell");
      expect(resolved.frameBudgetMs).toBe(1);
    });
    it("env beats file and defaults", () => {
      const resolved = resolveConfig({ env, file });
      expect(resolved.logging.level).toBe("warn");
      expect(resolved.renderer).toBe("kitty");
      expect(resolved.logging.file).toBe("/tmp/file.log");
    });
    it("text: argument beats file; pixel is the default", () => {
      expect(resolveConfig({ argument: { text: "terminal" }, file: { text: "pixel" } }).text).toBe(
        "terminal",
      );
      expect(resolveConfig({ file: { text: "terminal" } }).text).toBe("terminal");
      expect(resolveConfig({}).text).toBe("pixel");
    });
    it("file beats defaults", () => {
      const resolved = resolveConfig({ file });
      expect(resolved.logging).toEqual({
        level: "info",
        file: "/tmp/file.log",
      });
      expect(resolved.frameBudgetMs).toBe(3);
    });
    it("defaults apply when nothing is set", () => {
      expect(resolveConfig({})).toEqual({
        logging: { level: "off" },
        profile: { enabled: false, budgetMs: 16, overlayKey: "f12" },
        strictUtilities: false,
        renderer: "auto",
        text: "pixel",
        layout: "cells",
        frameBudgetMs: 16,
        mouse: "auto",
        locale: "en-US",
        colorScheme: "auto",
        copyOnSelect: "auto",
        copyHosts: ["rex", "herdr"],
        notifications: "auto",
        bell: true,
        openLinks: true,
        hyperlinks: "auto",
      });
    });
    it("parses the environment one-offs", () => {
      expect(configFromEnvironment({ SYTUI_LOG: "debug,file=/tmp/x.log" }).logging).toEqual({
        level: "debug",
        file: "/tmp/x.log",
      });
      expect(configFromEnvironment({ SYTUI_PROFILE: "1" }).profile).toEqual({
        enabled: true,
      });
      expect(configFromEnvironment({ SYTUI_PROFILE: "off" }).profile).toEqual({
        enabled: false,
      });
      expect(configFromEnvironment({ SYTUI_PROFILE: "8" }).profile).toEqual({
        enabled: true,
        budgetMs: 8,
      });
      expect(configFromEnvironment({})).toEqual({});
    });
    it("SYTUI_SCREEN_READER selects the cell renderer over SYTUI_RENDERER", () => {
      const both = { SYTUI_SCREEN_READER: "1", SYTUI_RENDERER: "kitty" };
      expect(configFromEnvironment(both).renderer).toBe("cell");
    });
    it("NO_COLOR selects the cell renderer unless SYTUI_RENDERER or run() says otherwise", () => {
      expect(configFromEnvironment({ NO_COLOR: "1" }).renderer).toBe("cell");
      expect(configFromEnvironment({ NO_COLOR: "" }).renderer).toBeUndefined();
      expect(configFromEnvironment({ NO_COLOR: "1", SYTUI_RENDERER: "kitty" }).renderer).toBe(
        "kitty",
      );
      const noColor = configFromEnvironment({ NO_COLOR: "1" });
      expect(resolveConfig({ argument: { renderer: "kitty" }, env: noColor }).renderer).toBe(
        "kitty",
      );
    });
    it("SYTUI_TEXT picks the text font below run() and above the file", () => {
      const layer = configFromEnvironment({ SYTUI_TEXT: "terminal" });
      expect(resolveConfig({ env: layer, file: { text: "pixel" } }).text).toBe("terminal");
      expect(resolveConfig({ argument: { text: "pixel" }, env: layer }).text).toBe("pixel");
      expect(configFromEnvironment({ SYTUI_TEXT: "" }).text).toBeUndefined();
    });
    it("SYTUI_LAYOUT picks the layout grid below run() and above the file", () => {
      const layer = configFromEnvironment({ SYTUI_LAYOUT: "pixels" });
      expect(resolveConfig({ env: layer, file: { layout: "cells" } }).layout).toBe("pixels");
      expect(resolveConfig({ argument: { layout: "cells" }, env: layer }).layout).toBe("cells");
      expect(configFromEnvironment({ SYTUI_LAYOUT: "" }).layout).toBeUndefined();
    });
    it("rejects malformed environment values", () => {
      expect(() => configFromEnvironment({ SYTUI_TEXT: "serif" })).toThrow(/SYTUI_TEXT/u);
      expect(() => configFromEnvironment({ SYTUI_LAYOUT: "grid" })).toThrow(
        /SYTUI_LAYOUT: expected one of "cells", "pixels"/u,
      );
      expect(() => configFromEnvironment({ SYTUI_LOG: "loud" })).toThrow(/SYTUI_LOG: expected/u);
      expect(() => configFromEnvironment({ SYTUI_PROFILE: "fast" })).toThrow(/SYTUI_PROFILE/u);
      expect(() => configFromEnvironment({ SYTUI_RENDERER: "gpu" })).toThrow(/SYTUI_RENDERER/u);
      expect(() => configFromEnvironment({ SYTUI_LOCALE: "not a tag" })).toThrow(/SYTUI_LOCALE/u);
    });
  });

  describe("locale", () => {
    it("reads the terminal environment as a BCP 47 tag, LC_ALL first", () => {
      expect(localeFromSystem({ LANG: "de_DE.UTF-8" })).toBe("de-DE");
      expect(localeFromSystem({ LC_ALL: "fr_CA.UTF-8", LANG: "de_DE.UTF-8" })).toBe("fr-CA");
      expect(localeFromSystem({ LANG: "ar_EG@calendar=islamic" })).toBe("ar-EG");
      expect(localeFromSystem({ LC_ALL: "C", LANG: "de_DE.UTF-8" })).toBeUndefined();
      expect(localeFromSystem({ LANG: "POSIX" })).toBeUndefined();
      expect(localeFromSystem({ LANG: "" })).toBeUndefined();
      expect(localeFromSystem({ LANG: "sr_RS.UTF-8@latin" })).toBe("sr-Latn-RS");
      expect(localeFromSystem({}, () => "de-AT")).toBe("de-AT");
      expect(localeFromSystem({ LANG: "C" }, () => "de-AT")).toBeUndefined();
      expect(configFromEnvironment({ SYTUI_LOCALE: "fr_FR" }).locale).toBe("fr-FR");
    });
    it("takes argument, then SYTUI_LOCALE, then file, then the system, then en-US", () => {
      const env = configFromEnvironment({ SYTUI_LOCALE: "fr-FR" });
      expect(resolveConfig({ argument: { locale: "ja-JP" }, env, system: "de-DE" }).locale).toBe(
        "ja-JP",
      );
      expect(resolveConfig({ env, file: { locale: "es-ES" }, system: "de-DE" }).locale).toBe(
        "fr-FR",
      );
      expect(resolveConfig({ file: { locale: "es-ES" }, system: "de-DE" }).locale).toBe("es-ES");
      expect(resolveConfig({ system: "de-DE" }).locale).toBe("de-DE");
      expect(resolveConfig({}).locale).toBe("en-US");
    });
    it("rejects an invalid tag with its key path", () => {
      expect(() => validateConfig({ locale: "x y" })).toThrow(
        /^config\.locale: expected a BCP 47/u,
      );
    });
  });

  describe("validation", () => {
    const cases: ReadonlyArray<readonly [unknown, RegExp]> = [
      [{ profile: { budgetMs: -1 } }, /^config\.profile\.budgetMs: expected a positive number/u],
      [{ profile: { budgetMs: "9" } }, /^config\.profile\.budgetMs: expected a positive number/u],
      [{ profile: { enabled: 1 } }, /^config\.profile\.enabled: expected a boolean/u],
      [{ profile: { overlayKey: "ctrl+" } }, /^config\.profile\.overlayKey: expected a valid key/u],
      [{ logging: { level: "loud" } }, /^config\.logging\.level: expected one of/u],
      [{ logging: { file: "" } }, /^config\.logging\.file: expected a non-empty string/u],
      [{ renderer: "gpu" }, /^config\.renderer: expected one of "auto", "kitty", "cell"/u],
      [{ text: "sans" }, /^config\.text: expected one of "pixel", "terminal"/u],
      [{ colorDepth: "16m" }, /^config\.colorDepth: expected one of/u],
      [{ frameBudgetMs: 0 }, /^config\.frameBudgetMs: expected a positive number/u],
      [{ mouse: true }, /^config\.mouse: expected one of/u],
      [{ strictUtilities: "yes" }, /^config\.strictUtilities: expected a boolean/u],
      [{ theme: 3 }, /^config\.theme: expected a theme object/u],
      [{ colour: "x" }, /^config\.colour: unknown setting/u],
      [{ profile: { budget: 1 } }, /^config\.profile\.budget: unknown setting/u],
      [null, /^config: expected an object/u],
    ];
    it.each(cases)("rejects %j with a key path", (value, message) => {
      expect(() => validateConfig(value)).toThrow(message);
    });
    it("accepts a full config and defineConfig is the identity", () => {
      const config = defineConfig({
        logging: { level: "debug", file: "/tmp/a" },
        profile: { enabled: true, budgetMs: 8, overlayKey: "ctrl+p" },
        strictUtilities: true,
        renderer: "kitty",
        colorDepth: "truecolor",
        frameBudgetMs: 8,
        mouse: "capture",
      });
      expect(validateConfig(config)).toEqual(config);
    });
    it("validates only the config keys of run options", () => {
      expect(validateConfigArgument({ actions: {}, renderer: "cell" })).toEqual({
        renderer: "cell",
      });
      expect(() => validateConfigArgument({ frameBudgetMs: -2 })).toThrow(
        /^run options\.frameBudgetMs: expected a positive number/u,
      );
    });
  });

  describe("discovery and loading", () => {
    it("finds the nearest package.json directory of the entry, else none", () => {
      const root = project({ "package.json": "{}", "src/deep/main.js": "" });
      expect(findProjectRoot(join(root, "src/deep/main.js"), "/")).toBe(realpathSync(root));
      const bare = project({ "main.js": "" });
      expect(findProjectRoot(join(bare, "main.js"), bare)).toBeNull();
      expect(findProjectRoot(undefined, bare)).toBeNull();
    });
    it("discovers the config next to the entry's package.json, preferring .ts over .mjs", () => {
      const root = project({
        "package.json": "{}",
        "src/main.js": "",
        "sytui.config.mjs": "export default {}",
        "sytui.config.ts": "export default {}",
      });
      expect(discoverConfigFile({ entry: join(root, "src/main.js") })).toMatch(
        /sytui\.config\.ts$/u,
      );
    });
    it("never takes a config from the working directory", () => {
      const hostile = project({ "package.json": "{}", "sytui.config.js": "export default {}" });
      const bare = project({ "main.js": "" });
      expect(discoverConfigFile({ entry: join(bare, "main.js"), cwd: hostile })).toBeNull();
      expect(discoverConfigFile({ cwd: hostile })).toBeNull();
      const untitled = project({ "sytui.config.js": "export default {}" });
      expect(discoverConfigFile({ entry: join(bare, "main.js"), cwd: untitled })).toBeNull();
    });
    it("loads and validates .mjs, .js and .ts config files", async () => {
      const root = project({
        "a/sytui.config.mjs": "export default { renderer: 'cell', logging: { level: 'warn' } };",
        "b/sytui.config.mts":
          "const budget: number = 4;\nexport default { frameBudgetMs: budget, strictUtilities: true };",
      });
      await expect(loadConfigFile(join(root, "a/sytui.config.mjs"))).resolves.toEqual({
        renderer: "cell",
        logging: { level: "warn" },
      });
      await expect(loadConfigFile(join(root, "b/sytui.config.mts"))).resolves.toEqual({
        frameBudgetMs: 4,
        strictUtilities: true,
      });
    });
    it("names the file in validation, missing-default and syntax failures", async () => {
      const root = project({
        "bad/sytui.config.mjs": "export default { profile: { budgetMs: 0 } };",
        "none/sytui.config.mjs": "export const x = 1;",
        "broken/sytui.config.mjs": "export default {",
      });
      await expect(loadConfigFile(join(root, "bad/sytui.config.mjs"))).rejects.toThrow(
        /sytui\.config\.mjs: config\.profile\.budgetMs: expected a positive number/u,
      );
      await expect(loadConfigFile(join(root, "none/sytui.config.mjs"))).rejects.toThrow(
        /expected a default export/u,
      );
      await expect(loadConfigFile(join(root, "broken/sytui.config.mjs"))).rejects.toMatchObject({
        code: "SYTUI_CONFIG_LOAD_FAILED",
      });
    });
  });

  describe("mistakes an author can make", () => {
    it("asks to await a promise instead of reading it as an empty config", async () => {
      const root = project({
        "sytui.config.mjs": "export default Promise.resolve({ renderer: 'cell' });",
      });
      await expect(loadConfigFile(join(root, "sytui.config.mjs"))).rejects.toThrow(
        /await it first/u,
      );
      expect(() => validateConfig({ theme: Promise.resolve({}) })).toThrow(/await it first/u);
    });

    it("points at the variable when a SYTUI_ setting is wrong", () => {
      expect(() => configFromEnvironment({ SYTUI_TEXT: "serif" })).toThrow(
        expect.objectContaining({ remedy: "correct or unset the SYTUI_TEXT environment variable" }),
      );
    });

    it("warns about a config file whose name is not read", () => {
      const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
      const root = project({ "package.json": "{}", "main.js": "", "sytui.config.json": "{}" });
      expect(discoverConfigFile({ entry: join(root, "main.js") })).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/sytui\.config\.json is not read/u));
      warn.mockRestore();
    });
  });

  describe("run()", () => {
    it("generates an app id when none is given", async () => {
      const { handle } = runProject({});
      expect(handle.id).toMatch(/^[0-9a-f-]{36}$/u);
      handle.exit();
      await handle.waitUntilExit().catch(() => undefined);
    });

    it("whenIdle resolves once the first frame is painted", async () => {
      const output = new TestOutput();
      const committed = Promise.withResolvers<void>();
      const handle = startObserved(output, () => committed.resolve());
      // The commit is reported before its frame is written; the wait starts outside that callback.
      await committed.promise;
      expect(printed(output)).not.toContain("painted");
      await handle.whenIdle();
      expect(printed(output)).toContain("painted");
      handle.exit();
      await handle.waitUntilExit();
      await expect(handle.whenIdle()).resolves.toBeUndefined();
    });

    it("runs two apps in one process without cross-talk", async () => {
      vi.stubEnv("SYTUI_LOG", "");
      const root = project({ "package.json": "{}", "main.js": "" });
      const first = startApp(root, "first", "alpha", 5);
      const second = startApp(root, "second", "beta", 7);
      expect(first.handle.id).toBe("first");
      expect(second.handle.id).toBe("second");
      expect(() => startApp(root, "first", "gamma", 1)).toThrow(/already running/u);
      expect((await first.handle.config).frameBudgetMs).toBe(5);
      expect((await second.handle.config).frameBudgetMs).toBe(7);
      await Promise.all([first.painted, second.painted]);
      expect(printed(first.output)).toContain("alpha");
      expect(printed(second.output)).toContain("beta");
      expect(printed(first.output)).not.toContain("beta");
      expect(printed(second.output)).not.toContain("alpha");
      expect(logSetting()).toBe(`trace,file=${join(root, "alpha.jsonl")}`);
      first.handle.exit();
      await first.handle.waitUntilExit();
      expect(logSetting()).toBe(`trace,file=${join(root, "beta.jsonl")}`);
      second.handle.exit();
      await second.handle.waitUntilExit();
      expect(logSetting()).toBe("");
    });

    it("applies the project file and restores SYTUI_LOG afterwards", async () => {
      const log = join(project({}), "events.jsonl");
      vi.stubEnv("SYTUI_LOG", "");
      const { handle, committed } = runProject({
        "sytui.config.mjs": `export default { logging: { level: "trace", file: ${JSON.stringify(log)} } };`,
      });
      await committed;
      expect(logSetting()).toBe(`trace,file=${log}`);
      handle.exit();
      await handle.waitUntilExit();
      expect(logSetting()).toBe("");
      expect(readFileSync(log, "utf8")).toMatch(/"level":"/u);
    });

    it("lets the environment override the file and reports an invalid file", async () => {
      vi.stubEnv("SYTUI_LOG", "off");
      const { handle: bad } = runProject({
        "sytui.config.mjs": "export default { frameBudgetMs: -1 };",
      });
      await expect(bad.waitUntilExit()).rejects.toThrow(
        /config\.frameBudgetMs: expected a positive number/u,
      );
    });

    it("rejects an invalid run argument", async () => {
      const { handle } = runProject({}, { renderer: "gpu" });
      await expect(handle.waitUntilExit()).rejects.toThrow(
        /run options\.renderer: expected one of/u,
      );
    });
  });
});
