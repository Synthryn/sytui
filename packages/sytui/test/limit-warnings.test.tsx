import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../src/testing.ts";

interface Warning {
  readonly token: string;
  readonly code: string;
  readonly reason: string;
  /** The limitation id: the code of advice, or what a refusal's reason leads with. */
  readonly limit: string | undefined;
}

const LIMIT_ID = /^SYTUI_LIMIT_[A-Z_]+/u;

/** One log record as a `Warning`; anything else the log holds is not about a class. */
function toWarning(line: string): Warning[] {
  const record: unknown = JSON.parse(line);
  if (typeof record !== "object" || record === null) return [];
  const token: unknown = Reflect.get(record, "token");
  const code: unknown = Reflect.get(record, "code");
  const reason: unknown = Reflect.get(record, "reason");
  if (typeof token !== "string" || typeof code !== "string" || typeof reason !== "string")
    return [];
  return [{ token, code, reason, limit: (LIMIT_ID.exec(code) ?? LIMIT_ID.exec(reason))?.[0] }];
}

/** Every class warned about while `classes` render, one element each, as the dev log records it. */
async function warningsFor(
  classes: readonly string[],
  options: { readonly strictUtilities?: boolean } = {},
): Promise<readonly Warning[]> {
  const directory = mkdtempSync(join(tmpdir(), "sytui-limits-"));
  const file = join(directory, "log.jsonl");
  vi.stubEnv("SYTUI_LOG", `warn,file=${file}`);
  try {
    const view = await render(
      h(
        "view",
        { className: "flex flex-col" },
        ...classes.map((className) => h("view", { key: className, className }, h("text", {}, "x"))),
      ),
      options,
    );
    await view.unmount();
    let log = "";
    try {
      log = readFileSync(file, "utf8");
    } catch {
      // Nothing was logged, so the file was never created.
    }
    return log.split("\n").filter(Boolean).flatMap(toWarning);
  } finally {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
}

const EXPECTED: Readonly<Record<string, string>> = {
  "text-shadow-sm": "SYTUI_LIMIT_CELL_SHADOW_TEXT",
  "drop-shadow-md": "SYTUI_LIMIT_DESIGN_SHADOW_DROP",
  "leading-tight": "SYTUI_LIMIT_CELL_TEXT_STYLE",
  "tracking-wide": "SYTUI_LIMIT_CELL_TEXT_STYLE",
  "accent-pink-500": "SYTUI_LIMIT_UNKNOWN_COLOR_UTILITIES",
  "fill-current": "SYTUI_LIMIT_UNKNOWN_COLOR_UTILITIES",
  "text-[5vw]": "SYTUI_LIMIT_ENGINE_FONT_SIZE_UNIT",
  "text-[50%]": "SYTUI_LIMIT_ENGINE_FONT_SIZE_UNIT",
  "blur-sm": "SYTUI_LIMIT_CELL_FILTER",
  "backdrop-blur-md": "SYTUI_LIMIT_CELL_FILTER",
  "mix-blend-multiply": "SYTUI_LIMIT_CELL_BLEND",
  "translate-x-2": "SYTUI_LIMIT_DESIGN_CELL_TRANSFORM",
  "-translate-x-2": "SYTUI_LIMIT_DESIGN_CELL_TRANSFORM",
  "translate-y-1": "SYTUI_LIMIT_DESIGN_CELL_TRANSFORM",
  "scale-105": "SYTUI_LIMIT_DESIGN_CELL_TRANSFORM",
  "animate-[wiggle_1s_ease-in-out_infinite]": "SYTUI_LIMIT_ENGINE_CUSTOM_KEYFRAMES",
  "rotate-45": "SYTUI_LIMIT_ENGINE_TRANSFORM",
  "skew-x-3": "SYTUI_LIMIT_ENGINE_TRANSFORM",
  "columns-2": "SYTUI_LIMIT_ENGINE_WEB_LAYOUT",
  "float-right": "SYTUI_LIMIT_ENGINE_WEB_LAYOUT",
  "object-cover": "SYTUI_LIMIT_ENGINE_WEB_LAYOUT",
  "list-disc": "SYTUI_LIMIT_ENGINE_WEB_LAYOUT",
  "table-fixed": "SYTUI_LIMIT_ENGINE_WEB_LAYOUT",
  "snap-x": "SYTUI_LIMIT_ENGINE_WEB_LAYOUT",
  "sr-only": "SYTUI_LIMIT_ENGINE_WEB_LAYOUT",
  "cursor-pointer": "SYTUI_LIMIT_ENGINE_POINTER_SHAPE",
  "decoration-2": "SYTUI_LIMIT_ENGINE_TEXT_DECORATION",
  "select-none": "SYTUI_LIMIT_DESIGN_WEB_HINT",
  resize: "SYTUI_LIMIT_DESIGN_WEB_HINT",
  "appearance-none": "SYTUI_LIMIT_DESIGN_WEB_HINT",
  "placeholder:text-red-500": "SYTUI_LIMIT_ENGINE_PSEUDO_ELEMENTS",
  "selection:bg-red-500": "SYTUI_LIMIT_ENGINE_PSEUDO_ELEMENTS",
  "nth-3:bg-red-500": "SYTUI_LIMIT_ENGINE_NTH_CHILD",
  "starting:opacity-0": "SYTUI_LIMIT_ENGINE_MOTION_STARTING",
  "transition-discrete": "SYTUI_LIMIT_ENGINE_TRANSITION_BEHAVIOR",
  "caret-blue-500": "SYTUI_LIMIT_DESIGN_CARET_COLOR",
  "marker:text-red-500": "SYTUI_LIMIT_ENGINE_PSEUDO_ELEMENTS",
  "file:p-2": "SYTUI_LIMIT_ENGINE_PSEUDO_ELEMENTS",
  "transform-gpu": "SYTUI_LIMIT_ENGINE_TRANSFORM",
  "origin-center": "SYTUI_LIMIT_ENGINE_TRANSFORM",
  "perspective-normal": "SYTUI_LIMIT_ENGINE_TRANSFORM",
  "rotate-x-12": "SYTUI_LIMIT_ENGINE_TRANSFORM",
  "bg-[url(/x.png)]": "SYTUI_LIMIT_CELL_IMAGE_BACKGROUND",
  "[mask-type:luminance]": "SYTUI_LIMIT_NO_TERMINAL_FEATURE",
  "print:hidden": "SYTUI_LIMIT_NO_TERMINAL_FEATURE",
};

/**
 * Limitation ids of the page that no class raises, and why. Every other id on the page must be
 * raised by a class above, so a new id cannot be documented without a warning or a reason here.
 */
const NOT_RAISED: Readonly<Record<string, string>> = {
  SYTUI_LIMIT_CELL_QUANTIZATION: "an approximation that works, not an ineffective class",
  SYTUI_LIMIT_HIT_TARGET: "component behaviour, no declaration",
  SYTUI_LIMIT_HIT_OVERLAP: "component behaviour, no declaration",
  SYTUI_LIMIT_ENGINE_VIRTUAL_ROWS: "list behaviour, no declaration",
  SYTUI_LIMIT_ENGINE_EFFECTS:
    "the same declarations as CELL_FILTER and CELL_BLEND, which name them",
  SYTUI_LIMIT_ENGINE_TEXT_STYLE: "the same declarations as CELL_TEXT_STYLE, which names them",
  SYTUI_LIMIT_UNKNOWN_STATE_PROBE: "a probe limit, not a class",
  SYTUI_LIMIT_UNKNOWN_CARET_EDGE: "an untested caret position, no declaration",
  SYTUI_LIMIT_UNKNOWN_FAMILIES: "unmeasured families; the unknown-class warning covers `inert`",
};

/**
 * Classes that are ineffective on a route yet stay quiet, and why. The probe rows of
 * `docs/tailwind-support.md` that are not `works` are either above or here.
 */
const QUIET: Readonly<Record<string, string>> = {
  "text-sm": "sizes and families are the look of library components; the Kitty route draws them",
  "font-mono": "the same: warning on every use would drown the log",
  isolate: "kept: it forms a stacking context; only its blending part is lost",
  "snap-mandatory": "declares a variable only; snap-x and snap-y, which read it, warn",
  "supports-[display:grid]:flex": "a condition the engine evaluates; nothing is dropped",
  "hover:rotate-45": "a conditional program is lowered, and warns, once its condition holds",
};

describe("limitation warnings", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names the limitation id of every class a route cannot honour, once", async () => {
    const warnings = await warningsFor(Object.keys(EXPECTED));
    const named = Object.fromEntries(warnings.map((warning) => [warning.token, warning.limit]));
    expect(named).toEqual(EXPECTED);
    expect(warnings).toHaveLength(Object.keys(EXPECTED).length);
  });

  it("raises every declaration limitation id of the page, and names each id it does not", () => {
    const page = readFileSync(new URL("../../../docs/limitations.md", import.meta.url), "utf8");
    const listed = [...page.matchAll(/^\| `(SYTUI_LIMIT_[A-Z_]+)`/gmu)].map((match) => match[1]);
    const raised = new Set(Object.values(EXPECTED));
    expect(new Set([...raised, ...Object.keys(NOT_RAISED)])).toEqual(new Set(listed));
    expect(Object.keys(NOT_RAISED).filter((id) => raised.has(id))).toEqual([]);
  });

  it("states the cause with the id", async () => {
    const warnings = await warningsFor(["text-shadow-sm", "float-right", "drop-shadow-md"]);
    expect(Object.fromEntries(warnings.map((w) => [w.token, w.reason.split(":")[0]]))).toEqual({
      "text-shadow-sm": "SYTUI_LIMIT_CELL_SHADOW_TEXT (HARD)",
      "float-right": "SYTUI_LIMIT_ENGINE_WEB_LAYOUT (ENGINE)",
      "drop-shadow-md": "SYTUI_LIMIT_DESIGN_SHADOW_DROP (DESIGN)",
    });
  });

  it("stays quiet about the classes it documents as quiet", async () => {
    expect(await warningsFor(Object.keys(QUIET))).toEqual([]);
  });

  it("stays quiet about sizes the Kitty route draws and classes that work", async () => {
    expect(
      await warningsFor([
        "text-sm",
        "text-xl",
        "font-mono",
        "p-4",
        "rounded-lg",
        "animate-spin",
        "animate-pulse",
        "animate-ping",
        "animate-bounce",
      ]),
    ).toEqual([]);
  });

  it("is silent in production, where strict mode still refuses a dropped class", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await warningsFor(Object.keys(EXPECTED))).toEqual([]);
    await expect(
      render(h("view", { className: "float-right" }), { strictUtilities: true }),
    ).rejects.toThrow(/float/u);
  });
});
