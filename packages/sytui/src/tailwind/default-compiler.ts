import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { componentThemeCss } from "../components/shared/tokens.ts";
import {
  createTailwindCompiler,
  type TailwindCompiler,
  type TailwindCompilerOptions,
} from "./compiler.ts";

let defaultCompiler: Promise<TailwindCompiler> | undefined;

/** A theme reset such as `--*: initial` or `--color-*: initial`. */
const RESET = /(?<![\w-])--(?:[\w-]+-)?\*\s*:\s*initial/;

/**
 * `options` with the component tokens declared first, so the default `className` of every
 * component resolves without configuration. The application's own `@theme` comes after and wins.
 *
 * A reset in the app's theme clears what was declared before it. The components' layer is then
 * declared again as defaults, which any value the app sets still beats.
 */
export function withComponentTheme(options: TailwindCompilerOptions = {}): TailwindCompilerOptions {
  // On the app's first line, so the line numbers of reports stay those of its own file.
  const tokens = componentThemeCss().replaceAll("\n", " ");
  const { theme } = options;
  if (theme === undefined) return { ...options, theme: tokens };
  const layer = RESET.test(theme) ? `\n${componentLayer()}` : "";
  return { ...options, theme: `${tokens} ${theme}${layer}` };
}

/**
 * Tailwind's scales and the component tokens as default values. The palette and the container
 * widths are left out: no component names them, so an app that resets them keeps them reset.
 */
function componentLayer(): string {
  const scales = readFileSync(
    createRequire(import.meta.url).resolve("tailwindcss/theme.css"),
    "utf8",
  ).replaceAll(/^\s*--(?:color|container)-[^;]*;\n/gm, "");
  return `${scales}\n${componentThemeCss().replace("@theme {", "@theme default {")}`;
}

/**
 * The default-theme compiler, shared by every application without its own `@theme`. It is built
 * on first use rather than at import so loading the package stays cheap.
 */
export function defaultTailwindCompiler(): Promise<TailwindCompiler> {
  defaultCompiler ??= createTailwindCompiler(withComponentTheme());
  return defaultCompiler;
}
