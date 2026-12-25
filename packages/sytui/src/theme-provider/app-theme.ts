import { parseTerminalColor } from "../core/style-validation-primitives.ts";
import { DEFAULT_THEME, resolveTheme } from "../core/style-theme.ts";
import type { StyleTheme } from "../core/style-types.ts";
import { COMPONENT_TOKENS } from "../components/shared/tokens.ts";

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
  selection: ["accent", "sidebar-accent"],
  focus: ["ring", "sidebar-ring"],
  border: ["border", "input", "sidebar-border"],
  success: ["success"],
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
  return variables;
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
