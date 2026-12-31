/** The CSS source the official compiler is given: the packaged theme, SyTUI's own additions and the app's theme. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { TailwindCompilerOptions } from "./compiler.ts";
import { logEvent } from "../core/logging.ts";
import { snapshotKey } from "./snapshot.ts";

export const COMPILER = "tailwindcss@4.3.5";
/** What Tailwind has no classes for: terminal emphasis (`inverse`, `dim`) and the shape of the caret. */
const SYTUI_UTILITIES = [
  "@utility inverse { text-inverse: inverse; }",
  "@utility dim { text-intensity: dim; }",
  "@utility caret-bar { caret-shape: bar; }",
  "@utility caret-block { caret-shape: block; }",
  "@utility caret-underscore { caret-shape: underscore; }",
  // The route frames are drawn on: terminal cells, or pixels.
  "@custom-variant cell (@media (grid));",
  "@custom-variant pixel (@media not (grid));",
].join("\n");
const UTILITIES = "@layer utilities { @tailwind utilities; }";

/** The prelude of an `@theme` or `tailwindcss` import up to its `prefix()`, and the prefix. */
const THEME_PREFIX = /(@(?:import|theme)\b[^;{]*?)\s*\bprefix\(\s*([\w-]+)\s*\)/g;

/**
 * The app's theme without its imports. The `tailwindcss` theme and utilities are already part of the
 * compiled source (there is no preflight); other files and modules cannot be loaded.
 *
 * A `prefix(tw)` becomes a variant that changes nothing: the app may write `tw:flex`, and the
 * unprefixed classes of SyTUI's components keep their meaning, as they would beside a second sheet.
 */
function appTheme(theme: string): string {
  const bare = theme.replaceAll(/\/\*[\s\S]*?\*\//g, "");
  const prefixes = new Set(Array.from(bare.matchAll(THEME_PREFIX), (found) => found[2]));
  const variants = Array.from(prefixes, (name) => `@custom-variant ${String(name)} (&);`);
  const own = bare
    .replaceAll(THEME_PREFIX, "$1")
    .replaceAll(/@import\s+(?:url\()?["']tailwindcss(?:\/[\w.-]+)?["']\)?[^;]*;/g, "")
    // Another stylesheet cannot be loaded here: skipped and reported, as beside `:root`.
    .replaceAll(/@import\s[^;{]*;?/g, (line) => {
      logEvent("warn", "sytui.theme.skipped", { within: "", declaration: line.slice(0, 200) });
      return "";
    });
  const unsupported = /@(?:plugin|config)\s[^;{]*/.exec(own);
  if (unsupported !== null) {
    throw new RangeError(
      `tailwind.theme cannot use "${unsupported[0].trim()}": no plugins or config files are loaded`,
    );
  }
  return variants.length === 0 ? own : `${own}\n${variants.join("\n")}`;
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 8);
}

export interface TailwindSource {
  readonly source: string;
  readonly stylesheet: string;
  readonly key: string;
}

/** The complete CSS source and its provenance label for `options`; the snapshot key hashes it. */
export function tailwindSource(options: TailwindCompilerOptions): TailwindSource {
  const themeCss = readFileSync(
    createRequire(import.meta.url).resolve("tailwindcss/theme.css"),
    "utf8",
  );
  const variants = Object.entries(options.customVariants ?? {})
    .map(([name, definition]) => `@custom-variant ${name} (${definition});`)
    .join("\n");
  const extras = [appTheme(options.theme ?? ""), variants].filter((part) => part !== "");
  const stylesheet = [
    "theme.css",
    ...(options.theme === undefined ? [] : [`theme[${hash(options.theme)}]`]),
    ...(variants === "" ? [] : [`variants[${hash(variants)}]`]),
    UTILITIES,
  ].join(" + ");
  const source = [themeCss, SYTUI_UTILITIES, ...extras, UTILITIES].join("\n");
  return { source, stylesheet, key: snapshotKey(COMPILER, source) };
}
