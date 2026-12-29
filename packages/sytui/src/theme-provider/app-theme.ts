import { parseTerminalColor } from "../core/style-validation-primitives.ts";
import { assessStyleContrast, mixStyleColors, readableTextOn } from "../core/style-contrast.ts";
import { DEFAULT_THEME, resolveTheme } from "../core/style-theme.ts";
import type { StyleTheme } from "../core/style-types.ts";
import {
  COMPONENT_TOKENS,
  DEFAULT_COMPONENT_THEME,
  LIGHT_COMPONENT_THEME,
} from "../components/shared/tokens.ts";

/** The component tokens each semantic theme token stands for. */
const SEMANTIC_TOKENS: Readonly<Record<string, readonly string[]>> = {
  canvas: ["background"],
  surface: ["card", "sidebar"],
  raised: ["popover", "secondary", "muted"],
  text: [
    "foreground",
    "card-foreground",
    "popover-foreground",
    "secondary-foreground",
    "sidebar-foreground",
  ],
  muted: ["muted-foreground"],
  accent: ["primary", "sidebar-primary"],
  selection: ["accent", "sidebar-accent", "selection"],
  focus: ["ring", "sidebar-ring"],
  border: ["border", "input", "sidebar-border"],
  success: ["success"],
  warning: ["warning"],
  danger: ["destructive"],
};

/**
 * The `--color-*` variables the app-wide `theme` option declares in `scheme`. A token it leaves at
 * its built-in name declares nothing, and a theme that does not resolve is reported at first render.
 */
export function appThemeVariables(
  theme: StyleTheme,
  scheme: "dark" | "light",
): Record<string, string> {
  const resolved = resolveTheme(theme, { colorScheme: scheme });
  if (!resolved.ok) return {};
  const { tokens } = resolved.value;
  const colorOf = (name: string): string | undefined => {
    let value = tokens[name];
    // A token may name another one; the bound ends a cycle.
    for (let hops = 0; value !== undefined && hops < 8; hops += 1) {
      const color = cssColor(value);
      if (color !== undefined) return color;
      if (value === DEFAULT_THEME.tokens[name] || tokens[value] === value) return undefined;
      value = tokens[value];
    }
    return undefined;
  };

  const variables: Record<string, string> = {};
  for (const [semantic, targets] of Object.entries(SEMANTIC_TOKENS)) {
    const color = colorOf(semantic);
    if (color === undefined) continue;
    for (const target of targets) variables[`--color-${target}`] = color;
  }
  // A theme may also name a component token itself, which is the more exact statement.
  for (const token of COMPONENT_TOKENS) {
    if (SEMANTIC_TOKENS[token] !== undefined) continue;
    const color = colorOf(token);
    if (color !== undefined) variables[`--color-${token}`] = color;
  }
  const selection = variables["--color-selection"];
  if (selection !== undefined && variables["--color-selection-foreground"] === undefined) {
    const text = variables["--color-foreground"];
    const readable =
      text !== undefined && assessStyleContrast(text, selection).readable === true
        ? text
        : readableTextOn(selection);
    if (readable !== null) variables["--color-selection-foreground"] = readable;
  }
  const hover = hoverFill(variables, scheme);
  return hover === null ? variables : { "--color-hover": hover, ...variables };
}

/** A hover fill between the theme's text and surface, since the built-in one suits neither. */
function hoverFill(
  variables: Readonly<Record<string, string>>,
  scheme: "dark" | "light",
): string | null {
  const own = [variables["--color-foreground"], variables["--color-card"]];
  if (own.every((color) => color === undefined)) return null;
  const defaults = scheme === "dark" ? DEFAULT_COMPONENT_THEME : LIGHT_COMPONENT_THEME;
  const [text = defaults["--color-foreground"], surface = defaults["--color-card"]] = own;
  const fills = [0.2, 0.15, 0.1].map((share) => mixStyleColors(text, surface, share));
  // The strongest fill the text still reads on.
  const readable = fills.find(
    (fill) => fill !== null && assessStyleContrast(text, fill).readable === true,
  );
  return readable ?? fills.at(-1) ?? null;
}

function hex(channel: number): string {
  return channel.toString(16).padStart(2, "0");
}

function cssColor(value: string): string | undefined {
  const parsed = parseTerminalColor(value);
  if (parsed === null || parsed.kind === "default") return undefined;
  if (parsed.kind === "ansi16") return `ansi16:${parsed.name}`;
  if (parsed.kind === "ansi256") return `ansi256:${String(parsed.index)}`;
  return `#${hex(parsed.red)}${hex(parsed.green)}${hex(parsed.blue)}`;
}
