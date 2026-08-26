import { DEFAULT_THEME, type StyleEnvironment, type StyleTheme } from "@sytui/core";

import type { UIElement } from "./public-types.ts";
import { lowerNativeElement } from "./native-facade-input.ts";

/**
 * Resolve semantic glyphs before a public tree crosses into the native
 * retained scene. Native nodes retain display text, not theme registries.
 */
export function projectNativeRoot(
  element: UIElement,
  theme: StyleTheme,
  styleEnvironment: StyleEnvironment,
): UIElement {
  const projected = projectNativeGlyphs(element, theme, styleEnvironment);
  return projected.kind === "text" && projected.children.length === 0
    ? projected
    : lowerNativeElement(projected);
}

function projectNativeGlyphs(
  element: UIElement,
  theme: StyleTheme,
  styleEnvironment: StyleEnvironment,
): UIElement {
  const mode = theme.mode === "adaptive" ? (styleEnvironment.colorScheme ?? "dark") : theme.mode;
  const branch = theme.branches?.[mode];
  const glyphs =
    branch?.glyphs === undefined ? theme.glyphs : { ...theme.glyphs, ...branch.glyphs };
  return projectNativeGlyphsWithRegistry(element, styleEnvironment.ascii === true, glyphs);
}

function projectNativeGlyphsWithRegistry(
  element: UIElement,
  ascii: boolean,
  glyphs: Readonly<Record<string, { readonly unicode: string; readonly ascii: string }>>,
): UIElement {
  let props = element.props;
  const glyph = element.kind === "text" ? element.props.glyph : undefined;
  const text = element.kind === "text" ? element.props.text : undefined;
  if (typeof glyph === "string" && typeof text === "string") {
    const resolvedText = nativeThemeGlyphText(text, ascii, glyph, glyphs);
    if (resolvedText !== text) props = Object.freeze({ ...props, text: resolvedText });
  }
  let children = element.children;
  const projectedChildren = element.children.map((child) =>
    projectNativeGlyphsWithRegistry(child, ascii, glyphs),
  );
  if (projectedChildren.some((child, index) => child !== element.children[index])) {
    children = Object.freeze(projectedChildren);
  }
  if (props === element.props && children === element.children) return element;
  return Object.freeze({ ...element, props, children });
}

function nativeThemeGlyphText(
  text: string,
  ascii: boolean,
  name: string,
  glyphs: Readonly<Record<string, { readonly unicode: string; readonly ascii: string }>>,
): string {
  const glyph = glyphs[name];
  if (glyph === undefined || glyph.unicode.length === 0 || glyph.ascii.length === 0) {
    throw new Error(`native projection received an invalid theme glyph: ${name}`);
  }
  if (containsTerminalControl(glyph.unicode) || containsTerminalControl(glyph.ascii)) {
    throw new Error(`native projection received a terminal control in theme glyph: ${name}`);
  }
  const resolved = ascii ? glyph.ascii : glyph.unicode;
  let output = text.split(glyph.unicode).join(resolved);
  const defaultGlyph = DEFAULT_THEME.glyphs[name];
  if (defaultGlyph !== undefined && defaultGlyph.unicode !== glyph.unicode) {
    output = output.split(defaultGlyph.unicode).join(resolved);
  }
  return output;
}

function containsTerminalControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))) return true;
  }
  return false;
}
