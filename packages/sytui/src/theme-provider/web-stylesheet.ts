import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { AtRule, ChildNode, Declaration } from "postcss";

import { COMPONENT_TOKENS } from "../components/shared/tokens.ts";
import { logEvent } from "../core/logging.ts";
import { parseCss } from "../runtime/css-parse.ts";
import { isThemeVariableName, THEME_SCOPE_LIMITS, type ThemeVariables } from "./scope-host.ts";

/** A web stylesheet split into what the compiler takes and what each color scheme declares. */
export interface WebStylesheet {
  /** `@theme`, `@utility`, variants and `@keyframes`, for the compiler. */
  readonly css: string;
  /** The `:root` block, and the color mappings it implies. */
  readonly light: ThemeVariables;
  /** What `.dark` changes. */
  readonly dark: ThemeVariables;
}

const DEFAULTS: ReadonlySet<string> = new Set(COMPONENT_TOKENS.map((token) => `--color-${token}`));

/** A bare `H S% L%` triplet, the older shadcn form, which only means something inside `hsl()`. */
const CLASS_SELECTOR = /\.-?[A-Za-z_]/u;
const HSL_TRIPLET = /^[\d.]+(?:deg)?[ ,]+[\d.]+%[ ,]+[\d.]+%/u;

/**
 * Read a shadcn-style stylesheet: `:root` and `.dark` custom properties, and the `@theme` blocks
 * that map them. Everything else is skipped and reported. `null` for a source with no `:root`
 * or `.dark` rule, which the caller reads as before.
 */
export function readWebStylesheet(source: string): WebStylesheet | null {
  // The older form declares `:root` and `.dark` inside `@layer base`.
  const nodes = parseCss(source).nodes.flatMap((node) =>
    node.type === "atrule" && node.name === "layer" ? (node.nodes ?? []) : [node],
  );
  const isWeb = nodes.some(
    (node) =>
      node.type === "rule" &&
      node.selectors.some((selector) => selector === ":root" || selector === ".dark"),
  );
  if (!isWeb) return null;

  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  const declared = new Set<string>();
  const kept: string[] = [];

  for (const node of nodes) {
    if (node.type === "comment") continue;
    if (node.type === "rule") {
      const toLight = node.selectors.includes(":root");
      const toDark = node.selectors.includes(".dark");
      if (!toLight && !toDark) {
        // A class rule is the app's own style; only element and universal rules are web page resets.
        if (CLASS_SELECTOR.test(node.selector)) kept.push(node.toString());
        else skipAll(node, node.selector);
        continue;
      }
      for (const child of node.nodes) {
        if (child.type === "comment") continue;
        if (child.type !== "decl") {
          skipAll(child, node.selector);
          continue;
        }
        if (!usable(child)) {
          skip(node.selector, child.toString());
          continue;
        }
        if (toLight) light[child.prop] = child.value;
        if (toDark) dark[child.prop] = child.value;
      }
    } else if (node.type === "atrule" && node.name === "theme") {
      for (const child of node.nodes ?? []) {
        if (child.type === "decl") declared.add(child.prop);
      }
      kept.push(node.toString());
    } else if (node.type === "atrule" && keptAtRule(node)) {
      kept.push(node.toString());
    } else {
      skipAll(node, "");
    }
  }

  const mapped: string[] = [];
  for (const token of COMPONENT_TOKENS) {
    const value = light[`--${token}`];
    const name = `--color-${token}`;
    if (value === undefined || declared.has(name)) continue;
    const own = new Set([name, `--${token}`]);
    // A broken mapping would paint nothing; left unmapped, the token keeps its default.
    if (!resolves(value, light, declared, own)) {
      skip(":root", `--${token}: ${value}`);
      continue;
    }
    const mapping = HSL_TRIPLET.test(value) ? `hsl(var(--${token}))` : `var(--${token})`;
    mapped.push(`  ${name}: ${mapping};`);
    light[name] = mapping;
    const darkValue = dark[`--${token}`];
    if (darkValue !== undefined && !resolves(darkValue, { ...light, ...dark }, declared, own)) {
      skip(".dark", `--${token}: ${darkValue}`);
      delete dark[`--${token}`];
    }
  }
  if (mapped.length > 0) kept.push(`@theme inline {\n${mapped.join("\n")}\n}`);
  return { css: kept.join("\n"), light, dark };
}

const REFERENCE = /var\(\s*(--[^\s,()]+)\s*(,)?/gu;

/** Whether every `var()` without a fallback leads to a declaration, without coming back around. */
function resolves(
  value: string,
  variables: ThemeVariables,
  declared: ReadonlySet<string>,
  seen: ReadonlySet<string>,
): boolean {
  for (const [, name, fallback] of value.matchAll(REFERENCE)) {
    if (fallback !== undefined || name === undefined) continue;
    if (seen.has(name)) return false;
    const next = variables[name];
    if (next !== undefined) {
      if (!resolves(next, variables, declared, new Set(seen).add(name))) return false;
    } else if (!declared.has(name) && !DEFAULTS.has(name)) {
      return false;
    }
  }
  return true;
}

/**
 * A plain `@theme` source without the component tokens whose `var()` is missing or comes back to
 * itself, so each keeps its default. Returns `source` itself when there is nothing to drop.
 */
export function dropBrokenTokens(source: string): string {
  if (!source.includes("var(")) return source;
  const root = parseCss(source);
  const tokens: Declaration[] = [];
  const variables: Record<string, string> = {};
  root.walkAtRules("theme", (rule) => {
    rule.walkDecls((declaration) => {
      variables[declaration.prop] = declaration.value;
      if (DEFAULTS.has(declaration.prop)) tokens.push(declaration);
    });
  });
  const known = paletteNames();
  const broken = tokens.filter(
    ({ prop, value }) => !resolves(value, variables, known, new Set([prop])),
  );
  if (broken.length === 0) return source;
  for (const declaration of broken) {
    skip("@theme", `${declaration.prop}: ${declaration.value}`);
    declaration.remove();
  }
  return root.toString();
}

/** The variables Tailwind's own theme declares, which a source may refer to. */
function paletteNames(): ReadonlySet<string> {
  const theme = readFileSync(
    createRequire(import.meta.url).resolve("tailwindcss/theme.css"),
    "utf8",
  );
  return new Set([...theme.matchAll(/(--[\w-]+)\s*:/gu)].map(([, name]) => name ?? ""));
}

/** The terminal's scheme already drives `dark:`, so a sheet's class-based `dark` variant is dropped. */
function keptAtRule(node: AtRule): boolean {
  if (["keyframes", "utility", "variant"].includes(node.name)) return true;
  return node.name === "custom-variant" && !/^dark(?![\w-])/u.test(node.params);
}

function usable({ prop, value }: Declaration): boolean {
  return (
    isThemeVariableName(prop) &&
    !value.includes("\0") &&
    Buffer.byteLength(value) <= THEME_SCOPE_LIMITS.valueBytes
  );
}

function skipAll(node: ChildNode, within: string): void {
  if (node.type === "comment") return;
  if (node.type === "decl" || node.nodes === undefined || node.nodes.length === 0) {
    skip(within, node.toString());
    return;
  }
  const header = node.type === "rule" ? node.selector : `@${node.name}`;
  for (const child of node.nodes) skipAll(child, within === "" ? header : within);
}

function skip(within: string, declaration: string): void {
  logEvent("warn", "sytui.theme.skipped", {
    within,
    declaration: declaration.slice(0, 200),
  });
}
